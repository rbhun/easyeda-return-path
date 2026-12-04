import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { analyzeNet, assignChokes, checkReturn, loopHintsOf, chokeBreakdown, withoutChokes, dropCheck, guessDrive, guessEdge, rect, viewOf, withProps, worseEnd, type Analysis, type Board, type NetCheck, type Pad, type Path } from '../src/index.js';

const TOP = 1;
const BOT = 2;

function bare(forward: Path, ret: Path, h = 1.6): { board: Board; analysis: Analysis } {
  const board: Board = {
    outline: [rect(20, 0, 50, 20)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top', index: 0, z: 0, thicknessMm: 0.035 },
        { id: BOT, name: 'Bottom', index: 1, z: h, thicknessMm: 0.035 },
      ],
      dielectrics: [{ name: 'core', thicknessMm: h }],
    },
    nets: ['SIG', 'GND', 'OTHER'],
    tracks: [
      { id: 't', net: 'SIG', layer: TOP, a: forward[0], b: forward[forward.length - 1], width: 0.2 },
      { id: 'o', net: 'OTHER', layer: BOT, a: { x: 14, y: 1.2 }, b: { x: 16, y: 1.2 }, width: 0.2 },
    ],
    vias: [],
    pads: [],
    components: [],
    pours: [],
    keepouts: [],
    warnings: [],
  };
  const analysis = {
    net: 'SIG',
    chains: [{
      chain: { net: 'SIG', layer: TOP, pts: forward, trackIds: ['t'] },
      ref: { layer: BOT, h },
      refNets: ['GND'],
      band: [],
      bandUncovered: [],
      half: [],
      coverage: [],
      thin: [],
      gaps: [],
      quietGaps: [],
    }],
    returnPath: {
      traces: [{ layer: BOT, signalLayer: TOP, pts: ret }],
      jumps: [],
      drivers: [],
      marks: [],
      transitions: [],
      length: 0,
    },
  } as unknown as Analysis;
  return { board, analysis };
}

test('edge class and drive type are guessed from the name', () => {
  assert.equal(guessEdge('SCK'), 'fast');
  assert.equal(guessEdge('BCLK'), 'fast');
  assert.equal(guessEdge('WCLK'), 'fast');
  assert.equal(guessEdge('CS'), 'normal');
  assert.equal(guessEdge('MOSI'), 'normal');
  assert.equal(guessEdge('RAD_RX'), 'slow');
  assert.equal(guessEdge('SCL'), 'slow');
  assert.equal(guessEdge('nRESET'), 'slow');
  const board = bare([{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 0, y: 0 }, { x: 10, y: 0 }]).board;
  board.components = [{ id: 'r1', designator: 'R1', at: { x: 1, y: 1 }, rotation: 0, layer: TOP, padIds: ['a', 'b'] }];
  const pad = (id: string, net: string, x: number): Pad => ({ id, net, layer: TOP, number: '1', at: { x, y: 1 }, shape: [], holeDiameter: 0, componentId: 'r1' });
  board.pads = [pad('a', 'INT', 0), pad('b', '3V3', 2)];
  assert.equal(guessDrive(board, 'INT'), 'open-drain');
  assert.equal(guessDrive(board, 'CS'), 'push-pull');
  board.pads = [pad('a', 'GPIO1', 0), pad('b', '3V3', 2)];
  assert.equal(guessDrive(board, 'GPIO1'), 'open-drain');
});

test('an offset of a few millimetres is a note, and a small one is only a tick', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  // h = 1.6 mm: the excursion counts the filament separation beyond h, hypot(d, h) − h. A 1.2 mm
  // offset adds 0.4 mm of a 1.6 mm loop and is not one; 2.5 mm is.
  const noted: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2.5 }, { x: 20, y: 2.5 }, { x: 20, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, noted);
  const check = checkReturn(board, analysis, { edge: 'normal', drive: 'push-pull' });
  assert.equal(check.excursions.length, 1);
  assert.equal(check.excursions[0].grade, 'note');
  assert.ok(check.excursions[0].dA > 8 && check.excursions[0].dA < 20, `dA ${check.excursions[0].dA}`);
  assert.equal(check.excursions[0].blocker, 'OTHER');
  assert.ok(check.rW < 0.25, `r_w ${check.rW}`);
  assert.equal(check.score, Math.round(100 / (1 + check.rW)));
  assert.ok(check.kept.some((t) => t.pts.some((p) => p.y > 1)), 'a note keeps its detour');

  const minor: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 1.5 }, { x: 12, y: 1.5 }, { x: 12, y: 0 }, { x: 40, y: 0 }];
  const small = bare(forward, minor);
  const m = checkReturn(small.board, small.analysis, { edge: 'normal', drive: 'open-drain' });
  assert.equal(m.excursions.length, 1);
  assert.equal(m.excursions[0].grade, 'minor');
  assert.ok(m.excursions[0].tick, 'a tick on the forward trace');
  assert.ok(m.kept.every((t) => t.pts.every((p) => p.y < 0.2)), 'the minor detour is not drawn');
});

