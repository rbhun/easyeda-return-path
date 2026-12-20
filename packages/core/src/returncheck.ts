// A check on top of the solved return. It does not search for a path: it measures the polyline the
// solver drew, grades the excursions and the hops, and turns that into a score. Lengths are mm.
import { isGroundNet, looksLikePowerNet, returnPads } from './dc/rails.js';
import { driverEntry, driverLoop, driverPad, isPassive, type LoopHints } from './driver.js';
import { add, dist, distPointSeg, distToPaths, lerp, mul, pointInPaths, sub } from './geom.js';
import { sameNet } from './nets.js';
import { BESIDE_PAD_MM, DEFAULT_HEIGHT_MM } from './returncost.js';
import { MULTI_LAYER } from './types.js';
import type { Analysis, ChainResult } from './analyze.js';
import type { Board, Component, Pad, Path, Pt } from './types.js';
import type { ReturnTrace, ReturnVia } from './returnpath.js';
import type { DesignFingerprint } from './fingerprint.js';

const MIL = 0.0254;

export type EdgeClass = 'fast' | 'normal' | 'slow';
export type DriveType = 'push-pull' | 'open-drain';
export type Grade = 'ok' | 'note' | 'flag' | 'unknown';
export type Status = 'Good' | 'Fair' | 'Needs work';

/** fast clocks count three times a GPIO; a reset counts half. */
export const EDGE_WEIGHT: Record<EdgeClass, number> = { fast: 3, normal: 1, slow: 0.5 };

export interface CheckProps {
  /** The end this solve started from. Empty: closure is not graded. */
  driver?: string;
  pin?: string;
  edge: EdgeClass;
  drive: DriveType;
  /** Driver pin, supply pin and decap named in the board info. */
  loop?: LoopHints;
}

/** How the driver's supply loop was closed, for the result: what was used and who chose it. */
export interface CheckLoop {
  /** `U2.6`: the driver's supply pin the decap is measured to. */
  supplyPin?: string;
  supplyNet?: string;
  decap?: string;
  source: { supplyPin: 'given' | 'picked'; decap: 'given' | 'picked' };
  /** Named in the board info but not usable for this driver (not its pin, or not across its pair). */
  rejected?: string[];
}

/** One penalty, before it is multiplied by the edge-class weight. */
export interface Term {
  /** Stable within one check: kind and place. Graded findings name the term that scores them. */
  id?: string;
  /** `finding`: a solver finding that no excursion, hop or closure of the check covers. */
  kind: 'deviation' | 'transition' | 'closure' | 'choke' | 'unreached' | 'finding';
  /** Penalty = coef × w. A supply-loop term counts only for a push-pull driver. */
  coef: number;
  supply?: boolean;
  text: string;
  fix: string;
  at: Pt;
  grade: Grade;
}

export interface CheckExcursion {
  grade: 'minor' | 'note' | 'flag';
  /** Loop area, mm². */
  dA: number;
  at: Pt;
  layer: number;
  /** The detour the solver drew, and the forward trace beside it. */
  returnPts: Path;
  forwardPts: Path;
  /** Lines across the area between them, for the overlay hatch. */
  hatch: [Pt, Pt][];
  /** A short tick across the forward trace. Set for a minor excursion. */
  tick?: [Pt, Pt];
  blocker?: string;
  /** The return only stepped around one via's antipad. Minor, and not part of the score. */
  antipad?: boolean;
  /**
   * The stretch leads into or out of a return layer change: the walk from the signal via to the
   * ground via. That loop is graded once, as the hop, so it is not part of the deviation score.
   */
  viaLead?: boolean;
  /**
   * The return stayed within 1 mm of the trace and the extra area is under 2.5 mm².
   * That is the return following the trace, including a jog the trace itself makes.
   * It is drawn, and it is not part of the score.
   */
  shallow?: boolean;
}

export interface CheckHop {
  at: Pt;
  /** Lateral distance, mm, from the signal via or from where the return left the trace. */
  distance: number;
  grade: Grade;
  /** True when the distance is measured from a via of the signal. */
  fromSignalVia: boolean;
  /** The signal via this hop serves (`at` is its ground via; one ground via can serve several). */
  from?: Pt;
  near: string;
  /** Extra loop of the walk from the signal via to this ground via, mm², when it is 9h² or more. */
  leadArea?: number;
}

export interface CheckClosure {
  kind: 'gnd' | 'vdd';
  at: Pt;
  /** Path length, mm. */
  length: number;
  grade: Grade;
  text: string;
}

export interface CheckError {
  at: Pt;
  pts: Path;
}

/** A stretch of the trace the return cannot reach on the ground copper. */
export interface CheckUnreached {
  /** The trace from the last point the return reached to where the stretch ends. */
  pts: Path;
  at: Pt;
  lengthMm: number;
  /** The part at the far end of the stretch, when there is one. */
  part?: string;
  /** `unknown` when that part has no ground pin on this board: its loop closes off the board. */
  grade: 'flag' | 'unknown';
  text: string;
}

export interface CheckChoke {
  at: Pt;
  nets: string[];
  /** Sum of the nets' edge-class weights. */
  severity: number;
  width: number;
}

/** A fix for one deduction, made on a copy of the board, and the score the net gets with it. */
export interface CheckFix {
  /** The deduction it answers (its text), or 'all of the above'. */
  for: string;
  kind: 'via' | 'copper' | 'all';
  text: string;
  at: Pt;
  /** The net's score with the fix, and the score it was measured from (before shared chokes). */
  score: number;
  from: number;
}

export interface NetCheck {
  net: string;
  driver: string;
  pin?: string;
  edge: EdgeClass;
  drive: DriveType;
  w: number;
  /** Dielectric height used for the grades, mm. */
  h: number;
  /** Forward length, mm. */
  length: number;
  /** (sum of excursion areas) / (forward length × h), before the edge-class weight. */
  r: number;
  rW: number;
  deviation: Grade;
  excursions: CheckExcursion[];
  hops: CheckHop[];
  closures: CheckClosure[];
  /** Stretches of the trace with no return on the ground copper; absent on checks stored before 0.1.127. */
  unreached?: CheckUnreached[];
  /** The driver's supply loop as graded; absent when no driver or no supply pin. */
  loop?: CheckLoop;
  errors: CheckError[];
  chokes: CheckChoke[];
  /** Return polylines with minor detours and out-of-band stretches left out. */
  kept: ReturnTrace[];
  /** The other driver end, when the net was solved twice. Its score is not this row's score. */
  also?: { driver: string; score: number }[];
  /** What fixing the largest deductions would score (fixGains); filled in by the caller. */
  fixes?: CheckFix[];
  terms: Term[];
  score: number;
  status: Status;
  /** A stored pour fill did not match the copper and was left as drawn. */
  provisional?: boolean;
  /** Every solver finding of the net, graded by the term that scores it. Absent on checks stored before 0.1.124. */
  graded?: GradedFinding[];
  /** When the net was solved (ISO time), and the design revision it was solved on. */
  checkedAt?: string;
  design?: DesignFingerprint;
}

export type Severity3 = 'error' | 'warning' | 'info';

/**
 * A solver finding as scored. Its severity is the grade of the term it belongs to (flag → error,
 * note → warning, ok / unknown → info), so an error always costs more than a warning and an info
 * costs nothing. `term` names that term; a finding no part of the check covers has its own term.
 */
export interface GradedFinding {
  severity: Severity3;
  kind: string;
  message: string;
  at: Pt;
  /** The solver's own severity, before grading. */
  solverSeverity: 'error' | 'warn' | 'ok';
  term?: string;
  /** Why the finding costs nothing, when it does not. */
  why?: string;
}

/** Penalty coefficient per grade, before the edge-class weight. A choke is 0.2. */
export const GRADE_COEF = { flag: 0.5, note: 0.1, ok: 0 } as const;

export interface BreakdownDeduction {
  id: string;
  kind: Term['kind'];
  grade: Grade;
  severity: Severity3;
  /** coef × w is this term's share of the penalty sum P. */
  coef: number;
  penalty: number;
  /** Whole points off, the rounded share of (100 − score). They add up to 100 − score. */
  points: number;
  text: string;
  fix: string;
  at: Pt;
  /** Indices into `findings` that this term scores. */
  findings: number[];
}

export interface ScoreBreakdown {
  formula: string;
  start: 100;
  edge: EdgeClass;
  drive: DriveType;
  /** Edge-class weight w. */
  weight: number;
  /** Penalty sum P = Σ coef × w. */
  penalty: number;
  deductions: BreakdownDeduction[];
  findings: (GradedFinding & { points: number })[];
  /** Graded items that cost nothing, with the reason. */
  notScored: { text: string; at: Pt; why: string }[];
  score: number;
  status: Status;
}

export interface PointLine {
  points: number;
  text: string;
  fix: string;
  at: Pt;
}

export interface FindingLine {
  type: string;
  at: Pt;
  value: string;
  grade: string;
  text: string;
}

export interface CheckRow {
  net: string;
  driver: string;
  edge: EdgeClass;
  drive: DriveType;
  lengthMm: number;
  r: number;
  rW: number;
  score: number;
  status: Status;
  points: PointLine[];
  findings: FindingLine[];
  also?: { driver: string; score: number }[];
  checkedAt?: string;
}

export interface CheckView {
  header: string;
  score: number;
  status: Status;
  rows: CheckRow[];
  /** Latest solve among the rows, and the design revision they were all solved on (absent when they differ or predate 0.1.124). */
  run?: { at: string; design: DesignFingerprint };
}

