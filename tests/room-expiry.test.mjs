import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import fs from 'node:fs';
import pg from 'pg';
import path from 'node:path';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import { createRoomStore } from '../server/database.mjs';
import { createCollaborationServer } from '../server/collaboration.mjs';
import { formatRoomExpiry, ROOM_LIFETIME_HOURS, ROOM_LIFETIME_MS, roomLinkLifetime } from '../lib/roomExpiry.mjs';
import { MAX_TIMEOUT_MS, setDeadlineTimer } from '../lib/deadlineTimer.mjs';
const exists = async file => { try { await access(file); return true; } catch { return false; } };
const until = async predicate => { const end = Date.now() + 5000; while (!predicate()) { if (Date.now() > end) throw new Error('Room expiry did not complete'); await new Promise(resolve => setTimeout(resolve, 20)); } };
test('room lifetime is 365 days and edits do not renew it; purge removes all expired recovery files', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-expiry-'));
  try {
    const store = createRoomStore('', directory), old = crypto.randomUUID(), current = crypto.randomUUID();
    const snapshot = { title: 'Room', elements: [], markdownNotes: '' }, createdAt = Date.now() - ROOM_LIFETIME_MS + 10000;
    await store.create(current, 'Current', '', snapshot, null, createdAt);
    await store.save(current, '', { ...snapshot, markdownNotes: 'Edited' });
    expect(Date.parse((await store.load(current)).expiresAt)).toBe(createdAt + ROOM_LIFETIME_MS);
    await store.create(old, 'Old', '', snapshot, null, Date.now() - ROOM_LIFETIME_MS);
    for (const suffix of ['.bin', '.bin.tmp', '.json.tmp']) await writeFile(path.join(directory, old + suffix), 'recovery');
    expect(await store.purgeExpired()).toEqual([old]);
    for (const suffix of ['.json', '.bin', '.bin.tmp', '.json.tmp']) expect(await exists(path.join(directory, old + suffix))).toBe(false);
    expect(await store.load(old)).toBeNull(); expect(await store.load(current)).not.toBeNull();
    await expect(store.save(old, '', snapshot)).rejects.toThrow();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('active drawing and classroom connections expire and cannot resurrect their stored room', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-active-expiry-'));
  const store = createRoomStore('', directory), id = crypto.randomUUID(), seed = new Y.Doc();
  seed.getMap('meta').set('initialized', 'true'); seed.getText('notes').insert(0, 'Temporary');
  await store.create(id, 'Temporary', Buffer.from(Y.encodeStateAsUpdate(seed)).toString('base64'), { title: 'Temporary', elements: [], markdownNotes: 'Temporary' }, null, Date.now() - ROOM_LIFETIME_MS + 1500);
  seed.destroy();
  const service = createCollaborationServer({ port: 0, directory, roomStore: store });
  const address = await service.listen(), base = `http://127.0.0.1:${address.port}`;
  const doc = new Y.Doc(), provider = new WebsocketProvider(`ws://127.0.0.1:${address.port}`, id, doc, { WebSocketPolyfill: WebSocket, disableBc: true });
  let drawingClosed, callClosed, welcomed;
  provider.on('connection-close', event => { if (event?.code === 4001) { drawingClosed = true; provider.disconnect(); } });
  const call = new WebSocket(`ws://127.0.0.1:${address.port}/classroom/${id}`);
  call.on('open', () => call.send(JSON.stringify({ type: 'join', name: 'Teacher' })));
  call.on('message', raw => { if (JSON.parse(raw).type === 'welcome') welcomed = true; });
  call.on('close', code => { callClosed = code === 4001; });
  try {
    await until(() => provider.synced && welcomed);
    expect((await fetch(`${base}/api/rooms/cleanup`, { method: 'POST', headers: { Origin: 'https://other.example' } })).status).toBe(403);
    expect((await fetch(`${base}/api/rooms/${id}`)).status).toBe(200);
    await until(() => drawingClosed && callClosed);
    await service.cleanupExpired();
    expect((await fetch(`${base}/api/rooms/${id}`)).status).toBe(410);
    expect(await store.load(id)).toBeNull();
    const cleanup = await fetch(`${base}/api/rooms/cleanup`, { method: 'POST', headers: { Origin: base } });
    expect(cleanup.status).toBe(200); expect((await cleanup.json()).lifetimeHours).toBe(ROOM_LIFETIME_HOURS);
    for (const suffix of ['.json', '.bin']) expect(await exists(path.join(directory, id + suffix))).toBe(false);
  } finally { provider.destroy(); doc.destroy(); call.close(); await service.close(); await rm(directory, { recursive: true, force: true }); }
}, 10000);

const DAY = 24 * 60 * 60 * 1000, blank = { title: 'Room', elements: [], markdownNotes: '' };
test('a room nobody opened is alive after 364 days and gone after 365', async () => {
  expect(ROOM_LIFETIME_MS).toBe(365 * DAY);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-year-'));
  try {
    const store = createRoomStore('', directory), alive = crypto.randomUUID(), gone = crypto.randomUUID();
    await store.create(alive, 'Alive', '', blank, null, Date.now() - 364 * DAY);
    await store.create(gone, 'Gone', '', blank, null, Date.now() - 365 * DAY);
    expect(await store.purgeExpired()).toEqual([gone]);
    expect(await store.load(alive)).not.toBeNull(); expect(await store.status(alive)).not.toBeNull();
    expect(await store.load(gone)).toBeNull(); expect(await store.status(gone)).toBeNull();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('repeated sweeps do not read rooms again, and still expire them on time', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-sweep-')), read = fs.readFileSync, now = Date.now;
  try {
    const store = createRoomStore('', directory), id = crypto.randomUUID();
    await store.create(id, 'Room', '', blank);
    let reads = 0; fs.readFileSync = (...args) => { reads++; return read(...args); };
    await store.purgeExpired(); expect(reads).toBe(1);
    await store.purgeExpired(); await store.status(id); expect(reads).toBe(1);
    Date.now = () => now() + ROOM_LIFETIME_MS + 1000;
    expect(await store.purgeExpired()).toEqual([id]); expect(await store.status(id)).toBeNull();
  } finally { fs.readFileSync = read; Date.now = now; await rm(directory, { recursive: true, force: true }); }
});
test('every PostgreSQL query uses the shared lifetime in hours', async () => {
  const Original = pg.Pool, queries = [];
  pg.Pool = class { async query(sql) { queries.push(sql); return { rows: [], rowCount: 1 }; } async end() {} };
  const store = createRoomStore('postgres://test:test@localhost/test');
  try {
    await store.ready(); queries.length = 0;
    const id = crypto.randomUUID();
    await store.load(id); await store.status(id); await store.details(id); await store.verifyHost(id, 'a'.repeat(64)); await store.save(id, '', blank); await store.purgeExpired();
    const timed = queries.filter(sql => sql.includes('interval'));
    expect(timed).toHaveLength(9);
    for (const sql of timed) expect(sql.match(/interval '[^']+'/g).every(value => value === "interval '8760 hours'")).toBe(true);
  } finally { await store.close(); pg.Pool = Original; }
});
test('a new room stays open: a year-long deadline must not overflow the timers', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'knotleaf-overflow-')), store = createRoomStore('', directory), id = crypto.randomUUID();
  const { RoomSession } = await import('../lib/collaboration.ts');
  const seed = new Y.Doc(); seed.getMap('meta').set('initialized', 'true');
  await store.create(id, 'Fresh', Buffer.from(Y.encodeStateAsUpdate(seed)).toString('base64'), blank); seed.destroy();
  const service = createCollaborationServer({ port: 0, directory, roomStore: store }), address = await service.listen();
  const previous = globalThis.WebSocket; globalThis.WebSocket = WebSocket;
  const session = new RoomSession(`ws://127.0.0.1:${address.port}`, id), call = new WebSocket(`ws://127.0.0.1:${address.port}/classroom/${id}`);
  let expired = false, callClosed = false, welcomed = false;
  session.onExpired = () => { expired = true; };
  call.on('open', () => call.send(JSON.stringify({ type: 'join', name: 'Teacher' })));
  call.on('message', raw => { if (JSON.parse(raw).type === 'welcome') welcomed = true; });
  call.on('close', () => { callClosed = true; });
  try {
    session.connect(); await until(() => session.synced && welcomed);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(session.expiresAt - Date.now()).toBeGreaterThan(364 * DAY);
    expect([expired, callClosed, session.provider.wsconnected]).toEqual([false, false, true]);
    expect(await exists(path.join(directory, `${id}.json`))).toBe(true); expect(await store.load(id)).not.toBeNull();
  } finally { session.destroy(); call.terminate(); await service.close(); globalThis.WebSocket = previous; await rm(directory, { recursive: true, force: true }); }
}, 10000);
test('deadline timers wait in safe steps, never fire early and can be cancelled at any step', () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout, realNow = Date.now;
  let now = 1_000_000, timers = new Map(), id = 0, delays = [];
  globalThis.setTimeout = (callback, delay) => { delays.push(delay); timers.set(++id, { callback, at: now + delay }); return id; };
  globalThis.clearTimeout = value => timers.delete(value); Date.now = () => now;
  const step = () => { const [key, timer] = timers.entries().next().value; timers.delete(key); now = timer.at; timer.callback(); };
  try {
    let fired = 0; const deadline = now + ROOM_LIFETIME_MS;
    setDeadlineTimer(() => fired++, deadline);
    while (timers.size) { expect(fired).toBe(0); step(); }
    expect([fired, now, delays.length]).toEqual([1, deadline, 15]);
    expect(Math.max(...delays)).toBe(MAX_TIMEOUT_MS); expect(MAX_TIMEOUT_MS).toBe(2147483647);
    const second = setDeadlineTimer(() => fired++, now + ROOM_LIFETIME_MS); step(); step(); second.cancel();
    expect([timers.size, fired]).toEqual([0, 1]);
    setDeadlineTimer(() => fired++, now - 5); step(); expect(fired).toBe(2);
    setDeadlineTimer(() => fired++, NaN).cancel(); expect(timers.size).toBe(0);
  } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; Date.now = realNow; }
});
test('the expiry date reads the same everywhere', () => {
  expect(formatRoomExpiry('2027-12-22T23:30:00-05:00')).toBe('23 December 2027 at 04:30 UTC');
  expect(roomLinkLifetime(Date.UTC(2027, 11, 22, 14, 5))).toBe('This link stays active until 22 December 2027 at 14:05 UTC, 365 days after it was created, even if nobody opens it.');
  expect(roomLinkLifetime()).toContain('365 days');
});
