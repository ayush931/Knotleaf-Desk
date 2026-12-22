/** Longer setTimeout delays overflow a signed 32-bit integer and fire immediately. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/**
 * Run a callback at an absolute time, however far away. Sleeps in safe steps and checks the clock on
 * every wake, so it never fires early. Cancel with the returned handle, not clearTimeout.
 * @param {() => void} callback
 * @param {number} deadline
 * @returns {{ cancel: () => void }}
 */
export function setDeadlineTimer(callback, deadline) {
  let timer;
  const wait = () => {
    timer = setTimeout(() => { if (Date.now() < deadline) wait(); else callback(); }, Math.min(MAX_TIMEOUT_MS, Math.max(0, deadline - Date.now())));
  };
  if (Number.isFinite(deadline)) wait();
  return { cancel: () => clearTimeout(timer) };
}