const SLOW = /(^|_)(RESET|NRESET|NRST|RST|UART|I2C|SDA|SCL)(\d|$|_)|(^|_)(TXD?|RXD?)\d*$/i;
const FAST = /(^|_)(SCK|SCLK|BCLK|BCK|WCLK|LRCLK|LRCK|MCLK|MCK|XTAL|OSC|CLK|CLOCK)(\d|$|_)/i;
const OPEN = /(^|_)(I2C|SDA|SCL|IRQ|NIRQ|INT|NINT|ALERT)(\d|$|_)/i;
const PUSH_PULL = /(^|_)(MISO|MOSI|CIPO|COPI|SDO|SDI|SCK|SCLK|SPI\w*|CS|NCS|SS|NSS|TXD?|RXD?|DOUT|DIN|BCLK|BCK|WCLK|LRCLK|LRCK|MCLK|MCK|CLK\w*)(\d|$|_)/i;
const PUSH_PULL_PIN = /^(?:\S*[/_])?(SDO|MISO|CIPO|MOSI|COPI|SCK|SCLK|TXD?|DOUT|CLK_?OUT|MCO\d*)$/i;

/** Edge class from the net name. A clock is fast, a chip-select is normal, a reset is slow. */
export function guessEdge(net: string): EdgeClass {
  const n = net.toUpperCase().replace(/[\s.-]+/g, '_');
  if (SLOW.test(n)) return 'slow';
  if (FAST.test(n) && !/(^|_)SCL(\d|$|_)/.test(n)) return 'fast';
  return 'normal';
}

/** Push-pull, unless the name is an open-drain bus or a resistor pulls the net up to a rail. */
export function guessDrive(board: Board, net: string): DriveType {
  if (OPEN.test(net.toUpperCase().replace(/[\s.-]+/g, '_'))) return 'open-drain';
  // A pull-up on a recognised push-pull line (SPI SDO/MISO, a clock, a UART TX) holds the bus
  // while the driver is tri-stated: it does not make the driver open-drain.
  if (PUSH_PULL.test(net.toUpperCase().replace(/[\s.-]+/g, '_')) || board.pads.some((p) => p.net && sameNet(p.net, net) && PUSH_PULL_PIN.test(p.pinName ?? ''))) return 'push-pull';
  const comps = new Map(board.components.map((c) => [c.id, c]));
  const by = new Map<string, { net?: string }[]>();
  for (const p of board.pads) {
    const c = p.componentId ? comps.get(p.componentId) : undefined;
    if (!c || !/^R\d/i.test(c.designator) || c.padIds.length > 2) continue;
    const list = by.get(c.id) ?? [];
    list.push(p);
    by.set(c.id, list);
  }
  for (const pads of by.values()) {
    if (pads.length !== 2) continue;
    const on = pads.some((p) => p.net && sameNet(p.net, net));
    const other = pads.find((p) => p.net && !sameNet(p.net, net));
    if (on && other?.net && looksLikePowerNet(other.net)) return 'open-drain';
  }
  return 'push-pull';
}

/** Label cut-offs: Good at 90 and above, Fair at 70 and above, else Needs work. */
export const STATUS_CUTOFFS = { good: 90, fair: 70 } as const;

export const SCORE_FORMULA = 'score = round(100 / (1 + P)), P = Σ coef × w; coef: flag 0.5, note 0.1, ok 0, choke 0.2, deviation = extra loop area / (length × h); w: fast 3, normal 1, slow 0.5';

export function statusOf(score: number): Status {
  if (score >= STATUS_CUTOFFS.good) return 'Good';
  if (score >= STATUS_CUTOFFS.fair) return 'Fair';
  return 'Needs work';
}

function rwGrade(rw: number): Grade {
  if (rw < 0.25) return 'ok';
  if (rw < 1) return 'note';
  return 'flag';
}

function hopGrade(d: number, h: number): Grade {
  const flagAt = Math.max(3 * h, 1);
  const noteAt = Math.max(h, Math.min(flagAt, 1));
  if (d <= noteAt) return 'ok';
  if (d <= flagAt) return 'note';
  return 'flag';
}

interface Seg {
  a: Pt;
  b: Pt;
  dir: Pt;
  /** Signal layer of this stretch, and the height of its nearest reference plane, mm. */
  layer?: number;
  h?: number;
}

function forwardSegs(chains: ChainResult[]): Seg[] {
  const out: Seg[] = [];
  for (const c of chains) {
    const pts = c.chain.pts;
    for (let i = 1; i < pts.length; i++) {
      const d = sub(pts[i], pts[i - 1]);
      const l = Math.hypot(d.x, d.y);
      if (l < 1e-9) continue;
      out.push({ a: pts[i - 1], b: pts[i], dir: { x: d.x / l, y: d.y / l }, layer: c.chain.layer, ...(c.ref?.h ? { h: c.ref.h } : {}) });
    }
  }
  return out;
}

/**
 * Distance from a return sample to the forward trace, as the extra loop height it adds: the
 * separation of the two filaments, hypot(lateral, dz), beyond the nearest plane's height. A return
 * beside the trace in a coplanar pour then counts its lateral gap less that height, and a return
 * on a farther plane counts the extra height, where the lateral distance alone counted 0. With no
 * stackup (zOf undefined) it is the lateral distance, as before.
 */
function nearestForward(p: Pt & { layer?: number }, segs: Seg[], zOf?: (layer: number) => number | undefined): { d: number; lat: number; at: Pt; dir: Pt } {
  let bestD = Infinity;
  let lat = Infinity;
  let at = p;
  let dir = { x: 1, y: 0 };
  for (const s of segs) {
    const ab = sub(s.b, s.a);
    const l2 = ab.x * ab.x + ab.y * ab.y;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - s.a.x) * ab.x + (p.y - s.a.y) * ab.y) / l2)) : 0;
    const q = add(s.a, mul(ab, t));
    const flat = dist(p, q);
    let d = flat;
    const zs = zOf && s.layer !== undefined ? zOf(s.layer) : undefined;
    const zr = zOf && p.layer !== undefined ? zOf(p.layer) : undefined;
    if (zs !== undefined && zr !== undefined && s.h) d = Math.max(0, Math.hypot(d, Math.abs(zr - zs)) - s.h);
    lat = Math.min(lat, flat);
    if (d < bestD) {
      bestD = d;
      at = q;
      dir = s.dir;
    }
  }
  return { d: bestD, lat, at, dir };
}

function pathLength(pts: Path): number {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += dist(pts[i - 1], pts[i]);
  return n;
}

interface Rpt extends Pt { layer: number }

/**
 * The drawn return as one or more walks. Vertices of one trace are one segment however far apart
 * they are. A via joins the traces that meet there; a gap of more than 0.4 mm between traces starts
 * a new walk.
 */
function walks(traces: ReturnTrace[]): Rpt[][] {
  const out: Rpt[][] = [];
  let cur: Rpt[] = [];
  const flush = () => {
    if (cur.length > 1) out.push(cur);
    cur = [];
  };
  for (const t of traces) {
    if (!t.pts.length) continue;
    if (cur.length && dist(cur[cur.length - 1], t.pts[0]) > 0.4) flush();
    for (const p of t.pts) {
      const last = cur[cur.length - 1];
      // A via joins two traces at one point. Keep that point once per layer, so the segment after
      // it is sampled on the new layer; dropping it put half the next run on the old layer.
      if (!last || dist(last, p) > 1e-6 || last.layer !== t.layer) cur.push({ ...p, layer: t.layer });
    }
  }
  flush();
  return out;
}

interface Sample extends Rpt {
  /** Which walk of the return this sample belongs to. Arc length restarts on the next walk. */
  walk: number;
  s: number;
  d: number;
  /** Lateral distance to the forward trace, mm, whatever the layer. */
  lat: number;
  foot: Pt;
  dir: Pt;
}

function samplesOf(pts: Rpt[], segs: Seg[], step: number, walk: number, zOf?: (layer: number) => number | undefined): Sample[] {
  const out: Sample[] = [];
  const addAt = (p: Rpt, s: number) => {
    const n = nearestForward(p, segs, zOf);
    out.push({ ...p, walk, s, d: n.d, lat: n.lat, foot: n.at, dir: n.dir });
  };
  if (!pts.length) return out;
  addAt(pts[0], 0);
  let acc = 0;
  let next = step;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const L = dist(a, b);
    while (next <= acc + L + 1e-9) {
      const t = L ? (next - acc) / L : 0;
      addAt({ ...lerp(a, b, Math.max(0, Math.min(1, t))), layer: t < 0.5 ? a.layer : b.layer }, next);
      next += step;
    }
    acc += L;
  }
  if (dist(out[out.length - 1], pts[pts.length - 1]) > 1e-6) addAt(pts[pts.length - 1], acc);
  return out;
}

function areaOf(s: Sample[], i: number, j: number): number {
  let a = 0;
  for (let k = i; k < j - 1; k++) a += 0.5 * (s[k].d + s[k + 1].d) * Math.max(0, s[k + 1].s - s[k].s);
  return a;
}

function nearPart(board: Board, at: Pt): string {
  let best = '';
  let d = 12;
  for (const c of board.components) {
    const dd = dist(c.at, at);
    if (dd < d) {
      d = dd;
      best = c.designator;
    }
  }
  return best;
}

/**
 * True when `p` lies on the open segment from the forward trace to the return, not past the
 * return. A neighbour that only runs beside the pair does not.
 */
function inGap(foot: Pt, ret: Pt, p: Pt): boolean {
  const vx = ret.x - foot.x;
  const vy = ret.y - foot.y;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-8) return false;
  const t = ((p.x - foot.x) * vx + (p.y - foot.y) * vy) / len2;
  if (t < 0.15 || t > 1.02) return false;
  const qx = foot.x + t * vx;
  const qy = foot.y + t * vy;
  return Math.hypot(p.x - qx, p.y - qy) < 0.15;
}

