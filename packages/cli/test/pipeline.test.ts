import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { analyzeNet, area, buildReferenceCopper, dist, guessDrivers, isGroundNet, pinRole, type Analysis, type Board } from '@returnpath/core';
import { parseEasyEdaPcb } from '../src/easyeda/parse.js';
import { buildEpro } from '../src/synth/make-board.js';

function boardFrom(variant: 'demo' | 'fixed', form: 'object' | 'array') {
  const files = unzipSync(buildEpro(variant, form));
  const footprints = new Map<string, string>();
  let pcb = '';
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('.epcb')) pcb = strFromU8(data);
    if (name.endsWith('.efoo')) footprints.set(name.split('/').pop()!.split('.')[0], strFromU8(data));
  }
  return parseEasyEdaPcb({ pcb, footprints });
}

test('parser: stackup, footprints and both line encodings', () => {
  const b = boardFrom('demo', 'object');
  assert.deepEqual(b.stackup.copper.map((l) => l.name), ['Top Layer', 'Inner1', 'Inner2', 'Bottom Layer']);
  assert.ok(Math.abs(b.stackup.dielectrics[0].thicknessMm - 0.2104) < 1e-9);
  const u2 = b.components.find((c) => c.designator === 'U2')!;
  const pin1 = b.pads.find((p) => p.componentId === u2.id && p.number === '1')!;
  assert.equal(pin1.net, 'CLK');
  assert.ok(dist(pin1.at, { x: 50.5, y: 20 }) < 1e-3);
  const a = boardFrom('demo', 'array');
  assert.equal(a.tracks.length, b.tracks.length);
  assert.equal(a.pads.length, b.pads.length);
  assert.deepEqual(
    analyzeNet(a, 'CLK').findings.map((f) => f.message),
    analyzeNet(b, 'CLK').findings.map((f) => f.message),
  );
});

test('POURED fill is used as-is', () => {
  const pcb = [
    '["DOCTYPE","PCB","1.1"]',
    '["LAYER",1,"TOP","Top Layer",3]',
    '["LAYER",2,"BOTTOM","Bottom Layer",3]',
    '["LAYER_PHYS",50,"FR4",59,4.5,0.02]',
    '["LAYER",50,"SUBSTRATE","Core",3]',
    '["POUR","p1",0,"GND",2,10,"g",1,[0,0,"L",1000,0,1000,1000,0,1000],["SOLID",0],0]',
    '["POURED","f1","p1",0,1,[[0,0,"L",1000,0,1000,1000,0,1000],[400,400,"L",600,400,600,600,400,600]]]',
  ].join('\n');
  const b = parseEasyEdaPcb({ pcb });
  assert.ok(Math.abs(b.stackup.dielectrics[0].thicknessMm - 59 * 0.0254) < 1e-9, 'mil thickness');
  const rc = buildReferenceCopper(b, { clearance: 0.2 });
  const gnd = rc.get(2)!.byNet.get('GND')!;
  const mm = 25.4;
  assert.ok(Math.abs(area(gnd) - (mm * mm - (mm / 5) ** 2)) < 0.01);
});

// Findings read off the copper (gaps, via returns, loop closures) are exact. The ones about the
// drawn return (detours, its layer changes, its length) move with harmless solver changes, so
// the return itself is checked instead: unbroken, and changing layer only at a ground via.
const design = (an: Analysis) => an.findings.filter((f) => !f.kind.startsWith('return-')).map((f) => `${f.severity}:${f.kind}`);
function assertReturnSound(b: Board, an: Analysis) {
  const tr = an.returnPath.traces;
  assert.ok(tr.length > 0, 'a return is drawn');
  for (let i = 1; i < tr.length; i++) {
    const a = tr[i - 1].pts[tr[i - 1].pts.length - 1];
    const s = tr[i].pts[0];
    assert.ok(dist(a, s) <= 0.5, `return broken between (${a.x.toFixed(2)}, ${a.y.toFixed(2)}) and (${s.x.toFixed(2)}, ${s.y.toFixed(2)})`);
    if (tr[i].layer !== tr[i - 1].layer)
      assert.ok(b.vias.some((v) => isGroundNet(v.net) && dist(v.at, s) <= 0.6) || b.pads.some((p) => !!p.net && isGroundNet(p.net) && dist(p.at, s) <= 0.6), `layer change at (${s.x.toFixed(2)}, ${s.y.toFixed(2)}) with no ground via`);
  }
}

