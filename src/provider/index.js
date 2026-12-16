/**
 * Provider factory + a retry wrapper. Selecting and constructing providers lives
 * here so route/CLI code never touches provider internals (spec code-quality rule).
 * @module provider
 */

import {createMockProvider} from './mock.js';
import {createOpenAIProvider} from './openai.js';

/** @typedef {import('../types.js').BirdImageProvider} BirdImageProvider */
/** @typedef {import('../config.js').BirdConfig} BirdConfig */
/** @typedef {import('../logger.js').Logger} Logger */

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Wrap a provider with exponential-backoff retry. Respects an `err.retryable`
 * hint when present; otherwise retries transient-looking failures.
 * @param {BirdImageProvider} provider
 * @param {{maxRetries: number, logger?: Logger, baseDelayMs?: number}} opts
 * @returns {BirdImageProvider}
 */
export function withRetry(provider, opts) {
  const base = opts.baseDelayMs ?? 1000;
  return {
    name: provider.name,
    async generateBirdImage(request) {
      let lastErr;
      for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
        try {
          return await provider.generateBirdImage(request);
        } catch (err) {
          lastErr = err;
          const retryable = /** @type {any} */ (err)?.retryable !== false;
          if (!retryable || attempt === opts.maxRetries) break;
          const delay = base * 2 ** attempt + Math.floor(Math.random() * 250);
          opts.logger?.warn('provider call failed, retrying', {
            requestId: request.requestId,
            attempt: attempt + 1,
            maxRetries: opts.maxRetries,
            delayMs: delay,
            error: /** @type {any} */ (err)?.message,
          });
          await sleep(delay);
        }
      }
      throw lastErr;
    },
  };
}

/**
 * A provider that never generates — used for dry-run planning.
 * @returns {BirdImageProvider}
 */
export function createDryRunProvider() {
  return {
    name: 'dry-run',
    async generateBirdImage() {
      throw Object.assign(new Error('dry-run: image generation skipped'), {
        retryable: false,
        dryRun: true,
      });
    },
  };
}

/**
 * Build the configured provider (with retry). Falls back to mock when no real
 * provider/key is available.
 * @param {BirdConfig} config
 * @param {Logger} [logger]
 * @returns {BirdImageProvider}
 */
export function createProvider(config, logger) {
  if (config.dryRun) return createDryRunProvider();

  /** @type {BirdImageProvider} */
  let provider;
  if (config.provider === 'openai' && config.apiKey) {
    provider = createOpenAIProvider({
      apiKey: config.apiKey,
      model: config.model,
      quality: config.imageQuality,
      timeoutMs: config.timeoutMs,
      logger,
    });
  } else {
    provider = createMockProvider({logger});
  }
  return withRetry(provider, {maxRetries: config.maxRetries, logger});
}