/**
 * A foreign trace the return actually went around: it sits between the return and the forward
 * trace for several samples. A trace that only runs beside the pair is not named.
 */
function blockerOf(board: Board, net: string, slice: Sample[]): string | undefined {
  const stride = Math.max(1, Math.floor(slice.length / 80));
  const acc = new Map<string, number>();
  for (const t of board.tracks) {
    if (!t.net || sameNet(t.net, net) || isGroundNet(t.net)) continue;
    let along = 0;
    for (let i = 0; i < slice.length; i += stride) {
      const s = slice[i];
      const steps = 6;
      let hit = false;
      for (let k = 0; k <= steps && !hit; k++) hit = inGap(s.foot, s, lerp(t.a, t.b, k / steps));
      if (hit) along++;
    }
    if (along >= 3) acc.set(t.net, along);
  }
  let best: { net: string; along: number } | undefined;
  for (const [name, along] of acc) if (!best || along > best.along) best = { net: name, along };
  return best?.net;
}

function heightOf(chains: ChainResult[]): number {
  let best = 0;
  let h = 0;
  for (const c of chains) {
    const len = pathLength(c.chain.pts);
    if (c.ref && len >= best) {
      best = len;
      h = c.ref.h;
    }
  }
  return h > 0 ? h : DEFAULT_HEIGHT_MM;
}

function forwardLength(chains: ChainResult[]): number {
  return chains.reduce((s, c) => s + pathLength(c.chain.pts), 0);
}

interface Built {
  excursions: CheckExcursion[];
  errors: CheckError[];
  samples: Sample[];
}

function measure(board: Board, net: string, chains: ChainResult[], traces: ReturnTrace[], h: number, pin?: Pt, transitions: ReturnVia[] = [], closureAt?: Pt): Built {
  const segs = forwardSegs(chains);
  const step = Math.min(0.1, Math.max(0.04, h / 20));
  const leave = 0.25 * h;
  const excursions: CheckExcursion[] = [];
  const errors: CheckError[] = [];
  const samples: Sample[] = [];
  const zOf = (id: number) => board.stackup.copper.find((l) => l.id === id)?.z;
  for (const [wi, walk] of walks(traces).entries()) samples.push(...samplesOf(walk, segs, step, wi, zOf));
  // The solve starts at the driver ground pad. Up to the driver pin that lead is the closure,
  // graded on its own, so it is not also a loop-area excursion.
  let i = 0;
  if (pin && samples.length) {
    let best = Infinity;
    // On the first walk only: where the trace forks at the driver, a later branch passes the pin too,
    // and taking that pass skipped the whole first branch.
    const first = samples.findIndex((p) => p.walk !== samples[0].walk);
    const end = first < 0 ? samples.length : first;
    for (let k = 0; k < end; k++) best = Math.min(best, dist(samples[k], pin));
    // The lead starts on the driver's ground pin, often right beside the signal pin, then goes out
    // to the ground via and comes back under the pin on the plane. The last pass by the pin is
    // where the lead ends; the first one counted the whole lead as a detour.
    for (let k = end - 1; k >= 0; k--) {
      if (dist(samples[k], pin) <= best + 0.3) {
        i = k;
        break;
      }
    }
  }
  // Everything before the closure via is the lead from the driver's ground pin to that via.
  // It is graded as the closure, so the deviation scan starts once the return has left the via.
  // Only when that lead starts on a ground pad of a part on this net (or the via sits on one):
  // a via that is not the part's own is a detour, and stays one.
  const ownGround = board.pads.filter((g) => g.net && isGroundNet(g.net) && g.componentId && board.pads.some((q) => q.componentId === g.componentId && sameNet(q.net, net)));
  const onOwn = (p: Pt) => ownGround.some((g) => viaOnPad(p, g) || dist(g.at, p) <= 0.3);
  const leadOwned = !!closureAt && samples.length > 0 && (onOwn(samples[0]) || onOwn(closureAt));
  if (closureAt && samples.length && leadOwned) {
    let best = Infinity;
    let at = -1;
    for (let k = 0; k < samples.length; k++) {
      if (samples[k].walk !== samples[0].walk) break;
      const d = dist(samples[k], closureAt);
      if (d < best - 1e-9) {
        best = d;
        at = k;
      }
    }
    if (at >= 0 && best <= 0.6) i = Math.max(i, at);
    // ... and once it has joined the trace: the walk from the via to the trace is that lead too.
    const w = samples[i]?.walk;
    // Lateral distance: a return that is under the trace on a farther plane has joined it, and
    // the extra height from there on is a deviation, not part of the lead. Within h counts as
    // under it: the raster puts a return that follows the trace up to a cell to one side.
    // The lead reaches from the via to the pin. A return that goes on past that without joining the
    // trace is going round a gap, and that loop is charged.
    const reach = pin ? Math.max(dist(closureAt, pin) + 1, 3, 10 * h) : Infinity;
    while (i < samples.length && samples[i].walk === w && samples[i].lat > h && dist(samples[i], closureAt) <= reach) i++;
  }
  const emit = (i: number, j: number, lead: boolean) => {
    const slice = samples.slice(i, j);
    const dA = areaOf(samples, i, j);
    const h2 = h * h;
    const antipad = singleViaAntipad(board, slice);
    const viaLead = !antipad && lead;
    let peak = slice[0];
    for (const p of slice) if (p.d > peak.d) peak = p;
    const byHeight: CheckExcursion['grade'] = antipad || viaLead || dA < h2 ? 'minor' : dA < 9 * h2 ? 'note' : 'flag';
    // A thin dielectric turns a fraction of a millimetre into a flag, because the grade is
    // the area against h². Staying within 1 mm, over less than 2.5 mm², is the return
    // following the trace. It is not an extra loop.
    const shallow = !antipad && byHeight !== 'minor' && peak.d < 1 && dA < 2.5;
    const grade: CheckExcursion['grade'] = shallow ? 'minor' : byHeight;
    const layer = peak.layer;
    const returnPts = slice.map((p) => ({ x: p.x, y: p.y }));
    const forwardPts = slice.map((p) => p.foot);
    const hatch: [Pt, Pt][] = [];
    let acc = 0;
    for (let k = 1; k < slice.length && hatch.length < 60; k++) {
      acc += Math.abs(slice[k].s - slice[k - 1].s);
      if (acc >= 0.45) {
        hatch.push([slice[k], slice[k].foot]);
        acc = 0;
      }
    }
    const n = { x: -peak.dir.y, y: peak.dir.x };
    const tick: [Pt, Pt] | undefined = grade === 'minor' && !shallow
      ? [add(peak.foot, mul(n, 0.35)), add(peak.foot, mul(n, -0.35))]
      : undefined;
    excursions.push({
      grade,
      dA,
      at: peak.foot,
      layer,
      returnPts,
      forwardPts,
      hatch,
      tick,
      blocker: shallow ? undefined : blockerOf(board, net, slice),
      antipad,
      shallow,
      ...(viaLead ? { viaLead } : {}),
    });
  };
  const netPads = board.pads.filter((pd) => sameNet(pd.net, net));
  // Beside the pad's copper, not its centre: the pour's clearance round a through-hole pin keeps the
  // return well over 1 mm from the centre of a large one.
  const atNetPad = (p: Pt) => netPads.some((pd) => dist(pd.at, p) <= 1 || (pd.shape.length > 0 && (pointInPaths(p, pd.shape) || distToPaths(p, pd.shape) <= 1)));
  // The hop of a signal via is the return's layer change nearest to it, one per signal via. A
  // layer change anywhere else (crossing a cut through other vias) is a detour, not a hop: excusing
  // every layer change as some via's hop hid 5 mm dives to far vias.
  const hopVias: { at: Pt; r: number }[] = [];
  for (const v of board.vias.filter((x) => sameNet(x.net, net))) {
    let best: ReturnVia | undefined;
    for (const t of transitions) if (!best || dist(t.at, v.at) < dist(best.at, v.at)) best = t;
    // The walk to the hop's ground via is excused only for the first few millimetres: a ground via
    // 12 mm on does not make 12 mm under the trace on a plane 1 mm farther away free. Beyond that
    // the extra height is loop area like any other.
    if (best && !hopVias.some((x) => x.at === best!.at)) hopVias.push({ at: best.at, r: Math.min(dist(best.at, v.at) + 1, Math.max(3, 10 * h)) });
  }
  while (i < samples.length) {
      if (samples[i].d <= leave) {
        i++;
        continue;
      }
      let j = i;
      const walk = samples[i].walk;
      while (j < samples.length && samples[j].walk === walk && samples[j].d > leave) j++;
      const rejoins = j < samples.length && samples[j].walk === walk;
      if (rejoins) {
        // Ends at a return layer change (the sample before or after it is on another layer).
        const before = samples[i - 1];
        const after = samples[j];
        const inside = samples.slice(i, j).some((p, k, sl) => k > 0 && p.layer !== sl[k - 1].layer);
        const changes = inside || (before && before.layer !== samples[i].layer) || (after && after.layer !== samples[j - 1].layer);
        const nearHop = (p: Pt) => hopVias.some((t) => dist(t.at, p) <= 0.6);
        if (changes && samples.slice(i, j).some(nearHop)) {
          // The walk out to the ground via and back is the hop, graded on its own. Where the return
          // runs under the trace on a farther plane (laterally within h), that extra height is a
          // deviation of its own, so the slice is split there. Only a run of some length: the few
          // millimetres round the signal via's antipad cluster are the hop itself.
          const minRun = Math.max(3, 10 * h);
          // Within the hop's own reach of its ground via (that via's distance to the signal via,
          // plus a millimetre) the far-plane run is the walk to the via: the hop already counts it.
          // Past that reach any extra loop is charged, not only a run under the trace: a detour
          // round a blocker 9 mm on that happens to share the slice is no part of the hop.
          const under = (p: Sample) => !hopVias.some((t) => dist(p, t.at) <= t.r);
          const runs: [number, number][] = [];
          for (let k = i; k < j; ) {
            let m = k;
            while (m < j && under(samples[m])) m++;
            if (m - k > 1 && Math.abs(samples[m - 1].s - samples[k].s) >= minRun) runs.push([k, m]);
            k = Math.max(m, k + 1);
            while (k < j && !under(samples[k])) k++;
          }
          let k = i;
          for (const [a, b] of runs) {
            if (a > k) emit(k, a, true);
            emit(a, b, false);
            k = b;
          }
          if (k < j) emit(k, j, true);
        } else emit(i, j, false);
      }
      // A run that lasts to the end of the path, beside a pin of the net, is the lead from the
      // receiver pin onto the plane (the far-end counterpart of the driver closure). Like a hop it
      // is excused only within reach of that end: a return off the trace for longer is loop area
      // whether or not it comes back before the pin. A path that stops short of the trace is a
      // stretch the solver failed to explain.
      // (j is past the end of this walk here: each branch of the trace is a walk of its own.)
      else {
        const end = samples[j - 1];
        const reach = Math.max(3, 10 * h);
        let k = j - 1;
        while (k > i && dist(samples[k - 1], end) <= reach) k--;
        // Only where it runs beside the trace. A return under the trace on a farther plane all the way
        // to the end has no nearer ground to be compared with, and is left as it was.
        for (let a = i; a < k; ) {
          let b = a;
          while (b < k && samples[b].lat > h) b++;
          if (b - a > 1) emit(a, b, false);
          a = Math.max(b, a + 1);
        }
        if (!atNetPad(end) && !atNetPad(end.foot)) {
          const out = samples.slice(i, j).filter((p) => p.d > h);
          if (out.length > 1) errors.push({ at: out[Math.floor(out.length / 2)], pts: out.map((p) => ({ x: p.x, y: p.y })) });
        }
      }
      i = Math.max(j, i + 1);
    }
  return { excursions, errors, samples };
}

