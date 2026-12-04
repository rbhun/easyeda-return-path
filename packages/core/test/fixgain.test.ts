// Fix gains: the fix for a deduction is made on a copy of the board and the net is scored again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, dist, distPointSeg, fixGains, rect, scoreNet, type Board, type Pad, type Paths, type Via } from '../src/index.js';

const pad = (id: string, net: string, layer: number, x: number, y: number, comp: string, pinName?: string): Pad => ({
  id, net, layer, number: id, at: { x, y }, shape: [rect(x, y, 1, 1)], holeDiameter: 0, componentId: comp, ...(pinName ? { pinName } : {}),
});
const props = { drivers: ['U1'], edge: 'normal' as const, drive: 'open-drain' as const };

/** SIG on L1 from U1 (3,10) to U2 (37,10), GND poured on L2 as given. */
function twoLayer(ground: Paths | Paths[]): Board {
  const copper = [1, 2].map((id, i) => ({ id, name: `L${id}`, index: i, z: i * 0.2, thicknessMm: 0.035 }));
  const pours = (Array.isArray(ground[0]?.[0]) ? (ground as Paths[]) : [ground as Paths]).map((g, i) => ({ id: `g${i}`, net: 'GND', layer: 2, name: 'GND', priority: i, outline: g, poured: g }));
  return {
    outline: [rect(20, 10, 40, 20)],
    stackup: { copper, dielectrics: [{ name: 'd', thicknessMm: 0.2 }] },
    nets: ['SIG', 'GND'],
    tracks: [{ id: 't', net: 'SIG', layer: 1, a: { x: 3, y: 10 }, b: { x: 37, y: 10 }, width: 0.25 }],
    vias: [],
    pads: [pad('a', 'SIG', 1, 3, 10, 'u1', 'TX'), pad('ag', 'GND', 2, 3, 12, 'u1', 'GND'), pad('b', 'SIG', 1, 37, 10, 'u2', 'RX'), pad('bg', 'GND', 2, 37, 12, 'u2', 'GND'), pad('bx', 'NC', 1, 37, 8, 'u2')],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['a', 'ag'] },
      { id: 'u2', designator: 'U2', at: { x: 37, y: 10 }, rotation: 0, layer: 1, padIds: ['b', 'bg', 'bx'] },
    ],
    pours,
    keepouts: [],
    warnings: [],
  };
}

test('two ground pours of one net that overlap are one sheet, not a hole where they overlap', () => {
  // Before 0.1.127 the solver filled the stored fills of all pours together even-odd, so the
  // overlap of a second GND pour over the main one was a hole the return could not cross.
  const one = twoLayer([rect(20, 10, 40, 20)]);
  const two = twoLayer([[rect(12, 10, 24, 20)], [rect(28, 10, 24, 20)]]);
  const a = scoreNet(one, 'SIG', props).check;
  const b = scoreNet(two, 'SIG', props).check;
  assert.equal(b.unreached, undefined);
  assert.equal(b.score, a.score);
});

