// The scoring rules in one object, for `mcp.rcp.info` and the README: a review sets its
// pass/fail thresholds against these numbers.
import { EDGE_WEIGHT, GRADE_COEF, SCORE_FORMULA, STATUS_CUTOFFS } from './returncheck.js';
import { DROP_OK_SHARE } from './dc/railscore.js';

export const SCORING_RULES = {
  formula: SCORE_FORMULA,
  start: 100,
  /** Coefficient per graded term; a finding's points are its share of 100 − score. */
  coef: { error: GRADE_COEF.flag, warning: GRADE_COEF.note, info: GRADE_COEF.ok, choke: 0.2, deviation: 'extra loop area / (length × h)' },
  edgeWeight: { ...EDGE_WEIGHT },
  status: { Good: `score ≥ ${STATUS_CUTOFFS.good}`, Fair: `${STATUS_CUTOFFS.fair} ≤ score < ${STATUS_CUTOFFS.good}`, 'Needs work': `score < ${STATUS_CUTOFFS.fair}` },
  cutoffs: { ...STATUS_CUTOFFS },
  findings: [
    'Every solver finding is graded: it either maps to a score term on the same copper (its points are that term\'s share) or gets its own term (error 0.5, warning 0.1, info 0).',
    'A via whose lead to the nearest ground via encloses 9h² or more is at least a warning.',
    'A solver error the scorer cannot place is graded unknown and not scored; its why says what input is missing.',
  ],
  roles: 'driver, receivers, drive, edge, supplyPin and speedHz each carry source "input" (request or BoardInfo) or "guessed"; the score uses the roles shown.',
  rail: {
    formula: `${SCORE_FORMULA.split(';')[0]}; w = 1`,
    irDrop: `drop ≤ ${DROP_OK_SHARE * 100} % of the load tolerance: ok; ≤ 100 %: warning; above: error; no tolerance or no load current: info (unknown)`,
    unconnected: 'error',
    neck: 'warning per narrow track, choke or via below IPC-2221 for the load current',
  },
  staleness: 'Results are per run: each carries run.at and run.design (net, track, via counts and a hash); nets not on the current board are dropped.',
} as const;
