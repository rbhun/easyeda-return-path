// Per-rail score (0.1.124): IR drop against each load's tolerance, unconnected loads and IPC-2221
// necks, by the same formula as a net.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreRail, type RailScoreInput } from '../src/index.js';

const base = (over: Partial<RailScoreInput> = {}): RailScoreInput => ({
  rail: '3V3', ground: 'GND', voltage: 3.3, normalised: false,
  loads: [{ designator: 'U1', currentA: 0.1, tolerance: 0.05 }, { designator: 'U2', currentA: 0.05 }],
  supply: { loadDrops: [{ designator: 'U1', drop: 0.03 }, { designator: 'U2', drop: 0.01 }], unconnected: [] },
  ret: { loadDrops: [{ designator: 'U1', drop: 0.02 }, { designator: 'U2', drop: 0.005 }], unconnected: [] },
  narrow: [],
  ...over,
});

test('a drop within half the tolerance costs nothing; an unknown tolerance is reported, not charged', () => {
  const r = scoreRail(base());
  assert.equal(r.score, 100);
  const u1 = r.loads.find((l) => l.designator === 'U1')!;
  assert.ok(Math.abs(u1.dropV - 0.05) < 1e-9);
  assert.ok(Math.abs(u1.allowedV! - 0.165) < 1e-9);
  assert.equal(u1.toleranceSource, 'input');
  const u2 = r.loads.find((l) => l.designator === 'U2')!;
  assert.equal(u2.toleranceSource, 'unknown');
  assert.equal(u2.allowedV, null);
  assert.equal(u2.severity, 'unknown');
  assert.ok(r.findings.find((f) => f.load === 'U2')!.why!.includes('tolerance unknown'));
});

test('a drop over half the tolerance is a warning, over all of it an error; the points add up', () => {
  const warn = scoreRail(base({ supply: { loadDrops: [{ designator: 'U1', drop: 0.1 }], unconnected: [] } }));
  const err = scoreRail(base({ supply: { loadDrops: [{ designator: 'U1', drop: 0.2 }], unconnected: [] } }));
  assert.equal(warn.findings.find((f) => f.load === 'U1')!.severity, 'warning');
  assert.equal(err.findings.find((f) => f.load === 'U1')!.severity, 'error');
  assert.ok(err.score < warn.score && warn.score < 100, `${err.score} < ${warn.score} < 100`);
  for (const r of [warn, err]) assert.equal(r.deductions.reduce((s, d) => s + d.points, 0), 100 - r.score);
});

test('an unconnected load is an error and each IPC-2221 neck a warning; per-amp results are not graded', () => {
  const r = scoreRail(base({
    supply: { loadDrops: [], unconnected: ['U2'] },
    narrow: [{ kind: 'neck', role: 'supply', net: '3V3', at: { x: 1, y: 2 }, widthMm: 0.2, currentA: 1, needMm: 0.3, ratio: 1.5, perAmp: false, text: 'choke' }],
  }));
  assert.deepEqual(r.findings.map((f) => f.severity).sort(), ['error', 'info', 'warning'].sort());
  assert.ok(r.score < 70);
  const perAmp = scoreRail(base({ normalised: true, narrow: [{ kind: 'via', role: 'supply', net: '3V3', at: { x: 0, y: 0 }, widthMm: 0.3, currentA: 1, allowA: 0.5, ratio: 2, perAmp: true, text: 'via' }] }));
  assert.equal(perAmp.score, 100);
  assert.ok(perAmp.findings.every((f) => f.severity === 'info' && f.why));
});