function onPath(pts: Path, p: Pt, tol: number): boolean {
  for (let i = 1; i < pts.length; i++) if (distPointSeg(p, pts[i - 1], pts[i]) <= tol) return true;
  return dist(pts[0], p) <= tol;
}

function keptTraces(traces: ReturnTrace[], excursions: CheckExcursion[], errors: CheckError[], segs: Seg[], h: number): ReturnTrace[] {
  const minors = excursions.filter((e) => e.grade === 'minor' && !e.shallow && !e.viaLead).map((e) => e.returnPts);
  const bad = errors.map((e) => e.pts);
  const drop = (p: Pt) => {
    const d = nearestForward(p, segs).d;
    if (d > h && bad.some((pts) => onPath(pts, p, 0.15))) return true;
    return d > 0.2 * h && minors.some((pts) => onPath(pts, p, 0.15));
  };
  const out: ReturnTrace[] = [];
  for (const t of traces) {
    let run: Path = [];
    const flush = () => {
      if (run.length > 1) out.push({ ...t, pts: run });
      run = [];
    };
    for (const p of t.pts) {
      if (drop(p)) flush();
      else run.push(p);
    }
    flush();
  }
  return out;
}

/** A via (or a through-hole pad the trace uses to change layer) where the signal itself hops. */
function signalLayerVias(board: Board, net: string): Pt[] {
  const tracks = board.tracks.filter((t) => sameNet(t.net, net));
  const layersAt = (at: Pt) => {
    const layers = new Set<number>();
    for (const t of tracks) if (distPointSeg(at, t.a, t.b) < 0.45) layers.add(t.layer);
    return layers.size;
  };
  const out: Pt[] = [];
  for (const v of board.vias) if (sameNet(v.net, net)) out.push(v.at);
  for (const p of board.pads) {
    // A via dropped on a through-hole pad is one layer change, not two: counted twice, its return
    // via was charged twice.
    if (sameNet(p.net, net) && p.holeDiameter > 0 && layersAt(p.at) >= 2 && !out.some((q) => dist(q, p.at) < Math.max(0.5, p.holeDiameter))) out.push(p.at);
  }
  return out;
}

/**
 * One via hole the return steps around. A long swing, or two holes, is a real detour.
 * The area can be many times h² on a thin dielectric and is still only this hole.
 */
function singleViaAntipad(board: Board, slice: Sample[]): boolean {
  if (slice.length < 2) return false;
  const span = slice[slice.length - 1].s - slice[0].s;
  if (span > 4) return false;
  let peak = slice[0];
  for (const p of slice) if (p.d > peak.d) peak = p;
  if (peak.d > 1.6) return false;
  const forward = slice.map((p) => p.foot);
  const hits: Pt[] = [];
  const take = (at: Pt, reach: number) => {
    let near = forward.length === 1 && dist(at, forward[0]) <= reach;
    for (let i = 1; i < forward.length && !near; i++) near = distPointSeg(at, forward[i - 1], forward[i]) <= reach;
    if (near && !hits.some((h) => dist(h, at) < 0.4)) hits.push(at);
  };
  for (const v of board.vias) take(v.at, Math.max(0.7, v.diameter * 0.5 + 0.35));
  for (const p of board.pads) if (p.holeDiameter > 0) take(p.at, Math.max(0.7, p.holeDiameter * 0.5 + 0.35));
  // One via, or a small group (up to three) whose antipads merge under the trace: over a few
  // millimetres the return spreads round both sides, so the filament detour overstates it. A
  // longer row is a slot and stays a detour (span and count limits).
  return hits.length >= 1 && hits.length <= 3 && hits.some((h) => dist(peak, h) <= 1.6);
}

/** Distance from the via to the pad copper. Zero when the via sits in the copper. */
function gapPastPad(v: Pt, p: Pad): number {
  if (p.shape?.length) return distToPaths(v, p.shape);
  return dist(v, p.at);
}

function viaOnPad(v: Pt, p: Pad): boolean {
  return gapPastPad(v, p) <= BESIDE_PAD_MM + 1e-6;
}

/**
 * The ground via the return closes through. Every ground via that overlaps a driver ground pad
 * is a candidate, including one placed inside the exposed pad. Cost is the distance from the
 * signal pin plus the distance from the via out to its pad. The cheapest wins. Pad order is not used.
 */
function closureVia(board: Board, driver: string, signalAt: Pt): Pt | undefined {
  const comp = board.components.find((c) => c.designator === driver);
  if (!comp) return undefined;
  const own = board.pads.filter((p) => p.componentId === comp.id);
  const grounds = [...new Set(own.map((p) => p.net).filter((n): n is string => !!n && isGroundNet(n)))];
  const pads = grounds.flatMap((g) => returnPads(own, g).pads);
  const scored: { at: Pt; cost: number }[] = [];
  if (pads.length) {
    for (const v of board.vias) {
      const pad = pads
        .filter((p) => p.net && sameNet(v.net, p.net) && viaOnPad(v.at, p))
        .sort((a, b) => dist(v.at, a.at) - dist(v.at, b.at))[0];
      if (!pad) continue;
      const top = gapPastPad(v.at, pad);
      scored.push({ at: v.at, cost: dist(signalAt, v.at) + top });
    }
    // A through-hole ground pin is its own via to every layer.
    for (const p of pads) if (p.layer === MULTI_LAYER && p.holeDiameter > 0) scored.push({ at: p.at, cost: dist(signalAt, p.at) });
  }
  else {
    // A crystal has no ground pin. The stitching vias sit in the pour, within 100 mil of the
    // large signal pad, and that is as close as they can be.
    const signal = [...own].sort((a, b) => dist(a.at, signalAt) - dist(b.at, signalAt))[0];
    if (!signal) return undefined;
    for (const v of board.vias) {
      if (!v.net || !isGroundNet(v.net)) continue;
      const gap = gapPastPad(v.at, signal);
      if (gap > BESIDE_PAD_MM + 1e-6) continue;
      scored.push({ at: v.at, cost: dist(signalAt, v.at) + gap });
    }
  }
  scored.sort((a, b) => a.cost - b.cost || a.at.x - b.at.x || a.at.y - b.at.y);
  return scored[0]?.at;
}

/**
 * The signal pad the closure via belongs to, when no driver was named.
 * A via on this part's ground pad is the closure even when the signal pin is across the
 * package, farther than 4 mm. The lead between them is the loop closing. A via that is not
 * on that part, and farther than 4 mm from every signal pad, is left alone.
 */
function pinNearClosure(board: Board, net: string, at: Pt | undefined): Pt | undefined {
  if (!at) return undefined;
  let best: Pt | undefined;
  let d = Infinity;
  for (const p of board.pads) {
    if (!p.componentId || !p.net || !sameNet(p.net, net)) continue;
    const dd = dist(p.at, at);
    if (dd < d) {
      d = dd;
      best = p.at;
    }
  }
  if (best && d <= 4) return best;
  let onPart: { at: Pt; d: number } | undefined;
  for (const gnd of board.pads) {
    if (!gnd.componentId || !gnd.net || !isGroundNet(gnd.net) || !viaOnPad(at, gnd)) continue;
    for (const p of board.pads) {
      if (p.componentId !== gnd.componentId || !p.net || !sameNet(p.net, net)) continue;
      const dd = dist(p.at, at);
      if (!onPart || dd < onPart.d) onPart = { at: p.at, d: dd };
    }
  }
  return onPart?.at;
}

