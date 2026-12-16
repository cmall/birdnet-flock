/**
 * Settings changed from the admin site rather than in .env — currently the
 * image model and quality, so a new OpenAI model can be adopted (or tried)
 * without editing files on the server. Stored in `<dataDir>/settings.json`.
 * Anything not set here falls back to the .env value.
 * @module settings
 */

import path from 'node:path';
import {readJson, writeJson} from './util/json-file.js';

/** Provider model ids: letters, digits, dots, dashes, underscores, colons. */
export const MODEL_PATTERN = /^[a-z0-9][a-z0-9._:-]{1,79}$/i;

/** Quality values the Images API accepts. `xhigh` and `max` are GPT Image 2.5+ only. */
export const IMAGE_QUALITIES = ['low', 'medium', 'high', 'auto', 'xhigh', 'max'];

export class SettingsError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/**
 * @typedef {{imageModel?: string, imageQuality?: string, updatedAt?: string}} RuntimeSettings
 */

/** @param {unknown} model */
export function assertModel(model) {
  if (typeof model !== 'string' || !MODEL_PATTERN.test(model)) {
    throw new SettingsError('That doesn’t look like a model id (e.g. gpt-image-2.5-sunburst).');
  }
  return model;
}

/** @param {unknown} quality */
export function assertQuality(quality) {
  if (typeof quality !== 'string' || !IMAGE_QUALITIES.includes(quality)) {
    throw new SettingsError(`Quality must be one of: ${IMAGE_QUALITIES.join(', ')}.`);
  }
  return quality;
}

/** @param {string} dataDir */
export function createSettings(dataDir) {
  const file = path.join(dataDir, 'settings.json');

  /** @returns {Promise<RuntimeSettings>} */
  const load = () => readJson(file, {});

  return {
    file,
    load,
    /**
     * Update settings. `null` clears a value (back to the .env default).
     * @param {{imageModel?: string | null, imageQuality?: string | null}} patch
     */
    async update(patch) {
      const current = await load();
      const next = {...current};
      if (patch.imageModel !== undefined) {
        if (patch.imageModel === null || patch.imageModel === '') delete next.imageModel;
        else next.imageModel = assertModel(patch.imageModel.trim());
      }
      if (patch.imageQuality !== undefined) {
        if (patch.imageQuality === null || patch.imageQuality === '') delete next.imageQuality;
        else next.imageQuality = assertQuality(patch.imageQuality);
      }
      next.updatedAt = new Date().toISOString();
      await writeJson(file, next);
      return next;
    },
  };
}
