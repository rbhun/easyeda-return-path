// Regression over a real 4-layer board: every HF net, solved and scored as the extension does.
// The board is not in the repository; point RP_BOARD at one (default: sample/PCB1.epro at the
// repo root) or the test is skipped.
//
// What is checked is physics, not a snapshot: the return is one unbroken line, it changes layer
// only through a ground via, the scorer finds no stretch it cannot explain, and nets the solver
// once got wrong keep the scores their copper earns.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixGains, guessDrive, guessEdge, hfCandidates, isGroundNet, MULTI_LAYER, pickDrivers, scoreNet, type Board } from '@returnpath/core';
import { loadBoard } from '../src/easyeda/load.js';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.env.RP_BOARD ?? join(here, '../../../sample/PCB1.epro');
const skip = existsSync(file) ? false : `no board at ${file} (set RP_BOARD)`;

// Drivers and score exactly as the extension picks and scores them (core pickDrivers, scoreNet).
function solve(board: Board, net: string) {
  const { drivers } = pickDrivers(board, net);
  const { analysis: an, check } = scoreNet(board, net, { drivers, edge: guessEdge(net), drive: guessDrive(board, net) }, {}, { timeBudgetMs: 120_000 });
  return { an, check };
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const segDist = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const vx = b.x - a.x, vy = b.y - a.y, L = vx * vx + vy * vy;
  const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L)) : 0;
  return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
};

test('real board: at least 30 HF nets, each return unbroken, changing layer only at a ground via', { skip }, () => {
  const board = loadBoard(file);
  const nets = hfCandidates(board).map((c) => c.net);
  assert.ok(nets.length >= 30, `${nets.length} HF nets`);
  const scores: number[] = [];
  const problems: string[] = [];
  for (const net of nets) {
    const { an, check } = solve(board, net);
    scores.push(check.score);
    const tr = an.returnPath.traces;
    for (let i = 1; i < tr.length; i++) {
      const a = tr[i - 1].pts[tr[i - 1].pts.length - 1];
      const b = tr[i].pts[0];
      // A piece starts where the one before it ended, or (a branch of a forked trace) on the
      // return already drawn, at its junction.
      const onEarlier = tr.slice(0, i).some((t) => t.pts.some((q, k) => k > 0 && segDist(b, t.pts[k - 1], q) <= 0.5));
      const joined = dist(a, b) <= 0.5 || onEarlier;
      if (!joined) problems.push(`${net}: return broken between (${a.x.toFixed(2)}, ${a.y.toFixed(2)}) and (${b.x.toFixed(2)}, ${b.y.toFixed(2)})`);
      if (tr[i].layer !== tr[i - 1].layer && joined && dist(a, b) <= 0.5) {
        // The pieces meet at the centre of the ground via (or through-hole ground pad) between them.
        const via = board.vias.some((v) => isGroundNet(v.net) && dist(v.at, b) <= 0.05) || board.pads.some((p) => p.layer === MULTI_LAYER && !!p.net && isGroundNet(p.net) && dist(p.at, b) <= 0.05);
        if (!via) problems.push(`${net}: layer ${tr[i - 1].layer}→${tr[i].layer} at (${b.x.toFixed(2)}, ${b.y.toFixed(2)}) with no ground via`);
      }
    }
    if (check.errors.length) problems.push(`${net}: ${check.errors.length} stretch(es) outside ±h the scorer cannot explain`);
  }
  assert.deepEqual(problems, []);
  const mean = scores.reduce((s, x) => s + x, 0) / scores.length;
  // Inner1 is solid GND under every Top trace and the other layers are poured: most returns are
  // clean. The Inner2 and Bottom traces run over planes cut by other signal traces in places, and
  // those far-plane or coplanar stretches cost what they cost (about 86 on this board).
  assert.ok(mean >= 80, `mean score ${mean.toFixed(1)}`);
});

