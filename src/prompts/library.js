/**
 * The prompt library: every illustration style the worker can generate, each
 * with a versioned prompt template, plus per-species notes and the choice of
 * which style the websites show.
 *
 * Lives in `<dataDir>/prompts.json` (worker-private, not web-served). On first
 * use it is seeded from the built-in templates in provider/prompt.js, so an
 * existing install keeps generating exactly what it did before.
 *
 *   {
 *     activeStyle: "flat-geometric",
 *     styles: {
 *       "flat-geometric": {
 *         key, name, description, activeVersion: 3,
 *         versions: [{version, body, note, createdAt}]   // newest last
 *       }
 *     },
 *     speciesNotes: {"herring-gull": {notes, updatedAt}}
 *   }
 *
 * Saving a template never edits a version in place: it appends a new version
 * and makes it active, so every asset's recorded promptVersion stays
 * traceable and any earlier version can be reactivated.
 * @module prompts/library
 */

import path from 'node:path';

import {STYLE_KEY_PATTERN} from '../config.js';
import {
  BUILT_IN_STYLES,
  PROMPT_VERSION,
  defaultTemplate,
  renderPrompt,
} from '../provider/prompt.js';
import {readJson, writeJson} from '../util/json-file.js';

const MAX_TEMPLATE_LENGTH = 12000;
const MAX_NOTE_LENGTH = 300;
const MAX_NOTES_LENGTH = 1000;

/** Human names for the built-in styles. */
const BUILT_IN_NAMES = /** @type {Record<string, {name: string, description: string}>} */ ({
  'flat-geometric': {name: 'Flat geometric', description: 'Cute flat-vector cartoon birds (the original look).'},
  'paper-cut': {name: 'Paper cut', description: 'Layered cut-paper wildlife illustration.'},
});

/**
 * @typedef {{version: number, body: string, note?: string, createdAt: string}} StyleVersion
 * @typedef {{key: string, name: string, description?: string, activeVersion: number, versions: StyleVersion[], createdAt: string, updatedAt: string}} Style
 * @typedef {{activeStyle: string, styles: Record<string, Style>, speciesNotes: Record<string, {notes: string, updatedAt: string}>}} LibraryData
 */

export class LibraryError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** @param {string} key */
function assertStyleKey(key) {
  if (typeof key !== 'string' || !STYLE_KEY_PATTERN.test(key)) {
    throw new LibraryError('Style key must be a lowercase slug: a–z, 0–9 and dashes, up to 40 characters.');
  }
}

/** @param {string} body */
function cleanTemplate(body) {
  const text = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new LibraryError('The prompt template is empty.');
  if (text.length > MAX_TEMPLATE_LENGTH) {
    throw new LibraryError(`The prompt template is too long (max ${MAX_TEMPLATE_LENGTH} characters).`);
  }
  if (!/\{\{\s*(species|commonName)\s*\}\}/.test(text)) {
    throw new LibraryError('The template must mention the bird with {{species}} or {{commonName}}.');
  }
  return text;
}

/**
 * @param {{dataDir: string, defaultStyle?: string, logger?: import('../logger.js').Logger}} opts
 */
