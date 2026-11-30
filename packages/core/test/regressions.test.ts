// One small synthetic board per bug class found on a real 4-layer board (Inner1 solid GND, the
// other layers poured). Each test fails if its fix is undone, and runs without the real board.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, checkReturn, difference, dist, distPointSeg, MULTI_LAYER, rect, type Board, type Pad, type Paths, type Pt, type Track } from '../src/index.js';
import { dropBounces } from '../src/returncost.js';

// The real board's stackup: h = 0.21 mm from each outer layer to its neighbouring inner layer.
const TOP = 1;
const IN1 = 15;
const IN2 = 16;
const BOT = 2;

const OUTLINE = rect(20, 20, 44, 44);
const SHEET: Paths = [rect(20, 20, 42, 42)];

function fourLayer(parts: { tracks: Track[]; pads: Pad[]; vias: Board['vias']; components: Board['components']; nets: string[]; pours: { layer: number; poured: Paths }[] }): Board {
  return {
    outline: [OUTLINE],
    stackup: {
      copper: [
        { id: TOP, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN1, name: 'Inner1', index: 1, z: 0.21, thicknessMm: 0.017 },
        { id: IN2, name: 'Inner2', index: 2, z: 1.275, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom Layer', index: 3, z: 1.485, thicknessMm: 0.035 },
      ],
      dielectrics: [
        { name: 'pp1', thicknessMm: 0.21 },
        { name: 'core', thicknessMm: 1.065 },
        { name: 'pp2', thicknessMm: 0.21 },
      ],
    },
    nets: [...parts.nets, 'GND'],
    tracks: parts.tracks,
    vias: parts.vias,
    pads: parts.pads,
    components: parts.components,
    // The outline is the poured shape: a cut with nothing on the board to explain it would
    // otherwise be rebuilt away as a stale fill.
    pours: parts.pours.map((p, i) => ({ id: `gnd${i}`, net: 'GND', layer: p.layer, name: 'GND', priority: 1, outline: p.poured, poured: p.poured })),
    keepouts: [],
    warnings: [],
  };
}

const smd = (id: string, net: string, at: Pt, comp: string, pin: string): Pad => ({ id, net, layer: TOP, number: id, at, shape: [rect(at.x, at.y, 0.8, 0.8)], holeDiameter: 0, componentId: comp, pinName: pin });
const tht = (id: string, net: string, at: Pt, comp: string, pin: string): Pad => ({ id, net, layer: MULTI_LAYER, number: id, at, shape: [rect(at.x, at.y, 1.4, 1.4)], holeDiameter: 0.8, componentId: comp, pinName: pin });
const gndVia = (id: string, at: Pt) => ({ id, net: 'GND', at, drill: 0.3, diameter: 0.6, stitching: true });
const track = (id: string, net: string, layer: number, a: Pt, b: Pt): Track => ({ id, net, layer, a, b, width: 0.25 });

/**
 * A Top stretch from U1, a signal via onto Inner2, and a long Inner2 stretch to U2's through-hole
 * pin. The Bottom pour (Inner2's nearer plane) is cut away under the first 12 mm of the 28 mm
 * Inner2 stretch, so it stays the stretch's reference; the only GND via onto it is 25 mm from the
 * signal via. `dy` shifts the whole net.
 */
function inner2OverCut(net: string, dy: number) {
  const y = 10 + dy;
  const u1 = `u1${net}`;
  const u2 = `u2${net}`;
  return {
    net,
    tracks: [track(`${net}t0`, net, TOP, { x: 2, y }, { x: 6, y }), track(`${net}t1`, net, IN2, { x: 6, y }, { x: 34, y })],
    pads: [smd(`${net}s1`, net, { x: 2, y }, u1, 'OUT'), smd(`${net}g1`, 'GND', { x: 2, y: y + 2 }, u1, 'GND'), tht(`${net}s2`, net, { x: 34, y }, u2, 'IN')],
    vias: [{ id: `${net}sv`, net, at: { x: 6, y }, drill: 0.3, diameter: 0.6, stitching: false }, gndVia(`${net}g1v`, { x: 2, y: y + 2 }), gndVia(`${net}g2v`, { x: 31, y: y + 1.5 })],
    components: [
      { id: u1, designator: `U1${net}`, at: { x: 2, y: y + 1 }, rotation: 0, layer: TOP, padIds: [`${net}s1`, `${net}g1`] },
      { id: u2, designator: `U2${net}`, at: { x: 34, y }, rotation: 0, layer: TOP, padIds: [`${net}s2`] },
    ],
    cut: rect(14, y, 12, 4),
  };
}

function solve(board: Board, net: string, driver: string) {
  const an = analyzeNet(board, net, { drivers: [driver] });
  return { an, check: checkReturn(board, an, { driver, edge: 'normal', drive: 'push-pull' }) };
}

test('a return on a farther plane under the trace is charged, even with a ground via far down the line', () => {
  // Bug: the hop of a signal via excused the walk to its return via, however far. A ground via
  // 25 mm on made 25 mm on Inner1 (1 mm farther than the cut Bottom pour) free: the net scored 100.
  const n = inner2OverCut('SIG', 0);
  const board = fourLayer({ ...n, nets: ['SIG'], pours: [{ layer: IN1, poured: SHEET }, { layer: BOT, poured: difference(SHEET, [n.cut]) }] });
  const { check } = solve(board, 'SIG', 'U1SIG');
  const charged = check.excursions.filter((e) => !e.viaLead && !e.antipad && e.grade !== 'minor');
  assert.ok(charged.length > 0, `the far-plane run is a deviation: ${JSON.stringify(check.excursions.map((e) => ({ g: e.grade, dA: e.dA, viaLead: e.viaLead })))}`);
  assert.ok(check.score < 80, `score ${check.score}`);
});

test('the same copper gets the same score wherever it sits on the board', () => {
  // Bug: two nets with the same geometry over the same cut scored 37 and 91, because one route
  // happened to change layer near its signal via. Shifted by a non-grid amount, the score holds.
  const a = inner2OverCut('SIGA', 0);
  const b = inner2OverCut('SIGB', 20.07);
  const board = fourLayer({
    tracks: [...a.tracks, ...b.tracks],
    pads: [...a.pads, ...b.pads],
    vias: [...a.vias, ...b.vias],
    components: [...a.components, ...b.components],
    nets: ['SIGA', 'SIGB'],
    pours: [{ layer: IN1, poured: SHEET }, { layer: BOT, poured: difference(SHEET, [a.cut, b.cut]) }],
  });
  const sa = solve(board, 'SIGA', 'U1SIGA').check.score;
  const sb = solve(board, 'SIGB', 'U1SIGB').check.score;
  assert.ok(Math.abs(sa - sb) <= 5, `${sa} vs ${sb}`);
});

test('a step through a via onto two other layers and straight back is dropped', () => {
  // Bug: only a bounce through one layer was dropped; 15 → 16 → 2 → 15 at one via drew two
  // zero-length pieces and three layer changes.
  const p = (x: number, layer: number) => ({ x, y: 0, layer, d: 0 });
  const route = [p(0, IN1), p(1, IN1), p(2, IN1), p(2, IN2), p(2.05, IN2), p(2, BOT), p(2.05, BOT), p(2, IN1), p(3, IN1), p(4, IN1)];
  const out = dropBounces(route);
  assert.deepEqual([...new Set(out.map((q) => q.layer))], [IN1], JSON.stringify(out));
  assert.equal(out[out.length - 1].x, 4);
});

test('each branch of a forked trace has a return, starting on the return already drawn', () => {
  // Bugs: a fork's branch had no return at all; then it started up to a millimetre off the line
  // it leaves, drawn as a broken return. (This small fork does not push the drawn line off the
  // junction; the real-board test covers that case.)
  const tracks = [
    track('m0', 'SIG', TOP, { x: 2, y: 10 }, { x: 20, y: 10 }),
    track('m1', 'SIG', TOP, { x: 20, y: 10 }, { x: 36, y: 10 }),
    track('b0', 'SIG', TOP, { x: 20, y: 10 }, { x: 20, y: 30 }),
  ];
  const pads = [smd('s1', 'SIG', { x: 2, y: 10 }, 'u1', 'OUT'), smd('g1', 'GND', { x: 2, y: 12 }, 'u1', 'GND'), smd('s2', 'SIG', { x: 36, y: 10 }, 'u2', 'IN'), smd('s3', 'SIG', { x: 20, y: 30 }, 'u3', 'IN')];
  const board = fourLayer({
    tracks,
    pads,
    vias: [gndVia('g1v', { x: 2, y: 12 })],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 11 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 36, y: 10 }, rotation: 0, layer: TOP, padIds: ['s2'] },
      { id: 'u3', designator: 'U3', at: { x: 20, y: 30 }, rotation: 0, layer: TOP, padIds: ['s3'] },
    ],
    nets: ['SIG'],
    pours: [{ layer: IN1, poured: SHEET }],
  });
  const { an } = solve(board, 'SIG', 'U1');
  const tr = an.returnPath.traces;
  const onReturn = (p: Pt) => tr.some((t) => t.pts.some((q, k) => k > 0 && distPointSeg(p, t.pts[k - 1], q) <= 0.4));
  for (const p of [{ x: 30, y: 10 }, { x: 20, y: 20 }, { x: 20, y: 28 }]) assert.ok(onReturn(p), `return under (${p.x}, ${p.y})`);
  for (let i = 1; i < tr.length; i++) {
    const s = tr[i].pts[0];
    const joined = dist(tr[i - 1].pts[tr[i - 1].pts.length - 1], s) <= 0.5 || tr.slice(0, i).some((t) => t.pts.some((q, k) => k > 0 && distPointSeg(s, t.pts[k - 1], q) <= 0.5));
    assert.ok(joined, `piece ${i} starts off the return at (${s.x.toFixed(2)}, ${s.y.toFixed(2)})`);
  }
});

