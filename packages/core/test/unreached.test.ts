// A return that cannot reach part of the trace: the ground copper under it does not join the driver
// end. Before 0.1.127 the solver skipped the stretch it could not reach and the score lost nothing,
// so two separate ground islands scored like a solid plane (67 here) while the same islands joined
// by a narrow bridge scored 6.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, checkReturn, findingsOf, rect, type Board, type Component, type Pad, type Paths, type Track } from '../src/index.js';

const W = 40;
const H = 20;
const solid: Paths = [rect(W / 2, H / 2, W, H)];
const islands: Paths = [rect(8, 10, 16, 20), rect(32, 10, 16, 20)];
/** The same islands, joined along the top edge. */
const bridged: Paths = [...islands, rect(20, 18.5, 8, 3)];
const driverEndOnly: Paths = [rect(5, 10, 10, 20)];

const pad = (id: string, net: string, layer: number, x: number, y: number, comp: string, pinName?: string): Pad => ({
  id, net, layer, number: id, at: { x, y }, shape: [rect(x, y, 1, 1)], holeDiameter: 0, componentId: comp, ...(pinName ? { pinName } : {}),
});

/** U1 (TX) drives SIG on L1 from (3,10) to the far part at (37,10); GND is poured on L2. */
function board(ground: Paths, o: { far?: 'U2' | 'J1'; tracks?: Track[]; pads?: Pad[]; comps?: Component[] } = {}): Board {
  const far = o.far ?? 'U2';
  const copper = [1, 2].map((id, i) => ({ id, name: `L${id}`, index: i, z: i * 0.2, thicknessMm: 0.035 }));
  // J1 is a connector carrying SIG off the board, with no ground pin.
  const farPads = far === 'U2'
    ? [pad('b', 'SIG', 1, 37, 10, 'u2', 'RX'), pad('bg', 'GND', 2, 37, 12, 'u2', 'GND'), pad('bx', 'NC2', 1, 37, 8, 'u2')]
    : [pad('b', 'SIG', 1, 37, 10, 'u2', '1'), pad('bx', 'NC2', 1, 37, 8, 'u2', '2'), pad('by', 'NC3', 1, 37, 6, 'u2', '3')];
  return {
    outline: solid,
    stackup: { copper, dielectrics: [{ name: 'd', thicknessMm: 0.2 }] },
    nets: ['SIG', 'GND'],
    tracks: o.tracks ?? [{ id: 't', net: 'SIG', layer: 1, a: { x: 3, y: 10 }, b: { x: 37, y: 10 }, width: 0.25 }],
    vias: [],
    pads: [pad('a', 'SIG', 1, 3, 10, 'u1', 'TX'), pad('ag', 'GND', 2, 3, 12, 'u1', 'GND'), ...farPads, ...(o.pads ?? [])],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['a', 'ag'] },
      { id: 'u2', designator: far, at: { x: 37, y: 10 }, rotation: 0, layer: 1, padIds: farPads.map((p) => p.id) },
      ...(o.comps ?? []),
    ],
    pours: [{ id: 'g', net: 'GND', layer: 2, name: 'GND', priority: 0, outline: ground, poured: ground }],
    keepouts: [],
    warnings: [],
  };
}

function check(b: Board) {
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  return { an, check: checkReturn(b, an, { driver: 'U1', edge: 'normal', drive: 'open-drain' }) };
}