test('real board: nets the solver once drew or scored wrongly', { skip }, () => {
  const board = loadBoard(file);
  // Floors are each net's score at 0.1.148 less 2, where every finding is scored (0.1.139). Lower
  // one only when the new score is checked by eye and the loss is real.
  const floor: Record<string, number> = {
    // Stays on Inner2 under its Inner trace instead of jumping to Top; only the via hops cost.
    SWDIO: 81,
    // Two return vias about 3 mm from its signal vias, a small detour round RAD_CTS, and at BOOT's
    // via a 22 mm² detour round a 3V3 cut on the way to the GND via 3.2 mm off (it was hidden as
    // part of the hop until 0.1.127). A GND via beside that signal via takes it back to 70.
    SWO: 61,
    // C53 sits next to the codec's supply pin: no decap-distance deduction.
    MCLK: 98,
    // Unbroken now; the closure via the drawn return really starts from is 6.7 mm from U12's pin.
    DIN: 81,
    // The Bottom pour is cut under half its Inner2 stretch, so the return there is on Inner1,
    // 1 mm away: real loop area. (A return via 12 mm on used to excuse it as a via lead.)
    RAD_PCM_OUT: 37,
    RAD_PCM_IN: 89,
    RAD_TX: 98,
    // Its Bottom trace crosses Inner2 cut by four other traces. Choosing each leg with the next in
    // view, the return stays on Inner1 past R9's via to the GND via at R11 and runs coplanar from
    // there, instead of dropping to the Bottom pour round the RAD_PCM_OUT cut (4.3 mm², score 59).
    // Its two walks to return vias of 3.5 mm enclose 9h² or more and cost since 0.1.139 (83).
    INT: 81,
    // Bottom diagonals over Inner2 cut by other traces: with the next leg in view the return stays
    // on Inner1 under the diagonal and drops to Inner2 through one via, instead of zig-zagging on
    // Inner2 to the C90/R43 vias and back (they scored 8, 21 and 17).
    RAD_IRQ: 17,
    // Its Bottom stretch ends at a signal via into a Top stretch, with the only GND vias either
    // side: one leg of look-ahead kept the return on the Bottom pour under the Top stretch (56).
    // Since 0.1.139 it also pays for a 3.8 mm² detour round RAD_CTS and two walks to return vias
    // that enclose 9h² or more (67).
    SWCLK: 65,
    RAD_SDA: 38,
    RAD_SCL: 32,
    // Inner2 under its Bottom stretch is cut by the RAD_PCM_OUT/RAD_SYNC traces: the return
    // runs coplanar in the Bottom pour beside it, round two vias (6.1 mm² near C76), and walks
    // round R34's via on Inner2 to the GND via by C122 (5.8 mm²).
    TIMER: 35,
  };
  for (const [net, min] of Object.entries(floor)) {
    if (!board.nets.includes(net)) continue;
    const { an, check } = solve(board, net);
    assert.ok(check.score >= min, `${net} ${check.score} < ${min}`);
    assert.ok(an.returnPath.jumps.every((j) => j.kind === 'pin' || j.kind === 'supply'), `${net}: return teleports`);
  }
  const mclk = solve(board, 'MCLK').check;
  assert.ok(!mclk.closures.some((c) => c.grade === 'flag'), 'MCLK decap is not flagged');
});

test('real board: nets with real problems are not let off', { skip }, () => {
  // Floors only catch a checker that got harsher. These nets run over planes cut by other signal
  // traces; a checker that excuses that again (RAD_SYNC once scored 100 with 13 mm on a plane 1 mm
  // too far) fails here.
  const board = loadBoard(file);
  const ceiling: Record<string, number> = {
    RAD_PCM_OUT: 60, // half its Inner2 stretch has no Bottom pour under it
    RAD_SYNC: 60, // the same copper as RAD_PCM_OUT
    TIMER: 60, // Inner2 cut under its Bottom stretch
    RAD_SDA: 50, // a Bottom bus with a broken pour and Inner2 cut under it
  };
  const scores: Record<string, number> = {};
  for (const [net, max] of Object.entries(ceiling)) {
    if (!board.nets.includes(net)) continue;
    scores[net] = solve(board, net).check.score;
    assert.ok(scores[net] <= max, `${net} ${scores[net]} > ${max}`);
  }
  // They once scored 37 and 91 on the same cut planes. Both now lose points for it (the ceilings
  // above); since 0.1.148 they no longer share false island findings, and their own detours differ
  // (11 mm² round LED, 3.2 mm² round RAD_RTS), so their scores need not match.
});

test('real board: the fix a deduction names is worth what it says', { skip }, () => {
  const board = loadBoard(file);
  for (const [net, kind, min] of [
    // The GND via beside BOOT's signal via.
    ['SWO', 'via', 65],
    // Inner2 under MOD_GPIO is cut by +5VF and 3V3A; with them moved the plane is whole. (INT was
    // the example until the return found the way past its cut and it no longer needs a fix.)
    ['MOD_GPIO', 'copper', 90],
  ] as const) {
    const { drivers } = pickDrivers(board, net);
    const props = { drivers, edge: guessEdge(net), drive: guessDrive(board, net) };
    const base = scoreNet(board, net, props);
    const fixes = fixGains(board, net, props, base);
    const best = fixes.filter((f) => f.kind === kind).reduce((a, f) => Math.max(a, f.score), 0);
    assert.ok(best >= min, `${net}: best ${kind} fix ${best} < ${min} (${fixes.map((f) => `${f.text} → ${f.score}`).join('; ')})`);
    assert.ok(fixes.every((f) => f.score > base.check.score && f.from === base.check.score));
  }
});
