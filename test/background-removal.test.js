import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {removeBackground} from '../src/assets/background-removal.js';
import {processBirdImage} from '../src/assets/process.js';
import {createMockProvider} from '../src/provider/mock.js';

/**
 * A white gull on a given background: white head and belly (the parts the
 * provider's own cut-out used to erase), a grey wing, and two legs joined by
 * the feet so the gap between them is fully enclosed by the bird.
 */
function gullSvg(bg, extra = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
    <rect width="400" height="400" fill="${bg}"/>
    <ellipse cx="200" cy="200" rx="110" ry="70" fill="#ffffff"/>
    <circle cx="290" cy="130" r="45" fill="#f6f6f6"/>
    <ellipse cx="180" cy="185" rx="80" ry="40" fill="#a9b4bf"/>
    <rect x="165" y="260" width="12" height="60" fill="#e0a030"/>
    <rect x="223" y="260" width="12" height="60" fill="#e0a030"/>
    <rect x="160" y="318" width="80" height="10" fill="#e0a030"/>
    ${extra}
  </svg>`;
}

async function run(svg, opts) {
  const {buffer, strategy} = await removeBackground(await sharp(Buffer.from(svg)).png().toBuffer(), opts);
  const {data, info} = await sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const px = (x, y) => {
    const p = (y * info.width + x) * 4;
    return {r: data[p], g: data[p + 1], b: data[p + 2], a: data[p + 3]};
  };
  return {strategy, px, data, info};
}

test('magenta key: a white gull keeps its white head and belly', async () => {
  const {strategy, px} = await run(gullSvg('#ff00ff'));
  assert.equal(strategy, 'chroma-key');
  assert.equal(px(5, 5).a, 0, 'background cleared');
  assert.deepEqual(px(290, 130), {r: 246, g: 246, b: 246, a: 255}, 'white head is solid');
  assert.equal(px(200, 255).a, 255, 'white belly is solid');
});

test('magenta key: the enclosed gap between the legs is cleared, not filled', async () => {
  const {px} = await run(gullSvg('#ff00ff'));
  assert.equal(px(200, 295).a, 0, 'gap between the legs is transparent');
  assert.equal(px(170, 295).a, 255, 'the legs themselves stay');
  assert.equal(px(200, 322).a, 255, 'the feet stay');
});

test('magenta key: antialiased edges carry no magenta fringe', async () => {
  const {data} = await run(gullSvg('#ff00ff'));
  let fringe = 0;
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p + 3];
    if (a === 0) continue;
    const kn = Math.min(data[p], data[p + 2]) - data[p + 1];
    if (kn > 24) fringe++;
  }
  assert.equal(fringe, 0, `${fringe} visible pixels still lean magenta`);
});

test('magenta key: pink plumage inside the bird is not mistaken for background', async () => {
  // A rosy patch strong enough to score as key-ish, but with no pure-key core.
  const {px} = await run(gullSvg('#ff00ff', '<ellipse cx="230" cy="225" rx="30" ry="18" fill="#e85aa0"/>'));
  assert.equal(px(230, 225).a, 255);
});

test('magenta key: an off-pure key from the model is still detected', async () => {
  const {strategy, px} = await run(gullSvg('#f20cf0'));
  assert.equal(strategy, 'chroma-key');
  assert.equal(px(5, 5).a, 0);
  assert.equal(px(200, 295).a, 0);
});

test('non-key backgrounds still use the border flood fill', async () => {
  const {strategy, px} = await run(gullSvg('#2d6a4f'));
  assert.equal(strategy, 'flood-fill');
  assert.equal(px(5, 5).a, 0);
  assert.equal(px(290, 130).a, 255);
});

test('mock provider output goes through the chroma key end to end', async () => {
  const provider = createMockProvider();
  const {imageBuffer} = await provider.generateBirdImage({commonName: 'Test Bird', requestId: 't', prompt: ''});
  const out = await processBirdImage(imageBuffer);
  assert.equal(out.backgroundStrategy, 'chroma-key');
});
