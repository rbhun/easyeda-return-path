import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEasyEdaPcb } from '../src/easyeda/parse.js';

const line = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

/** A part with pad 1 at local (50, 20) and pad 2 at local (-50, 20), mil, on `layerId` and turned by `angle`. */
function pads(layerId: number, angle: number): Record<string, [number, number]> {
  const pad = (num: string, centerX: number) =>
    line({ type: 'PAD', id: `p${num}` }, { layerId: 1, num, centerX, centerY: 20, padAngle: 0, hole: null, defaultPad: ['RECT', 30, 20, 0] });
  const pcb = [
    line({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    line({ type: 'COMPONENT', id: 'c1' }, { layerId, positionX: 1000, positionY: -500, angle, attrs: { Footprint: 'fp' } }),
  ].join('\n');
  const board = parseEasyEdaPcb({ pcb, footprints: new Map([['fp', [pad('1', 50), pad('2', -50)].join('\n')]]) });
  assert.ok(board.pads.every((p) => p.layer === layerId));
  return Object.fromEntries(board.pads.map((p) => [p.number, [Math.round(p.at.x / 0.0254) - 1000, Math.round(p.at.y / 0.0254) + 500]]));
}

// Checked on 99 public boards: with this rule every trace ends in a pad of its own net; flipping x instead
// put the pads of a two-pad part on each other's place.
test('a part on the bottom is flipped top to bottom, then turned', () => {
  assert.deepEqual(pads(1, 0), { 1: [50, 20], 2: [-50, 20] });
  assert.deepEqual(pads(2, 0), { 1: [50, -20], 2: [-50, -20] });
  assert.deepEqual(pads(2, 90), { 1: [20, 50], 2: [20, -50] });
});
