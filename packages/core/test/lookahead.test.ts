// The one-leg look-ahead (0.1.129) at a signal via where a Bottom stretch turns into a Top one, with
// the only ground vias on either side of it. In 0.1.129 the look-ahead's second leg could end on
// any plane, so the cost of the wrong plane past the next vertex was not in view, and the corner's
// goal did not offer Inner1 at all: the return stayed on the Bottom pour under the Top stretch
// to the far ground via (SWCLK on the real board, 72 -> 56).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { difference, rect } from '../src/index.js';
import { BOT, fourLayer, gndVia, IN1, IN2, SHEET, smd, solve, tht, TOP, track } from './four-layer.js';

const sigVia = { id: 'sv', net: 'SIG', at: { x: 24, y: 20 }, drill: 0.3, diameter: 0.6, stitching: false };

function board() {
  return fourLayer({
    nets: ['SIG'],
    tracks: [
      track('b', 'SIG', BOT, { x: 4, y: 20 }, { x: 24, y: 20 }),
      track('t1', 'SIG', TOP, { x: 24, y: 20 }, { x: 27, y: 20 }),
      track('t2', 'SIG', TOP, { x: 27, y: 20 }, { x: 29, y: 22 }),
      track('t3', 'SIG', TOP, { x: 29, y: 22 }, { x: 34, y: 22 }),
    ],
    pads: [tht('a', 'SIG', { x: 4, y: 20 }, 'u1', 'TX'), tht('ag', 'GND', { x: 4, y: 22 }, 'u1', 'GND'), smd('b', 'SIG', { x: 34, y: 22 }, 'u2', 'RX'), smd('bg', 'GND', { x: 34, y: 24 }, 'u2', 'GND')],
    // One ground via before the signal via (under the Bottom stretch) and one at the far end.
    vias: [sigVia, gndVia('g1', { x: 21.5, y: 21 }), gndVia('g2', { x: 33, y: 23.5 })],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 4, y: 21 }, rotation: 0, layer: TOP, padIds: ['a', 'ag'] },
      { id: 'u2', designator: 'U2', at: { x: 34, y: 23 }, rotation: 0, layer: TOP, padIds: ['b', 'bg'] },
    ],
    // Inner1 and Inner2 solid; the Bottom pour beside the Bottom trace (a coplanar return there).
    pours: [
      { layer: IN1, poured: SHEET },
      { layer: IN2, poured: SHEET },
      { layer: BOT, poured: difference(SHEET, [rect(14.5, 20, 21, 0.8)]) },
    ],
  });
}

test('look-ahead: under a Top stretch past a signal via the return is on Inner1, not the Bottom pour', () => {
  const { an } = solve(board(), 'SIG', 'U1');
  const traces = an.returnPath.traces;
  // Return points beside the Top stretch, between the signal via and the far ground via.
  const underTop = traces.flatMap((t) => t.pts.map((p) => ({ ...p, layer: t.layer }))).filter((p) => p.x > 25 && p.x < 32);
  assert.ok(underTop.length > 0, 'the return runs along the Top stretch');
  const off = underTop.filter((p) => p.layer !== IN1);
  assert.deepEqual([...new Set(off.map((p) => p.layer))], [], `return under the Top stretch on layers other than Inner1 (Top ${TOP}, Inner2 ${IN2}, Bottom ${BOT})`);
});
