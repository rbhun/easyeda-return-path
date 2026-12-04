// How well a rail's current comes back, scored on the return and not on the drop (the drop is a
// pass/fail against the rail's tolerance). Three things, each from the solved DC fields:
//
// 1. Ground offset: return current lifts each part's ground pins above the source's. Two parts that
//    exchange a signal see the difference added to it.
// 2. Supply loop: loads switch, and the switching current comes back along the lowest-inductance
//    path, under the supply route, as a signal's does. The DC field spreads by resistance instead,
//    so this one is solved with the HF return solver on the rail's routed tracks.
// 3. Shared return: the voltage this rail's ground current drops along the return of a signal
//    checked for HF is noise in that signal's loop (common-impedance coupling).
//
// The score is 100 / (1 + P) as for HF, with P the sum of the three terms.
import { analyzeNetSteps, type Analysis } from '../analyze.js';
import { AnalysisAborted, runSync, type RunOptions, type Steps } from '../budget.js';
import { isPassive } from '../driver.js';
import { sameNet } from '../nets.js';
import { checkReturn, EDGE_WEIGHT, statusOf, type EdgeClass, type Status } from '../returncheck.js';
import { MULTI_LAYER, type Board, type Path, type Pt } from '../types.js';
import { isGroundNet, looksLikePowerNet } from './rails.js';
import { cellOf, inGrid, padCells, type Grid } from './raster.js';
import type { DcNetResult, DcResult } from './solve.js';

export interface DcReturnOptions {
  /** Ground offset between two parts that exchange a signal, or along a signal's return, that is still fine, V. */
  offsetBudgetV: number;
  /** Returns of signal nets checked for HF, on the ground copper. */
  hfReturns?: DcHfReturn[];
}

export const defaultDcReturnOptions: DcReturnOptions = { offsetBudgetV: 0.01 };

export interface DcHfReturn {
  net: string;
  edge?: EdgeClass;
  /** The drawn return, per ground layer. */
  traces: { layer: number; pts: Path }[];
}

export interface GroundOffset {
  /** The two parts, and the signal nets they share (through series parts too). */
  a: string;
  b: string;
  nets: string[];
  /** |V(a ground) − V(b ground)|, V. */
  offsetV: number;
  /** offsetV ÷ the budget. */
  ratio: number;
  at: Pt;
}

export interface SupplyLoop {
  /** One routed net of the rail. */
  net: string;
  /** Routed length, mm. */
  lengthMm: number;
  /** Extra loop area over the ideal (return right under the route), ÷ (length × h), as on a signal trace. */
  r: number;
  extraAreaMm2: number;
  /** False for a net drawn only as a pour, or when the solve could not run (`reason`). */
  assessed: boolean;
  reason?: string;
  /** Where the return leaves the route or changes layer far from it, worst first; `p` is its penalty. */
  deviations: { kind: 'deviation' | 'transition' | 'unreached'; p: number; text: string; fix: string; at: Pt }[];
}

export interface SharedReturn {
  net: string;
  /** The rail's ground current's voltage drop along this net's return, peak to peak, V. */
  dropV: number;
  /** dropV ÷ the offset budget. */
  ratio: number;
  /** Length of the return, mm. */
  lengthMm: number;
  /** The two ends of that drop: highest and lowest ground voltage on the return. */
  at: Pt;
  from: Pt;
}

export interface DcReturnTerm {
  kind: 'offset' | 'loop' | 'shared';
  /** Score points this term costs. */
  points: number;
  text: string;
  fix: string;
  at: Pt;
}

export interface DcReturnScore {
  score: number;
  status: Status;
  /** No load currents were given: every load draws 1 A, so offsets and densities are per amp. */
  normalised: boolean;
  /** Each term's points; they add up to 100 − score. */
  terms: DcReturnTerm[];
  /** Worst first; at most the 10 worst pairs. */
  offsets: GroundOffset[];
  loops: SupplyLoop[];
  shared: SharedReturn[];
  budgets: { offsetBudgetV: number };
}

const MAX_OFFSETS = 10;
/** Offsets and drops under this, V, are solver noise and are not listed. */
const MIN_V = 1e-6;