test('demo board: slot, split, coverage and via findings', () => {
  const b = boardFrom('demo', 'object');
  const an = analyzeNet(b, 'CLK');
  assert.deepEqual(design(an), ['error:slot-crossing', 'ok:band-coverage', 'error:split-crossing', 'warn:via-return', 'warn:via-return', 'ok:loop-closure', 'ok:loop-closure']);
  // With no stitching via near the signal vias, the return leaves the slotted plane through the
  // one ground via off the trace: one plane change at least, each at a ground via.
  assertReturnSound(b, an);
  assert.ok(an.findings.some((f) => f.kind === 'return-via' && f.severity === 'warn'), 'the far return via is a warning');
  const slot = an.chains.flatMap((c) => c.gaps).find((g) => g.kind === 'slot')!;
  assert.ok(Math.abs(slot.detour!.extraLength - 15.8) < 0.2);
  assert.ok(Math.abs(slot.detour!.loopArea - 12.8) < 0.3);
  const [v1, v2] = an.vias;
  assert.equal(v1.transitions[0].kind, 'stitching-via');
  assert.equal(v2.transitions[0].kind, 'decap');
  assert.equal(v2.transitions[0].target!.label, 'C2');
});

test('fixed board: only the bridged split remains', () => {
  const b = boardFrom('fixed', 'object');
  const an = analyzeNet(b, 'CLK');
  assert.deepEqual(design(an), ['warn:split-crossing', 'ok:via-return', 'ok:via-return', 'ok:loop-closure', 'ok:loop-closure']);
  // Inner1 under the Top runs. Under the Bottom run Inner2 is split partway: dropping to it means
  // a hop at the via beside the first signal via and another at C3's via, 3.4 mm off the trace,
  // about as much loop as staying on Inner1 (1 mm farther) the whole way. Looking three legs
  // ahead the search sees both and stays on Inner1; changes of plane happen only at ground vias.
  assertReturnSound(b, an);
  const id = (n: string) => b.stackup.copper.find((l) => l.name === n)!.id;
  const used = new Set(an.returnPath.traces.map((t) => t.layer));
  assert.ok(used.has(id('Inner1')), `return layers ${[...used]}`);
});