export function createPromptLibrary(opts) {
  const file = path.join(opts.dataDir, 'prompts.json');
  const log = opts.logger;

  /** @returns {LibraryData} */
  function seed() {
    const now = new Date().toISOString();
    /** @type {Record<string, Style>} */
    const styles = {};
    for (const key of BUILT_IN_STYLES) {
      styles[key] = {
        key,
        name: BUILT_IN_NAMES[key]?.name ?? key,
        description: BUILT_IN_NAMES[key]?.description ?? '',
        activeVersion: PROMPT_VERSION,
        // Start at the built-in prompt version so assets made before the
        // library existed keep pointing at a matching version number.
        versions: [{version: PROMPT_VERSION, body: defaultTemplate(key), note: 'Built-in template', createdAt: now}],
        createdAt: now,
        updatedAt: now,
      };
    }
    const wanted = opts.defaultStyle && styles[opts.defaultStyle] ? opts.defaultStyle : 'flat-geometric';
    return {activeStyle: wanted, styles, speciesNotes: {}};
  }

  /** @returns {Promise<LibraryData>} */
  async function load() {
    const data = await readJson(file, /** @type {LibraryData | null} */ (null));
    if (data && data.styles && Object.keys(data.styles).length) {
      data.speciesNotes ??= {};
      if (!data.styles[data.activeStyle]) data.activeStyle = Object.keys(data.styles)[0] ?? 'flat-geometric';
      return data;
    }
    const fresh = seed();
    try {
      await writeJson(file, fresh);
      log?.info('prompt library seeded', {file, styles: Object.keys(fresh.styles)});
    } catch (err) {
      // Read-only deployments still work — they just can't be edited.
      log?.warn('prompt library could not be written; using built-in templates', {error: /** @type {any} */ (err)?.message});
    }
    return fresh;
  }

  /** @param {LibraryData} data */
  const save = (data) => writeJson(file, data);

  /** @param {LibraryData} data @param {string} key */
  function requireStyle(data, key) {
    const style = data.styles[key];
    if (!style) throw new LibraryError(`No style called "${key}".`, 404);
    return style;
  }

  /** @param {Style} style */
  const activeTemplate = (style) =>
    style.versions.find((v) => v.version === style.activeVersion) ?? style.versions[style.versions.length - 1];

  return {
    file,
    load,

    /** Summaries of every style (no template bodies). */
    async listStyles() {
      const data = await load();
      return Object.values(data.styles).map((s) => ({
        key: s.key,
        name: s.name,
        description: s.description ?? '',
        activeVersion: s.activeVersion,
        versionCount: s.versions.length,
        updatedAt: s.updatedAt,
        isSiteStyle: s.key === data.activeStyle,
      }));
    },

    /** @param {string} key */
    async getStyle(key) {
      const data = await load();
      const style = requireStyle(data, key);
      return {...style, isSiteStyle: key === data.activeStyle, template: activeTemplate(style)?.body ?? ''};
    },

    /**
     * New style, starting from a copy of another style's active template (or
     * the built-in flat-geometric one).
     * @param {{key: string, name?: string, description?: string, copyFrom?: string, body?: string}} input
     */
    async createStyle(input) {
      assertStyleKey(input.key);
      const data = await load();
      if (data.styles[input.key]) throw new LibraryError(`A style called "${input.key}" already exists.`, 409);
      let body = input.body;
      if (!body) {
        const from = input.copyFrom ? requireStyle(data, input.copyFrom) : data.styles['flat-geometric'];
        body = from ? activeTemplate(from)?.body : defaultTemplate('flat-geometric');
      }
      const now = new Date().toISOString();
      data.styles[input.key] = {
        key: input.key,
        name: String(input.name || input.key).slice(0, 80),
        description: String(input.description ?? '').slice(0, 300),
        activeVersion: 1,
        versions: [{
          version: 1,
          body: cleanTemplate(body ?? ''),
          note: input.copyFrom ? `Copied from ${input.copyFrom}` : 'Created',
          createdAt: now,
        }],
        createdAt: now,
        updatedAt: now,
      };
      await save(data);
      return data.styles[input.key];
    },

    /**
     * Save an edited template as a new version and make it active.
     * @param {string} key
     * @param {{body?: string, note?: string, name?: string, description?: string}} input
     */
    async updateStyle(key, input) {
      const data = await load();
      const style = requireStyle(data, key);
      const now = new Date().toISOString();
      if (input.name !== undefined) style.name = String(input.name).slice(0, 80) || style.name;
      if (input.description !== undefined) style.description = String(input.description).slice(0, 300);
      if (input.body !== undefined) {
        const body = cleanTemplate(input.body);
        const current = activeTemplate(style);
        if (!current || current.body !== body) {
          const version = Math.max(0, ...style.versions.map((v) => v.version)) + 1;
          style.versions.push({version, body, note: String(input.note ?? '').slice(0, MAX_NOTE_LENGTH), createdAt: now});
          style.activeVersion = version;
        }
      }
      style.updatedAt = now;
      await save(data);
      return style;
    },

    /** Roll a style back (or forward) to an existing version. @param {string} key @param {number} version */
    async activateVersion(key, version) {
      const data = await load();
      const style = requireStyle(data, key);
      if (!style.versions.some((v) => v.version === version)) {
        throw new LibraryError(`Style "${key}" has no version ${version}.`, 404);
      }
      style.activeVersion = version;
      style.updatedAt = new Date().toISOString();
      await save(data);
      return style;
    },

    /** Choose the style the websites show. @param {string} key */
    async setSiteStyle(key) {
      const data = await load();
      requireStyle(data, key);
      data.activeStyle = key;
      await save(data);
      return key;
    },

    /** Delete a style that isn't the site style. Its generated images are kept on disk. @param {string} key */
    async deleteStyle(key) {
      const data = await load();
      requireStyle(data, key);
      if (data.activeStyle === key) throw new LibraryError('This is the style the websites use. Choose another site style first.', 409);
      delete data.styles[key];
      await save(data);
    },

    /** @param {string} speciesKey */
    async getNotes(speciesKey) {
      const data = await load();
      return data.speciesNotes[speciesKey]?.notes ?? '';
    },

    /** @param {string} speciesKey @param {string} notes */
    async setNotes(speciesKey, notes) {
      const data = await load();
      const text = String(notes ?? '').replace(/\r\n/g, '\n').trim();
      if (text.length > MAX_NOTES_LENGTH) throw new LibraryError(`Notes are limited to ${MAX_NOTES_LENGTH} characters.`);
      if (text) data.speciesNotes[speciesKey] = {notes: text, updatedAt: new Date().toISOString()};
      else delete data.speciesNotes[speciesKey];
      await save(data);
      return text;
    },

    /**
     * The exact prompt that would be sent for a species in a style.
     * @param {string} styleKey
     * @param {{commonName: string, scientificName?: string, speciesKey: string}} species
     * @param {{body?: string}} [override]  render an unsaved template (live preview)
     * @returns {Promise<{prompt: string, promptVersion: number, styleKey: string}>}
     */
    async render(styleKey, species, override = {}) {
      const data = await load();
      const style = requireStyle(data, styleKey);
      const version = activeTemplate(style);
      const notes = data.speciesNotes[species.speciesKey]?.notes ?? '';
      const body = override.body !== undefined ? override.body : version?.body ?? defaultTemplate(styleKey);
      return {
        prompt: renderPrompt(body, species, notes),
        promptVersion: version?.version ?? PROMPT_VERSION,
        styleKey,
      };
    },
  };
}

/** @typedef {ReturnType<typeof createPromptLibrary>} PromptLibrary */
