/**
 * Makes the site's icons: one of the site's own bird drawings, close up, on a neutral background.
 *   node tools/icons/build.js                                redo them all
 *   node tools/icons/build.js "#7a4fb5" path/to/bird.webp    make one for another house colour
 * Writes site/icon-<name>-<size>.png. The site picks the one named after a house's colour,
 * so add a new colour to ICON_COLOURS in site/flock.js too.
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(HERE, '..', '..', 'site');
/** Birds whose colours go with the house's. 'flock' is the shared front page. */
const BIRDS = {
  flock: 'western-tanager',
  b8336a: 'anna-s-hummingbird',
  '2e7d4f': 'chestnut-backed-chickadee',
  '1f6fb2': 'steller-s-jay',
  c2571a: 'varied-thrush',
  b5541a: 'spotted-towhee',
  '6b4fa0': 'red-breasted-nuthatch',
};
const S = 512;
const BACKGROUND = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs><radialGradient id="g" cx=".5" cy=".4" r=".8"><stop offset="0" stop-color="#faf8f3"/><stop offset="1" stop-color="#e6e0d4"/></radialGradient></defs><rect width="${S}" height="${S}" fill="url(#g)"/></svg>`);

/** @param {string} name @param {string} file a bird on a see-through background, facing right */
async function write(name, file) {
  const {data, info} = await sharp(file).trim().resize(500, 436, {fit: 'inside', kernel: 'lanczos3'}).png().toBuffer({resolveWithObject: true});
  // Beak a little in from the right edge, head near the top; a long tail may run off the corner.
  const left = S - 36 - info.width;
  const top = Math.max(44, Math.round((S - info.height) / 2));
  const x = Math.max(0, -left);
  const bird = await sharp(data).extract({left: x, top: 0, width: info.width - x, height: Math.min(info.height, S - top)}).toBuffer();
  const icon = await sharp(BACKGROUND).composite([{input: bird, left: Math.max(0, left), top}]).flatten().png().toBuffer();
  for (const size of [180, 512]) await sharp(icon).resize(size, size).png({compressionLevel: 9}).toFile(path.join(SITE, `icon-${name}-${size}.png`));
}

const [colour, file] = process.argv.slice(2);
if (colour) {
  if (!/^#[0-9a-f]{6}$/i.test(colour) || !file) throw new Error('give a colour like "#7a4fb5" and a bird picture');
  await write(colour.slice(1).toLowerCase(), file);
} else for (const [name, bird] of Object.entries(BIRDS)) await write(name, path.join(HERE, `${bird}.webp`));
