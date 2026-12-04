// Identity of a design revision, so a stored score can be told apart from one of another revision.
import type { Board } from './types.js';

export interface DesignFingerprint {
  nets: number;
  tracks: number;
  vias: number;
  pads: number;
  pours: number;
  /** FNV-1a over every net name and the copper geometry, hex. */
  hash: string;
}

export function designFingerprint(board: Board): DesignFingerprint {
  let h = 2166136261;
  const mix = (v: number) => {
    h = Math.imul(h ^ (Math.round(v * 1000) | 0), 16777619);
  };
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h = Math.imul(h ^ 0x1f, 16777619);
  };
  const nets = [...new Set(board.nets)].sort();
  for (const n of nets) mixStr(n);
  for (const t of board.tracks) {
    mixStr(t.net);
    for (const v of [t.layer, t.width, t.a.x, t.a.y, t.b.x, t.b.y]) mix(v);
  }
  for (const v of board.vias) {
    mixStr(v.net);
    for (const n of [v.at.x, v.at.y, v.drill, v.diameter]) mix(n);
  }
  for (const p of board.pads) {
    mixStr(p.net);
    for (const n of [p.layer, p.at.x, p.at.y, p.holeDiameter]) mix(n);
  }
  for (const p of board.pours) {
    mixStr(p.net);
    mix(p.layer);
    for (const ring of p.outline) for (const q of ring) {
      mix(q.x);
      mix(q.y);
    }
  }
  return { nets: nets.length, tracks: board.tracks.length, vias: board.vias.length, pads: board.pads.length, pours: board.pours.length, hash: (h >>> 0).toString(16).padStart(8, '0') };
}

export const sameDesign = (a: DesignFingerprint | undefined, b: DesignFingerprint | undefined) => !!a && !!b && a.hash === b.hash && a.nets === b.nets && a.tracks === b.tracks && a.vias === b.vias;
