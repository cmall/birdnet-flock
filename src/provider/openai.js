/**
 * OpenAI image provider (GPT Image models; default gpt-image-2.5-flare). Requests an opaque image painted on a flat
 * magenta key (see prompt.js) which background-removal.js keys out. We used to
 * ask for background:"transparent", but the model's own cut-out erases pale
 * plumage — white gull heads and bellies came back see-through.
 *
 * The API key is read from config and never logged. We consume the returned
 * base64 image directly (no fetching of arbitrary provider URLs → no SSRF).
 * @module provider/openai
 */

/** @typedef {import('../types.js').BirdImageProvider} BirdImageProvider */
/** @typedef {import('../types.js').BirdImageGenerationRequest} BirdImageGenerationRequest */

/**
 * The `openai` SDK is imported lazily so the rest of the worker (and the CLI's
 * mock/dry-run paths) work even when the SDK isn't installed.
 * @param {{apiKey: string, model?: string, quality?: string, timeoutMs?: number, logger?: import('../logger.js').Logger}} deps
 * @returns {BirdImageProvider}
 */
export function createOpenAIProvider(deps) {
  if (!deps.apiKey) throw new Error('OpenAI provider requires an API key');
  const model = deps.model ?? 'gpt-image-2.5-flare';
  const quality = deps.quality ?? 'medium';
  const timeoutMs = deps.timeoutMs ?? 120000;
  const log = deps.logger;
  /** @type {Promise<any> | null} */
  let clientPromise = null;
  const getClient = async () => {
    if (!clientPromise) {
      clientPromise = import('openai').then(
        ({default: OpenAI}) => new OpenAI({apiKey: deps.apiKey, timeout: timeoutMs, maxRetries: 0})
      );
    }
    return clientPromise;
  };

  return {
    name: 'openai',
    async generateBirdImage(request) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const client = await getClient();
        const res = await client.images.generate(
          {
            model,
            prompt: request.prompt,
            size: '1024x1024',
            background: 'opaque',
            quality,
            n: 1,
          },
          {signal: controller.signal}
        );

        const first = res.data?.[0];
        if (!first) throw new Error('OpenAI returned no image data');

        let imageBuffer;
        if (first.b64_json) {
          imageBuffer = Buffer.from(first.b64_json, 'base64');
        } else {
          // GPT Image models return b64 by default; guard the URL path defensively.
          throw new Error('OpenAI response contained no base64 image');
        }

        log?.info('openai provider generated image', {
          requestId: request.requestId,
          model,
          bytes: imageBuffer.length,
        });
        return {
          provider: 'openai',
          model,
          imageBuffer,
          revisedPrompt: first.revised_prompt,
        };
      } catch (err) {
        // Normalize provider-specific errors into a clear, retryable-or-not signal.
        const status = /** @type {any} */ (err)?.status;
        const message = /** @type {any} */ (err)?.message ?? String(err);
        const e = new Error(`OpenAI image generation failed (status=${status ?? 'n/a'}): ${message}`);
        // 4xx (except 429) are not worth retrying; mark it.
        /** @type {any} */ (e).retryable = status === 429 || status === undefined || status >= 500;
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * The image-generation models this API key can use, newest first — so the
 * admin site can offer models released after this code was written.
 * @param {{apiKey: string, timeoutMs?: number}} opts
 * @returns {Promise<Array<{id: string, created?: number, ownedBy?: string}>>}
 */
export async function listOpenAIImageModels(opts) {
  if (!opts.apiKey) return [];
  const {default: OpenAI} = await import('openai');
  const client = new OpenAI({apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 15000, maxRetries: 1});
  /** @type {Array<{id: string, created?: number, ownedBy?: string}>} */
  const out = [];
  for await (const m of client.models.list()) {
    // GPT Image models are named gpt-image-*; keep the match loose so a future
    // naming tweak (e.g. "chatgpt-image-…") still shows up. DALL·E is retired.
    if (/image/i.test(m.id) && !/^dall-e/i.test(m.id)) {
      out.push({id: m.id, created: m.created, ownedBy: m.owned_by});
    }
  }
  return out.sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
}
