import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {detectFeetLine, feetBaselineOf} from '../src/assets/feet.js';

/** A right-facing perched bird on a transparent 512 canvas. */
async function bird(extra = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
    <ellipse cx="270" cy="250" rx="120" ry="85" fill="#6b8e23"/>
    <circle cx="360" cy="170" r="55" fill="#6b8e23"/>
    <rect x="250" y="320" width="8" height="70" fill="#222"/>
    <rect x="285" y="320" width="8" height="70" fill="#222"/>
    <rect x="235" y="386" width="36" height="6" fill="#222"/>
    <rect x="272" y="386" width="36" height="6" fill="#222"/>
    ${extra}
  </svg>`;
  const raw = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  return raw;
}
const TOES = 391; // last row of the toe bars

test('feet: a plain bird stands on its toes', async () => {
  const {data, info} = await bird();
  const r = detectFeetLine(data, info.width, info.height);
  assert.ok(Math.abs(r.feetY - TOES) <= 1, `feetY ${r.feetY}`);
});

test('feet: a tail hanging below the toes is ignored', async () => {
  // long tail streaming down-left, 60 px below the feet
  const {data, info} = await bird('<polygon points="170,260 200,280 70,450 55,440" fill="#556b2f"/>');
  const r = detectFeetLine(data, info.width, info.height);
  assert.ok(r.lowestY > TOES + 40, 'the tail really is lowest');
  assert.ok(Math.abs(r.feetY - TOES) <= 1, `feetY ${r.feetY}`);
});

test('feet: a soft painted shadow under the feet is ignored', async () => {
  const {data, info} = await bird('<ellipse cx="270" cy="400" rx="110" ry="12" fill="#000" fill-opacity="0.15"/>');
  const r = detectFeetLine(data, info.width, info.height);
  assert.ok(Math.abs(r.feetY - TOES) <= 1, `feetY ${r.feetY}`);
});

test('feet: a bird with no visible legs sits on its body', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><ellipse cx="256" cy="300" rx="150" ry="90" fill="#8b4513"/></svg>';
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  const b = await feetBaselineOf(buf);
  assert.ok(Math.abs(b - 390 / 512) < 0.006, `baseline ${b}`);
});

test('feet: an empty image has no feet', () => {
  assert.equal(detectFeetLine(new Uint8Array(4 * 16), 4, 4), null);
});
