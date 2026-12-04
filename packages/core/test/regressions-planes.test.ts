// Synthetic 4-layer boards for the return-path bug classes seen on a real board that the first
// regression set does not cover: cut and broken reference planes, stitching vias across a cut,
// a forked net beside a ground via, and a driver grounded only through a through-hole pin.
// Each test asserts on where the return runs (layers, layer changes, ground vias, lateral
// distance) and on the direction of the score, never on exact scores or finding text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { difference, distPointSeg, rect, type Analysis, type Board, type Pad, type Paths, type Pt, type Track } from '../src/index.js';
import { BOT, fourLayer, gndVia, IN1, IN2, SHEET, smd, solve, tht, TOP, track } from './four-layer.js';

const smdBot = (id: string, net: string, at: Pt, comp: string, pin: string): Pad => ({ ...smd(id, net, at, comp, pin), layer: BOT });
const sigVia = (id: string, net: string, at: Pt) => ({ id, net, at, drill: 0.3, diameter: 0.6, stitching: false });

const layersOf = (an: Analysis) => new Set(an.returnPath.traces.map((t) => t.layer));

/** The return passes within `tol` of `p`, on `layer` when given. */
function returnNear(an: Analysis, p: Pt, tol: number, layer?: number): boolean {
  return an.returnPath.traces.some((t) => (layer === undefined || t.layer === layer) && t.pts.some((q, k) => k > 0 && distPointSeg(p, t.pts[k - 1], q) <= tol));
}

/** Largest distance of the return from the line y = y0 over x in [x0, x1]. */
function maxOffset(an: Analysis, y0: number, x0: number, x1: number): number {
  let m = 0;
  for (const t of an.returnPath.traces) for (const p of t.pts) if (p.x >= x0 && p.x <= x1) m = Math.max(m, Math.abs(p.y - y0));
  return m;
}

/** Distances from y = y0 at which the return on `layer` crosses the vertical line x. */
function offsetsAt(an: Analysis, x: number, y0: number, layer: number): number[] {
  const out: number[] = [];
  for (const t of an.returnPath.traces) {
    if (t.layer !== layer) continue;
    for (let k = 1; k < t.pts.length; k++) {
      const a = t.pts[k - 1];
      const b = t.pts[k];
      if (a.x === b.x || (x - a.x) * (x - b.x) > 0) continue;
      out.push(Math.abs(a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) - y0));
    }
  }
  return out;
}

/** A trace on Bottom from U1 (pins OUT and GND, GND via under the GND pin) to U2, along y = y0. */
function bottomRun(y0: number, sgn: number, extra: { tracks?: Track[]; vias?: Board['vias']; nets?: string[]; pours?: { layer: number; poured: Paths }[] }) {
  const gy = y0 + 2 * sgn;
  return fourLayer({
    tracks: [track('t0', 'SIG', BOT, { x: 2, y: y0 }, { x: 34, y: y0 }), ...(extra.tracks ?? [])],
    pads: [smdBot('s1', 'SIG', { x: 2, y: y0 }, 'u1', 'OUT'), smdBot('g1', 'GND', { x: 2, y: gy }, 'u1', 'GND'), smdBot('s2', 'SIG', { x: 34, y: y0 }, 'u2', 'IN')],
    vias: [gndVia('g1v', { x: 2, y: gy }), ...(extra.vias ?? [])],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: y0 + sgn }, rotation: 0, layer: BOT, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 34, y: y0 }, rotation: 0, layer: BOT, padIds: ['s2'] },
    ],
    nets: ['SIG', ...(extra.nets ?? [])],
    pours: extra.pours ?? [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }],
  });
}

