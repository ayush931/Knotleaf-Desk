import {verifyHostToken} from './host-access.mjs';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import {postgresOptions} from './postgres.mjs';
import { roomExpiresAt, ROOM_LIFETIME_SQL } from '../lib/roomExpiry.mjs';
export const validRoomId = id => typeof id === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(id);
export function createRoomStore(url = process.env.DATABASE_URL, directory = process.env.COLLAB_DATA_DIR || path.resolve('.collab-data')) {
  const removeFiles = id => {
    if (!validRoomId(id)) throw new Error('Invalid room ID');
    for (const suffix of ['.json', '.json.tmp', '.bin', '.bin.tmp']) fs.rmSync(path.join(directory, id + suffix), { force: true });
  };
  if (!url) {
    fs.mkdirSync(directory, { recursive: true });
    const filename = id => { if (!validRoomId(id)) throw new Error('Invalid room ID'); return path.join(directory, `${id}.json`); };
    const write = (id, record) => { const file = filename(id); fs.writeFileSync(file + '.tmp', JSON.stringify(record), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
    // Creation times never change, so sweeps parse each room file once instead of every time.
    const deadlines = new Map();
    return {
      async ready() {},
      async verifyHost(id,token) { const room=await this.load(id);return !!room&&verifyHostToken(token,room.hostTokenHash); },
      async status(id) {
        const known = deadlines.get(id);
        if (known > Date.now() && fs.existsSync(filename(id))) return { expiresAt: new Date(known).toISOString() };
        const room = await this.load(id); return room ? { expiresAt: room.expiresAt } : null;
      },
      async details(id) { const room = await this.load(id); return room ? { title: room.title, expiresAt: room.expiresAt } : null; },
      async create(id, title, state, snapshot, shareUrl = null, createdAt = Date.now(), hostTokenHash = null) { if (fs.existsSync(filename(id))) return; write(id, { id, title, sharePath: `/canvas/${id}`, shareUrl, state, snapshot, hostTokenHash, createdAt: new Date(createdAt).toISOString(), updatedAt: new Date().toISOString() }); },
      async load(id) {
        let record;
        try { record = JSON.parse(fs.readFileSync(filename(id), 'utf8')); } catch (error) { if (error.code === 'ENOENT') { deadlines.delete(id); return null; } throw error; }
        const expiresAt = roomExpiresAt(record.createdAt);
        if (expiresAt <= Date.now()) { deadlines.delete(id); removeFiles(id); return null; }
        deadlines.set(id, expiresAt);
        return { ...record, expiresAt: new Date(expiresAt).toISOString() };
      },
      async save(id, state, snapshot) { const record = await this.load(id); if (!record) throw new Error('Room does not exist'); write(id, { ...record, state, snapshot, title: snapshot.title, updatedAt: new Date().toISOString() }); },
      async purgeExpired() {
        const deleted = [];
        for (const file of fs.readdirSync(directory)) {
          const id = file.replace(/\.json$/, '');
          if (!file.endsWith('.json') || !validRoomId(id)) continue;
          if (deadlines.get(id) > Date.now()) continue;
          if (!await this.load(id)) deleted.push(id);
          await new Promise(resolve => setImmediate(resolve)); // A year of rooms must not block live connections.
        }
        return deleted;
      },
      async close() {},
    };
  }
  const pool = new pg.Pool(postgresOptions(url));
  // Self-hosted Postgres initializes its idempotent schema without a SaaS migration service.
  let ready;
  const initialize = () => ready ||= pool.query(fs.readFileSync(new URL('../database/001_rooms.sql', import.meta.url), 'utf8')).catch(error => { ready = undefined; throw error; });
  const query = async (text, values) => { await initialize(); return pool.query(text, values); };
  const read = async (id, kind = 'state') => {
    if (!validRoomId(id)) throw new Error('Invalid room ID');
    const fields = { status: '', details: 'title, ', state: 'state_base64 AS state, host_token_hash IS NOT NULL AS "hasHost", ' }[kind];
    const { rows } = await query(`SELECT ${fields}created_at + ${ROOM_LIFETIME_SQL} AS "expiresAt" FROM knotleaf_rooms WHERE id=$1 AND created_at > now() - ${ROOM_LIFETIME_SQL}`, [id]);
    if (rows[0]) return rows[0];
    // Only expired/missing reads need deletion; healthy joins use one round trip.
    const { rows: expired } = await query(`DELETE FROM knotleaf_rooms WHERE id=$1 AND created_at <= now() - ${ROOM_LIFETIME_SQL} RETURNING id`, [id]);
    for (const row of expired) removeFiles(row.id);
    return null;
  };
  return {
    async create(id, title, state, snapshot, shareUrl = null, createdAt = Date.now(), hostTokenHash = null) { if (!validRoomId(id)) throw new Error('Invalid room ID'); await query('INSERT INTO knotleaf_rooms (id,title,share_path,share_url,state_base64,snapshot,created_at,host_token_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING', [id, title.slice(0,200), `/canvas/${id}`, shareUrl, state, JSON.stringify(snapshot),new Date(createdAt),hostTokenHash]); },
    ready: () => query('SELECT 1'),
    async verifyHost(id,token) {if(!validRoomId(id))return false;const {rows}=await query(`SELECT host_token_hash FROM knotleaf_rooms WHERE id=$1 AND created_at > now() - ${ROOM_LIFETIME_SQL}`,[id]);return verifyHostToken(token,rows[0]?.host_token_hash);},
    status: id => read(id, 'status'),
    details: id => read(id, 'details'),
    load: id => read(id),
    async save(id, state, snapshot) { const result = await query(`UPDATE knotleaf_rooms SET state_base64=$2,snapshot=$3,title=$4,updated_at=now() WHERE id=$1 AND created_at > now() - ${ROOM_LIFETIME_SQL}`, [id,state,JSON.stringify(snapshot),String(snapshot.title || 'Shared whiteboard').slice(0,200)]); if (!result.rowCount) throw new Error('Room does not exist or has expired'); },
    async purgeExpired() {
      const { rows } = await query(`DELETE FROM knotleaf_rooms WHERE created_at <= now() - ${ROOM_LIFETIME_SQL} RETURNING id`);
      for (const row of rows) removeFiles(row.id);
      return rows.map(row => row.id);
    },
    /** Counts invitation emails before they are sent. All windows are reserved together or not at all. */
    async reserveInvites(windows) {
      await initialize();
      const client = await pool.connect();
      let failure;
      try {
        await client.query('BEGIN');
        for (const window of windows) {
          // The first WHERE limits a new count, the second an existing one.
          const { rowCount } = await client.query(`INSERT INTO knotleaf_invite_counts (scope_key,window_start,sent) SELECT $1::text,$2::timestamptz,$3::integer WHERE $3::integer <= $4::integer
            ON CONFLICT (scope_key,window_start) DO UPDATE SET sent=knotleaf_invite_counts.sent+EXCLUDED.sent
            WHERE knotleaf_invite_counts.sent+EXCLUDED.sent <= $4::integer RETURNING sent`, [window.key, new Date(window.start), window.amount, window.limit]);
          if (!rowCount) { await client.query('ROLLBACK'); return window; }
        }
        await client.query("DELETE FROM knotleaf_invite_counts WHERE window_start < now() - interval '48 hours'");
        await client.query('COMMIT');
        return null;
      } catch (error) { failure = error; throw error; }
      finally { client.release(failure); } // A failed connection is discarded, which also rolls it back.
    },
    close: () => pool.end(),
  };
}
