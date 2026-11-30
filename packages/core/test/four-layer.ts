// Shared synthetic 4-layer board for the regression tests: the real board's stackup
// (Top, Inner1 0.21, Inner2 1.275, Bottom 1.485), GND pours and small part helpers.
import { analyzeNet, checkReturn, MULTI_LAYER, rect, type Board, type Pad, type Paths, type Pt, type Track } from '../src/index.js';

// The real board's stackup: h = 0.21 mm from each outer layer to its neighbouring inner layer.
export const TOP = 1;
export const IN1 = 15;
export const IN2 = 16;
export const BOT = 2;

export const OUTLINE = rect(20, 20, 44, 44);
export const SHEET: Paths = [rect(20, 20, 42, 42)];

export function fourLayer(parts: { tracks: Track[]; pads: Pad[]; vias: Board['vias']; components: Board['components']; nets: string[]; pours: { layer: number; poured: Paths }[] }): Board {
  return {
    outline: [OUTLINE],
    stackup: {
      copper: [
        { id: TOP, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN1, name: 'Inner1', index: 1, z: 0.21, thicknessMm: 0.017 },
        { id: IN2, name: 'Inner2', index: 2, z: 1.275, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom Layer', index: 3, z: 1.485, thicknessMm: 0.035 },
      ],
      dielectrics: [
        { name: 'pp1', thicknessMm: 0.21 },
        { name: 'core', thicknessMm: 1.065 },
        { name: 'pp2', thicknessMm: 0.21 },
      ],
    },
    nets: [...parts.nets, 'GND'],
    tracks: parts.tracks,
    vias: parts.vias,
    pads: parts.pads,
    components: parts.components,
    // The outline is the poured shape: a cut with nothing on the board to explain it would
    // otherwise be rebuilt away as a stale fill.
    pours: parts.pours.map((p, i) => ({ id: `gnd${i}`, net: 'GND', layer: p.layer, name: 'GND', priority: 1, outline: p.poured, poured: p.poured })),
    keepouts: [],
    warnings: [],
  };
}

export const smd = (id: string, net: string, at: Pt, comp: string, pin: string): Pad => ({ id, net, layer: TOP, number: id, at, shape: [rect(at.x, at.y, 0.8, 0.8)], holeDiameter: 0, componentId: comp, pinName: pin });
export const tht = (id: string, net: string, at: Pt, comp: string, pin: string): Pad => ({ id, net, layer: MULTI_LAYER, number: id, at, shape: [rect(at.x, at.y, 1.4, 1.4)], holeDiameter: 0.8, componentId: comp, pinName: pin });
export const gndVia = (id: string, at: Pt) => ({ id, net: 'GND', at, drill: 0.3, diameter: 0.6, stitching: true });
export const track = (id: string, net: string, layer: number, a: Pt, b: Pt): Track => ({ id, net, layer, a, b, width: 0.25 });

export function solve(board: Board, net: string, driver: string) {
  const an = analyzeNet(board, net, { drivers: [driver] });
  return { an, check: checkReturn(board, an, { driver, edge: 'normal', drive: 'push-pull' }) };
}