function hopsOf(board: Board, net: string, transitions: ReturnVia[], samples: Sample[], h: number, pinAt: Pt | undefined, closureAt: Pt | undefined, findings: Analysis['findings']): CheckHop[] {
  const signals = signalLayerVias(board, net);
  if (!signals.length || !transitions.length) return [];
  const pin = pinAt ? nearestSample(samples, pinAt) : undefined;
  const pinIdx = pin ? samples.indexOf(pin) : -1;
  const onClosure = (v: ReturnVia) => {
    if (closureAt && dist(v.at, closureAt) <= 0.5) return true;
    if (!pin || pinIdx < 0) return false;
    let best = Infinity;
    let idx = 0;
    for (let i = 0; i < samples.length; i++) {
      const d = dist(samples[i], v.at);
      if (d < best) {
        best = d;
        idx = i;
      }
    }
    return best < 1.2 && idx < pinIdx && samples[idx].walk === pin.walk;
  };
  const stitching = transitions.filter((v) => !onClosure(v));
  if (!stitching.length) return [];
  const hops: CheckHop[] = signals.map((sig) => {
    let via = stitching[0];
    let distance = dist(via.at, sig);
    for (const v of stitching) {
      const d = dist(v.at, sig);
      if (d < distance) {
        distance = d;
        via = v;
      }
    }
    const near = nearPart(board, sig);
    const solver = (findings ?? []).find((f) => f.kind === 'return-via' && dist(f.at, via.at) < 0.75);
    const grade: Grade = solver?.severity === 'ok' ? 'ok' : solver?.severity === 'warn' ? (hopGrade(distance, h) === 'ok' ? 'ok' : 'note') : hopGrade(distance, h);
    return { at: via.at, from: { x: sig.x, y: sig.y }, distance, grade, fromSignalVia: true, near };
  });
  return hops;
}

function nearestSample(samples: Sample[], at: Pt): Sample | undefined {
  let best: Sample | undefined;
  let d = Infinity;
  for (const s of samples) {
    const dd = dist(s, at);
    if (dd < d) {
      d = dd;
      best = s;
    }
  }
  return best;
}

/** Loop area (path × h) over the net's baseline area (length × h). The height cancels. */
/** A closure (decap or ground via) this close to the pin is good practice on any trace. */
const CLOSURE_OK_MM = 3;
/** Under this a closure is at most noted, however short the trace. */
const CLOSURE_FLAG_MM = 6;

function loopGrade(pathMm: number, netMm: number): Grade {
  if (!Number.isFinite(pathMm) || !(netMm > 0)) return 'flag';
  // The fraction of the trace alone made a 1.6 mm decap on a 2 mm trace a flag. The loop it adds
  // is tiny in absolute terms, so short closures are fine whatever the trace length.
  if (pathMm <= CLOSURE_OK_MM) return 'ok';
  const frac = pathMm / netMm;
  if (frac > 0.5 && pathMm > CLOSURE_FLAG_MM) return 'flag';
  if (frac > 0.25) return 'note';
  return 'ok';
}

function closuresOf(board: Board, net: string, driver: string | undefined, samples: Sample[], netMm: number, supplyUnknown: boolean, closureAt?: Pt, hints?: LoopHints): { closures: CheckClosure[]; loop?: CheckLoop } {
  if (!driver) return { closures: [] };
  const comp = board.components.find((c) => c.designator === driver);
  // The driver's pin on the net, or the series part's pad when it drives through one (U13 via R44).
  const pin = comp && (driverPad(board, driver, net, hints) ?? driverEntry(board, driver, net)?.pad);
  const out: CheckClosure[] = [];
  const via = closureAt ?? (pin ? closureVia(board, driver, pin.at) : undefined);
  if (pin && via && samples.length) {
    const atPin = nearestSample(samples, pin.at)!;
    const here = samples.filter((s) => s.walk === atPin.walk);
    const atVia = nearestSample(here, via) ?? atPin;
    const length = Math.abs(atPin.s - atVia.s) + dist(atVia, via);
    const own = board.pads.filter((p) => p.componentId === comp!.id);
    const grounds = [...new Set(own.map((p) => p.net).filter((n): n is string => !!n && isGroundNet(n)))];
    const atPad = grounds.flatMap((g) => returnPads(own, g).pads).some((p) => viaOnPad(via, p));
    const signalPad = [...own].sort((a, b) => dist(a.at, pin.at) - dist(b.at, pin.at))[0];
    // No ground pin on the part (a crystal). A via within 100 mil of the signal pad is already
    // as close as the pad allows, so the package spacing is not a missing via.
    const beside = !atPad && grounds.length === 0 && !!signalPad && gapPastPad(via, signalPad) <= BESIDE_PAD_MM + 1e-6;
    out.push({
      kind: 'gnd',
      at: via,
      length,
      grade: atPad || beside ? 'ok' : loopGrade(length, netMm),
      text: atPad
        ? `${driver} ground via is at the ground pad`
        : beside
          ? `${driver} ground via is beside the pad`
          : `${driver} ground via is ${length.toFixed(1)} mm from the pin`,
    });
  }
  else if (driver) {
    // A part with no ground pin on this board (a connector carrying a balanced pair, a module
    // with only its signals wired) closes the loop off the board, through the cable or the
    // module: the board cannot be graded for it, so it is unknown rather than flagged.
    const ownPads = comp ? board.pads.filter((p) => p.componentId === comp.id) : [];
    // A crystal or other passive with no ground pin still closes on the board, through the
    // parts around it: a missing ground via there is a real finding.
    const groundless = !!comp && !isPassive(comp) && !/^[XY]\d/i.test(comp.designator) && !ownPads.some((p) => p.net && isGroundNet(p.net));
    out.push(
      groundless
        ? { kind: 'gnd', at: pin?.at ?? { x: 0, y: 0 }, length: Infinity, grade: 'unknown', text: `${driver} has no ground pin on this board: the loop closes off the board` }
        : { kind: 'gnd', at: pin?.at ?? { x: 0, y: 0 }, length: Infinity, grade: 'flag', text: `${driver} has no ground via to the reference` },
    );
  }
  // Computed for both drive types. The score counts it only for push-pull, so a stored check
  // can be rescored when the user changes the drive type without solving again.
  if (!pin) return { closures: out };
  if (supplyUnknown) {
    out.push({ kind: 'vdd', at: pin.at, length: NaN, grade: 'unknown', text: `${driver} supply loop unknown` });
    return { closures: out };
  }
  const refNet = comp && board.pads.find((p) => p.componentId === comp.id && p.net && isGroundNet(p.net))?.net;
  if (!refNet) return { closures: out };
  const loop = driverLoop(board, driver, net, refNet, hints);
  if (!loop?.supplyPin) return { closures: out };
  const used: CheckLoop = {
    supplyPin: `${driver}.${loop.supplyPin.number}`,
    ...(loop.supplyPin.net ? { supplyNet: loop.supplyPin.net } : {}),
    ...(loop.decap ? { decap: loop.decap.component.designator } : {}),
    source: { ...loop.source },
    ...(loop.rejected?.length ? { rejected: [...loop.rejected] } : {}),
  };
  if (!loop.decap) {
    out.push({ kind: 'vdd', at: loop.supplyPin.at, length: Infinity, grade: 'flag', text: `No decap from ${driver} ${loop.supplyPin.net} to ${refNet}` });
    return { closures: out, loop: used };
  }
  const pours = board.pours.filter((p) => sameNet(p.net, refNet)).flatMap((p) => (p.poured?.length ? p.poured : p.outline));
  const gap = loop.decap.refPad.net && sameNet(loop.decap.refPad.net, refNet) ? 0 : (pours.length ? distToPaths(loop.decap.refPad.at, pours) : 0);
  const length = dist(loop.supplyPin.at, loop.decap.supplyPad.at) + gap;
  out.push({
    kind: 'vdd',
    at: loop.decap.component.at,
    length,
    grade: loopGrade(length, netMm),
    text: `${driver} supply decap ${loop.decap.component.designator} is ${length.toFixed(1)} mm from the pin`,
  });
  return { closures: out, loop: used };
}

/** A distance we tell the user to aim for. Never tighter than 3h, and never under 1 mm. */
function practicalMm(h: number): string {
  return Math.max(3 * h, 1).toFixed(1);
}

function mil2(mm2: number): number {
  return mm2 / (MIL * MIL);
}

function deviationText(e: CheckExcursion, near: string): string {
  const area = `${e.dA.toFixed(1)} mm²`;
  const where = near ? ` near ${near}` : '';
  return e.blocker
    ? `Return detours around ${e.blocker}${where} (${area} extra loop)`
    : `Return leaves the trace${where} (${area} extra loop)`;
}

const termId = (kind: string, at: Pt) => `${kind}@${at.x.toFixed(2)},${at.y.toFixed(2)}`;

