import { createRoomStore } from './database.mjs';
let cached;
/** One pool per warm frontend instance; the hub reads the same durable room rows. */
export function frontendRoomStore(connectionString) {
  if(!connectionString)throw new Error('Room storage is not configured');
  if(!cached||cached.connectionString!==connectionString)cached={connectionString,store:createRoomStore(connectionString)};
  return cached.store;
}
const SHARED_STORE = Symbol.for('knotleaf.roomStore');
/** The integrated server owns its store; route bundles in the same process reuse it. */
export function shareRoomStore(store) { globalThis[SHARED_STORE] = store; return store; }
/** A store that can verify room hosts, or null when rooms live only on a separate room server. */
export function hostRoomStore(env = process.env) {
  return globalThis[SHARED_STORE] || (env.DATABASE_URL ? frontendRoomStore(env.DATABASE_URL) : null);
}