test('a nearer plane cut across the trace by another net goes round the end of the cut', () => {
  // A Bottom trace over Inner2 (h = 0.21), with another net's Inner2 trace crossing under it and
  // running 6 mm either side. No ground via is near, so the return stays on Inner2 and walks
  // round the end of the cut: about 6.4 mm out and back (the 6 mm trace plus its clearance), tens
  // of mm² of extra loop. It is charged hard, and the same cut mirrored scores the same.
  const y0 = 20;
  const cut = (sgn: number) => bottomRun(y0, sgn, { tracks: [track('o0', 'OTH', IN2, { x: 18, y: y0 - 6 * sgn }, { x: 18, y: y0 + 6 * sgn })], nets: ['OTH'] });
  const whole = solve(bottomRun(y0, 1, {}), 'SIG', 'U1').check;
  const { an, check } = solve(cut(1), 'SIG', 'U1');
  assert.deepEqual([...layersOf(an)], [IN2], 'no ground via to leave Inner2 through');
  for (const x of [10, 26]) assert.ok(returnNear(an, { x, y: y0 }, 0.3, IN2), `return under the trace at x = ${x}`);
  const out = maxOffset(an, y0, 17, 19);
  assert.ok(out >= 6 && out <= 7.5, `round the end of the cut: ${out.toFixed(2)} mm from the trace`);
  assert.ok(check.excursions.some((e) => e.grade === 'flag' && !e.viaLead && !e.antipad), 'the detour is a flagged deviation');
  assert.ok(check.score <= whole.score - 30, `charged: ${check.score} vs ${whole.score} on an uncut plane`);
  const mirrored = solve(cut(-1), 'SIG', 'U1').check.score;
  assert.ok(Math.abs(mirrored - check.score) <= 5, `mirrored cut ${mirrored} vs ${check.score}`);
});

test('a nearer plane cut along the trace by other nets runs the return beside the cut, charged by its width', () => {
  // Other nets' Inner2 traces run 16 mm under the Bottom trace. The return on Inner2 is pushed to
  // the edge of their clearance cut: ~0.4 mm out for one trace, ~1 mm for a bus of three (0.6 mm
  // pitch), so the extra loop grows with the cut's width. The same bus moved 1.5 mm aside leaves
  // copper under the centreline: the return is the centreline and nothing is charged.
  const y0 = 10;
  const under = (n: number, shift: number) =>
    bottomRun(y0, 1, {
      tracks: Array.from({ length: n }, (_, i) => track(`o${i}`, `O${i}`, IN2, { x: 10, y: y0 + shift + (i - (n - 1) / 2) * 0.6 }, { x: 26, y: y0 + shift + (i - (n - 1) / 2) * 0.6 })),
      nets: Array.from({ length: n }, (_, i) => `O${i}`),
    });
  const whole = solve(bottomRun(y0, 1, {}), 'SIG', 'U1').check.score;
  const one = solve(under(1, 0), 'SIG', 'U1');
  const three = solve(under(3, 0), 'SIG', 'U1');
  const aside = solve(under(3, 1.5), 'SIG', 'U1');
  const off = (an: Analysis) => Math.min(...offsetsAt(an, 18, y0, IN2));
  assert.deepEqual([...layersOf(one.an)], [IN2]);
  assert.deepEqual([...layersOf(three.an)], [IN2]);
  assert.ok(off(one.an) >= 0.35 && off(one.an) <= 0.6, `one trace: ${off(one.an).toFixed(2)} mm out`);
  assert.ok(off(three.an) >= 0.95 && off(three.an) <= 1.3, `three traces: ${off(three.an).toFixed(2)} mm out`);
  assert.ok(off(aside.an) <= 0.1, `bus aside: ${off(aside.an).toFixed(2)} mm out`);
  assert.ok(one.check.score < whole && three.check.score < one.check.score, `${whole} > ${one.check.score} > ${three.check.score}`);
  assert.ok(Math.abs(aside.check.score - whole) <= 5, `bus aside ${aside.check.score} vs ${whole}`);
});

