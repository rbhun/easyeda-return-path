// What a fix would buy. For the worst deductions of a net, the fix is made on a copy of the board
// and the net is solved and scored again, the same way it was scored. A score is then a list of
// changes with their worth ("add a GND via here: 35 → 70"), not just a number.
//
// The fixes are ones a layout person can make:
// - a GND via beside a signal via whose return has to walk to a far one, placed where it clears
//   every other net's copper and lands in ground copper on at least two layers;
// - the ground copper under the trace closed where the return detours round a gap or stops at the
//   edge of an island: other nets' tracks in the way on that layer are taken as moved.
import { analyzeNetSteps, type Analysis, type AnalyzeOptions } from './analyze.js';
import { runSync, type RunOptions, type Steps } from './budget.js';
import { isGroundNet } from './dc/rails.js';
import { dist, distPointSeg, distToPaths, pointInPaths, strokePath, union } from './geom.js';
import { sameNet } from './nets.js';
import { pointsOf, type CheckFix, type DriveType, type EdgeClass, type NetCheck } from './returncheck.js';
import { scoreSolved, solveSets } from './scorenet.js';
import type { LoopHints } from './driver.js';
import type { Board, Path, Paths, Pt, Via } from './types.js';

export interface FixGainOptions {
  /** How many of the largest deductions get a fix tried. */
  max: number;
  /** Deductions smaller than this, points, are not worth a re-solve. */
  minPoints: number;
  /** Clearance from other nets' copper for a new via, mm. */
  clearance: number;
  /** Only nets scoring below this get fixes tried (Good needs none). */
  below: number;
}

export const defaultFixGainOptions: FixGainOptions = { max: 3, minPoints: 3, clearance: 0.15, below: 90 };

interface Change {
  kind: 'via' | 'copper';
  text: string;
  at: Pt;
  apply: (b: Board) => Board;
}

type Props = { drivers: readonly string[]; edge: EdgeClass; drive: DriveType; loop?: LoopHints };

/** The fixes for a scored net, each with the score it would get; the last entry is all of them together. */
export function* fixGainsSteps(board: Board, net: string, props: Props, base: { analysis: Analysis; check: NetCheck }, options: Partial<AnalyzeOptions> = {}, opts: Partial<FixGainOptions> = {}): Steps<CheckFix[]> {
  const o = { ...defaultFixGainOptions, ...opts };
  if (base.check.score >= o.below) return [];
  const lines = pointsOf(base.check).filter((l) => l.points >= o.minPoints).slice(0, o.max);
  if (!lines.length) return [];
  const score = function* (b: Board): Steps<NetCheck> {
    const solved: { drivers: string[]; analysis: Analysis }[] = [];
    for (const drivers of solveSets(props.drivers)) solved.push({ drivers, analysis: yield* analyzeNetSteps(b, net, { ...options, drivers, ...(props.loop ? { loop: props.loop } : {}) }) });
    return scoreSolved(b, solved, props).check;
  };
  const out: CheckFix[] = [];
  const kept: Change[] = [];
  for (const line of lines) {
    let best: { change: Change; score: number } | undefined;
    for (const change of changesFor(board, net, base, line.at, o)) {
      const s = (yield* score(change.apply(board))).score;
      if (!best || s > best.score) best = { change, score: s };
    }
    if (!best || best.score <= base.check.score) continue;
    // One change can answer two deductions (a via beside a signal via fixes its hop and the detour to it).
    const same = out.find((f) => f.text === best!.change.text);
    if (same) {
      same.for += `; ${line.text}`;
      continue;
    }
    kept.push(best.change);
    out.push({ for: line.text, kind: best.change.kind, text: best.change.text, at: best.change.at, score: best.score, from: base.check.score });
  }
  if (kept.length > 1) {
    const s = (yield* score(kept.reduce((b, c) => c.apply(b), board))).score;
    out.push({ for: 'all of the above', kind: 'all', text: 'all of the above', at: kept[0].at, score: s, from: base.check.score });
  }
  return out;
}

export function fixGains(board: Board, net: string, props: Props, base: { analysis: Analysis; check: NetCheck }, options: Partial<AnalyzeOptions> = {}, opts: Partial<FixGainOptions> = {}, run: RunOptions = {}): CheckFix[] {
  return runSync(fixGainsSteps(board, net, props, base, options, opts), run);
}