test('a return via far from the signal via is a missing via, and a long ground lead is flagged', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 30, y: 0 }];
  const ret: Path = [{ x: 0, y: -8 }, { x: 0, y: 0 }, { x: 30, y: 0 }];
  const { board, analysis } = bare(forward, ret);
  board.components = [
    { id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'v'] },
  ];
  const pad = (id: string, net: string, at: { x: number; y: number }, pin: string): Pad => ({
    id, net, layer: TOP, number: pin, at, shape: [rect(at.x, at.y, 0.5, 0.5)], holeDiameter: 0, componentId: 'u1', pinName: pin,
  });
  board.pads = [pad('s', 'SIG', { x: 0, y: 0 }, 'OUT'), pad('g', 'GND', { x: 0, y: -8 }, 'GND'), pad('v', '3V3', { x: 2, y: 0 }, 'VDD')];
  board.vias = [
    { id: 'sv', net: 'SIG', at: { x: 15, y: 3.2 }, drill: 0.3, diameter: 0.6, stitching: false },
    { id: 'gv', net: 'GND', at: { x: 15, y: 6 }, drill: 0.3, diameter: 0.6, stitching: true },
  ];
  analysis.returnPath.transitions = [{ at: { x: 15, y: 6 }, fromLayer: TOP, toLayer: BOT, distance: 6 }];
  const check = checkReturn(board, analysis, { driver: 'U1', edge: 'normal', drive: 'open-drain' });
  const hop = check.hops[0];
  assert.equal(check.hops.length, 1);
  assert.ok(hop.distance > check.h && hop.distance <= 3 * check.h, `via distance ${hop.distance}`);
  assert.equal(hop.grade, 'note');
  assert.equal(hop.fromSignalVia, true);
  assert.match(check.terms.find((t) => t.kind === 'transition')!.fix, /within ~4\.8 mm/);
  board.vias = board.vias.filter((v) => v.net !== 'SIG');
  const far = checkReturn(board, analysis, { driver: 'U1', edge: 'normal', drive: 'open-drain' });
  assert.equal(far.hops.length, 0, 'no signal via, so the return via is not a layer transition');
  const gnd = check.closures.find((c) => c.kind === 'gnd');
  assert.ok(gnd && gnd.grade === 'flag' && /no ground via/.test(gnd.text), JSON.stringify(gnd));
  assert.ok(check.closures.some((c) => c.kind === 'vdd' && c.grade === 'flag'), 'the missing decap is recorded');
  const pushed = withProps(check, { drive: 'push-pull' });
  assert.ok(pushed.score < check.score, 'open-drain does not pay for the supply loop; push-pull does');
});

test('a via on the closure lead is not also a layer transition', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 30, y: 0 }];
  const ret: Path = [{ x: 0, y: -6 }, { x: 0, y: 0 }, { x: 30, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [{ id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'v'] }];
  const pad = (id: string, net: string, at: { x: number; y: number }, pin: string): Pad => ({
    id, net, layer: TOP, number: pin, at, shape: [], holeDiameter: 0, componentId: 'u1', pinName: pin,
  });
  const gndPad = pad('g', 'GND', { x: 0, y: -6 }, 'GND');
  gndPad.shape = [rect(0, -4.5, 2, 4)];
  board.pads = [pad('s', 'SIG', { x: 0, y: 0 }, 'OUT'), gndPad, pad('v', '3V3', { x: 1, y: 0 }, 'VDD')];
  board.vias = [
    { id: 'sv', net: 'SIG', at: { x: 15, y: 0 }, drill: 0.3, diameter: 0.6, stitching: false },
    { id: 'rv', net: 'GND', at: { x: 15, y: 1.5 }, drill: 0.3, diameter: 0.6, stitching: true },
    { id: 'cv', net: 'GND', at: { x: 0, y: -3 }, drill: 0.3, diameter: 0.6, stitching: true },
  ];
  analysis.returnPath.transitions = [
    { at: { x: 0, y: -3 }, fromLayer: TOP, toLayer: BOT, distance: 0 },
    { at: { x: 15, y: 1.5 }, fromLayer: TOP, toLayer: BOT, distance: 1.5 },
  ];
  const check = checkReturn(board, analysis, { driver: 'U1', edge: 'fast', drive: 'open-drain' });
  assert.equal(check.hops.length, 1);
  assert.ok(Math.abs(check.hops[0].at.x - 15) < 0.01, `hop at ${check.hops[0].at.x}`);
  assert.match(check.terms.find((t) => t.kind === 'transition')!.fix, /within ~1\.0 mm/);
  const gnd = check.closures.find((c) => c.kind === 'gnd');
  assert.ok(gnd && gnd.length < 4 && gnd.grade === 'ok', JSON.stringify(gnd));
});