/** Mean node voltage of the field at the pads, on the pad's layer (every layer for a through-hole pad). */
function padVoltage(g: Grid, r: DcNetResult, pads: Board['pads']): number | undefined {
  let sum = 0;
  let n = 0;
  for (const p of pads) {
    const cells = padCells(g, p.shape, p.at);
    for (const f of r.layers) {
      if (p.layer !== MULTI_LAYER && p.layer !== f.layer) continue;
      for (const c of cells) {
        const v = f.v[c];
        if (Number.isFinite(v) && f.weight[c] > 0) {
          sum += v;
          n++;
        }
      }
    }
  }
  return n ? sum / n : undefined;
}

const signalNet = (net: string | undefined): net is string => !!net && !isGroundNet(net) && !looksLikePowerNet(net);

/**
 * Pairs of active parts that exchange a signal: they share a signal net, directly or through a
 * two-pad series part (a resistor, a ferrite, a coupling cap).
 */
export function signalPairs(board: Board): { a: string; b: string; nets: string[] }[] {
  const parent = new Map<string, string>();
  const find = (n: string): string => {
    let r = n;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(n, r);
    return r;
  };
  const join = (a: string, b: string) => parent.set(find(a), find(b));
  const pads = new Map(board.pads.map((p) => [p.id, p]));
  for (const c of board.components) {
    const own = c.padIds.map((id) => pads.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
    if (own.length === 2 && signalNet(own[0].net) && signalNet(own[1].net)) join(own[0].net, own[1].net);
  }
  const groups = new Map<string, { parts: Set<string>; nets: Set<string> }>();
  for (const c of board.components) {
    if (isPassive(c)) continue;
    for (const id of c.padIds) {
      const net = pads.get(id)?.net;
      if (!signalNet(net)) continue;
      const root = find(net);
      const gr = groups.get(root) ?? { parts: new Set(), nets: new Set() };
      gr.parts.add(c.designator);
      gr.nets.add(net);
      groups.set(root, gr);
    }
  }
  const pairs = new Map<string, { a: string; b: string; nets: Set<string> }>();
  for (const gr of groups.values()) {
    const parts = [...gr.parts].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
    for (let i = 0; i < parts.length; i++)
      for (let k = i + 1; k < parts.length; k++) {
        const key = `${parts[i]}|${parts[k]}`;
        const pr = pairs.get(key) ?? { a: parts[i], b: parts[k], nets: new Set<string>() };
        for (const n of gr.nets) pr.nets.add(n);
        pairs.set(key, pr);
      }
  }
  return [...pairs.values()].map((p) => ({ a: p.a, b: p.b, nets: [...p.nets].sort() }));
}

/** Ground offset between every pair of parts that exchange a signal, from the solved ground field. */
export function groundOffsets(board: Board, dc: DcResult, budgetV: number): GroundOffset[] {
  const ret = dc.ret;
  if (!ret) return [];
  const potential = new Map<string, { v: number; at: Pt } | null>();
  const vOf = (designator: string) => {
    if (potential.has(designator)) return potential.get(designator);
    const comp = board.components.find((c) => c.designator === designator);
    const grounds = comp ? board.pads.filter((p) => p.componentId === comp.id && p.net && sameNet(p.net, ret.net)) : [];
    const v = grounds.length ? padVoltage(dc.grid, ret, grounds) : undefined;
    const out = v === undefined ? null : { v, at: comp!.at };
    potential.set(designator, out);
    return out;
  };
  const out: GroundOffset[] = [];
  for (const pr of signalPairs(board)) {
    const a = vOf(pr.a);
    const b = vOf(pr.b);
    if (!a || !b) continue;
    const offsetV = Math.abs(a.v - b.v);
    out.push({ ...pr, offsetV, ratio: budgetV > 0 ? offsetV / budgetV : 0, at: a.v > b.v ? a.at : b.at });
  }
  return out.sort((x, y) => y.offsetV - x.offsetV);
}

/**
 * The supply loop of each routed net of the rail. A load's switching current follows the
 * lowest-inductance path, back under its supply route, as a signal's does: the HF return solver
 * is run on the rail's tracks from the source, and its deviation and via-hop terms are kept
 * (closures and decaps are a signal driver's, not a rail's). A rail drawn as a pour over an
 * unbroken plane has its return under it; a pour is not assessed here.
 */
export function* supplyLoopsSteps(board: Board, dc: DcResult): Steps<SupplyLoop[]> {
  const out: SupplyLoop[] = [];
  const nets = dc.setup.railNets ?? [dc.setup.rail];
  const src = dc.setup.source;
  for (const net of nets) {
    const tracks = board.tracks.filter((t) => sameNet(t.net, net));
    const lengthMm = tracks.reduce((s, t) => s + Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y), 0);
    if (!tracks.length) {
      out.push({ net, lengthMm: 0, r: 0, extraAreaMm2: 0, assessed: false, reason: 'no tracks (a pour)', deviations: [] });
      continue;
    }
    const drivers = src.railPads.some((p) => p.net && sameNet(p.net, net)) ? [src.designator] : [];
    try {
      const an: Analysis = yield* analyzeNetSteps(board, net, { drivers });
      const ck = checkReturn(board, an, { driver: drivers[0], edge: 'slow', drive: 'open-drain' });
      const deviations = ck.terms
        .filter((t) => t.kind === 'deviation' || t.kind === 'transition' || t.kind === 'unreached')
        .filter((t) => t.coef > 0)
        .sort((x, y) => y.coef - x.coef)
        .map((t) => ({ kind: t.kind as 'deviation' | 'transition' | 'unreached', p: t.coef * EDGE_WEIGHT.slow, text: t.text.replace('signal via', 'rail via'), fix: t.fix, at: t.at }));
      const extraAreaMm2 = ck.excursions.reduce((sum, e) => sum + (e.antipad || e.shallow || e.viaLead ? 0 : e.dA), 0);
      out.push({ net, lengthMm: ck.length || lengthMm, r: ck.r, extraAreaMm2, assessed: true, deviations });
    } catch (e) {
      if (e instanceof AnalysisAborted && e.reason === 'cancelled') throw e;
      out.push({ net, lengthMm, r: 0, extraAreaMm2: 0, assessed: false, reason: e instanceof Error ? e.message : String(e), deviations: [] });
    }
  }
  return out;
}