/** The changes worth trying for the deduction at `at`. */
function changesFor(board: Board, net: string, base: { analysis: Analysis; check: NetCheck }, at: Pt, o: FixGainOptions): Change[] {
  const { check, analysis } = base;
  const out: Change[] = [];
  const signalVias = board.vias.filter((v) => sameNet(v.net, net));
  const nearestVia = (pts: Pt[]) => {
    let best: { v: Via; d: number } | undefined;
    for (const v of signalVias) for (const p of pts) {
      const d = dist(v.at, p);
      if (!best || d < best.d) best = { v, d };
    }
    return best;
  };
  const hop = check.hops.find((h) => h.at === at);
  const exc = check.excursions.find((e) => e.at === at);
  const un = check.unreached?.find((u) => u.at === at);
  // A return that walks to a far ground via, or detours beside a signal via: a GND via next to it.
  const near = hop ? nearestVia([hop.at]) : exc ? nearestVia(exc.forwardPts) : undefined;
  if (near && (hop || near.d <= 4)) {
    const v = placeGroundVia(board, analysis, near.v, o.clearance);
    if (v) out.push({ kind: 'via', text: `add a ${v.net} via at ${place(v.at)}, ${dist(v.at, near.v.at).toFixed(1)} mm from the signal via at ${place(near.v.at)}`, at: v.at, apply: (b) => ({ ...b, vias: [...b.vias, v] }) });
  }
  // A detour round a gap, or a stretch over an island the driver's ground does not reach: the
  // ground copper under the trace made whole.
  const under = exc?.forwardPts ?? un?.pts;
  if ((exc && !hop) || un) {
    // On the plane under the trace, and on the layer the detour runs on (a coplanar pour beside
    // the trace that another track on that layer cuts).
    const layers = [undefined, exc?.layer].filter((l, i, a) => a.indexOf(l) === i);
    for (const layer of layers) {
      const patch = groundPatch(board, analysis, net, under!, layer);
      if (patch && !out.some((c) => c.text === patch.text)) out.push({ kind: 'copper', text: patch.text, at, apply: patch.apply });
    }
  }
  return out;
}

const MAX_MOVED = 4;