test('a via dropped on a through-hole pad is one layer change: its return via is charged once', () => {
  // Bug: the via and the pad under it were two signal layer changes, so "Return via … from the
  // signal via" was listed and counted twice.
  const tracks = [track('t0', 'SIG', TOP, { x: 2, y: 10 }, { x: 14, y: 10 }), track('t1', 'SIG', BOT, { x: 14, y: 10 }, { x: 34, y: 10 })];
  const pads = [smd('s1', 'SIG', { x: 2, y: 10 }, 'u1', 'OUT'), smd('g1', 'GND', { x: 2, y: 12 }, 'u1', 'GND'), tht('p1', 'SIG', { x: 14, y: 10 }, 'j1', '1'), smd('s2', 'SIG', { x: 34, y: 10 }, 'u2', 'IN')];
  pads[3] = { ...pads[3], layer: BOT };
  const board = fourLayer({
    tracks,
    pads,
    vias: [gndVia('g1v', { x: 2, y: 12 }), { id: 'sv', net: 'SIG', at: { x: 14, y: 10 }, drill: 0.3, diameter: 0.6, stitching: false }, gndVia('g2v', { x: 17, y: 11.5 })],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 11 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
      { id: 'j1', designator: 'J1', at: { x: 14, y: 10 }, rotation: 0, layer: TOP, padIds: ['p1'] },
      { id: 'u2', designator: 'U2', at: { x: 34, y: 10 }, rotation: 0, layer: BOT, padIds: ['s2'] },
    ],
    nets: ['SIG'],
    pours: [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }],
  });
  const { check } = solve(board, 'SIG', 'U1');
  const viaTerms = check.terms.filter((t) => t.kind === 'transition');
  assert.ok(check.hops.length <= 1, `one layer change, ${check.hops.length} hops: ${JSON.stringify(check.hops)}`);
  assert.ok(viaTerms.length <= 1, viaTerms.map((t) => t.text).join('; '));
});