/** The ground field's voltage at a point on a layer (bilinear over copper cells), V. */
function voltageAt(g: Grid, layers: Map<number, DcNetResult['layers'][number]>, layer: number, p: Pt): number | undefined {
  const f = layers.get(layer);
  if (!f) return undefined;
  const [ci, cj] = cellOf(g, p);
  let sum = 0;
  let n = 0;
  for (let dj = -1; dj <= 1; dj++)
    for (let di = -1; di <= 1; di++) {
      const i = ci + di;
      const j = cj + dj;
      if (!inGrid(g, i, j)) continue;
      const c = j * g.nx + i;
      const v = f.v[c];
      if (!(f.weight[c] > 0) || !Number.isFinite(v)) continue;
      const w = di || dj ? 0.25 : 1;
      sum += w * v;
      n += w;
    }
  return n ? sum / n : undefined;
}

/**
 * The voltage the rail's ground current drops along each HF-checked signal's return: the noise the
 * load's current puts into that signal's loop (common-impedance coupling). Peak to peak along the
 * drawn return, so a return that runs across the ground current's equipotentials picks up little.
 */
export function sharedReturns(board: Board, dc: DcResult, hf: DcHfReturn[], budgetV: number): SharedReturn[] {
  const ret = dc.ret;
  if (!ret) return [];
  const g = dc.grid;
  const railNets = [dc.setup.rail, ...(dc.setup.railNets ?? [])];
  const byLayer = new Map(ret.layers.map((f) => [f.layer, f]));
  const step = Math.max(g.cell, 0.25);
  const out: SharedReturn[] = [];
  for (const h of hf) {
    if (railNets.some((n) => sameNet(n, h.net)) || sameNet(h.net, ret.net)) continue;
    let lengthMm = 0;
    let lo: { v: number; at: Pt } | undefined;
    let hi: { v: number; at: Pt } | undefined;
    for (const tr of h.traces)
      for (let i = 1; i < tr.pts.length; i++) {
        const a = tr.pts[i - 1];
        const b = tr.pts[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        lengthMm += len;
        const n = Math.max(1, Math.ceil(len / step));
        for (let k = 0; k <= n; k++) {
          const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
          const v = voltageAt(g, byLayer, tr.layer, p);
          if (v === undefined) continue;
          if (!lo || v < lo.v) lo = { v, at: p };
          if (!hi || v > hi.v) hi = { v, at: p };
        }
      }
    if (!lo || !hi) continue;
    const dropV = hi.v - lo.v;
    out.push({ net: h.net, dropV, ratio: budgetV > 0 ? dropV / budgetV : 0, lengthMm, at: hi.at, from: lo.at });
  }
  return out.sort((x, y) => y.dropV - x.dropV);
}

const mv = (v: number) => `${(v * 1000).toFixed(1)} mV`;

/** The DC return score of a solved rail: ground offsets, supply loops and shared returns. */
export function dcReturnScore(board: Board, dc: DcResult, options: Partial<DcReturnOptions> = {}, run: RunOptions = {}): DcReturnScore {
  return runSync(dcReturnScoreSteps(board, dc, options), run);
}

export function* dcReturnScoreSteps(board: Board, dc: DcResult, options: Partial<DcReturnOptions> = {}): Steps<DcReturnScore> {
  const o: DcReturnOptions = { ...defaultDcReturnOptions, ...options };
  const per = dc.setup.normalised ? ' per A' : '';
  const raw: (Omit<DcReturnTerm, 'points'> & { p: number })[] = [];

  // No load current: nothing flows in the ground, so there is no offset or shared drop to report.
  const flows = dc.setup.loads.some((l) => l.current > 0) && !!dc.ret && dc.ret.loadDrops.some((d) => Math.abs(d.drop) > 0);
  const offsets = flows ? groundOffsets(board, dc, o.offsetBudgetV).filter((x) => x.offsetV >= MIN_V) : [];
  // The worst pair sets the term: the pairs share the same ground, so they are not independent.
  // A pair whose every signal has its own HF return is graded along that return (shared) instead.
  const solved = new Set((o.hfReturns ?? []).map((h) => h.net.toUpperCase()));
  const worst = offsets.find((x) => !x.nets.every((n) => solved.has(n.toUpperCase())));
  if (worst && worst.ratio > 0.5)
    raw.push({
      kind: 'offset', p: worst.ratio - 0.5, at: worst.at,
      text: `${worst.a} and ${worst.b} (${worst.nets.slice(0, 3).join(', ')}) sit ${mv(worst.offsetV)}${per} apart on ${dc.ret?.net ?? 'ground'} (budget ${mv(o.offsetBudgetV)})`,
      fix: `give ${dc.setup.source.designator}'s ground current a path that does not pass between ${worst.a} and ${worst.b}, or widen the ground between them`,
    });

  const loops = yield* supplyLoopsSteps(board, dc);
  for (const l of loops)
    for (const d of l.deviations)
      raw.push({ kind: 'loop', p: d.p, at: d.at, text: `${l.net} (supply route): ${d.text}`, fix: d.fix });

  const shared = flows && o.hfReturns?.length ? sharedReturns(board, dc, o.hfReturns, o.offsetBudgetV).filter((x) => x.dropV >= MIN_V) : [];
  for (const x of shared) {
    if (x.ratio <= 0.5) continue;
    const w = EDGE_WEIGHT[o.hfReturns!.find((h) => h.net === x.net)?.edge ?? 'normal'] / EDGE_WEIGHT.normal;
    raw.push({
      kind: 'shared', p: w * (x.ratio - 0.5), at: x.at,
      text: `${x.net}: ${dc.setup.rail}'s ground current drops ${mv(x.dropV)}${per} along its return (budget ${mv(o.offsetBudgetV)})`,
      fix: `keep ${dc.setup.source.designator}'s ground current away from ${x.net}'s return path, or move the load or its ground vias`,
    });
  }

  const P = raw.reduce((s, t) => s + t.p, 0);
  const score = Math.round(100 / (1 + P));
  const lost = 100 - score;
  const terms = raw
    .map(({ p, ...t }) => ({ ...t, points: P > 0 ? Math.round((lost * p) / P * 10) / 10 : 0 }))
    .sort((a, b) => b.points - a.points);
  return {
    score,
    status: statusOf(score),
    normalised: dc.setup.normalised,
    terms,
    offsets: offsets.slice(0, MAX_OFFSETS),
    loops,
    shared,
    budgets: { offsetBudgetV: o.offsetBudgetV },
  };
}
