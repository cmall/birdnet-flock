/**
 * Small fetch wrapper for the collector: timeout, size cap, never follows
 * redirects (a Cloudflare Access login redirect must read as a failure, not as
 * a page of HTML).
 * @module collector/http
 */

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{headers?: Record<string, string>, timeoutMs?: number, maxBytes?: number}} [opts]
 * @returns {Promise<{status: number, contentType: string, body: Buffer}>}
 */
export async function fetchBytes(fetchImpl, url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000);
  try {
    const res = await fetchImpl(url, {headers: opts.headers ?? {}, signal: controller.signal, redirect: 'manual'});
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`redirected (${res.status}) — is the station behind Access without a service token?`);
    }
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > (opts.maxBytes ?? 8 * 1024 * 1024)) throw new Error('response too large');
    return {status: res.status, contentType: res.headers.get('content-type') ?? '', body};
  } catch (err) {
    if (/** @type {any} */ (err)?.name === 'AbortError') throw new Error('timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch and parse JSON. `json` is undefined when the body isn't JSON.
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{headers?: Record<string, string>, timeoutMs?: number, maxBytes?: number}} [opts]
 */
export async function fetchJson(fetchImpl, url, opts = {}) {
  const res = await fetchBytes(fetchImpl, url, {...opts, headers: {accept: 'application/json', ...opts.headers}});
  let json;
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    json = undefined;
  }
  return {status: res.status, json};
}
