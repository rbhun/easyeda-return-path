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
import { analyzeNet, checkReturn, guessDrive, guessDrivers, guessEdge, hfCandidates, isGroundNet, MULTI_LAYER, type Board } from '@returnpath/core';
import { loadBoard } from '../src/easyeda/load.js';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.env.RP_BOARD ?? join(here, '../../../sample/PCB1.epro');
const skip = existsSync(file) ? false : `no board at ${file} (set RP_BOARD)`;

function solve(board: Board, net: string) {
  const g = guessDrivers(board, net);
  const drivers = g.confident ? g.drivers : g.candidates.slice(0, 1).map((c) => c.designator);
  const an = analyzeNet(board, net, { drivers }, { timeBudgetMs: 120_000 });
  const check = checkReturn(board, an, { driver: drivers[0], edge: guessEdge(net), drive: guessDrive(board, net) });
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
  const floor: Record<string, number> = {
    // Stays on Inner2 under its Inner trace instead of jumping to Top; only the via hops cost.
    SWDIO: 80,
    // Two return vias about 3 mm from its signal vias and a small detour round RAD_CTS.
    SWO: 65,
    // C53 sits next to the codec's supply pin: no decap-distance deduction.
    MCLK: 95,
    // Unbroken now; the closure via the drawn return really starts from is 6.7 mm from U12's pin.
    DIN: 80,
    // The Bottom pour is cut under half its Inner2 stretch, so the return there is on Inner1,
    // 1 mm away: real loop area. (A return via 12 mm on used to excuse it as a via lead.)
    RAD_PCM_OUT: 30,
    RAD_PCM_IN: 85,
    RAD_TX: 95,
    INT: 90,
    // Inner2 under its Bottom stretch is cut by the RAD_PCM_OUT/RAD_SYNC traces: the return
    // runs coplanar in the Bottom pour beside it.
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
  // Same copper, same score: they once scored 37 and 91.
  if (scores.RAD_PCM_OUT !== undefined && scores.RAD_SYNC !== undefined)
    assert.ok(Math.abs(scores.RAD_PCM_OUT - scores.RAD_SYNC) <= 15, `RAD_PCM_OUT ${scores.RAD_PCM_OUT} vs RAD_SYNC ${scores.RAD_SYNC}`);
});
