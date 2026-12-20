// Ways a return far off its trace once cost nothing (found on public boards, 0.1.139): the score was
// 100 while the return went tens of millimetres round a cut.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, checkReturn, rect, type Board, type Pad, type Paths, type Track } from '../src/index.js';

const pad = (id: string, net: string, layer: number, x: number, y: number, comp: string, pinName?: string): Pad => ({
  id, net, layer, number: id, at: { x, y }, shape: [rect(x, y, 1, 1)], holeDiameter: 0, componentId: comp, ...(pinName ? { pinName } : {}),
});
const track = (id: string, x0: number, y0: number, x1: number, y1: number): Track => ({ id, net: 'SIG', layer: 1, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.25 });

/** U1 (3,10) drives SIG on L1 to U2 (37,10) over GND on L2; U1's ground pad is at `gy`. */
function solve(ground: Paths, o: { gy?: number; extra?: Track[]; pads?: Pad[] } = {}) {
  const copper = [1, 2].map((id, i) => ({ id, name: `L${id}`, index: i, z: i * 0.2, thicknessMm: 0.035 }));
  const board: Board = {
    outline: [rect(20, 10, 40, 20)],
    stackup: { copper, dielectrics: [{ name: 'd', thicknessMm: 0.2 }] },
    nets: ['SIG', 'GND'],
    tracks: [track('t', 3, 10, 37, 10), ...(o.extra ?? [])],
    vias: [],
    pads: [pad('a', 'SIG', 1, 3, 10, 'u1', 'TX'), pad('ag', 'GND', 2, 3, o.gy ?? 12, 'u1', 'GND'), pad('b', 'SIG', 1, 37, 10, 'u2', 'RX'), ...(o.pads ?? [])],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 3, y: 10 }, rotation: 0, layer: 1, padIds: ['a', 'ag'] },
      { id: 'u2', designator: 'U2', at: { x: 37, y: 10 }, rotation: 0, layer: 1, padIds: ['b'] },
    ],
    pours: [{ id: 'g', net: 'GND', layer: 2, name: 'GND', priority: 0, outline: ground, poured: ground }],
    keepouts: [],
    warnings: [],
  };
  const an = analyzeNet(board, 'SIG', { drivers: ['U1'] });
  const check = checkReturn(board, an, { driver: 'U1', edge: 'normal', drive: 'open-drain' });
  return { an, check, loop: check.excursions.reduce((s, e) => s + (e.grade === 'minor' ? 0 : e.dA), 0) };
}

test('a return that starts away from the trace and joins it far on is drawn where it runs, and costs', () => {
  // No ground joined to the driver's under the first 15 mm, only a strip 9 mm off and a loose island.
  const { an, check, loop } = solve([rect(27.5, 10, 25, 20), rect(7.5, 19, 15, 2), rect(10, 10, 6, 3)], { gy: 19 });
  assert.ok(an.returnPath.traces.some((t) => t.pts.some((p) => p.y > 17 && p.x > 10)), 'drawn along the strip');
  assert.ok(loop > 40, `${loop.toFixed(1)} mm²`);
  assert.ok(check.score < 40, `${check.score}`);
});

test('a fork at the driver pin does not excuse the detour on the first branch', () => {
  const slotted: Paths = [rect(9, 10, 18, 20), rect(31, 10, 18, 20), rect(20, 19, 4, 2)];
  const single = solve(slotted);
  const forked = solve(slotted, { extra: [track('f', 3, 10, 3, 3)], pads: [pad('c', 'SIG', 1, 3, 3, 'u3')] });
  assert.ok(single.loop > 20, `${single.loop.toFixed(1)} mm²`);
  assert.ok(forked.loop > 0.9 * single.loop, `forked ${forked.loop.toFixed(1)} mm², single ${single.loop.toFixed(1)} mm²`);
});

test('a return that leaves the trace and only comes back beside the far pin costs the loop', () => {
  // Past x = 22 the ground is a strip along the top that comes down beside U2's pin.
  const { check, loop } = solve([rect(11, 10, 22, 20), rect(31, 19, 18, 2), rect(39, 12, 2, 12)]);
  assert.ok(loop > 40, `${loop.toFixed(1)} mm²`);
  assert.ok(check.score < 40, `${check.score}`);
});

test('a solid plane still scores clean, forked or not', () => {
  const solid: Paths = [rect(20, 10, 40, 20)];
  assert.equal(solve(solid).loop, 0);
  assert.equal(solve(solid, { extra: [track('f', 3, 10, 3, 3)], pads: [pad('c', 'SIG', 1, 3, 3, 'u3')] }).loop, 0);
});