test('an Inner2 cut by another net is crossed on Inner1 through the nearest pair of ground vias', () => {
  // The same crossing cut as above, now with ground vias 1 mm off the trace either side of it
  // and a farther pair 3 mm off. The return drops to Inner1 at the near via before the cut and
  // comes back at the near via after it: 2 mm on Inner1 (1.275 mm below the trace) plus the
  // 1 mm walks, a few mm². That is charged, but far less than the far pair (~25 mm²) or no vias
  // (round the cut, ~40 mm²).
  const y0 = 20;
  const cross = track('o0', 'OTH', IN2, { x: 18, y: y0 - 6 }, { x: 18, y: y0 + 6 });
  const near = [gndVia('na', { x: 17, y: y0 + 1 }), gndVia('nb', { x: 19, y: y0 + 1 })];
  const far = [gndVia('fa', { x: 14, y: y0 + 3 }), gndVia('fb', { x: 22, y: y0 + 3 })];
  const run = (vias: Board['vias']) => solve(bottomRun(y0, 1, { tracks: [cross], vias, nets: ['OTH'] }), 'SIG', 'U1');
  const both = run([...near, ...far]);
  const { an } = both;
  assert.deepEqual([...layersOf(an)].sort(), [IN1, IN2].sort());
  const tr = an.returnPath.transitions;
  assert.equal(tr.length, 2, JSON.stringify(tr));
  assert.ok(tr.every((v) => near.some((n) => Math.hypot(v.at.x - n.at.x, v.at.y - n.at.y) <= 0.4)), `changes layer at the near vias: ${JSON.stringify(tr.map((v) => v.at))}`);
  assert.ok(tr.every((v) => v.distance <= 1.5), `lateral ${tr.map((v) => v.distance.toFixed(2))}`);
  for (const t of an.returnPath.traces.filter((t) => t.layer === IN1)) assert.ok(t.pts.every((p) => p.x >= 16.5 && p.x <= 19.5), 'Inner1 only across the cut');
  assert.ok(maxOffset(an, y0, 16, 20) <= 1.5, `stays within ${maxOffset(an, y0, 16, 20).toFixed(2)} mm`);
  const sNear = both.check.score;
  const sFar = run(far).check.score;
  const sNone = run([]).check.score;
  const sWhole = solve(bottomRun(y0, 1, {}), 'SIG', 'U1').check.score;
  assert.ok(sWhole > sNear && sNear > sFar && sFar > sNone, `uncut ${sWhole} > near vias ${sNear} > far vias ${sFar} > none ${sNone}`);
});

test('a Bottom bus: a broken Bottom pour between the traces bridges nothing', () => {
  // A three-trace Bottom bus (1.2 mm pitch) over Inner2, which another net's Inner2 trace cuts at
  // x = 18. Small GND vias sit between the bus traces 1.5 mm either side of the cut. When the
  // Bottom strip between the traces is whole, it is coplanar ground 0.6 mm from the trace and
  // carries the return over the cut (~1 mm² extra). When the strip is broken into islands every
  // 3 mm, the two vias land on different islands: the return must cross on Inner1 instead (more
  // area), exactly as if there were no Bottom pour at all. Without the vias no Bottom copper helps.
  const ys = [8, 9.2, 10.4];
  const nets = ['B0', 'B1', 'B2'];
  const bus = (bottom: 'none' | 'whole' | 'broken', stitched: boolean) => {
    const pads = ys.flatMap((y, i) => [smdBot(`s${i}`, nets[i], { x: 2, y }, 'u1', `O${i}`), smdBot(`r${i}`, nets[i], { x: 34, y }, 'u2', `I${i}`)]);
    pads.push(smdBot('g1', 'GND', { x: 2, y: 12 }, 'u1', 'GND'));
    const vias = [gndVia('g1v', { x: 2, y: 12 })];
    if (stitched) vias.push({ ...gndVia('a', { x: 16.5, y: 9.8 }), drill: 0.15, diameter: 0.3 }, { ...gndVia('b', { x: 19.5, y: 9.8 }), drill: 0.15, diameter: 0.3 });
    const pours = [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }];
    if (bottom !== 'none') {
      const cuts = [...ys.map((y) => rect(18, y, 33, 0.75)), ...pads.map((p) => rect(p.at.x, p.at.y, 1.4, 1.4))];
      if (bottom === 'broken') for (let x = 5; x < 33; x += 3) cuts.push(rect(x, 9.2, 0.4, 3.4));
      pours.push({ layer: BOT, poured: difference(SHEET, cuts) });
    }
    return fourLayer({
      tracks: [...ys.map((y, i) => track(`t${i}`, nets[i], BOT, { x: 2, y }, { x: 34, y })), track('o0', 'OTH', IN2, { x: 18, y: 2 }, { x: 18, y: 16 })],
      pads,
      vias,
      components: [
        { id: 'u1', designator: 'U1', at: { x: 2, y: 10 }, rotation: 0, layer: BOT, padIds: pads.filter((p) => p.componentId === 'u1').map((p) => p.id) },
        { id: 'u2', designator: 'U2', at: { x: 34, y: 10 }, rotation: 0, layer: BOT, padIds: pads.filter((p) => p.componentId === 'u2').map((p) => p.id) },
      ],
      nets: [...nets, 'OTH'],
      pours,
    });
  };
  const run = (bottom: 'none' | 'whole' | 'broken', stitched: boolean) => solve(bus(bottom, stitched), 'B1', 'U1');
  const broken = run('broken', true);
  assert.ok(!layersOf(broken.an).has(BOT), 'no return on the broken Bottom islands');
  assert.ok(layersOf(broken.an).has(IN1), 'crosses the cut on Inner1');
  assert.equal(broken.an.returnPath.transitions.length, 2, JSON.stringify(broken.an.returnPath.transitions));
  const whole = run('whole', true);
  assert.ok(whole.an.returnPath.traces.some((t) => t.layer === BOT && Math.min(...t.pts.map((p) => p.x)) < 17 && Math.max(...t.pts.map((p) => p.x)) > 19), 'the whole strip carries the return over the cut');
  assert.ok(!layersOf(whole.an).has(IN1), 'no need for Inner1 with the strip whole');
  const bare = run('none', true).check.score;
  assert.ok(Math.abs(broken.check.score - bare) <= 5, `broken strip ${broken.check.score} vs no Bottom pour ${bare}`);
  assert.ok(whole.check.score > broken.check.score, `whole strip ${whole.check.score} > broken ${broken.check.score}`);
  const unstitched = (['none', 'whole', 'broken'] as const).map((b) => run(b, false).check.score);
  assert.ok(Math.max(...unstitched) - Math.min(...unstitched) <= 5, `with no ground via at the cut the Bottom pour changes nothing: ${unstitched}`);
});

