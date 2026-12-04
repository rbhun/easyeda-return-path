// The DC return score: ground offsets between parts that exchange a signal, the supply route's
// loop (solved as a signal's return is), HF returns running through the rail's ground current,
// and copper too narrow for its current as structured results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDcSetup, dcReturnScore, difference, rect, signalPairs, solveDc, type Board, type Component, type Pad, type Paths } from '../src/index.js';

const W = 40;
const H = 20;
const solid: Paths = [rect(W / 2, H / 2, W, H)];
/** A slot in the ground across the middle of the 3V3 trace, from the bottom edge to 4 mm past it. */
const slot: Paths = difference(solid, [rect(20, 7, 1, 14)]);
/** Ground only along the top edge, with a tab down to each part. */
const strip: Paths = [rect(W / 2, 18, W, 3), rect(3, 12.75, 3, 7.5), rect(37, 12.75, 3, 7.5)];

const pad = (id: string, net: string, layer: number, x: number, y: number, comp: string): Pad => ({ id, net, layer, number: id, at: { x, y }, shape: [rect(x, y, 1, 1)], holeDiameter: 0, componentId: comp });

/** U1 (source) feeds U2 over a 3V3 trace on L1; GND is a pour on L2. U1 and U2 share SIG and X. */
function twoLayer(ground: Paths, o: { trackWidth?: number; pours3v3?: boolean; extraPads?: Pad[]; extraComps?: Component[] } = {}): Board {
  const copper = [1, 2].map((id, i) => ({ id, name: `L${id}`, index: i, z: i * 0.2, thicknessMm: 0.035 }));
  const pads = [
    pad('u1v', '3V3', 1, 3, 10, 'u1'), pad('u1g', 'GND', 2, 3, 12, 'u1'), pad('u1s', 'SIG', 1, 3, 8, 'u1'), pad('u1x', 'X', 1, 4, 8, 'u1'),
    pad('u2v', '3V3', 1, 37, 10, 'u2'), pad('u2g', 'GND', 2, 37, 12, 'u2'), pad('u2s', 'SIG', 1, 37, 8, 'u2'), pad('u2x', 'X', 1, 36, 8, 'u2'),
    ...(o.extraPads ?? []),
  ];
  const components: Component[] = [
    { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['u1v', 'u1g', 'u1s', 'u1x'] },
    { id: 'u2', designator: 'U2', at: { x: 37, y: 10 }, rotation: 0, layer: 1, padIds: ['u2v', 'u2g', 'u2s', 'u2x'] },
    ...(o.extraComps ?? []),
  ];
  const rail: Paths = [rect(20, 10, 36, 1)];
  return {
    outline: solid,
    stackup: { copper, dielectrics: [{ name: 'd', thicknessMm: 0.2 }] },
    nets: ['3V3', 'GND', 'SIG', 'X'],
    tracks: o.pours3v3 ? [] : [{ id: 't', net: '3V3', layer: 1, a: { x: 3, y: 10 }, b: { x: 37, y: 10 }, width: o.trackWidth ?? 0.5 }],
    vias: [], pads, components,
    pours: [
      { id: 'g', net: 'GND', layer: 2, name: 'GND', priority: 0, outline: ground, poured: ground },
      ...(o.pours3v3 ? [{ id: 'p', net: '3V3', layer: 1, name: '3V3', priority: 0, outline: rail, poured: rail }] : []),
    ],
    keepouts: [], warnings: [],
  };
}

function solve(b: Board, amps = 0.5) {
  const setup = buildDcSetup(b, { rail: '3V3', ground: 'GND', source: 'U1', loads: ['U2'], currents: { U2: amps } });
  return solveDc(b, setup, { cell: 0.25 });
}