const place = (p: Pt) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`;

/** True when a layer has ground copper. */
function groundOn(analysis: Analysis, layer: number): boolean {
  const byNet = analysis.refCopper.get(layer)?.byNet;
  return !!byNet && [...byNet.keys()].some((n) => isGroundNet(n));
}

/**
 * The ground net whose copper is around these points, on `layer` or on any layer: a board can pour
 * a power ground (48V_PGND) beside its signal ground, and a fix in the wrong one joins nothing.
 */
function groundAt(analysis: Analysis, pts: Pt[], layer?: number): string | undefined {
  const tally = new Map<string, number>();
  for (const [id, l] of analysis.refCopper) {
    if (layer !== undefined && id !== layer) continue;
    for (const [n, cu] of l.byNet) {
      if (!isGroundNet(n)) continue;
      const near = pts.reduce((s, p) => s + Math.exp(-distToPaths(p, cu)), 0);
      tally.set(n, (tally.get(n) ?? 0) + near);
    }
  }
  let best: string | undefined;
  for (const [n, v] of tally) if (!best || v > tally.get(best)!) best = n;
  return best;
}

/**
 * The nearest spot to a signal via for a GND via: clear of every other net's tracks, vias and pads
 * (it goes through all layers), and in ground copper on at least two layers, so it joins planes.
 */
function placeGroundVia(board: Board, analysis: Analysis, sv: Via, clearance: number): Via | undefined {
  const net = groundAt(analysis, [sv.at]);
  if (!net) return undefined;
  const grounds = board.vias.filter((v) => sameNet(v.net, net));
  const sizes = grounds.map((v) => v.diameter).sort((a, b) => a - b);
  const diameter = sizes.length ? sizes[sizes.length >> 1] : Math.max(0.5, sv.diameter);
  const drill = grounds.find((v) => v.diameter === diameter)?.drill ?? sv.drill;
  const r = diameter / 2;
  const clear = (p: Pt) =>
    board.tracks.every((t) => (sameNet(t.net, net) ? true : distPointSeg(p, t.a, t.b) >= t.width / 2 + r + clearance)) &&
    board.vias.every((v) => (sameNet(v.net, net) ? dist(v.at, p) >= (v.diameter + diameter) / 2 : dist(v.at, p) >= (v.diameter + diameter) / 2 + clearance)) &&
    board.pads.every((pd) => sameNet(pd.net, net) || distToPaths(p, pd.shape) >= r + clearance) &&
    (!board.outline.length || within(p, r + 0.3, board.outline));
  const planes = (p: Pt) => [...analysis.refCopper.values()].filter((l) => {
    const cu = l.byNet.get(net);
    return cu && within(p, r * 0.5, cu);
  }).length;
  const start = (sv.diameter + diameter) / 2 + clearance;
  for (let ring = start; ring <= start + 1.5; ring += 0.1) {
    let best: { p: Pt; n: number } | undefined;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * 2 * Math.PI;
      const p = { x: sv.at.x + ring * Math.cos(a), y: sv.at.y + ring * Math.sin(a) };
      if (!clear(p)) continue;
      const n = planes(p);
      if (n >= 2 && (!best || n > best.n)) best = { p, n };
    }
    if (best) return { id: `fix-via-${sv.id}`, net, at: best.p, drill, diameter, stitching: true };
  }
  return undefined;
}

/**
 * Ground copper under a stretch of the trace on the plane it references, ±3h (at least 0.5 mm)
 * each side. Other nets' tracks on that layer crossing it are taken as moved away.
 */
function groundPatch(board: Board, analysis: Analysis, net: string, pts: Path, onLayer?: number): { text: string; apply: (b: Board) => Board } | undefined {
  if (pts.length < 2) return undefined;
  const mid = pts[pts.length >> 1];
  const own = board.tracks.filter((t) => sameNet(t.net, net));
  let tr = own[0];
  for (const t of own) if (distPointSeg(mid, t.a, t.b) < distPointSeg(mid, tr.a, tr.b)) tr = t;
  if (!tr) return undefined;
  const cu = board.stackup.copper;
  const z = cu.find((l) => l.id === tr.layer)?.z ?? 0;
  const planes = cu.filter((l) => l.id !== tr.layer && groundOn(analysis, l.id)).sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z));
  const plane = onLayer !== undefined ? cu.find((l) => l.id === onLayer && groundOn(analysis, l.id)) : planes[0];
  if (!plane) return undefined;
  // h of the trace over its nearest plane sets the width; a coplanar pour is cut back from the trace by the rebuild.
  const h = Math.abs((planes[0] ?? plane).z - z) || 0.2;
  const half = Math.max(0.75, 3 * h);
  // The whole track segments the stretch runs along: the cut that pushes the return off often
  // starts just before the stretch an excursion records.
  const probe = pts.filter((_, i) => i % 5 === 0 || i === pts.length - 1);
  const segs: Path[] = [pts, ...own.filter((t) => probe.some((p) => distPointSeg(p, t.a, t.b) <= 0.3)).map((t) => [t.a, t.b])];
  const strip = union(...segs.map((s) => strokePath(s, 2 * half)));
  const probe5 = pts.filter((_, i) => i % Math.max(1, pts.length >> 3) === 0);
  const gnd = groundAt(analysis, probe5, plane.id)!;
  const moved = board.tracks.filter((t) => t.layer === plane.id && !sameNet(t.net, gnd) && !sameNet(t.net, net) && segs.some((sp) => sp.some((p, i) => i > 0 && segsClose(t.a, t.b, sp[i - 1], p, half + t.width / 2))));
  const names = [...new Set(moved.map((t) => t.net))];
  // Moving more than a few nets is a re-route of the area, not a fix to suggest.
  if (names.length > MAX_MOVED) return undefined;
  const where = ` near ${place(mid)}`;
  const text = names.length
    ? `move ${names.join(', ')} off ${plane.name} ${plane.id === tr.layer ? 'beside' : 'under'} the trace${where}, so the ground there is unbroken`
    : `fill ground on ${plane.name} ${plane.id === tr.layer ? 'beside' : 'under'} the trace${where}, joined to the driver's ground`;
  return {
    text,
    apply: (b) => ({
      ...b,
      tracks: b.tracks.filter((t) => !moved.includes(t)),
      pours: [...b.pours, { id: `fix-gnd-${plane.id}-${mid.x.toFixed(2)}`, net: gnd, layer: plane.id, name: 'fix', priority: -1, outline: strip, poured: strip }],
    }),
  };
}

/** True when a disc of radius `r` at `p` lies inside `paths` (its centre and eight points on its rim). */
function within(p: Pt, r: number, paths: Paths): boolean {
  if (!pointInPaths(p, paths)) return false;
  for (let k = 0; k < 8; k++) if (!pointInPaths({ x: p.x + r * Math.cos((k * Math.PI) / 4), y: p.y + r * Math.sin((k * Math.PI) / 4) }, paths)) return false;
  return true;
}

/** True when two segments come within `d` of each other. */
function segsClose(a: Pt, b: Pt, c: Pt, e: Pt, d: number): boolean {
  if (Math.min(distPointSeg(a, c, e), distPointSeg(b, c, e), distPointSeg(c, a, b), distPointSeg(e, a, b)) <= d) return true;
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return cross(a, b, c) * cross(a, b, e) < 0 && cross(c, e, a) * cross(c, e, b) < 0;
}
