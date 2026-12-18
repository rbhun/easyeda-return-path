// The score accounts for every finding: each solver finding is graded by the check item on the same
// copper, or charged on its own, and the breakdown adds up to the score (0.1.124).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakdownOf, checkReturn, GRADE_COEF, statusOf, STATUS_CUTOFFS, type Finding } from '../src/index.js';
import { BOT, fourLayer, gndVia, IN1, IN2, SHEET, smd, solve, TOP, track } from './four-layer.js';

const smdBot = (id: string, net: string, at: { x: number; y: number }, comp: string, pin: string) => ({ ...smd(id, net, at, comp, pin), layer: BOT });

/** A Top trace dropping through a signal via at (20, 20) to Bottom, with a ground via `off` mm diagonally from it. */
function viaBoard(off: number) {
  return fourLayer({
    tracks: [track('m0', 'SIG', TOP, { x: 2, y: 20 }, { x: 20, y: 20 }), track('b1', 'SIG', BOT, { x: 20, y: 20 }, { x: 36, y: 20 })],
    pads: [smd('s1', 'SIG', { x: 2, y: 20 }, 'u1', 'OUT'), smd('g1', 'GND', { x: 2, y: 22 }, 'u1', 'GND'), smdBot('s2', 'SIG', { x: 36, y: 20 }, 'u2', 'IN')],
    vias: [gndVia('g1v', { x: 2, y: 22 }), { id: 'sv', net: 'SIG', at: { x: 20, y: 20 }, drill: 0.3, diameter: 0.6, stitching: false }, gndVia('gj', { x: 20 - off, y: 20 + off })],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 21 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 36, y: 20 }, rotation: 0, layer: BOT, padIds: ['s2'] },
    ],
    nets: ['SIG'],
    pours: [{ layer: IN1, poured: SHEET }, { layer: IN2, poured: SHEET }],
  });
}

test('a via lead the solver calls a detour over 9h² makes the hop a warning, and it is charged', () => {
  // The CS case: a ground via near the signal via (2 mm off each axis here; since the look-ahead of
  // 0.1.135 a closer via gives a walk under 9h²). The walk to it encloses more than 9h², which the
  // solver reports as an error. That walk is scored as the hop, which is now at least a note: the
  // finding is a warning and the net loses points for it.
  const { check } = solve(viaBoard(2), 'SIG', 'U1');
  const b = breakdownOf(check);
  const detour = b.findings.find((f) => f.kind === 'return-detour');
  assert.ok(detour, JSON.stringify(b.findings.map((f) => f.kind)));
  assert.equal(detour.solverSeverity, 'error');
  assert.equal(detour.severity, 'warning');
  const hop = b.deductions.find((d) => d.id === detour.term);
  assert.ok(hop && hop.kind === 'transition' && hop.points > 0, JSON.stringify(b.deductions));
  assert.ok(check.score < 100 && check.score >= 85, `score ${check.score}`);
});

test('every finding names the term that scores it or why it costs nothing; the points add up', () => {
  for (const off of [0.8, 2, 3]) {
    const { check } = solve(viaBoard(off), 'SIG', 'U1');
    const b = breakdownOf(check);
    assert.equal(b.score, check.score);
    assert.equal(b.deductions.reduce((s, d) => s + d.points, 0), 100 - b.score);
    for (const f of b.findings) assert.ok(f.severity === 'info' ? !!f.why || f.points === 0 : b.deductions.some((d) => d.id === f.term), JSON.stringify(f));
    for (const f of b.findings) if (f.severity !== 'info') assert.ok(b.deductions.find((d) => d.id === f.term)!.points > 0 || b.score === 100, JSON.stringify(f));
  }
});

test('a finding no check item covers is charged by severity: error > warning > info', () => {
  const board = viaBoard(0.4);
  const { an } = solve(board, 'SIG', 'U1');
  const props = { driver: 'U1', edge: 'normal' as const, drive: 'push-pull' as const };
  const base = checkReturn(board, an, props).score;
  const extra = (severity: Finding['severity']) => checkReturn(board, { ...an, findings: [...an.findings, { severity, kind: 'isolated-copper', message: 'test finding', at: { x: 30, y: 35 } }] }, props);
  const err = extra('error');
  const warn = extra('warn');
  const info = extra('ok');
  assert.equal(info.score, base, 'info costs nothing');
  assert.ok(warn.score < base, `warning ${warn.score} < ${base}`);
  assert.ok(err.score < warn.score, `error ${err.score} < warning ${warn.score}`);
  const d = breakdownOf(err).deductions.find((x) => x.kind === 'finding');
  assert.equal(d?.coef, GRADE_COEF.flag);
  assert.equal(d?.severity, 'error');
});

test('the label cut-offs are the documented ones', () => {
  assert.equal(statusOf(STATUS_CUTOFFS.good), 'Good');
  assert.equal(statusOf(STATUS_CUTOFFS.good - 1), 'Fair');
  assert.equal(statusOf(STATUS_CUTOFFS.fair), 'Fair');
  assert.equal(statusOf(STATUS_CUTOFFS.fair - 1), 'Needs work');
});