test('the ground via in the exposed pad closes the loop, graded against the trace length', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  const ret: Path = [{ x: 0, y: -8 }, { x: 0, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [{ id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'e', 'v'] }];
  const pad = (id: string, net: string, at: { x: number; y: number }, pin: string): Pad => ({
    id, net, layer: TOP, number: pin, at, shape: [], holeDiameter: 0, componentId: 'u1', pinName: pin,
  });
  const ep = pad('e', 'GND', { x: 1.5, y: -1 }, 'EP');
  ep.shape = [rect(1.5, -1, 3, 3)];
  board.pads = [pad('s', 'SIG', { x: 0, y: 0 }, 'OUT'), pad('g', 'GND', { x: 0, y: -8 }, 'GND'), ep, pad('v', '3V3', { x: 0.4, y: 0.5 }, 'VDD')];
  board.vias = [
    { id: 'ep', net: 'GND', at: { x: 1.2, y: -0.6 }, drill: 0.3, diameter: 0.6, stitching: false },
    { id: 'far', net: 'GND', at: { x: 0, y: -7.5 }, drill: 0.3, diameter: 0.6, stitching: true },
  ];
  const check = checkReturn(board, analysis, { driver: 'U1', edge: 'fast', drive: 'push-pull' });
  const gnd = check.closures.find((c) => c.kind === 'gnd');
  assert.ok(gnd && gnd.length < 2.5, `closure followed the far pad: ${gnd?.length}`);
  assert.equal(gnd!.grade, 'ok');
  assert.equal(check.closures.find((c) => c.kind === 'vdd')?.grade, 'flag');
});

test('a decap at another pin of the same rail counts: the rail pins are bonded together inside', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [
    { id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'va', 'vb'] },
    { id: 'c1', designator: 'C1', at: { x: 9, y: 0 }, rotation: 0, layer: TOP, padIds: ['ca', 'cb'] },
  ];
  const pad = (id: string, net: string, at: { x: number; y: number }, pin: string, comp: string): Pad => ({
    id, net, layer: TOP, number: pin, at, shape: [], holeDiameter: 0, componentId: comp, pinName: pin,
  });
  board.pads = [
    pad('s', 'SIG', { x: 0, y: 0 }, 'SCK', 'u1'),
    pad('g', 'GND', { x: 0, y: -1 }, 'GND', 'u1'),
    pad('va', '3V3', { x: 0.3, y: 0.3 }, 'VDD', 'u1'),
    pad('vb', '3V3', { x: 8, y: 0 }, 'VDD', 'u1'),
    pad('ca', '3V3', { x: 8.4, y: 0.4 }, '1', 'c1'),
    pad('cb', 'GND', { x: 9.2, y: 0.4 }, '2', 'c1'),
  ];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -0.8 }, drill: 0.2, diameter: 0.4, stitching: true }];
  const check = checkReturn(board, analysis, { driver: 'U1', edge: 'normal', drive: 'push-pull' });
  const vdd = check.closures.find((c) => c.kind === 'vdd');
  // C1 sits beside VDD pin vb, 8 mm from the signal pin. U2 on the R-Com board had C53 beside
  // 3V3 pin 6 and was scored against pin 30 instead (5.3 mm, -60).
  assert.ok(vdd && vdd.length < 1, `decap length ${vdd?.length}`);
  assert.equal(vdd!.grade, 'ok');
  assert.match(vdd!.text, /C1/);
});

test('a via already on the ground pad is not a missing via, and the decap note stays', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  const ret: Path = [{ x: 0, y: -3 }, { x: 0, y: 0 }, { x: 10, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [
    { id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'v'] },
    { id: 'c1', designator: 'C1', at: { x: 3, y: 1 }, rotation: 0, layer: TOP, padIds: ['ca', 'cb'] },
  ];
  const pad = (id: string, net: string, at: { x: number; y: number }, pin: string, comp: string): Pad => ({
    id, net, layer: TOP, number: pin, at, shape: [], holeDiameter: 0, componentId: comp, pinName: pin,
  });
  const gndPad = pad('g', 'GND', { x: 0, y: -6 }, 'GND', 'u1');
  gndPad.shape = [rect(0, -4.5, 2, 4)];
  board.pads = [
    pad('s', 'SIG', { x: 0, y: 0 }, 'OUT', 'u1'),
    gndPad,
    pad('v', '3V3', { x: 0.2, y: 0.2 }, 'VDD', 'u1'),
    // 4 mm from the supply pin: past the 3 mm that is always fine, so still a note on a 10 mm trace.
    pad('ca', '3V3', { x: 4.2, y: 0.5 }, '1', 'c1'),
    pad('cb', 'GND', { x: 4.2, y: 1.2 }, '2', 'c1'),
  ];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -3 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { driver: 'U1', edge: 'normal', drive: 'push-pull' });
  const gnd = check.closures.find((c) => c.kind === 'gnd');
  const vdd = check.closures.find((c) => c.kind === 'vdd');
  // The via sits in the ground pad. The 3 mm is the signal pin to that pad, not a via to add.
  assert.equal(gnd?.grade, 'ok', JSON.stringify(gnd));
  assert.ok(!check.terms.some((t) => t.kind === 'closure' && /add a GND via/.test(t.fix)), 'no advice to add a via');
  assert.equal(vdd?.grade, 'note', JSON.stringify(vdd));
});