test('a slot in Inner1 stitched by ground vias: the return crosses on Inner2 and comes straight back', () => {
  // A Top trace over Inner1 (h = 0.21) crosses a 1 mm × 12 mm slot cut in Inner1. Unstitched,
  // the return goes round the slot end (~6 mm out, ~40 mm²). With a ground via 0.8 mm off the
  // trace on each side of the slot, it drops to Inner2 at one, crosses under the slot and comes
  // back up at the other: two layer changes at those vias, never more than ~1 mm off the trace,
  // a few mm². Better than unstitched, worse than no slot.
  const slotted = (stitched: boolean, slot = true) =>
    fourLayer({
      tracks: [track('t0', 'SIG', TOP, { x: 2, y: 10 }, { x: 34, y: 10 })],
      pads: [smd('s1', 'SIG', { x: 2, y: 10 }, 'u1', 'OUT'), smd('g1', 'GND', { x: 2, y: 12 }, 'u1', 'GND'), smd('s2', 'SIG', { x: 34, y: 10 }, 'u2', 'IN')],
      vias: [gndVia('g1v', { x: 2, y: 12 }), ...(stitched ? [gndVia('a', { x: 17, y: 10.8 }), gndVia('b', { x: 19, y: 10.8 })] : [])],
      components: [
        { id: 'u1', designator: 'U1', at: { x: 2, y: 11 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
        { id: 'u2', designator: 'U2', at: { x: 34, y: 10 }, rotation: 0, layer: TOP, padIds: ['s2'] },
      ],
      nets: ['SIG'],
      pours: [{ layer: IN1, poured: slot ? difference(SHEET, [rect(18, 10, 1, 12)]) : SHEET }, { layer: IN2, poured: SHEET }],
    });
  const open = solve(slotted(false), 'SIG', 'U1');
  assert.deepEqual([...layersOf(open.an)], [IN1]);
  assert.ok(maxOffset(open.an, 10, 17, 19) >= 5.5, `unstitched: round the slot end, ${maxOffset(open.an, 10, 17, 19).toFixed(2)} mm out`);
  const { an, check } = solve(slotted(true), 'SIG', 'U1');
  const tr = an.returnPath.transitions;
  assert.equal(tr.length, 2, JSON.stringify(tr));
  assert.ok(tr.some((v) => Math.hypot(v.at.x - 17, v.at.y - 10.8) <= 0.4 && v.fromLayer === IN1 && v.toLayer === IN2), JSON.stringify(tr));
  assert.ok(tr.some((v) => Math.hypot(v.at.x - 19, v.at.y - 10.8) <= 0.4 && v.fromLayer === IN2 && v.toLayer === IN1), JSON.stringify(tr));
  for (const t of an.returnPath.traces.filter((t) => t.layer === IN2)) assert.ok(t.pts.every((p) => p.x >= 16.5 && p.x <= 19.5), 'Inner2 only under the slot');
  assert.ok(maxOffset(an, 10, 16, 20) <= 1.2, `stitched: ${maxOffset(an, 10, 16, 20).toFixed(2)} mm out`);
  const solid = solve(slotted(false, false), 'SIG', 'U1').check.score;
  assert.ok(solid > check.score && check.score > open.check.score, `no slot ${solid} > stitched ${check.score} > unstitched ${open.check.score}`);
});

test('a fork at a signal via beside a ground via: one hop there, and every branch has its return', () => {
  // A Top trace drops through a signal via at (20, 20) into three Bottom branches (east, north,
  // south). A ground via 1.1 mm from the signal via links Inner1 (the Top reference) to Inner2
  // (the Bottom reference). Every branch's return changes plane at that one via and then runs on
  // Inner2 under its branch. The hop is ~1 mm, graded once for the net, not once per branch; a
  // ground via 4 mm away makes it a bigger hop that scores no better. (Since 0.1.124 a walk to the
  // return via that encloses 9h² or more makes the hop a note, so both hops here are notes.)
  const J = { x: 20, y: 20 };
  const fork = (off: number) =>
    fourLayer({
      tracks: [track('m0', 'SIG', TOP, { x: 2, y: 20 }, J), track('b1', 'SIG', BOT, J, { x: 36, y: 20 }), track('b2', 'SIG', BOT, J, { x: 20, y: 36 }), track('b3', 'SIG', BOT, J, { x: 20, y: 4 })],
      pads: [
        smd('s1', 'SIG', { x: 2, y: 20 }, 'u1', 'OUT'),
        smd('g1', 'GND', { x: 2, y: 22 }, 'u1', 'GND'),
        smdBot('s2', 'SIG', { x: 36, y: 20 }, 'u2', 'IN'),
        smdBot('s3', 'SIG', { x: 20, y: 36 }, 'u3', 'IN'),
        smdBot('s4', 'SIG', { x: 20, y: 4 }, 'u4', 'IN'),
      ],
      vias: [gndVia('g1v', { x: 2, y: 22 }), sigVia('sv', 'SIG', J), gndVia('gj', { x: J.x - off, y: J.y + off })],
      components: [
        { id: 'u1', designator: 'U1', at: { x: 2, y: 21 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
        { id: 'u2', designator: 'U2', at: { x: 36, y: 20 }, rotation: 0, layer: BOT, padIds: ['s2'] },
        { id: 'u3', designator: 'U3', at: { x: 20, y: 36 }, rotation: 0, layer: BOT, padIds: ['s3'] },
        { id: 'u4', designator: 'U4', at: { x: 20, y: 4 }, rotation: 0, layer: BOT, padIds: ['s4'] },
      ],
      nets: ['SIG'],
      pours: [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }],
    });
  const { an, check } = solve(fork(0.8), 'SIG', 'U1');
  for (const p of [{ x: 10, y: 20 }]) assert.ok(returnNear(an, p, 0.3, IN1), `Top stretch return on Inner1 at (${p.x}, ${p.y})`);
  for (const p of [{ x: 28, y: 20 }, { x: 20, y: 28 }, { x: 20, y: 12 }]) assert.ok(returnNear(an, p, 0.3, IN2), `branch return on Inner2 at (${p.x}, ${p.y})`);
  const tr = an.returnPath.transitions;
  assert.ok(tr.length >= 1, 'the return changes plane');
  assert.ok(tr.every((v) => Math.hypot(v.at.x - 19.2, v.at.y - 20.8) <= 0.4 && v.fromLayer === IN1 && v.toLayer === IN2), `only at the ground via by the junction: ${JSON.stringify(tr)}`);
  assert.equal(check.hops.length, 1, JSON.stringify(check.hops));
  assert.ok(check.hops[0].distance <= 1.5 && check.hops[0].grade !== 'flag', JSON.stringify(check.hops[0]));
  assert.ok(check.terms.filter((t) => t.kind === 'transition').length <= 1, 'the hop is one term');
  assert.ok(!check.excursions.some((e) => e.grade === 'flag'), JSON.stringify(check.excursions.map((e) => [e.grade, e.dA])));
  const farther = solve(fork(3), 'SIG', 'U1').check;
  assert.equal(farther.hops.length, 1, JSON.stringify(farther.hops));
  assert.ok(farther.hops[0].distance > check.hops[0].distance, `${farther.hops[0].distance} vs ${check.hops[0].distance}`);
  assert.ok(farther.score <= check.score, `via 4 mm off ${farther.score} <= 1 mm off ${check.score}`);
});

test('a driver whose only ground pin is a through-hole pad closes its loop at that pad', () => {
  // A through-hole pad touches every plane, so it is its own ground via. The return closes at the
  // driver's GND pin on whichever plane is the reference (Inner1 under a Top trace, Inner2 under a
  // Bottom trace) with no layer change. It scores the same as an SMD ground pin with a via in it;
  // an SMD ground pin with no via is the one that is charged.
  const driver = (layer: number, gnd: 'tht' | 'smd+via' | 'smd') => {
    const pad = (id: string, net: string, at: Pt, pin: string) => (gnd === 'tht' ? tht(id, net, at, 'u1', pin) : { ...smd(id, net, at, 'u1', pin), layer });
    return fourLayer({
      tracks: [track('t0', 'SIG', layer, { x: 2, y: 10 }, { x: 30, y: 10 })],
      pads: [pad('s1', 'SIG', { x: 2, y: 10 }, 'OUT'), pad('g1', 'GND', { x: 2, y: 12.54 }, 'GND'), { ...smd('s2', 'SIG', { x: 30, y: 10 }, 'u2', 'IN'), layer }],
      vias: gnd === 'smd+via' ? [gndVia('g1v', { x: 2, y: 12.54 })] : [],
      components: [
        { id: 'u1', designator: 'U1', at: { x: 2, y: 11.27 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
        { id: 'u2', designator: 'U2', at: { x: 30, y: 10 }, rotation: 0, layer, padIds: ['s2'] },
      ],
      nets: ['SIG'],
      pours: [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }],
    });
  };
  for (const [layer, ref] of [[TOP, IN1], [BOT, IN2]]) {
    const { an, check } = solve(driver(layer, 'tht'), 'SIG', 'U1');
    const gnd = check.closures.find((c) => c.kind === 'gnd');
    assert.ok(gnd && gnd.grade !== 'flag' && gnd.grade !== 'unknown', `layer ${layer}: ${JSON.stringify(gnd)}`);
    assert.ok(Math.hypot(gnd.at.x - 2, gnd.at.y - 12.54) <= 0.5, `closes at the GND pin: ${JSON.stringify(gnd.at)}`);
    assert.deepEqual([...layersOf(an)], [ref], `layer ${layer}: return on the adjacent plane only`);
    assert.equal(an.returnPath.transitions.length, 0, JSON.stringify(an.returnPath.transitions));
    const first = an.returnPath.traces[0].pts[0];
    assert.ok(Math.hypot(first.x - 2, first.y - 12.54) <= 1, `return starts at the GND pin: (${first.x.toFixed(2)}, ${first.y.toFixed(2)})`);
    const withVia = solve(driver(layer, 'smd+via'), 'SIG', 'U1').check.score;
    assert.ok(Math.abs(check.score - withVia) <= 5, `layer ${layer}: through-hole ${check.score} vs SMD + via ${withVia}`);
    const noVia = solve(driver(layer, 'smd'), 'SIG', 'U1').check.score;
    assert.ok(noVia < check.score, `layer ${layer}: SMD pin with no via ${noVia} < through-hole ${check.score}`);
  }
});