test('demo board: the return path runs under the trace, around the slot, and hops off the plane', () => {
  const b = boardFrom('demo', 'object');
  const an = analyzeNet(b, 'CLK');
  const rp = an.returnPath;
  const layer = (n: string) => b.stackup.copper.find((l) => l.name === n)!.id;
  // The nearest inner plane under the trace, and the top layer where the path meets a ground pad.
  const layers = [...new Set(rp.traces.map((t) => t.layer))];
  assert.ok(layers.includes(layer('Inner1')), `return layers ${layers}`);
  assert.ok(rp.length > 20, `return length ${rp.length}`);
  // The detour round the slot is on Inner1. A walk of under a millimetre round a signal via's
  // antipad is drawn as a detour too, on whichever plane the return passes the via in.
  const len = (pts: { x: number; y: number }[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
  for (const t of rp.traces.filter((x) => x.detour && len(x.pts) > 2)) assert.equal(t.layer, layer('Inner1'));
  // Layer changes are the solved vias, not a second line. A pin is a dot on the ground pad.
  assert.ok(rp.jumps.every((j) => j.kind === 'pin' || j.kind === 'supply'));
  for (const j of rp.jumps.filter((x) => x.kind === 'pin')) assert.ok(Math.abs(j.distance - 3.16) < 0.01);
});

test('2-layer coplanar return: drawn beside the trace; parts without a ground pad are reported', async () => {
  const { buildTwoLayerEpro } = await import('../src/synth/make-2layer-board.js');
  const files = unzipSync(buildTwoLayerEpro('coplanar'));
  let pcb = '';
  const footprints = new Map<string, string>();
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('.epcb')) pcb = strFromU8(data);
    if (name.endsWith('.efoo')) footprints.set(name.split('/').pop()!.split('.')[0], strFromU8(data));
  }
  const b = parseEasyEdaPcb({ pcb, footprints });
  const an = analyzeNet(b, 'CLK');
  const plane = an.returnPath.traces.filter((t) => !t.detour);
  assert.ok(plane.length >= 1);
  // CLK runs along y = 10. The least-area return follows it, on the pour under it or in the pour beside it.
  const ys = plane.flatMap((t) => t.pts.filter((p) => p.x > 15 && p.x < 50).map((p) => p.y - 10));
  assert.ok(ys.length && ys.every((d) => Math.abs(d) < 0.8), `return stays with the trace: ${ys}`);
  // Unbroken: the pieces (the detour round the break in the pour included) meet end to end.
  const pieces = an.returnPath.traces.filter((t) => t.signalLayer === plane[0].signalLayer);
  const ends = pieces.flatMap((t) => [t.pts[0], t.pts[t.pts.length - 1]]);
  const loose = ends.filter((e) => ends.filter((f) => Math.hypot(e.x - f.x, e.y - f.y) < 0.2).length < 2);
  assert.equal(loose.length, 2, `one line with two ends: ${JSON.stringify(loose)}`);
  assert.ok(Math.min(...loose.map((e) => e.x)) < 15 && Math.max(...loose.map((e) => e.x)) > 50, 'from end to end of the trace');
  assert.deepEqual(an.findings.filter((f) => f.kind === 'loop-closure').map((f) => f.severity), ['warn', 'warn']);
});

test('driver loop: the rising edge returns through the nearest decap into the driver supply pin', () => {
  const b = boardFrom('demo', 'object');
  const an = analyzeNet(b, 'CLK', { drivers: ['U1'] });
  const f = an.findings.filter((x) => x.kind === 'driver-loop');
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'ok', 'the supply side is a small fraction of the trace');
  assert.match(f[0].message, /into U1 pad 2 \(GND\); the rising edge through decap C1 into U1 pad 3 \(3V3\), [\d.]+ mm from the supply pin/);
  const supply = an.returnPath!.jumps.filter((j) => j.kind === 'supply');
  assert.equal(supply.length, 2, 'ground pin → decap, decap → supply pin');
  assert.deepEqual(an.returnPath!.drivers.map((d) => d.decap?.component.designator), ['C1']);
  const strict = analyzeNet(b, 'CLK', { drivers: ['U1'], driverDecap: { good: 4, warn: 6 } });
  assert.equal(strict.findings.find((x) => x.message.startsWith('U1 (driver)'))!.severity, 'ok', 'the grade is the fraction of the trace');
  assert.ok(!analyzeNet(b, 'CLK').findings.some((x) => x.message.includes('(driver)')), 'no driver, no driver loop');
});

test('driver guess from pin names: a named output wins, a bus driven from either end stays a question', () => {
  const b = boardFrom('demo', 'object');
  const ic = (d: string) => b.components.find((c) => c.designator === d)!.id;
  const sig = (d: string) => b.pads.find((p) => p.net === 'CLK' && p.componentId === ic(d))!;
  const none = guessDrivers(b, 'CLK');
  assert.deepEqual([none.candidates.map((c) => c.designator), none.confident], [['U1', 'U2'], false], 'no pin names');
  sig('U1').pinName = 'USART1_TX';
  sig('U2').pinName = 'RXD';
  assert.deepEqual([guessDrivers(b, 'CLK').drivers, guessDrivers(b, 'CLK').confident], [['U1'], true]);
  assert.equal(pinRole('SDA/MOSI').role, 'bidirectional', 'a shared pin is not taken as a driver');
  for (const x of [...b.pads, ...b.tracks]) if (x.net === 'CLK') x.net = 'I2C_SDA';
  assert.equal(guessDrivers(b, 'I2C_SDA').confident, false, 'an I2C net is driven from either end whatever the pins say');
});
