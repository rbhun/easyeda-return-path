// Each search step is costed by the area rate times hypot(along, ½ × across): its part along the
// trace and, at half weight, its change of distance from it. Costed by its whole length, a short spur
// out to a ground via and back was charged about twice its real area (d²/2 going out and again coming
// back, on top of the via's area between the planes), so the return rode the wrong plane for
// millimetres rather than take a ground via a millimetre or two off the trace.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sweptShare } from '../src/returncost.js';
import { BOT, fourLayer, gndVia, IN1, IN2, SHEET, smd, solve, TOP, track } from './four-layer.js';

const sg = { sa: { x: 0, y: 0 }, sb: { x: 10, y: 0 } };

test('sweptShare: a step along the trace counts whole, a step straight away from it not at all', () => {
  assert.equal(sweptShare(sg, { x: 2, y: 1 }, { x: 3, y: 1 }), 1);
  assert.equal(sweptShare(sg, { x: 2, y: 1 }, { x: 2, y: 2 }), 0);
  assert.ok(Math.abs(sweptShare(sg, { x: 2, y: 1 }, { x: 3, y: 2 }) - Math.SQRT1_2) < 1e-9, 'a diagonal step counts its part along the trace');
  // Past the end, round it: a sector, half of d per millimetre moved round the end.
  assert.ok(Math.abs(sweptShare(sg, { x: 12, y: -0.01 }, { x: 12, y: 0.01 }) - 0.5) < 1e-6);
  assert.ok(sweptShare(sg, { x: 11, y: 0 }, { x: 12, y: 0 }) < 1e-9, 'straight on past the end');
});

const smdBot = (id: string, net: string, at: { x: number; y: number }, comp: string, pin: string) => ({ ...smd(id, net, at, comp, pin), layer: BOT });

// A Top trace drops through a signal via at x = 24 to a Bottom trace. Inner1 is the plane under the
// Top stretch and Inner2 the one over the Bottom stretch, so the return changes plane near the via.
// Ground via P sits 2 mm beside the signal via; ground via Q 0.6 mm off the trace, 4 mm on along the
// Bottom stretch. Through P the loop is the 2 mm spur between the planes, 2 x 1.065 = 2.1 mm². Through
// Q the return rides Inner1 under about 3.5 mm of the Bottom trace, 1.065 mm farther than Inner2:
// about 4.3 mm², plus 0.6 x 1.065 at Q. The old cost added about 2² = 4 mm² for the walk to P and
// back and took Q.
test('a short spur to a ground via beside the signal via beats riding the far plane to a via further on', () => {
  const board = fourLayer({
    nets: ['SIG'],
    tracks: [track('t', 'SIG', TOP, { x: 6, y: 20 }, { x: 24, y: 20 }), track('u', 'SIG', BOT, { x: 24, y: 20 }, { x: 34, y: 20 })],
    pads: [smd('a', 'SIG', { x: 6, y: 20 }, 'u1', 'TX'), smd('ag', 'GND', { x: 6, y: 22 }, 'u1', 'GND'), smdBot('b', 'SIG', { x: 34, y: 20 }, 'u2', 'RX'), smdBot('bg', 'GND', { x: 34, y: 22 }, 'u2', 'GND')],
    vias: [
      { id: 'sv', net: 'SIG', at: { x: 24, y: 20 }, drill: 0.3, diameter: 0.6, stitching: false },
      gndVia('g0', { x: 6, y: 23 }),
      gndVia('g3', { x: 34, y: 23 }),
      gndVia('p', { x: 24, y: 22 }),
      gndVia('q', { x: 28, y: 20.6 }),
    ],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 6, y: 21 }, rotation: 0, layer: TOP, padIds: ['a', 'ag'] },
      { id: 'u2', designator: 'U2', at: { x: 34, y: 21 }, rotation: 0, layer: BOT, padIds: ['b', 'bg'] },
    ],
    pours: [
      { layer: IN1, poured: SHEET },
      { layer: IN2, poured: SHEET },
    ],
  });
  const { an } = solve(board, 'SIG', 'U1');
  const changes = an.returnPath.transitions.filter((t) => t.at.x > 20 && t.at.x < 32);
  assert.ok(changes.length > 0, 'the return changes plane near the signal via');
  for (const c of changes) assert.ok(Math.hypot(c.at.x - 24, c.at.y - 22) < 0.6, `layer change at (${c.at.x.toFixed(2)}, ${c.at.y.toFixed(2)}), not through P at (24, 22)`);
  // Under the Bottom stretch the return is on Inner2: every piece of it that runs there.
  const under = an.returnPath.traces.filter((t) => t.pts.some((q, k) => k > 0 && Math.min(q.x, t.pts[k - 1].x) < 32 && Math.max(q.x, t.pts[k - 1].x) > 25));
  assert.ok(under.length > 0, 'the return runs under the Bottom stretch');
  assert.deepEqual([...new Set(under.map((t) => t.layer))], [IN2]);
});