test('islands that do not join: closing the ground under the trace is offered, with the score it gets', () => {
  const b = twoLayer([rect(8, 10, 16, 20), rect(32, 10, 16, 20)]);
  const base = scoreNet(b, 'SIG', props);
  assert.ok(base.check.score <= 10);
  const fixes = fixGains(b, 'SIG', props, base);
  assert.equal(fixes.length, 1, JSON.stringify(fixes));
  const [f] = fixes;
  assert.equal(f.kind, 'copper');
  assert.equal(f.from, base.check.score);
  assert.match(f.text, /^fill ground on L2 under the trace near \([\d.]+, [\d.]+\), joined to the driver's ground$/);
  assert.match(f.for, /No ground path under/);
  assert.ok(f.score >= 60, `fixed ${f.score}`);
});

test('a net at or above the threshold (Good by default) gets no fixes tried', () => {
  const b = twoLayer([rect(20, 10, 40, 20)]);
  const base = scoreNet(b, 'SIG', props);
  assert.deepEqual(fixGains(b, 'SIG', props, base, {}, { below: base.check.score }), []);
  assert.deepEqual(fixGains(b, 'SIG', props, { ...base, check: { ...base.check, score: 90 } }), []);
});

/**
 * 4 layers: SIG on L1 over the GND plane on L2, then through a via at x=20 to L4 over the GND plane
 * on L3. The return changes planes through a GND via; the only one is `gndAt`.
 */
function fourLayer(gndAt: { x: number; y: number }): Board {
  const copper = [1, 2, 3, 4].map((id, i) => ({ id, name: `L${id}`, index: i, z: [0, 0.2, 1.2, 1.4][i], thicknessMm: 0.035 }));
  const plane = [rect(20, 10, 40, 20)];
  const via = (id: string, net: string, at: { x: number; y: number }): Via => ({ id, net, at, drill: 0.3, diameter: 0.6, stitching: false });
  return {
    outline: plane,
    stackup: { copper, dielectrics: [{ name: 'a', thicknessMm: 0.2 }, { name: 'b', thicknessMm: 1 }, { name: 'c', thicknessMm: 0.2 }] },
    nets: ['SIG', 'GND'],
    tracks: [
      { id: 't1', net: 'SIG', layer: 1, a: { x: 3, y: 10 }, b: { x: 20, y: 10 }, width: 0.25 },
      { id: 't4', net: 'SIG', layer: 4, a: { x: 20, y: 10 }, b: { x: 37, y: 10 }, width: 0.25 },
    ],
    vias: [via('sv', 'SIG', { x: 20, y: 10 }), via('gv', 'GND', gndAt), via('ga', 'GND', { x: 3, y: 12 }), via('gb', 'GND', { x: 37, y: 12 })],
    pads: [pad('a', 'SIG', 1, 3, 10, 'u1', 'TX'), pad('ag', 'GND', 1, 3, 12, 'u1', 'GND'), pad('b', 'SIG', 4, 37, 10, 'u2', 'RX'), pad('bg', 'GND', 4, 37, 12, 'u2', 'GND'), pad('bx', 'NC', 4, 37, 8, 'u2')],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['a', 'ag'] },
      { id: 'u2', designator: 'U2', at: { x: 37, y: 10 }, rotation: 0, layer: 4, padIds: ['b', 'bg', 'bx'] },
    ],
    pours: [2, 3].map((layer) => ({ id: `p${layer}`, net: 'GND', layer, name: 'GND', priority: 0, outline: plane, poured: plane })),
    keepouts: [],
    warnings: [],
  };
}

test('a return that walks to a far GND via: a GND via beside the signal via is offered, placed clear of other copper', () => {
  const far = fourLayer({ x: 20, y: 17 });
  const near = fourLayer({ x: 20, y: 10.9 });
  const base = scoreNet(far, 'SIG', props);
  const ideal = scoreNet(near, 'SIG', props).check.score;
  assert.ok(base.check.score < ideal, `far ${base.check.score} near ${ideal}`);
  const fixes = fixGains(far, 'SIG', props, base, {}, { minPoints: 1 });
  const v = fixes.find((f) => f.kind === 'via');
  assert.ok(v, JSON.stringify(fixes));
  assert.match(v.text, /^add a GND via at \([\d.-]+, [\d.-]+\), [\d.]+ mm from the signal via at \(20\.0, 10\.0\)$/);
  // Clear of the signal via and its tracks.
  assert.ok(dist(v.at, { x: 20, y: 10 }) >= 0.6 + 0.15 - 1e-9 && dist(v.at, { x: 20, y: 10 }) <= 2.5);
  for (const t of far.tracks) assert.ok(distPointSeg(v.at, t.a, t.b) >= t.width / 2 + 0.3 + 0.15 - 1e-9, `via ${JSON.stringify(v.at)} on ${t.id}`);
  assert.ok(v.score > base.check.score && v.score >= ideal - 5, `fixed ${v.score}, ideal ${ideal}`);
  // The fix itself is only proposed: the board is unchanged.
  assert.equal(far.vias.length, 4);
  assert.equal(analyzeNet(far, 'SIG', { drivers: ['U1'] }).returnPath.transitions.length > 0, true);
});
