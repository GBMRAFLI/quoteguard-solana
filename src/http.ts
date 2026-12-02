export type FetchLike = typeof fetch;

export async function getJson(f: FetchLike, url: string, init: RequestInit = {}, retries = 3): Promise<{ status: number; body: any }> {
  let last: { status: number; body: any } = { status: 0, body: null };
  for (let i = 0; i <= retries; i++) {
    const res = await f(url, { ...init, headers: { accept: "application/json", ...(init.headers ?? {}) } });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = text; }
    last = { status: res.status, body };
    if (res.status !== 429 && res.status < 500) return last;
    await new Promise((r) => setTimeout(r, Number(process.env.QUOTEGUARD_RETRY_BASE_MS ?? 400) * 2 ** i));
  }
  return last;
}