function termsOf(check: Omit<NetCheck, 'terms' | 'score' | 'status' | 'rW' | 'deviation'> & { r: number }): Term[] {
  const aim = practicalMm(check.h);
  const terms: Term[] = [];
  const share = check.length * check.h;
  for (const e of check.excursions) {
    const near = '';
    terms.push({
      id: termId('deviation', e.at),
      kind: 'deviation',
      coef: e.antipad || e.shallow || e.viaLead || !(share > 0) ? 0 : e.dA / share,
      text: deviationText(e, near),
      fix: e.blocker ? `move ${e.blocker} or stitch GND across it` : 'stitch GND across the gap',
      at: e.at,
      grade: e.grade === 'flag' ? 'flag' : e.grade === 'note' ? 'note' : 'ok',
    });
  }
  for (const hop of check.hops) {
    if (hop.grade === 'ok') continue;
    const place = hop.near ? ` near ${hop.near}` : '';
    const lead = hop.leadArea !== undefined ? `; the walk to it encloses ${hop.leadArea.toFixed(1)} mm² (9h² or more)` : '';
    terms.push({
      id: termId('transition', hop.from ?? hop.at),
      kind: 'transition',
      coef: hop.grade === 'flag' ? GRADE_COEF.flag : GRADE_COEF.note,
      text: `Return via ${hop.distance.toFixed(1)} mm from the signal via${place}${lead}`,
      fix: `add a GND via within ~${aim} mm`,
      at: hop.at,
      grade: hop.grade,
    });
  }
  for (const u of check.unreached ?? []) {
    if (u.grade !== 'flag') continue;
    terms.push({
      kind: 'unreached',
      coef: check.length > 0 ? UNREACHED_K * Math.min(1, u.lengthMm / check.length) : 0,
      text: u.text,
      fix: u.part ? `join the GND copper under the trace to ${u.part}'s ground, or stitch the islands together` : 'join the GND copper under the trace, or stitch the islands together',
      at: u.at,
      grade: 'flag',
    });
  }
  for (const c of check.closures) {
    if (c.grade === 'ok' || c.grade === 'unknown') continue;
    const flagged = c.grade === 'flag';
    terms.push({
      id: termId(`closure-${c.kind}`, c.at),
      kind: 'closure',
      coef: flagged ? GRADE_COEF.flag : GRADE_COEF.note,
      supply: c.kind === 'vdd',
      text: c.text,
      fix: c.kind === 'gnd' ? `add a GND via within ~${aim} mm of ${check.driver}` : `add a decap within ~${aim} mm of ${check.driver}`,
      at: c.at,
      grade: c.grade,
    });
  }
  return terms;
}

/**
 * Penalty of a trace whose whole length has no return on the ground copper. A return that cannot
 * close on the board couples across the gap or leaves through a cable: no better than the longest
 * detour, so the whole trace unreached costs about as much as a return far off it (r ≈ 20).
 */
const UNREACHED_K = 20;

/** The unreached stretches of a solved return, each named by the part at its far end. */
function unreachedOf(board: Board, net: string, stretches: { pts: Path; lengthMm: number }[]): CheckUnreached[] {
  const comps = new Map(board.components.map((c) => [c.id, c]));
  const partAt = (pt: Pt) => {
    const pad = board.pads
      .filter((p) => p.componentId && sameNet(p.net, net) && dist(p.at, pt) <= 1)
      .sort((a, b) => dist(a.at, pt) - dist(b.at, pt))[0];
    return pad?.componentId ? comps.get(pad.componentId) : undefined;
  };
  // Same rule as the driver closure: an active part with no ground pin closes its loop off the board.
  const groundless = (comp: Component | undefined) =>
    !!comp && !isPassive(comp) && !/^[XY]\d/i.test(comp.designator) && !board.pads.some((p) => p.componentId === comp.id && p.net && isGroundNet(p.net));
  return stretches.map((u) => {
    const near = partAt(u.pts[0]);
    const far = partAt(u.pts[u.pts.length - 1]);
    // Either end on such a part (a connector carrying the signal off the board): the return comes
    // back through the cable, which the board cannot show, so it is not a fault of the copper.
    const off = groundless(far) ? far : groundless(near) ? near : undefined;
    const mid = u.pts[Math.floor(u.pts.length / 2)] ?? u.pts[0];
    const to = far ? ` to ${far.designator}` : '';
    return {
      pts: u.pts,
      at: mid,
      lengthMm: u.lengthMm,
      ...(far ? { part: far.designator } : {}),
      grade: off ? 'unknown' : 'flag',
      text: off
        ? `${u.lengthMm.toFixed(1)} mm of the trace${to} has no return on this board: ${off.designator} has no ground pin, so the loop closes off the board`
        : `No ground path under ${u.lengthMm.toFixed(1)} mm of the trace${to}: the ground copper does not join it to the driver end`,
    } as CheckUnreached;
  });
}

function active(terms: Term[], drive: DriveType): Term[] {
  return terms.filter((t) => t.coef > 0 && !(t.supply && drive === 'open-drain'));
}

function scored(terms: Term[], w: number, drive: DriveType): { P: number; score: number; lines: PointLine[]; use: Term[]; points: number[] } {
  const use = active(terms, drive);
  const ps = use.map((t) => t.coef * w);
  const P = ps.reduce((s, p) => s + p, 0);
  const score = Math.round(100 / (1 + P));
  const lost = 100 - score;
  const raw = ps.map((p) => (P > 0 ? (lost * p) / P : 0));
  const floors = raw.map((r) => Math.floor(r));
  let left = lost - floors.reduce((s, n) => s + n, 0);
  const order = raw.map((r, i) => ({ i, f: r - floors[i] })).sort((a, b) => b.f - a.f);
  for (const o of order) {
    if (left <= 0) break;
    floors[o.i]++;
    left--;
  }
  const lines = use.map((t, i) => ({ points: floors[i], text: t.text, fix: t.fix, at: t.at }))
    .filter((l) => l.points > 0)
    .sort((a, b) => b.points - a.points);
  return { P, score, lines, use, points: floors };
}

function finish(check: Omit<NetCheck, 'score' | 'status' | 'rW' | 'deviation'>): NetCheck {
  const rW = check.r * check.w;
  const { score } = scored(check.terms, check.w, check.drive);
  return { ...check, rW, deviation: rwGrade(rW), score, status: statusOf(score) };
}

/**
 * Grades one solved return. `props.driver` is the end the solve started from; a bidirectional net
 * is solved once per end and the worse score is kept by `worseEnd`.
 */
function driverPinAt(board: Board, net: string, driver: string | undefined, hints?: LoopHints): Pt | undefined {
  return driver ? (driverPad(board, driver, net, hints) ?? driverEntry(board, driver, net)?.pad)?.at : undefined;
}

export function checkReturn(board: Board, analysis: Analysis, props: CheckProps): NetCheck {
  const h = heightOf(analysis.chains);
  const length = forwardLength(analysis.chains);
  const namedPin = driverPinAt(board, analysis.net, props.driver, props.loop);
  const closureAt = analysis.returnPath.closureAt ?? (namedPin && props.driver ? closureVia(board, props.driver, namedPin) : undefined);
  // No named driver: the via the solver closed on still belongs to the signal pad beside it.
  // The lead from that via up to the pin is the loop closing, not a detour along the trace.
  const pinAt = namedPin ?? pinNearClosure(board, analysis.net, closureAt);
  const built = measure(board, analysis.net, analysis.chains, analysis.returnPath.traces, h, pinAt, analysis.returnPath.transitions, analysis.returnPath.closureAt);
  const segs = forwardSegs(analysis.chains);
  const supplyUnknown = (analysis.findings ?? []).some((f) => f.kind === 'driver-loop' && f.message.includes('supply loop unknown'));
  const hops = hopsOf(board, analysis.net, analysis.returnPath.transitions, built.samples, h, pinAt, closureAt, analysis.findings);
  const { closures, loop } = closuresOf(board, analysis.net, props.driver, built.samples, length, supplyUnknown, closureAt, props.loop);
  leadRule(hops, built.excursions, h);
  const kept = keptTraces(analysis.returnPath.traces, built.excursions, built.errors, segs, h);
  const sumA = built.excursions.reduce((s, e) => s + (e.antipad || e.shallow || e.viaLead ? 0 : e.dA), 0);
  const r = length > 0 && h > 0 ? sumA / (length * h) : 0;
  const pin = props.pin ?? (props.driver ? props.loop?.driverPins?.[props.driver] : undefined);
  const partial = {
    net: analysis.net,
    driver: props.driver ?? '',
    pin,
    edge: props.edge,
    drive: props.drive,
    w: EDGE_WEIGHT[props.edge],
    h,
    length,
    r,
    excursions: built.excursions,
    hops,
    closures,
    ...(analysis.returnPath.unreached?.length ? { unreached: unreachedOf(board, analysis.net, analysis.returnPath.unreached) } : {}),
    ...(loop ? { loop } : {}),
    errors: built.errors,
    chokes: [] as CheckChoke[],
    kept,
    ...(analysis.provisional ? { provisional: true } : {}),
  };
  // The place name is filled once the terms exist, from the same point.
  const terms = termsOf({ ...partial, excursions: partial.excursions }).map((t) => {
    if (t.kind !== 'deviation') return t;
    const e = partial.excursions.find((x) => x.at === t.at);
    const near = e ? nearPart(board, e.at) : '';
    return e ? { ...t, text: deviationText(e, near) } : t;
  });
  const { graded, extra } = gradeFindings(analysis.findings ?? [], { ...partial, terms }, props.drive);
  return finish({ ...partial, terms: [...terms, ...extra], graded });
}

/**
 * A via lead (the walk from the signal via to the ground via it hops through) is scored as the
 * hop, not as a deviation. When that walk encloses 9h² or more, the solver calls it a detour
 * over 9h², so the hop is at least a note.
 */
function leadRule(hops: CheckHop[], excursions: CheckExcursion[], h: number): void {
  const limit = 9 * h * h;
  for (const e of excursions) {
    if (!e.viaLead || e.antipad || e.shallow || !(e.dA >= limit) || !hops.length) continue;
    // The lead runs from a signal via: the hop of the signal via nearest it (several can share a ground via).
    const near = (x: CheckHop) => Math.min(leadDist(e, x.from ?? x.at), leadDist(e, x.at) + 0.01);
    const hop = hops.reduce((a, b) => (near(a) <= near(b) ? a : b));
    hop.leadArea = Math.max(hop.leadArea ?? 0, e.dA);
    if (hop.grade === 'ok') hop.grade = 'note';
  }
}

function leadDist(e: CheckExcursion, at: Pt): number {
  let d = dist(e.at, at);
  for (const p of e.returnPts) d = Math.min(d, dist(p, at));
  return d;
}

