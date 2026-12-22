import {test,expect} from 'bun:test';
import pg from 'pg';
import {createRoomStore} from '../server/database.mjs';
import {inviteWindows} from '../server/invite-limits.mjs';
import {ROOM_LIFETIME_MS} from '../lib/roomExpiry.mjs';
test.skipIf(!process.env.TEST_DATABASE_URL)('PostgreSQL expires a room from creation time without renewing on edits',async()=>{
 const url=process.env.TEST_DATABASE_URL,id=crypto.randomUUID(),store=createRoomStore(url),pool=new pg.Pool({connectionString:url});
 try {
  const createdAt=Date.now()-ROOM_LIFETIME_MS-1000;
  await store.create(id,'Expiry check','state',{title:'Expiry check',elements:[],markdownNotes:''},null,createdAt);
  await expect(store.save(id,'next',{title:'Edited',elements:[],markdownNotes:''})).rejects.toThrow('expired');
  expect(await store.load(id)).toBeNull();
  const {rows}=await pool.query('SELECT id FROM knotleaf_rooms WHERE id=$1',[id]);expect(rows).toHaveLength(0);
 }finally{await pool.query('DELETE FROM knotleaf_rooms WHERE id=$1',[id]);await store.close();await pool.end();}
});
test.skipIf(!process.env.TEST_DATABASE_URL)('self-hosted PostgreSQL stores room invitations and later snapshots across connections',async()=>{
 const url=process.env.TEST_DATABASE_URL,id=crypto.randomUUID(),first=createRoomStore(url),second=createRoomStore(url);
 try{await first.create(id,'Lesson','initial-state',{title:'Lesson',elements:[],markdownNotes:'Before'},`https://desk.example/canvas/${id}`);expect((await second.load(id)).state).toBe('initial-state');
 await first.save(id,'next-state',{title:'Updated',elements:[],markdownNotes:'After'});expect((await second.load(id)).state).toBe('next-state');
 const pool=new pg.Pool({connectionString:url});try{const {rows}=await pool.query('SELECT share_url,snapshot FROM knotleaf_rooms WHERE id=$1',[id]);expect(rows[0].share_url).toBe(`https://desk.example/canvas/${id}`);expect(rows[0].snapshot.markdownNotes).toBe('After');await pool.query('DELETE FROM knotleaf_rooms WHERE id=$1',[id]);}finally{await pool.end();}
 }finally{await first.close();await second.close();}
});
test.skipIf(!process.env.TEST_DATABASE_URL)('PostgreSQL refuses a count above the limit on its first insert and rolls back earlier windows',async()=>{
 const url=process.env.TEST_DATABASE_URL,tag=crypto.randomUUID(),store=createRoomStore(url),pool=new pg.Pool({connectionString:url});
 // The site-wide count is shared, so leave it out.
 const windows=amount=>inviteWindows({userId:tag,roomId:tag,recipients:Array(amount).fill(tag)}).filter(window=>window.key.endsWith(tag));
 const counts=async()=>(await pool.query('SELECT sent FROM knotleaf_invite_counts WHERE scope_key LIKE $1',['%'+tag])).rows.map(row=>row.sent);
 try{
  await store.ready();
  expect((await store.reserveInvites(windows(6))).key).toBe(`recipient-day:${tag}`);expect(await counts()).toEqual([]);
  expect(await store.reserveInvites(windows(5))).toBeNull();expect(await counts()).toEqual([5,5,5,5]);
  expect((await store.reserveInvites(windows(1))).key).toBe(`recipient-day:${tag}`);expect(await counts()).toEqual([5,5,5,5]);
 }finally{await pool.query('DELETE FROM knotleaf_invite_counts WHERE scope_key LIKE $1',['%'+tag]);await store.close();await pool.end();}
});
