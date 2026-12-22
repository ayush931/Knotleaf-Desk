import { createStoredRoom } from './room-http.mjs';
export { frontendRoomStore } from './shared-room-store.mjs';
export async function createFrontendRoom(store,board,origin,websocketUrl) {
  if(board?.warmup===true){await store.ready?.();return {ready:true,websocketUrl,wakeRoomServer:true};}
  return {...await createStoredRoom(store,board,origin),websocketUrl,wakeRoomServer:true};
}