test('ground islands that do not join the two ends: the trace past the driver island has no return, and it costs', () => {
  const solidCheck = check(board(solid)).check;
  const { an, check: apart } = check(board(islands));
  const joined = check(board(bridged)).check;
  assert.equal(solidCheck.unreached, undefined);
  assert.equal(joined.unreached, undefined, 'joined round the edge: a detour, not unreached');
  assert.equal(apart.unreached?.length, 1);
  const u = apart.unreached![0];
  assert.deepEqual([u.grade, u.part], ['flag', 'U2']);
  assert.ok(u.lengthMm > 30, `unreached ${u.lengthMm}`);
  assert.match(u.text, /^No ground path under [\d.]+ mm of the trace to U2: the ground copper does not join it to the driver end$/);
  // Not joined is no better than joined by the long way round, and far worse than a solid plane.
  assert.ok(apart.score <= joined.score + 2 && apart.score < solidCheck.score - 50, `apart ${apart.score} joined ${joined.score} solid ${solidCheck.score}`);
  assert.ok(apart.terms.some((t) => t.kind === 'unreached' && t.coef > 15));
  assert.ok(findingsOf(apart).some((f) => f.type === 'no return' && f.grade === 'flag'));
  assert.ok(an.findings.some((f) => f.kind === 'return-path' && f.severity === 'error' && /does not join the two ends under [\d.]+ mm/.test(f.message)));
});

test('no ground near the far end: the stretch to it is unreached', () => {
  const { check: c } = check(board(driverEndOnly));
  assert.equal(c.unreached?.[0].grade, 'flag');
  assert.ok(c.score < 20, `score ${c.score}`);
});

test('a connector with no ground pin at either end closes the loop off the board: reported, not charged', () => {
  const { check: c } = check(board(islands, { far: 'J1' }));
  assert.equal(c.unreached?.[0].grade, 'unknown');
  assert.match(c.unreached![0].text, /J1 has no ground pin, so the loop closes off the board/);
  assert.equal(c.terms.find((t) => t.kind === 'unreached'), undefined);
  // The same connector as the driver (the stretch starts at its pin).
  const b = board(islands);
  b.components[0] = { ...b.components[0], designator: 'J2' };
  b.pads = b.pads.filter((p) => p.id !== 'ag');
  b.components[0].padIds = ['a'];
  b.pads.push(pad('a2', 'NC1', 1, 3, 8, 'u1', '2'), pad('a3', 'NC4', 1, 3, 6, 'u1', '3'));
  b.components[0].padIds.push('a2', 'a3');
  const an = analyzeNet(b, 'SIG', { drivers: ['J2'] });
  const j = checkReturn(b, an, { driver: 'J2', edge: 'normal', drive: 'open-drain' });
  assert.ok(j.unreached?.every((x) => x.grade === 'unknown'), JSON.stringify(j.unreached?.map((x) => x.grade)));
  assert.equal(j.terms.find((t) => t.kind === 'unreached'), undefined);
});

test('a branch over a separate island is unreached; the main run over the driver\'s ground is not', () => {
  // Ground: one plane under the main run (y 4..20), and a separate island under a branch to U3 (y 0..3).
  const ground: Paths = [rect(W / 2, 12, W, 16), rect(20, 1.5, 10, 3)];
  const tracks: Track[] = [
    { id: 't', net: 'SIG', layer: 1, a: { x: 3, y: 10 }, b: { x: 37, y: 10 }, width: 0.25 },
    { id: 'br', net: 'SIG', layer: 1, a: { x: 20, y: 10 }, b: { x: 20, y: 1.5 }, width: 0.25 },
  ];
  const b = board(ground, {
    tracks,
    pads: [pad('c', 'SIG', 1, 20, 1.5, 'u3', 'RX'), pad('cg', 'GND', 2, 22, 1.5, 'u3', 'GND'), pad('cx', 'NC3', 1, 18, 1.5, 'u3')],
    comps: [{ id: 'u3', designator: 'U3', at: { x: 20, y: 1.5 }, rotation: 0, layer: 1, padIds: ['c', 'cg', 'cx'] }],
  });
  const { check: c } = check(b);
  assert.equal(c.unreached?.length, 1, JSON.stringify(c.unreached));
  const u = c.unreached![0];
  assert.equal(u.part, 'U3');
  assert.ok(u.lengthMm < 9 && u.lengthMm > 1, `branch stretch ${u.lengthMm}`);
  // Charged by its share of the trace, so less than a whole trace unreached.
  const term = c.terms.find((t) => t.kind === 'unreached')!;
  assert.ok(term.coef > 1 && term.coef < 10, `coef ${term.coef}`);
});
