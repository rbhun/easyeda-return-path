import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rect, solveDc, type Board, type DcSetup, type Pad, type Pt, type Track } from '../src/index.js';

const SIGMA_T = 5.8e4 * 0.035;
const pad = (id: string, at: Pt, net = 'V'): Pad => ({ id, net, layer: 1, number: id, at, shape: [rect(at.x - 0.3, at.y - 0.3, 0.6, 0.6)], holeDiameter: 0 });
const board = (tracks: Track[], pads: Pad[]): Board =>
  ({
    outline: [], nets: [], vias: [], components: [], pours: [], keepouts: [], warnings: [], tracks, pads,
    stackup: { copper: [{ id: 1, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 }], dielectrics: [] },
  }) as unknown as Board;
const setup = (source: Pad, loads: [Pad, number][]): DcSetup =>
  ({
    rail: 'V', ground: 'GND', warnings: [], normalised: false,
    source: { componentId: 's', designator: 'S', railPads: [source], groundPads: [], current: 0 },
    loads: loads.map(([p, current], k) => ({ componentId: `l${k}`, designator: `L${k}`, railPads: [p], groundPads: [], current })),
  }) as unknown as DcSetup;

// A thin track was rastered as a staircase of partly filled cells: at 45° its drop came out up to 3.4 times
// too high and its current 0.55–1.18 times the true one, varying with the cell size.
test('a thin track keeps its true drop and current at any angle, offset and cell size', () => {
  const cases: [string, Pt, Pt][] = [
    ['0°', { x: 0, y: 0 }, { x: 40, y: 0 }],
    ['45°', { x: 0, y: 0 }, { x: 28, y: 28 }],
    ['30°', { x: 0, y: 0 }, { x: 34.64, y: 20 }],
    ['0° off the grid', { x: 0, y: 0.13 }, { x: 40, y: 0.13 }],
  ];
  for (const width of [0.25, 0.5])
    for (const [name, a, b] of cases)
      for (const cell of [0.1, 0.2, 0.3, 0.4, 0.6]) {
        const s = pad('1', a);
        const l = pad('2', b);
        const r = solveDc(board([{ id: 't', net: 'V', layer: 1, a, b, width }], [s, l]), setup(s, [[l, 6]]), { cell });
        const ideal = (6 * Math.hypot(b.x - a.x, b.y - a.y)) / (SIGMA_T * width);
        const at = `${width} mm, ${name}, cell ${cell}`;
        assert.ok(Math.abs(r.supply.drop / ideal - 1) < 0.04, `${at}: drop ${(r.supply.drop * 1000).toFixed(0)} mV, ideal ${(ideal * 1000).toFixed(0)}`);
        const track = r.narrow.find((n) => n.kind === 'track');
        assert.ok(track, `${at}: 6 A in ${width} mm is flagged`);
        assert.ok(Math.abs(track.currentA / 6 - 1) < 0.04, `${at}: ${track.currentA.toFixed(2)} A reported, 6 A flows`);
      }
});

// A bus of 0.25 mm tracks with bends and short stubs to many loads: no track can carry more than the rail.
test('on a branched rail of thin tracks no track is reported above the total load current', () => {
  for (const cell of [0.2, 0.4, 0.6]) {
    const src = pad('s', { x: 0, y: 0 });
    const tracks: Track[] = [];
    const pads: Pad[] = [src];
    const loads: [Pad, number][] = [];
    let at: Pt = { x: 0, y: 0 };
    for (let k = 0; k < 17; k++) {
      // Bus runs 45° then straight, alternately; each joint has a short stub up to a load pad.
      const next = k % 2 ? { x: at.x + 6, y: at.y } : { x: at.x + 4, y: at.y + 4 };
      tracks.push({ id: `b${k}`, net: 'V', layer: 1, a: at, b: next, width: 0.25 });
      const bend = { x: next.x + 0.7, y: next.y + 0.7 };
      const p = pad(`p${k}`, { x: bend.x, y: bend.y + 1.5 });
      tracks.push({ id: `s${k}a`, net: 'V', layer: 1, a: next, b: bend, width: 0.25 }, { id: `s${k}b`, net: 'V', layer: 1, a: bend, b: p.at, width: 0.25 });
      pads.push(p);
      loads.push([p, 0.1]);
      at = next;
    }
    const r = solveDc(board(tracks, pads), setup(src, loads), { cell });
    const worst = Math.max(...r.narrow.filter((n) => n.kind === 'track').map((n) => n.currentA));
    assert.ok(worst <= 1.7 * 1.04, `cell ${cell}: a track reported at ${worst.toFixed(2)} A of 1.7 A`);
    assert.ok(worst >= 1.7 * 0.9, `cell ${cell}: the first track carries all 1.7 A, reported ${worst.toFixed(2)} A`);
  }
});

// A stub shorter than a cell is sampled in the cell where the flow turns onto the next track; the full
// density there is √2 times the current along the stub.
test('a stub shorter than a cell between a straight and a 45° track carries the current through it, not more', () => {
  for (const cell of [0.25, 0.4]) {
    const src = pad('s', { x: 0, y: 0 });
    const load = pad('l', { x: 10.25 + 6, y: 6 });
    const tracks: Track[] = [
      { id: 'a', net: 'V', layer: 1, a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, width: 0.25 },
      { id: 'stub', net: 'V', layer: 1, a: { x: 10, y: 0 }, b: { x: 10.25, y: 0 }, width: 0.25 },
      { id: 'b', net: 'V', layer: 1, a: { x: 10.25, y: 0 }, b: load.at, width: 0.25 },
    ];
    const r = solveDc(board(tracks, [src, load]), setup(src, [[load, 1]]), { cell });
    for (const n of r.narrow.filter((n) => n.kind === 'track'))
      assert.ok(n.currentA <= 1.04, `cell ${cell}: track at (${n.at.x.toFixed(2)}, ${n.at.y.toFixed(2)}) reported ${n.currentA.toFixed(2)} A of 1 A`);
  }
});