test('signalPairs: parts that share a signal, also through a series part; passives are not parts', () => {
  const r = pad('r1a', 'SIG', 1, 20, 4, 'r1');
  const b = twoLayer(solid, {
    extraPads: [r, pad('r1b', 'SIG_R', 1, 21, 4, 'r1'), pad('u3s', 'SIG_R', 1, 30, 4, 'u3'), pad('u3g', 'GND', 2, 30, 5, 'u3'), pad('u3n', 'NC1', 1, 31, 4, 'u3')],
    extraComps: [
      { id: 'r1', designator: 'R1', at: r.at, rotation: 0, layer: 1, padIds: ['r1a', 'r1b'] },
      { id: 'u3', designator: 'U3', at: { x: 30, y: 4 }, rotation: 0, layer: 1, padIds: ['u3s', 'u3g', 'u3n'] },
    ],
  });
  // U3 reaches U1 and U2 through R1 (SIG → SIG_R); its NC1 pin is on no one else's net. R1 is no part of a pair.
  assert.deepEqual(signalPairs(b), [
    { a: 'U1', b: 'U2', nets: ['SIG', 'SIG_R', 'X'] },
    { a: 'U1', b: 'U3', nets: ['SIG', 'SIG_R'] },
    { a: 'U2', b: 'U3', nets: ['SIG', 'SIG_R'] },
  ]);
});

test('ground offset: a narrow ground between two parts that exchange signals lifts one above the other', () => {
  const good = twoLayer(solid);
  const bad = twoLayer(strip);
  const g = dcReturnScore(good, solve(good));
  const s = dcReturnScore(bad, solve(bad));
  assert.equal(g.offsets.length, 1);
  assert.deepEqual([g.offsets[0].a, g.offsets[0].b, g.offsets[0].nets], ['U1', 'U2', ['SIG', 'X']]);
  // 0.5 A through 35 µm copper: under a millivolt across the solid plane, several through the strip.
  assert.ok(g.offsets[0].offsetV > 0 && g.offsets[0].offsetV < 0.002, `solid ${g.offsets[0].offsetV}`);
  assert.ok(s.offsets[0].offsetV > 3 * g.offsets[0].offsetV, `strip ${s.offsets[0].offsetV} vs solid ${g.offsets[0].offsetV}`);
  // Scales with the current: double it and the offset doubles.
  const twice = dcReturnScore(bad, solve(bad, 1));
  assert.ok(Math.abs(twice.offsets[0].offsetV / s.offsets[0].offsetV - 2) < 0.05);
  // Over half the budget costs points, and the term names both parts.
  const tight = dcReturnScore(bad, solve(bad), { offsetBudgetV: 0.002 });
  const term = tight.terms.find((t) => t.kind === 'offset');
  assert.ok(term && term.points > 0, 'offset term');
  assert.match(term!.text, /U1 and U2 \(SIG, X\) sit [\d.]+ mV apart on GND \(budget 2\.0 mV\)/);
  assert.equal(g.terms.find((t) => t.kind === 'offset'), undefined);
});

test('supply loop: the rail route is solved like a signal; a slot under it costs, an unbroken plane does not', () => {
  const runOf = (ground: Paths) => {
    const b = twoLayer(ground);
    return dcReturnScore(b, solve(b));
  };
  const good = runOf(solid);
  const cut = runOf(slot);
  const far = runOf(strip);
  assert.deepEqual(good.loops.map((l) => [l.net, l.assessed, l.deviations.length]), [['3V3', true, 0]]);
  assert.ok(good.loops[0].r < 0.05 && good.loops[0].lengthMm > 30);
  assert.ok(cut.loops[0].r > 1 && cut.loops[0].extraAreaMm2 > 5, `slot r ${cut.loops[0].r}`);
  assert.ok(far.loops[0].r > cut.loops[0].r, 'a return along the far edge is a bigger loop than one round a slot');
  assert.ok(good.score > cut.score && cut.score > far.score, `scores ${good.score} ${cut.score} ${far.score}`);
  const loop = cut.terms.find((t) => t.kind === 'loop');
  assert.match(loop?.text ?? "", /3V3 \(supply route\): Return leaves the trace/);
  // A rail drawn as a pour is not assessed for this.
  const pourB = twoLayer(solid, { pours3v3: true });
  const pour = dcReturnScore(pourB, solve(pourB));
  assert.deepEqual(pour.loops.map((l) => [l.assessed, l.reason]), [[false, 'no tracks (a pour)']]);
});