test('a ground via 100 mil outside a large pad is the closure', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [{ id: 'x1', designator: 'X1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g'] }];
  const signal: Pad = {
    id: 's', net: 'SIG', layer: TOP, number: '1', at: { x: 0, y: 0 }, shape: [rect(0, 0, 1.2, 1.6)], holeDiameter: 0, componentId: 'x1', pinName: 'OSC',
  };
  // 6 × 4 mm pad. Its near edge is 2 mm from the centre. The via is 100 mil past that edge.
  const gnd: Pad = {
    id: 'g', net: 'GND', layer: TOP, number: '2', at: { x: 0, y: -4 }, shape: [rect(0, -4, 6, 4)], holeDiameter: 0, componentId: 'x1', pinName: 'GND',
  };
  board.pads = [signal, gnd];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -8.54 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { driver: 'X1', edge: 'fast', drive: 'push-pull' });
  const closure = check.closures.find((c) => c.kind === 'gnd');
  assert.ok(closure && !/no ground via/.test(closure.text), JSON.stringify(closure));
  assert.equal(closure!.grade, 'ok');
  assert.ok(check.score >= 90, `score ${check.score}`);
});

test('a via on the ground pin is not scored as far from the signal pin', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 16, y: 0 }];
  const ret: Path = [{ x: 0, y: -5.9 }, { x: 0, y: 0 }, { x: 16, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [{ id: 'u12', designator: 'U12', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g'] }];
  const gnd: Pad = {
    id: 'g', net: 'GND', layer: TOP, number: '8', at: { x: 0, y: -5.9 }, shape: [rect(0, -5.9, 0.8, 1.2)], holeDiameter: 0, componentId: 'u12', pinName: 'GND',
  };
  board.pads = [
    { id: 's', net: 'SIG', layer: TOP, number: '7', at: { x: 0, y: 0 }, shape: [rect(0, 0, 0.4, 1.2)], holeDiameter: 0, componentId: 'u12', pinName: 'OSC' },
    gnd,
  ];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -5.9 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { driver: 'U12', edge: 'fast', drive: 'push-pull' });
  const closure = check.closures.find((c) => c.kind === 'gnd');
  assert.equal(closure?.grade, 'ok', JSON.stringify(closure));
  assert.match(closure?.text ?? '', /at the ground pad/);
  assert.ok(!check.terms.some((t) => /add a GND via/.test(t.fix)));
  assert.ok(check.score >= 90, `score ${check.score}`);
});

test('a crystal with no ground pad closes on a ground via within 100 mil of the signal pad', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 16, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 16, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.21);
  board.components = [{ id: 'x1', designator: 'X1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['osc'] }];
  // The pad copper ends at y = -4. A via 0.9 mm past that edge is inside the 100 mil allowance.
  board.pads = [{ id: 'osc', net: 'SIG', layer: TOP, number: '2', at: { x: 0, y: 0 }, shape: [rect(0, 0, 6, 8)], holeDiameter: 0, componentId: 'x1', pinName: 'OSC2' }];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -4.9 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { driver: 'X1', edge: 'fast', drive: 'push-pull' });
  const gnd = check.closures.find((c) => c.kind === 'gnd');
  assert.equal(gnd?.grade, 'ok', JSON.stringify(gnd));
  assert.match(gnd?.text ?? '', /beside the pad/);
  assert.ok(!check.terms.some((t) => /no ground via|add a GND via/.test(`${t.text} ${t.fix}`)));
  assert.ok(check.score >= 90, `score ${check.score}`);
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -12 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const far = checkReturn(board, analysis, { driver: 'X1', edge: 'fast', drive: 'push-pull' });
  assert.match(far.closures.find((c) => c.kind === 'gnd')?.text ?? '', /no ground via/);
});

