// A trace whose nearer ground plane is cut into two islands under it, with ground vias on either side
// of the cut joining both islands to a solid plane on a third layer. The gap check tried only the
// trace's own layer as the way across, found no ground there, and reported "crosses between
// unconnected GND islands; no GND vias nearby join them", an error that cost the net points although
// the return goes down a via, along the solid plane and back up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, rect, type Board, type Pad, type Paths } from '../src/index.js';

const W = 40;
const H = 20;
const solid: Paths = [rect(W / 2, H / 2, W, H)];
const islands: Paths = [rect(8, 10, 16, 20), rect(32, 10, 16, 20)];

const pad = (id: string, net: string, layer: number, x: number, y: number, comp: string): Pad => ({
  id, net, layer, number: id, at: { x, y }, shape: [rect(x, y, 1, 1)], holeDiameter: 0, componentId: comp,
});

/** SIG on L2 from U1 to U2; L3, 0.1 mm below, is GND cut across under the trace; L1, 0.3 mm above, is solid GND or has none. */
function board(top: Paths | null, vias: boolean, ref: Paths = islands): Board {
  const copper = [1, 2, 3].map((id, i) => ({ id, name: `L${id}`, index: i, z: [0, 0.3, 0.4][i], thicknessMm: 0.035 }));
  const pours = [{ id: 'g3', net: 'GND', layer: 3, name: 'GND', priority: 0, outline: ref, poured: ref }];
  if (top) pours.push({ id: 'g1', net: 'GND', layer: 1, name: 'GND', priority: 0, outline: top, poured: top });
  const via = (id: string, x: number) => ({ id, net: 'GND', at: { x, y: 11.5 }, drill: 0.3, diameter: 0.6 });
  return {
    outline: solid,
    stackup: { copper, dielectrics: [{ name: 'd1', thicknessMm: 0.3 }, { name: 'd2', thicknessMm: 0.1 }] },
    nets: ['SIG', 'GND'],
    tracks: [{ id: 't', net: 'SIG', layer: 2, a: { x: 3, y: 10 }, b: { x: 37, y: 10 }, width: 0.25 }],
    vias: vias ? [via('v1', 15), via('v2', 25)] : [],
    pads: [pad('a', 'SIG', 2, 3, 10, 'u1'), pad('b', 'SIG', 2, 37, 10, 'u2')],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['a'] },
      { id: 'u2', designator: 'U2', at: { x: 37, y: 10 }, rotation: 0, layer: 1, padIds: ['b'] },
    ],
    pours,
    keepouts: [],
    warnings: [],
  } as unknown as Board;
}

const gapFindings = (b: Board) => analyzeNet(b, 'SIG', { drivers: ['U1'] }).findings.filter((f) => f.kind === 'isolated-copper' || f.kind === 'slot-crossing');

test('islands joined through ground vias to a plane on another layer are a way across, not isolated copper', () => {
  const found = gapFindings(board(solid, true));
  assert.equal(found.filter((f) => f.kind === 'isolated-copper').length, 0, found.map((f) => f.message).join('\n'));
  const crossing = found.find((f) => f.kind === 'slot-crossing');
  assert.ok(crossing, 'the gap is still reported');
  assert.match(crossing.message, /GND vias at .* and the GND copper on L1/);
});

test('islands with no via, or no ground on another layer, are still isolated', () => {
  for (const [name, b] of [['no vias', board(solid, false)], ['no other ground', board(null, true)]] as const)
    assert.equal(gapFindings(b).filter((f) => f.kind === 'isolated-copper').length, 1, name);
});

// On a real 4-layer board the cut held a 1.5 mm sliver of ground that no via reached: each half of the
// cut was then "between unconnected islands", reported twice, though the return crosses the whole cut.
test('a floating sliver of ground inside a cut is part of one crossing, not two isolated ones', () => {
  const withSliver: Paths = [...islands, rect(20, 10, 1.5, 4)];
  const found = gapFindings(board(solid, true, withSliver));
  assert.equal(found.filter((f) => f.kind === 'isolated-copper').length, 0, found.map((f) => f.message).join('\n'));
  assert.equal(found.filter((f) => f.kind === 'slot-crossing').length, 1, found.map((f) => f.message).join('\n'));
});