test('shared return: the rail ground current\'s drop along an HF return; one across its equipotentials picks up less', () => {
  const b = twoLayer(solid);
  const dc = solve(b, 2);
  // Along y = 12 between the two ground pads (the way U2's ground current runs), and straight across it at x = 20.
  const along = { net: 'CLK', edge: 'fast' as const, traces: [{ layer: 2, pts: [{ x: 8, y: 12 }, { x: 32, y: 12 }] }] };
  const across = { net: 'DATA', edge: 'fast' as const, traces: [{ layer: 2, pts: [{ x: 20, y: 1 }, { x: 20, y: 19 }] }] };
  const s = dcReturnScore(b, dc, { hfReturns: [along, across], offsetBudgetV: 0.0005 });
  const clk = s.shared.find((x) => x.net === 'CLK')!;
  // Straight across, on the symmetry line between the two parts: next to nothing, so not listed.
  const data = s.shared.find((x) => x.net === 'DATA');
  assert.ok(!data || clk.dropV > 4 * data.dropV, `along ${clk.dropV} across ${data?.dropV}`);
  assert.ok(clk.dropV > 1e-4, `along ${clk.dropV}`);
  assert.ok(Math.abs(clk.lengthMm - 24) < 1e-6 && clk.ratio === clk.dropV / 0.0005);
  // The ends of the drop are the ends of the stretch along the current.
  assert.ok(Math.min(clk.at.x, clk.from.x) < 10 && Math.max(clk.at.x, clk.from.x) > 30);
  assert.ok(s.terms.some((t) => t.kind === 'shared' && /^CLK: 3V3's ground current drops [\d.]+ mV along its return \(budget 0\.5 mV\)/.test(t.text)));
  // A rail net itself is not its own shared return; without HF returns there is nothing to share.
  assert.deepEqual(dcReturnScore(b, dc, { hfReturns: [{ ...along, net: '3V3' }] }).shared, []);
  assert.deepEqual(dcReturnScore(b, dc).shared, []);
  // The pair U1–U2 shares SIG and X: graded by ground pins until both have an HF return, then along those.
  const pins = dcReturnScore(b, dc, { offsetBudgetV: 0.0005 });
  assert.ok(pins.terms.some((t) => t.kind === 'offset'));
  const both = dcReturnScore(b, dc, { offsetBudgetV: 0.0005, hfReturns: [{ ...along, net: 'SIG' }, { ...across, net: 'X' }] });
  assert.equal(both.terms.find((t) => t.kind === 'offset'), undefined);
  assert.equal(both.offsets.length, 1, 'still listed');
});

test('a rail with no load current lists no offsets or shared drops', () => {
  const b = twoLayer(solid);
  const setup = buildDcSetup(b, { rail: '3V3', ground: 'GND', source: 'U1', loads: [] });
  const s = dcReturnScore(b, solveDc(b, setup, { cell: 0.25 }), { hfReturns: [{ net: 'CLK', traces: [{ layer: 2, pts: [{ x: 8, y: 12 }, { x: 32, y: 12 }] }] }] });
  assert.deepEqual([s.offsets, s.shared], [[], []]);
});

test('the score is 100 / (1 + P) and the term points add up to what it lost', () => {
  const b = twoLayer(strip);
  const s = dcReturnScore(b, solve(b), { offsetBudgetV: 0.002 });
  assert.ok(s.score < 100 && s.terms.length >= 2);
  assert.ok(Math.abs(s.terms.reduce((sum, t) => sum + t.points, 0) - (100 - s.score)) < 0.2);
  assert.equal(s.status, s.score >= 90 ? 'Good' : s.score >= 70 ? 'Fair' : 'Needs work');
  assert.deepEqual(s.budgets, { offsetBudgetV: 0.002 });
});

test('copper too narrow for its current comes as structured results as well as text', () => {
  const b = twoLayer(solid, { trackWidth: 0.2 });
  const dc = solve(b, 3);
  const track = dc.narrow.find((n) => n.kind === 'track');
  assert.ok(track, 'a 0.2 mm track carrying 3 A is too narrow');
  assert.equal(track!.net, '3V3');
  assert.equal(track!.role, 'supply');
  assert.equal(track!.layer, 1);
  assert.equal(track!.widthMm, 0.2);
  assert.ok(track!.currentA > 2.5 && track!.needMm! > 1 && track!.ratio > 5);
  assert.ok(dc.warnings.includes(track!.text), 'the same finding is still in the warnings');
  // Worst first.
  for (let i = 1; i < dc.narrow.length; i++) assert.ok(dc.narrow[i - 1].ratio >= dc.narrow[i].ratio);
  assert.deepEqual(solve(twoLayer(solid, { trackWidth: 3 }), 0.5).narrow, []);
});