test('the closure lead is not an extra loop when the net has no named driver', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  const ret: Path = [{ x: 0, y: -1.5 }, { x: 0, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.21);
  analysis.returnPath.closureAt = { x: 0, y: -1.5 };
  board.components = [{ id: 'u2', designator: 'U2', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s'] }];
  board.pads = [{ id: 's', net: 'SIG', layer: TOP, number: '2', at: { x: 0, y: 0 }, shape: [rect(0, 0, 0.4, 0.6)], holeDiameter: 0, componentId: 'u2', pinName: 'BCLK' }];
  const check = checkReturn(board, analysis, { edge: 'fast', drive: 'push-pull' });
  assert.ok(!check.terms.some((t) => t.coef > 0), check.terms.map((t) => t.text).join('; '));
  assert.ok(check.score >= 90, `score ${check.score}`);
  const jog: Path = [{ x: 0, y: -1.5 }, { x: 0, y: 0 }, { x: 16, y: 0 }, { x: 18, y: 2 }, { x: 24, y: 2 }, { x: 26, y: 0 }, { x: 40, y: 0 }];
  const mid = bare(forward, jog, 0.21);
  mid.analysis.returnPath.closureAt = { x: 0, y: -1.5 };
  mid.board.components = board.components;
  mid.board.pads = board.pads;
  const flagged = checkReturn(mid.board, mid.analysis, { edge: 'fast', drive: 'push-pull' });
  assert.ok(flagged.terms.some((t) => t.coef > 0 && /leaves the trace/.test(t.text)), flagged.terms.map((t) => `${t.coef} ${t.text}`).join('; '));
});

test('the closure lead across a package is not an extra loop when no driver is named', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  const ret: Path = [{ x: 0, y: -8 }, { x: 0, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.21);
  analysis.returnPath.closureAt = { x: 0, y: -8 };
  board.components = [{ id: 'u12', designator: 'U12', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g'] }];
  board.pads = [
    { id: 's', net: 'SIG', layer: TOP, number: '7', at: { x: 0, y: 0 }, shape: [rect(0, 0, 0.4, 0.6)], holeDiameter: 0, componentId: 'u12', pinName: 'PC12' },
    { id: 'g', net: 'GND', layer: TOP, number: '8', at: { x: 0, y: -8 }, shape: [rect(0, -8, 0.6, 0.8)], holeDiameter: 0, componentId: 'u12', pinName: 'GND' },
  ];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -8 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { edge: 'normal', drive: 'push-pull' });
  assert.ok(!check.terms.some((t) => /detour|leaves the trace/.test(t.text)), check.terms.map((t) => t.text).join('; '));
  assert.ok(check.score >= 90, `score ${check.score}`);
  // The same via, with no ground pad of this part under it, is still a detour.
  const stray = bare(forward, ret, 0.21);
  stray.analysis.returnPath.closureAt = { x: 0, y: -8 };
  stray.board.components = [{ id: 'u12', designator: 'U12', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s'] }];
  stray.board.pads = [{ id: 's', net: 'SIG', layer: TOP, number: '7', at: { x: 0, y: 0 }, shape: [rect(0, 0, 0.4, 0.6)], holeDiameter: 0, componentId: 'u12', pinName: 'PC12' }];
  const far = checkReturn(stray.board, stray.analysis, { edge: 'normal', drive: 'push-pull' });
  assert.ok(far.terms.some((t) => t.coef > 0 && /leaves the trace|detour/.test(t.text)), far.terms.map((t) => t.text).join('; '));
});

test('a return that follows the trace is not a detour around the neighbour', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  // The trace jogs, and the return stays with it, 0.3 mm off, for a few millimetres.
  const ret: Path = [{ x: 0, y: 0 }, { x: 14, y: 0 }, { x: 16, y: 0.3 }, { x: 20, y: 0.3 }, { x: 22, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.15);
  board.nets = ['SIG', 'GND', 'WCLK'];
  board.tracks.push({ id: 'w', net: 'WCLK', layer: TOP, a: { x: 0, y: 0.55 }, b: { x: 40, y: 0.55 }, width: 0.15 });
  board.components = [{ id: 'u2', designator: 'U2', at: { x: 18, y: 0 }, rotation: 0, layer: TOP, padIds: [] }];
  const check = checkReturn(board, analysis, { edge: 'fast', drive: 'push-pull' });
  assert.ok(check.excursions.every((e) => e.shallow), check.excursions.map((e) => `${e.grade} ${e.dA.toFixed(2)} ${e.blocker ?? ''}`).join('; '));
  assert.ok(!check.terms.some((t) => t.coef > 0 && /WCLK|detour/.test(t.text)), check.terms.map((t) => t.text).join('; '));
  assert.ok(check.score >= 90, `score ${check.score}`);
  assert.ok(check.kept.some((t) => t.pts.some((p) => p.y > 0.2)), 'the following return stays drawn');
});

test('one via antipad under the trace is minor whatever its area', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 19, y: 0 }, { x: 20, y: 0.8 }, { x: 21, y: 0 }, { x: 40, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.vias = [{ id: 'v', net: 'GND', at: { x: 20, y: 0 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const check = checkReturn(board, analysis, { edge: 'fast', drive: 'push-pull' });
  assert.equal(check.excursions.length, 1);
  assert.equal(check.excursions[0].antipad, true);
  assert.equal(check.excursions[0].grade, 'minor');
  assert.ok(check.r < 0.01, `r ${check.r}`);
  assert.ok(check.score >= 90, `score ${check.score}`);
  const wide: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 12, y: 3 }, { x: 22, y: 3 }, { x: 24, y: 0 }, { x: 40, y: 0 }];
  const big = bare(forward, wide, 0.2);
  big.board.vias = [{ id: 'v', net: 'GND', at: { x: 16, y: 0 }, drill: 0.3, diameter: 0.6, stitching: true }];
  const flagged = checkReturn(big.board, big.analysis, { edge: 'fast', drive: 'push-pull' });
  assert.ok(flagged.excursions.some((e) => e.grade === 'flag' && !e.antipad), flagged.excursions.map((e) => e.grade).join(','));
});

test('a stretch outside ±h that never rejoins the trace is a solver error', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 16, y: 4 }];
  const { board, analysis } = bare(forward, ret);
  const check = checkReturn(board, analysis, { edge: 'slow', drive: 'push-pull' });
  assert.equal(check.excursions.length, 0);
  assert.ok(check.errors.length === 1, `errors ${check.errors.length}`);
  assert.ok(check.kept.every((t) => t.pts.every((p) => p.y < 2)), 'the stray end is not drawn in the layer colour');
});

test('two excursions through a neck narrower than h are one choke point', () => {
  const neck = [rect(12, 3, 6, 0.4)];
  const make = (net: string, y0: number): NetCheck => {
    const forward: Path = [{ x: 0, y: y0 }, { x: 30, y: y0 }];
    const ret: Path = [{ x: 0, y: y0 }, { x: 8, y: y0 }, { x: 10, y: 3 }, { x: 14, y: 3 }, { x: 16, y: y0 }, { x: 30, y: y0 }];
    const { board, analysis } = bare(forward, ret);
    analysis.net = net;
    analysis.chains[0].chain.net = net;
    return checkReturn(board, analysis, { edge: 'normal', drive: 'open-drain' });
  };
  const a = make('A', 0);
  const b = make('B', 6);
  assert.ok(a.excursions.length === 1 && b.excursions.length === 1);
  const board = bare([{ x: 0, y: 0 }, { x: 1, y: 0 }], [{ x: 0, y: 0 }, { x: 1, y: 0 }]).board;
  board.pours = [{ id: 'n', net: 'GND', layer: BOT, name: 'GND', priority: 1, outline: neck, poured: neck }];
  const [ca, cb] = assignChokes(board, [a, b]);
  assert.equal(ca.chokes.length, 1);
  assert.deepEqual(ca.chokes[0].nets.sort(), ['A', 'B']);
  assert.ok(ca.chokes[0].width < ca.h, `width ${ca.chokes[0].width}`);
  assert.ok(ca.score < a.score && cb.score < b.score, 'each net pays for the choke');
  // The score on each net's own copper is still there, with what the choke costs beside it.
  const k = chokeBreakdown(ca);
  assert.equal(k.scoreWithoutChokes, a.score, 'without chokes: the score the net has checked alone');
  assert.equal(withoutChokes(ca).score, a.score);
  assert.deepEqual(k.chokePoints.map((c) => c.nets), [['B']]);
  assert.ok(k.chokeDeductions.length === 1 && /Shares a narrow spot with B/.test(k.chokeDeductions[0].text));
  assert.deepEqual(chokeBreakdown(a), { chokePoints: [], chokeDeductions: [], scoreWithoutChokes: a.score });
  const view = viewOf([ca, cb]);
  assert.match(view.header, /^Return paths: \d+\/100 — (Good|Fair|Needs work)\. Worst: /);
});

test('the worse driver end is the net score', () => {
  const low = { score: 70, driver: 'U1', net: 'N' } as NetCheck;
  const high = { score: 95, driver: 'U2', net: 'N' } as NetCheck;
  const w = worseEnd([high, low]);
  assert.equal(w.score, 70);
  assert.deepEqual(w.also, [{ driver: 'U2', score: 95 }]);
});

const DONGLE = '/cursor/stores/bc-01a2143d-9758-74db-861f-6707c9e39ded/internal/boards/R-Com_dongle_2026-11-25-22-41_5690.epro2';

test('dongle CS and RAD_RX match the check', { skip: !existsSync(DONGLE) }, async () => {
  const { loadBoard } = await import('../../cli/src/easyeda/load.js');
  const board = loadBoard(DONGLE);
  // One gap used to mark the whole run as off the plane, so the walk beside the trace was
  // scored as extra loops. CS keeps the one gap that is really off the copper, about 4 mm²
  // around TIMER. The score stays in the 90s. Closure and the return vias add nothing more.
  const cs = checkReturn(board, analyzeNet(board, 'CS', { drivers: ['U12'] }), { driver: 'U12', edge: 'normal', drive: 'push-pull' });
  assert.equal(cs.driver, 'U12');
  assert.ok(!cs.excursions.some((e) => e.grade === 'flag'), cs.excursions.map((e) => `${e.grade} ${e.dA.toFixed(1)}`).join(', '));
  const notes = cs.excursions.filter((e) => e.grade === 'note');
  assert.equal(notes.length, 1, notes.map((e) => e.dA.toFixed(1)).join(', '));
  assert.ok(notes[0].dA > 2 && notes[0].dA < 8, `CS note ${notes[0].dA}`);
  assert.ok(cs.r > 0.05 && cs.r < 0.2, `CS r ${cs.r}`);
  assert.ok(cs.hops.every((h) => h.grade !== 'flag'), cs.hops.map((h) => `${h.grade} ${h.distance.toFixed(2)}`).join(', '));
  assert.ok(cs.score >= 90, `CS score ${cs.score}`);
  assert.equal(cs.status, 'Good');

  // RAD_RX's long walk beside the trace was on the plane. The gap that remains is about 10 mm²
  // around 3V3, a note. On a slow edge the score stays in the 90s. The ground via on that lead
  // is the closure, not a second layer-transition flag.
  const rx = checkReturn(board, analyzeNet(board, 'RAD_RX', { drivers: ['U16'] }), { driver: 'U16', edge: 'slow', drive: 'push-pull' });
  const flagged = rx.excursions.filter((e) => e.grade === 'flag');
  assert.equal(flagged.length, 0, rx.excursions.map((e) => `${e.grade} ${e.dA.toFixed(1)}`).join(', '));
  const rxNotes = rx.excursions.filter((e) => e.grade === 'note');
  assert.equal(rxNotes.length, 1, rx.excursions.map((e) => `${e.grade} ${e.dA.toFixed(1)}`).join(', '));
  assert.ok(rxNotes[0].dA > 6 && rxNotes[0].dA < 14, `RAD_RX dA ${rxNotes[0].dA}`);
  assert.ok(rx.r > 0.1 && rx.r < 0.4, `RAD_RX r ${rx.r}`);
  assert.ok(rx.hops.every((h) => h.fromSignalVia), rx.hops.map((h) => h.grade).join(', '));
  assert.ok(rx.score >= 90, `RAD_RX score ${rx.score}`);
  const gnd = rx.closures.find((c) => c.kind === 'gnd');
  assert.ok(gnd && rx.driver === 'U16', JSON.stringify(gnd));
	assert.ok(!/U12/.test(gnd!.text));
});

const SAVED = [
  '/cursor/stores/bc-01a2143d-9758-74db-861f-6707c9e39ded/internal/boards/PCB1.epro',
  '/cursor/stores/bc-01a2143d-9758-74db-861f-6707c9e39ded/internal/boards/R-Com_dongle_2026-11-28-23-24.epro2',
];

test('saved dongle: OSC_IN, OSC_OUT and BCLK keep the scored return', { skip: !SAVED.some((f) => existsSync(f)) }, async () => {
  const { loadBoard } = await import('../../cli/src/easyeda/load.js');
  const present = SAVED.filter((f) => existsSync(f));
  assert.ok(present.length > 0);
  for (const file of present) {
    const board = loadBoard(file);
    const x1 = board.components.find((c) => c.designator === 'X1');
    if (file.endsWith('.epro2')) {
      const pins = board.pads.filter((p) => p.componentId === x1?.id).map((p) => p.pinName).sort();
      assert.deepEqual(pins, ['OSC1', 'OSC2'], `${file}: saved symbol pin names`);
    }
    const oscPad = board.pads.find((p) => p.componentId === x1?.id && p.net === 'OSC_IN');
    assert.ok(oscPad && oscPad.shape[0]?.length === 4, `${file}: X1 OSC_IN pad`);
    const xs = oscPad!.shape[0].map((p) => p.x);
    const ys = oscPad!.shape[0].map((p) => p.y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    assert.ok(w > 1.5 && w < 2.5 && h > 5 && h < 6, `${file}: saved pad is ${w.toFixed(2)} x ${h.toFixed(2)} mm`);

    const oscIn = checkReturn(board, analyzeNet(board, 'OSC_IN', { drivers: ['X1'] }), { driver: 'X1', edge: 'fast', drive: 'push-pull' });
    assert.equal(oscIn.score, 100, file);
    assert.equal(oscIn.closures.map((c) => c.text).join(' '), 'X1 ground via is beside the pad');

    const oscOut = checkReturn(board, analyzeNet(board, 'OSC_OUT', { drivers: ['U12'] }), { driver: 'U12', edge: 'fast', drive: 'push-pull' });
    assert.equal(oscOut.score, 77, file);
    assert.ok(!oscOut.closures.some((c) => /supply loop unknown/.test(c.text)), file);
    assert.match(oscOut.closures.map((c) => c.text).join(' '), /decap C75 is 4\.2 mm/);

    const bclk = checkReturn(board, analyzeNet(board, 'BCLK'), { edge: 'fast', drive: 'push-pull' });
    assert.equal(bclk.score, 100, file);
    assert.equal(bclk.excursions.length, 0, file);

    if (file.endsWith('.epro2')) {
      // No named driver. The solve still starts at U12's ground via, 6 mm from the pin.
      // That lead is the closure, not a 22 mm² detour around RAD_BCLK.
      const pcm = checkReturn(board, analyzeNet(board, 'RAD_PCM_IN'), { edge: 'normal', drive: 'push-pull' });
      assert.equal(pcm.score, 91, file);
      assert.ok(!pcm.terms.some((t) => /RAD_BCLK/.test(t.text)), pcm.terms.map((t) => t.text).join('; '));
    }
  }
});

test('dropCheck removes that net and a choke that no longer joins two nets', () => {
	const { board, analysis } = bare([{ x: 0, y: 0 }, { x: 40, y: 0 }], [{ x: 0, y: 0 }, { x: 40, y: 0 }]);
	const base = checkReturn(board, analysis, { edge: 'normal', drive: 'push-pull' });
	const at = { x: 1, y: 1 };
	const choke = { at, nets: ['SIG', 'OTHER'], severity: 2, width: 0.2 };
	const term = { kind: 'choke' as const, coef: 0.2, text: 'Shares a narrow spot with OTHER', fix: 'separate these returns or widen the copper', at, grade: 'note' as const };
	const sig = { ...base, net: 'SIG', chokes: [choke], terms: [...base.terms, term] };
	const other = { ...base, net: 'OTHER', chokes: [choke], terms: [...base.terms, { ...term, text: 'Shares a narrow spot with SIG' }] };
	const left = dropCheck([sig, other], 'OTHER');
	assert.deepEqual(left.map((c) => c.net), ['SIG']);
	assert.equal(left[0].chokes.length, 0);
	assert.ok(!left[0].terms.some((t) => t.kind === 'choke'));
	const third = { ...base, net: 'THIRD', chokes: [], terms: base.terms };
	const both = { ...choke, nets: ['SIG', 'OTHER', 'THIRD'] };
	const kept = dropCheck([
		{ ...sig, chokes: [both] },
		other,
		{ ...third, chokes: [both], terms: [...base.terms, { ...term, text: 'Shares a narrow spot with SIG, OTHER' }] },
	], 'OTHER');
	assert.deepEqual(kept.map((c) => c.net), ['SIG', 'THIRD']);
	assert.deepEqual(kept[0].chokes[0].nets, ['SIG', 'THIRD']);
	assert.match(kept[0].terms.find((t) => t.kind === 'choke')!.text, /THIRD/);
	assert.doesNotMatch(kept[0].terms.find((t) => t.kind === 'choke')!.text, /OTHER/);
});

test('board-info supply pin and decap override the pick, are reported, and change the grade', () => {
  const forward: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  const ret: Path = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  const { board, analysis } = bare(forward, ret, 0.2);
  board.components = [
    { id: 'u1', designator: 'U1', at: { x: 0, y: 0 }, rotation: 0, layer: TOP, padIds: ['s', 'g', 'va', 'vb', 'g2'] },
    { id: 'c1', designator: 'C1', at: { x: 9, y: 0 }, rotation: 0, layer: TOP, padIds: ['c1a', 'c1b'] },
    { id: 'c2', designator: 'C2', at: { x: 1, y: 1 }, rotation: 0, layer: TOP, padIds: ['c2a', 'c2b'] },
    { id: 'r1', designator: 'R1', at: { x: 3, y: 3 }, rotation: 0, layer: TOP, padIds: ['r1a', 'r1b'] },
  ];
  const pad = (id: string, net: string, at: { x: number; y: number }, num: string, comp: string): Pad => ({
    id, net, layer: TOP, number: num, at, shape: [], holeDiameter: 0, componentId: comp, pinName: num,
  });
  board.pads = [
    pad('s', 'SIG', { x: 0, y: 0 }, '1', 'u1'),
    pad('g', 'GND', { x: 0, y: -1 }, '2', 'u1'),
    pad('va', '3V3', { x: 0.3, y: 0.3 }, '3', 'u1'),
    pad('vb', '3V3', { x: 8, y: 0 }, '4', 'u1'),
    // A second GND pin beside pin 4, as on a real IC: each supply pin has its ground neighbour.
    pad('g2', 'GND', { x: 8, y: -0.5 }, '5', 'u1'),
    pad('c1a', '3V3', { x: 8.4, y: 0.4 }, '1', 'c1'),
    pad('c1b', 'GND', { x: 9.2, y: 0.4 }, '2', 'c1'),
    pad('c2a', '3V3', { x: 0.6, y: 0.6 }, '1', 'c2'),
    pad('c2b', 'GND', { x: 0.4, y: -0.6 }, '2', 'c2'),
    pad('r1a', '3V3', { x: 3, y: 3 }, '1', 'r1'),
    pad('r1b', 'SIG', { x: 3, y: 4 }, '2', 'r1'),
  ];
  board.vias = [{ id: 'gv', net: 'GND', at: { x: 0, y: -0.8 }, drill: 0.2, diameter: 0.4, stitching: true }];
  const run = (info?: { supplyPins?: string[]; decaps?: string[] }) => {
    const loop = loopHintsOf(info && { net: 'SIG', driver: { parts: ['U1'] }, ...info });
    return checkReturn(board, analysis, { driver: 'U1', edge: 'normal', drive: 'push-pull', ...(loop ? { loop } : {}) });
  };

  // From the copper: the shortest pin → cap → pin path, C2 at pin 3.
  const picked = run();
  assert.deepEqual(picked.loop, { supplyPin: 'U1.3', supplyNet: '3V3', decap: 'C2', source: { supplyPin: 'picked', decap: 'picked' } });

  // Supply pin named (bare number, one driver): the decap is the nearest to that pin.
  assert.deepEqual(run({ supplyPins: ['4'] }).loop, { supplyPin: 'U1.4', supplyNet: '3V3', decap: 'C1', source: { supplyPin: 'given', decap: 'picked' } });

  // Decap named: used, and measured to the rail pin it sits beside.
  assert.deepEqual(run({ decaps: ['C1'] }).loop, { supplyPin: 'U1.4', supplyNet: '3V3', decap: 'C1', source: { supplyPin: 'picked', decap: 'given' } });

  // Both named, and far apart: the override is graded as given, so the score drops.
  const forced = run({ supplyPins: ['U1.4'], decaps: ['C2'] });
  assert.deepEqual(forced.loop?.source, { supplyPin: 'given', decap: 'given' });
  assert.match(forced.closures.find((c) => c.kind === 'vdd')!.text, /C2 is \d/);
  assert.ok(forced.score < picked.score, `named far decap ${forced.score} vs picked ${picked.score}`);

  // Values that do not fit this driver are reported and the copper picks instead.
  const bad = run({ supplyPins: ['U1.9'], decaps: ['R1', 'C9'] });
  assert.deepEqual(bad.loop, { supplyPin: 'U1.3', supplyNet: '3V3', decap: 'C2', source: { supplyPin: 'picked', decap: 'picked' }, rejected: ['U1.9', 'R1', 'C9'] });
  assert.equal(bad.score, picked.score);
});
