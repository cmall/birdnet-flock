/**
 * Load the config the worker should actually run with: .env, plus the admin
 * site's choices (site style from the prompt library; image model/quality from
 * settings). Shared by sync, the CLI and the admin server.
 * @module runtime
 */

import {effectiveConfig} from './config.js';
import {createPromptLibrary} from './prompts/library.js';
import {createSettings} from './settings.js';

/**
 * @param {import('./config.js').BirdConfig} raw
 * @param {import('./logger.js').Logger} [logger]
 */
export async function loadRuntime(raw, logger) {
  const prompts = createPromptLibrary({dataDir: raw.dataDir, defaultStyle: raw.styleKey, logger});
  const settings = createSettings(raw.dataDir);
  const config = effectiveConfig(raw, await prompts.load(), await settings.load());
  return {config, prompts, settings};
}