test('a crystal with no ground pin still needs a ground via; a connector with none closes off the board', () => {
  // Bug: the rule for parts with no ground pin (the loop closes through the cable) caught crystals.
  const tracks = [track('t0', 'SIG', TOP, { x: 2, y: 10 }, { x: 30, y: 10 })];
  const mk = (designator: string) => fourLayer({
    tracks,
    pads: [smd('s1', 'SIG', { x: 2, y: 10 }, 'p', 'OUT'), smd('s2', 'SIG', { x: 30, y: 10 }, 'u2', 'IN')],
    vias: [],
    components: [
      { id: 'p', designator, at: { x: 2, y: 10 }, rotation: 0, layer: TOP, padIds: ['s1'] },
      { id: 'u2', designator: 'U2', at: { x: 30, y: 10 }, rotation: 0, layer: TOP, padIds: ['s2'] },
    ],
    nets: ['SIG'],
    pours: [{ layer: IN1, poured: SHEET }],
  });
  const xtal = solve(mk('X1'), 'SIG', 'X1').check.closures.find((c) => c.kind === 'gnd');
  assert.notEqual(xtal?.grade, 'unknown', JSON.stringify(xtal));
  const conn = solve(mk('J1'), 'SIG', 'J1').check.closures.find((c) => c.kind === 'gnd');
  assert.equal(conn?.grade, 'unknown', JSON.stringify(conn));
});