const severityOf = (g: Grade): Severity3 => (g === 'flag' ? 'error' : g === 'note' ? 'warning' : 'info');
const LOOP_KINDS = /^(return-detour|minor-cut|minor|flagged|slot-crossing|split-crossing|off-reference|no-reference|return-path|band-coverage)$/;
const VIA_KINDS = /^(via-return|return-via|stitching-via|via-no-reference)$/;
const DRIVER_KINDS = /^(driver-loop|loop-closure|decap|supply|ground|pin)$/;
/** How far from a finding a check item may be and still be the same copper, mm. */
const MATCH_MM = 3;

/**
 * Each solver finding is scored by the check item on the same copper: an excursion (or the hop,
 * for a via lead), a hop, or a driver closure. Its severity becomes that item's grade. A finding
 * with no such item gets a term of its own: error 0.5, warning 0.1, info 0 (× w).
 */
function gradeFindings(findings: Analysis['findings'], check: Pick<NetCheck, 'excursions' | 'hops' | 'closures' | 'h' | 'length' | 'kept'> & { terms: Term[] }, drive: DriveType): { graded: GradedFinding[]; extra: Term[] } {
  const graded: GradedFinding[] = [];
  const extra: Term[] = [];
  const termOf = (id: string) => check.terms.find((t) => t.id === id);
  // A via finding sits at the signal via; a hop is keyed by the signal via it serves, so two signal
  // vias sharing one ground via are two terms and each finding lands on its own.
  const hopDist = (x: CheckHop, at: Pt) => Math.min(x.from ? dist(x.from, at) : Infinity, dist(x.at, at));
  const viaTerm = (at: Pt) => {
    const hop = check.hops.filter((x) => hopDist(x, at) <= MATCH_MM + 2).sort((a, b) => hopDist(a, at) - hopDist(b, at))[0];
    return hop ? { id: termId('transition', hop.from ?? hop.at), grade: hop.grade } : undefined;
  };
  for (const f of findings) {
    const base = { kind: f.kind, message: f.message, at: f.at, solverSeverity: f.severity };
    let hit: { id: string; grade: Grade; why?: string } | undefined;
    if (LOOP_KINDS.test(f.kind)) {
      const e = check.excursions.filter((x) => leadDist(x, f.at) <= MATCH_MM).sort((a, b) => leadDist(a, f.at) - leadDist(b, f.at))[0];
      if (e?.viaLead) {
        const v = viaTerm(e.at);
        hit = v ? { ...v, why: v.grade === 'ok' ? 'the walk to the return via is scored as the hop, graded ok' : undefined } : { id: termId('deviation', e.at), grade: 'ok', why: 'walk to a return via that closes the loop at the driver' };
      }
      else if (e) {
        const t = termOf(termId('deviation', e.at));
        const charged = !!t && t.coef > 0;
        hit = { id: termId('deviation', e.at), grade: charged ? (e.grade === 'minor' ? 'ok' : e.grade) : 'ok', why: charged ? undefined : e.antipad ? 'only steps round a via antipad' : e.shallow ? 'stays within 1 mm of the trace, under 2.5 mm²' : 'no extra loop area' };
      }
      else if (check.kept.some((t) => t.pts.some((q, k) => k > 0 && distPointSeg(f.at, t.pts[k - 1], q) <= 1))) {
        // The drawn return runs here and the check measured no excursion: no extra loop to charge.
        hit = { id: termId('measured', f.at), grade: 'ok', why: 'the drawn return runs here with no measurable extra loop' };
      }
    }
    else if (VIA_KINDS.test(f.kind)) {
      const v = viaTerm(f.at);
      if (v) hit = { ...v, why: v.grade === 'ok' ? 'return via within the hop limit' : undefined };
    }
    else if (DRIVER_KINDS.test(f.kind) && check.closures.length) {
      const supply = /supply|decap|rising/i.test(f.message);
      const c = check.closures.find((x) => x.kind === (supply ? 'vdd' : 'gnd'));
      const open = supply && drive === 'open-drain';
      hit = c
        ? {
            id: termId(`closure-${c.kind}`, c.at),
            grade: open ? 'ok' : c.grade,
            why: open ? 'open-drain: the supply loop does not carry this edge' : c.grade === 'unknown' ? 'not known from the board' : c.grade === 'ok' ? 'closure within the limit' : undefined,
          }
        : { id: termId(supply ? 'closure-vdd' : 'closure-gnd', f.at), grade: 'unknown', why: supply ? 'no supply pin found for the driver: pass supplyPin to grade this loop' : 'no driver ground closure graded' };
    }
    if (hit) {
      const g = hit.grade === 'unknown' ? 'ok' : hit.grade;
      graded.push({ ...base, severity: severityOf(g), term: hit.id, ...(g === 'ok' && hit.why ? { why: hit.why } : {}) });
      continue;
    }
    const grade: Grade = f.severity === 'error' ? 'flag' : f.severity === 'warn' ? 'note' : 'ok';
    const id = termId(`finding-${f.kind}`, f.at);
    if (grade !== 'ok' && !extra.some((t) => t.id === id))
      extra.push({ id, kind: 'finding', coef: GRADE_COEF[grade], text: f.message, fix: 'see the finding', at: f.at, grade });
    graded.push({ ...base, severity: severityOf(grade), ...(grade !== 'ok' ? { term: id } : { why: 'information only' }) });
  }
  return { graded, extra };
}

const SOLVER_SEVERITY: Record<GradedFinding['solverSeverity'], Severity3> = { error: 'error', warn: 'warning', ok: 'info' };
const RANK: Record<Severity3, number> = { info: 0, warning: 1, error: 2 };

/** How the score was reached: every term with its points, and every finding with the term that scores it. */
export function breakdownOf(check: NetCheck): ScoreBreakdown {
  const { P, score, use, points } = scored(check.terms, check.w, check.drive);
  const graded = check.graded ?? [];
  const deductions: BreakdownDeduction[] = use.map((t, i) => ({
    id: t.id ?? termId(t.kind, t.at),
    kind: t.kind,
    grade: t.grade,
    severity: severityOf(t.grade),
    coef: t.coef,
    penalty: t.coef * check.w,
    points: points[i],
    text: t.text,
    fix: t.fix,
    at: t.at,
    findings: graded.map((f, k) => (f.term && f.term === t.id ? k : -1)).filter((k) => k >= 0),
  }));
  const findings = graded.map((f, k) => {
    const d = deductions.find((x) => x.findings.includes(k));
    const shared = d && d.findings[0] !== k ? `same copper as an earlier finding: ${d.id} is counted once` : undefined;
    // A finding counted with an earlier one keeps its own severity when that is lower than the term's.
    const own = SOLVER_SEVERITY[f.solverSeverity];
    const severity = shared && RANK[own] < RANK[f.severity] ? own : f.severity;
    const why = shared ?? f.why ?? (!d && f.term ? (check.drive === 'open-drain' && /closure-vdd/.test(f.term) ? 'open-drain: the supply loop does not carry this edge' : 'graded ok') : undefined);
    return { ...f, severity, ...(why ? { why } : {}), points: d && d.findings[0] === k ? d.points : 0 };
  });
  const notScored = [
    ...check.terms.filter((t) => !use.includes(t)).map((t) => ({ text: t.text, at: t.at, why: t.coef === 0 ? 'no penalty (shallow, antipad or via lead)' : 'open-drain: supply loop not used' })),
    ...check.errors.map((e) => ({ text: 'Return runs outside ±h and is not an excursion', at: e.at, why: 'solver error, not a design finding' })),
  ];
  return { formula: SCORE_FORMULA, start: 100, edge: check.edge, drive: check.drive, weight: check.w, penalty: P, deductions, findings, notScored, score, status: statusOf(score) };
}

/** Keeps the worse driver end as the net's score, and names the other end beside it. */
export function worseEnd(checks: NetCheck[]): NetCheck {
  if (checks.length <= 1) return checks[0];
  const worst = checks.reduce((a, b) => (a.score <= b.score ? a : b));
  const also = checks.filter((c) => c !== worst).map((c) => ({ driver: c.driver, score: c.score }));
  return { ...worst, driver: checks.map((c) => c.driver).filter(Boolean).join(' / '), also };
}

function pourPaths(board: Board, layer: number): Path[] {
  return board.pours.filter((p) => p.layer === layer && isGroundNet(p.net)).flatMap((p) => (p.poured?.length ? p.poured : p.outline));
}

function copperWidth(paths: Path[], at: Pt, dir: Pt): number {
  if (!paths.length || distToPaths(at, paths) > 0.05) return Infinity;
  const n = { x: -dir.y, y: dir.x };
  let width = 0;
  for (const sign of [-1, 1]) {
    for (let s = 0.05; s < 40; s += 0.05) {
      const q = { x: at.x + n.x * sign * s, y: at.y + n.y * sign * s };
      if (distToPaths(q, paths) > 0.05) break;
      width += 0.05;
    }
  }
  return width;
}

/**
 * Excursions of two or more nets that share a copper neck narrower than h. Replaces any choke
 * terms already on the checks, then rescores.
 */
