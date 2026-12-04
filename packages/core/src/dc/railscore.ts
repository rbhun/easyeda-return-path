// A score per DC rail, by the same rules as the return-path score of a net: 100 / (1 + P), with
// P the sum of one coefficient per finding (error 0.5, warning 0.1, info 0) and weight 1.
import type { Pt } from '../types.js';
import { GRADE_COEF, SCORE_FORMULA, statusOf, type Severity3, type Status } from '../returncheck.js';
import type { NarrowFinding } from './ampacity.js';

/** IR drop up to this share of the load's tolerance is ok; up to all of it a warning; beyond, an error. */
export const DROP_OK_SHARE = 0.5;

export interface RailLoadInput {
  designator: string;
  currentA: number;
  /** Fraction of the rail voltage (0.05 = ±5 %), or volts. From BoardInfo load rows. */
  tolerance?: number;
  toleranceV?: number;
}

export interface RailScoreInput {
  rail: string;
  ground: string;
  /** Nominal rail voltage, V, when known. */
  voltage?: number;
  /** No load currents were given: drops are per amp and cannot be graded against a tolerance. */
  normalised: boolean;
  loads: RailLoadInput[];
  supply: { loadDrops: { designator: string; drop: number }[]; unconnected: string[] };
  ret?: { loadDrops: { designator: string; drop: number }[]; unconnected: string[] };
  narrow: NarrowFinding[];
}

export interface RailLoadResult {
  designator: string;
  currentA: number;
  /** Supply plus return drop at the load, V (V per A when normalised). */
  dropV: number;
  supplyDropV: number;
  returnDropV: number;
  /** Largest drop the tolerance allows, V; null when unknown. */
  allowedV: number | null;
  /** `input` when BoardInfo gives the load's tolerance, else `unknown`. */
  toleranceSource: 'input' | 'unknown';
  severity: Severity3 | 'unknown';
  connected: boolean;
}

export interface RailFinding {
  severity: Severity3;
  kind: 'ir-drop' | 'unconnected' | 'narrow-track' | 'choke' | 'via';
  text: string;
  at?: Pt;
  load?: string;
  points: number;
  why?: string;
}

export interface RailScore {
  rail: string;
  ground: string;
  voltage: number | null;
  formula: string;
  start: 100;
  weight: 1;
  penalty: number;
  deductions: { kind: RailFinding['kind']; severity: Severity3; coef: number; points: number; text: string; at?: Pt; load?: string }[];
  findings: RailFinding[];
  loads: RailLoadResult[];
  score: number;
  status: Status;
}

const mv = (v: number) => `${(v * 1000).toFixed(1)} mV`;

export function scoreRail(input: RailScoreInput): RailScore {
  const drops = (side: RailScoreInput['supply'] | undefined, d: string) => side?.loadDrops.find((x) => x.designator === d)?.drop ?? 0;
  const loads: RailLoadResult[] = input.loads.map((l) => {
    const connected = !input.supply.unconnected.includes(l.designator) && !(input.ret?.unconnected.includes(l.designator));
    const supplyDropV = Math.abs(drops(input.supply, l.designator));
    const returnDropV = Math.abs(drops(input.ret, l.designator));
    const allowed = l.toleranceV ?? (l.tolerance !== undefined && input.voltage !== undefined ? l.tolerance * input.voltage : undefined);
    const dropV = supplyDropV + returnDropV;
    const known = allowed !== undefined && allowed > 0 && !input.normalised;
    const severity: RailLoadResult['severity'] = !connected ? 'error' : !known ? 'unknown' : dropV <= DROP_OK_SHARE * allowed! ? 'info' : dropV <= allowed! ? 'warning' : 'error';
    return { designator: l.designator, currentA: l.currentA, dropV, supplyDropV, returnDropV, allowedV: allowed ?? null, toleranceSource: l.toleranceV !== undefined || l.tolerance !== undefined ? 'input' : 'unknown', severity, connected };
  });
  const findings: Omit<RailFinding, 'points'>[] = [];
  for (const l of loads) {
    if (!l.connected) {
      findings.push({ severity: 'error', kind: 'unconnected', load: l.designator, text: `${l.designator} has no copper path to the source on ${input.rail} or ${input.ground}` });
      continue;
    }
    const unit = input.normalised ? ' per A' : '';
    const base = `${l.designator}: IR drop ${mv(l.dropV)}${unit} (supply ${mv(l.supplyDropV)}, return ${mv(l.returnDropV)})`;
    if (l.severity === 'unknown') {
      findings.push({
        severity: 'info', kind: 'ir-drop', load: l.designator, text: base,
        why: input.normalised ? 'no load currents given: the drop is per amp' : l.toleranceSource === 'unknown' ? 'tolerance unknown: give the load a tolerance in BoardInfo' : 'rail voltage unknown: give the rail a voltage or the tolerance in volts',
      });
    }
    else findings.push({ severity: l.severity as Severity3, kind: 'ir-drop', load: l.designator, text: `${base}, ${Math.round((100 * l.dropV) / l.allowedV!)} % of the ${mv(l.allowedV!)} the tolerance allows` });
  }
  for (const n of input.narrow) {
    if (input.normalised) findings.push({ severity: 'info', kind: n.kind, at: n.at, text: n.text, why: 'no load currents given: currents are per amp' });
    else findings.push({ severity: 'warning', kind: n.kind, at: n.at, text: n.text });
  }
  const coef = (s: Severity3) => (s === 'error' ? GRADE_COEF.flag : s === 'warning' ? GRADE_COEF.note : GRADE_COEF.ok);
  const P = findings.reduce((s, f) => s + coef(f.severity), 0);
  const score = Math.round(100 / (1 + P));
  const lost = 100 - score;
  const raw = findings.map((f) => (P > 0 ? (lost * coef(f.severity)) / P : 0));
  const pts = raw.map(Math.floor);
  let left = lost - pts.reduce((s, x) => s + x, 0);
  for (const o of raw.map((r, i) => ({ i, f: r - pts[i] })).sort((a, b) => b.f - a.f)) {
    if (left <= 0) break;
    if (coef(findings[o.i].severity) === 0) continue;
    pts[o.i]++;
    left--;
  }
  const scoredFindings: RailFinding[] = findings.map((f, i) => ({ ...f, points: pts[i] }));
  return {
    rail: input.rail,
    ground: input.ground,
    voltage: input.voltage ?? null,
    formula: SCORE_FORMULA.replace(/; w:.*/, '; w = 1 for a rail; IR drop: ok up to 50 % of the tolerance, warning up to 100 %, error beyond'),
    start: 100,
    weight: 1,
    penalty: P,
    deductions: scoredFindings.filter((f) => coef(f.severity) > 0).map((f) => ({ kind: f.kind, severity: f.severity, coef: coef(f.severity), points: f.points, text: f.text, ...(f.at ? { at: f.at } : {}), ...(f.load ? { load: f.load } : {}) })),
    findings: scoredFindings,
    loads,
    score,
    status: statusOf(score),
  };
}
