/** Reads at most `limit` bytes. Returns null, and stops the upload, as soon as the body is larger. */
export async function readLimitedBody(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > limit) { await request.body?.cancel().catch(() => {}); return null; }
  if (!request.body) return "";
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  // Content-Length can be missing or wrong, so count what actually arrives.
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
}
