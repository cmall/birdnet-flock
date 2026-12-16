/**
 * Minimal structured logger (JSON lines to stderr) with a redaction guard so
 * secrets and binary blobs never reach the logs. No dependency — the site has
 * no logging library and this is enough for a cron worker.
 * @module logger
 */

const LEVELS = /** @type {const} */ ({debug: 10, info: 20, warn: 30, error: 40});

/** Keys whose values must never be logged. */
const REDACT_KEYS = new Set([
  'apiKey',
  'BIRD_IMAGE_API_KEY',
  'authorization',
  'auth',
  'detectorAuthHeader',
  'imageBuffer',
  'password',
  'adminPassword',
  'adminSessionSecret',
  'accessClientSecret',
  'headers',
  'cookie',
  'buffer',
]);

/** @param {unknown} value */
function safeValue(value) {
  if (Buffer.isBuffer(value)) return `<Buffer ${value.length} bytes>`;
  if (value instanceof Error) return {message: value.message, name: value.name};
  return value;
}

/** @param {Record<string, unknown>} fields */
function redact(fields) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = REDACT_KEYS.has(k) ? '[redacted]' : safeValue(v);
  }
  return out;
}

/**
 * @param {{level?: string, base?: Record<string, unknown>}} [opts]
 */
export function createLogger(opts = {}) {
  const threshold = LEVELS[/** @type {keyof typeof LEVELS} */ (opts.level ?? 'info')] ?? 20;
  const base = opts.base ?? {};

  /** @param {keyof typeof LEVELS} level @param {string} msg @param {Record<string, unknown>} [fields] */
  function emit(level, msg, fields = {}) {
    if (LEVELS[level] < threshold) return;
    const line = JSON.stringify({
      t: new Date().toISOString(),
      level,
      msg,
      ...redact({...base, ...fields}),
    });
    process.stderr.write(line + '\n');
  }

  return {
    /** @param {string} m @param {Record<string, unknown>} [f] */
    debug: (m, f) => emit('debug', m, f),
    /** @param {string} m @param {Record<string, unknown>} [f] */
    info: (m, f) => emit('info', m, f),
    /** @param {string} m @param {Record<string, unknown>} [f] */
    warn: (m, f) => emit('warn', m, f),
    /** @param {string} m @param {Record<string, unknown>} [f] */
    error: (m, f) => emit('error', m, f),
    /** Create a child logger with additional bound fields. @param {Record<string, unknown>} extra */
    child: (extra) => createLogger({level: opts.level, base: {...base, ...extra}}),
  };
}

/** @typedef {ReturnType<typeof createLogger>} Logger */