export function assignChokes(board: Board, checks: NetCheck[]): NetCheck[] {
  const h = checks.reduce((m, c) => Math.min(m, c.h), checks[0]?.h ?? DEFAULT_HEIGHT_MM);
  const cell = Math.max(0.3, h / 2);
  interface Hit { net: string; w: number; x: number; y: number; layer: number; dx: number; dy: number }
  const hits: Hit[] = [];
  for (const c of checks) {
    for (const e of c.excursions) {
      const pts = e.returnPts;
      for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 40))) {
        const p = pts[i];
        const q = pts[Math.min(pts.length - 1, i + 1)];
        const d = sub(q, p);
        const l = Math.hypot(d.x, d.y) || 1;
        hits.push({ net: c.net, w: c.w, x: p.x, y: p.y, layer: e.layer, dx: d.x / l, dy: d.y / l });
      }
    }
  }
  const key = (h: Hit) => `${h.layer}:${Math.round(h.x / cell)}:${Math.round(h.y / cell)}`;
  const groups = new Map<string, Hit[]>();
  for (const h of hits) {
    const k = key(h);
    const list = groups.get(k) ?? [];
    list.push(h);
    groups.set(k, list);
  }
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    const p = parent.get(k);
    if (!p || p === k) return k;
    const r = find(p);
    parent.set(k, r);
    return r;
  };
  const unite = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const k of groups.keys()) parent.set(k, k);
  for (const k of groups.keys()) {
    const [layer, ix, iy] = k.split(':').map(Number);
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const n = `${layer}:${ix + dx}:${iy + dy}`;
      if (groups.has(n)) unite(k, n);
    }
  }
  const clusters = new Map<string, Hit[]>();
  for (const [k, list] of groups) {
    const r = find(k);
    const cur = clusters.get(r) ?? [];
    cur.push(...list);
    clusters.set(r, cur);
  }
  const chokes: CheckChoke[] = [];
  for (const list of clusters.values()) {
    const nets = [...new Set(list.map((h) => h.net))];
    if (nets.length < 2) continue;
    let dx = 0;
    let dy = 0;
    for (const h of list) {
      dx += h.dx;
      dy += h.dy;
    }
    const l = Math.hypot(dx, dy) || 1;
    const dir = { x: dx / l, y: dy / l };
    let best = Infinity;
    let at = { x: list[0].x, y: list[0].y };
    const seen = new Set<string>();
    for (const h of list) {
      const id = `${h.layer}:${h.x.toFixed(2)}:${h.y.toFixed(2)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const w = copperWidth(pourPaths(board, h.layer), h, dir);
      if (w < best) {
        best = w;
        at = h;
      }
    }
    if (!(best < h)) continue;
    const weights = new Map<string, number>();
    for (const h of list) weights.set(h.net, h.w);
    const severity = [...weights.values()].reduce((s, w) => s + w, 0);
    if (chokes.some((c) => dist(c.at, at) < h)) continue;
    chokes.push({ at, nets, severity, width: best });
  }
  return checks.map((c) => {
    const mine = chokes.filter((k) => k.nets.includes(c.net));
    const terms = c.terms.filter((t) => t.kind !== 'choke');
    for (const k of mine) {
      const others = k.nets.filter((n) => n !== c.net);
      terms.push({
        id: termId('choke', k.at),
        kind: 'choke',
        coef: 0.2,
        text: `Shares a narrow spot with ${others.join(', ')}`,
        fix: 'separate these returns or widen the copper',
        at: k.at,
        grade: 'note',
      });
    }
    return finish({ ...c, chokes: mine, terms });
  });
}

/** A check with its choke-point terms taken out: the score on the net's own copper, whatever else was checked. */
export function withoutChokes(check: NetCheck): NetCheck {
  if (!check.chokes.length && !check.terms.some((t) => t.kind === 'choke')) return check;
  return finish({ ...check, chokes: [], terms: check.terms.filter((t) => t.kind !== 'choke') });
}

/** The stored checks without one net. A choke that no longer joins two remaining nets is dropped, and the scores are worked out again. */
export function dropCheck(checks: NetCheck[], net: string): NetCheck[] {
  const rest = checks.filter((c) => !sameNet(c.net, net));
  const kept = new Set(rest.map((c) => c.net));
  return rest.map((c) => {
    const mine = c.chokes
      .map((k) => ({ ...k, nets: k.nets.filter((n) => kept.has(n)), severity: k.nets.filter((n) => kept.has(n)).reduce((s, n) => s + (rest.find((r) => r.net === n)?.w ?? 0), 0) }))
      .filter((k) => k.nets.length >= 2 && k.nets.includes(c.net));
    const terms = c.terms.filter((t) => t.kind !== 'choke');
    for (const k of mine) {
      terms.push({
        id: termId('choke', k.at),
        kind: 'choke',
        coef: 0.2,
        text: `Shares a narrow spot with ${k.nets.filter((n) => n !== c.net).join(', ')}`,
        fix: 'separate these returns or widen the copper',
        at: k.at,
        grade: 'note',
      });
    }
    return finish({ ...c, chokes: mine, terms });
  });
}

/** A stored check after the user changes the edge class or the drive type. The path is not re-solved. */
export function withProps(check: NetCheck, patch: { edge?: EdgeClass; drive?: DriveType }): NetCheck {
  const edge = patch.edge ?? check.edge;
  const drive = patch.drive ?? check.drive;
  return finish({ ...check, edge, drive, w: EDGE_WEIGHT[edge] });
}

function place(p: Pt): string {
  return `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`;
}

export function findingsOf(check: NetCheck): FindingLine[] {
  const out: FindingLine[] = [];
  for (const u of check.unreached ?? [])
    out.push({ type: 'no return', at: u.at, value: `${u.lengthMm.toFixed(1)} mm`, grade: u.grade, text: u.text });
  for (const e of check.excursions) {
    if (e.shallow) continue;
    out.push({
      type: e.grade === 'minor' ? 'minor' : 'excursion',
      at: e.at,
      value: `${e.dA.toFixed(1)} mm² (${mil2(e.dA).toFixed(0)} mil²)`,
      grade: e.grade,
      text: deviationText(e, nearFrom(check, e.at)),
    });
  }
  for (const hop of check.hops) {
    if (hop.grade === 'ok') continue;
    out.push({
      type: hop.grade === 'flag' ? 'missing return via' : 'return via',
      at: hop.at,
      value: `${hop.distance.toFixed(2)} mm`,
      grade: hop.grade,
      text: check.terms.find((t) => t.kind === 'transition' && t.at === hop.at)?.text ?? `Return via ${hop.distance.toFixed(1)} mm`,
    });
  }
  for (const c of check.closures) {
    if (c.grade === 'ok') continue;
    if (c.kind === 'vdd' && check.drive === 'open-drain') continue;
    out.push({
      type: c.kind === 'gnd' ? 'driver ground' : 'driver supply',
      at: c.at,
      value: c.grade === 'unknown' ? 'unknown' : Number.isFinite(c.length) ? `${c.length.toFixed(2)} mm` : 'none',
      grade: c.grade,
      text: c.text,
    });
  }
  for (const e of check.errors) {
    out.push({ type: 'solver error', at: e.at, value: `${e.pts.length} points`, grade: 'unknown', text: 'Return runs outside ±h and is not an excursion (solver error, not scored)' });
  }
  for (const k of check.chokes) {
    out.push({
      type: 'choke point',
      at: k.at,
      value: `${k.nets.length} nets, severity ${k.severity.toFixed(1)}`,
      grade: 'note',
      text: `Shares a narrow spot with ${k.nets.filter((n) => n !== check.net).join(', ')}`,
    });
  }
  return out;
}

function nearFrom(check: NetCheck, at: Pt): string {
  const t = check.terms.find((x) => x.kind === 'deviation' && dist(x.at, at) < 1e-6);
  const m = t?.text.match(/near ([A-Z]+\d+)/);
  return m?.[1] ?? '';
}

export function pointsOf(check: NetCheck): PointLine[] {
  return scored(check.terms, check.w, check.drive).lines;
}

/** Board score: the average of the net scores weighted by edge class, and the three worst nets. */
export function viewOf(checks: NetCheck[]): CheckView {
  const wsum = checks.reduce((s, c) => s + c.w, 0);
  const score = wsum ? Math.round(checks.reduce((s, c) => s + c.score * c.w, 0) / wsum) : 100;
  const status = statusOf(score);
  const worst = [...checks].sort((a, b) => a.score - b.score || b.w - a.w).slice(0, 3);
  const header = `Return paths: ${score}/100 — ${status}. Worst: ${worst.map((c) => `${c.net} ${c.score}`).join(', ')}.`;
  const rows: CheckRow[] = [...checks]
    .sort((a, b) => a.score - b.score || a.net.localeCompare(b.net))
    .map((c) => ({
      net: c.net,
      driver: c.driver,
      edge: c.edge,
      drive: c.drive,
      lengthMm: c.length,
      r: c.r,
      rW: c.rW,
      score: c.score,
      status: c.status,
      points: pointsOf(c),
      findings: findingsOf(c),
      also: c.also,
      ...(c.checkedAt ? { checkedAt: c.checkedAt } : {}),
    }));
  const designs = new Set(checks.map((c) => c.design?.hash));
  const latest = checks.map((c) => c.checkedAt).filter((x): x is string => !!x).sort().pop();
  const run = designs.size === 1 && checks[0]?.design && latest ? { at: latest, design: checks[0].design } : undefined;
  return { header, score, status, rows, ...(run ? { run } : {}) };
}

/** The lines under a net in the text report: the deductions, then each finding. */
export function reportLines(check: NetCheck): string[] {
  const lines = [`${check.net}: ${check.score}/100 ${check.status}${check.provisional ? ' provisional' : ''}, r ${check.r.toFixed(3)}, r_w ${check.rW.toFixed(3)}, driver ${check.driver || '—'}, ${check.edge}, ${check.drive}.`];
  for (const p of pointsOf(check)) lines.push(`-${p.points}  ${p.text}`, `    ${p.fix}`);
  for (const f of findingsOf(check)) lines.push(`${f.grade} ${f.type} ${place(f.at)}: ${f.value} — ${f.text}`);
  for (const a of check.also ?? []) lines.push(`Other end ${a.driver}: ${a.score}/100.`);
  for (const f of check.fixes ?? []) lines.push(f.kind === 'all' ? `With all these fixes: ${f.from} → ${f.score}/100.` : `Fix: ${f.text} → ${f.score}/100 (+${f.score - f.from}).`);
  return lines;
}

