// One HF scoring pipeline for the extension (live), the CLI audit and the tests (offline): which
// driver sets are solved, how their checks are combined, and how much of a score comes from the
// choke points shared with the other nets checked (`assignChokes`). Keeping it here is what makes a
// live score and an offline score of the same copper agree.
import { analyzeNet, type Analysis, type AnalyzeOptions } from './analyze.js';
import type { RunOptions } from './budget.js';
import { checkReturn, pointsOf, withoutChokes, worseEnd, type DriveType, type EdgeClass, type NetCheck, type PointLine } from './returncheck.js';
import { sameNet } from './nets.js';
import type { LoopHints } from './driver.js';
import type { Board } from './types.js';

/**
 * The driver sets a net is solved for: each driver alone when there are two or more (the net is
 * driven from either end and the worse end is kept), else the drivers as given (none included).
 */
export function solveSets(drivers: readonly string[]): string[][] {
  return drivers.length >= 2 ? drivers.map((d) => [d]) : [[...drivers]];
}

/** Scores the analyses `solveSets` asked for and keeps the worse end. */
export function scoreSolved(board: Board, solved: { drivers: string[]; analysis: Analysis }[], props: { edge: EdgeClass; drive: DriveType; loop?: LoopHints }): { analysis: Analysis; check: NetCheck } {
  const ends = solved.map((s) => ({ analysis: s.analysis, check: checkReturn(board, s.analysis, { driver: s.drivers[0], edge: props.edge, drive: props.drive, ...(props.loop ? { loop: props.loop } : {}) }) }));
  const check = worseEnd(ends.map((e) => e.check));
  const analysis = ends.reduce((a, b) => (a.check.score <= b.check.score ? a : b)).analysis;
  return { analysis, check };
}

/** Solves and scores one net synchronously, exactly as the extension does it in time slices. */
export function scoreNet(
  board: Board,
  net: string,
  props: { drivers: readonly string[]; edge: EdgeClass; drive: DriveType; loop?: LoopHints },
  options: Partial<AnalyzeOptions> = {},
  run: RunOptions = {},
): { analysis: Analysis; check: NetCheck } {
  const solved = solveSets(props.drivers).map((drivers) => ({ drivers, analysis: analyzeNet(board, net, { ...options, drivers, ...(props.loop ? { loop: props.loop } : {}) }, run) }));
  return scoreSolved(board, solved, props);
}

export interface ChokeBreakdown {
  /** The narrow spots this net shares with others, and the nets it shares each with. */
  chokePoints: { at: { x: number; y: number }; width: number; nets: string[] }[];
  /** The deductions the choke points cost. */
  chokeDeductions: PointLine[];
  /** The score on this net's own copper: depends on no other net having been checked. */
  scoreWithoutChokes: number;
}

/** How much of a check's score depends on the other nets checked with it. */
export function chokeBreakdown(check: NetCheck): ChokeBreakdown {
  const choke = new Set(check.terms.filter((t) => t.kind === 'choke').map((t) => t.text));
  return {
    chokePoints: check.chokes.map((k) => ({ at: k.at, width: k.width, nets: k.nets.filter((n) => !sameNet(n, check.net)) })),
    chokeDeductions: pointsOf(check).filter((p) => choke.has(p.text)),
    scoreWithoutChokes: withoutChokes(check).score,
  };
}
