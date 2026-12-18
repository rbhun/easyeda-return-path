/**
 * Extension entry. Every function exported here can be referenced by name from
 * `headerMenus[*].menuItems[*].registerFn` in extension.json.
 * API guide: https://prodocs.easyeda.com/en/api/guide/
 */
import { breakdownOf, designFingerprint, driverEntry, isPassive, railVoltage, sameDesign, scoreRail, type DriveType, type EdgeClass } from '@returnpath/core';
import { AnalysisAborted, analyzeNetSteps, assignChokes, fixGainsSteps, buildDcSetup, chokeBreakdown, classifySignal, fallbackDriver, pickDrivers, loopHintsOf, parsePinRef, partsOnNet, scoreSolved, solveSets, findingsOf, pointsOf, CLOCK_KIND, dropCheck, formatHz, GENERIC, guessDrive, guessDrivers, guessEdge, guessRailGroup, hfApplicability, hfCandidates, netInfo, railInfo, reportLines, signalKindForProtocol, solveDcSteps, dcReturnScoreSteps, summariseSignal, traceStreamlines, uniqueNets, viewOf, withNet, withProps, DRAWN_STREAMS, FOCUS_STREAMS, focusInput, guessRails, padsOf, railLabel, railNetsOf, resolveDcInput, resolveNet, sameNet, type Board, type BoardInfo, type CheckView, type DcSetupInput, type Finding, type NetCheck, type NetInfo, type Pad, type SignalKind, type Tick } from '@returnpath/core';
import extensionConfig from '../extension.json' with { type: 'json' };
import { boardInfo } from './board-info';
import { disposePublicBus, initPublicBus, type HfRoles, type ParsedDcRequest, type ParsedHfRequest, type PublicDcResult, type PublicHfResult, type PublicRunExecutor, type Role, type RoleSource, type ScoredFinding } from './bus';
import { carriesCurrent, drawDc } from './dc-overlay';
import { addPinNames, readBoard, selectedNet, selectedNets, selectedPart, type SelectedPart } from './eda-board';
import { clearOverlay, drawAnalysis, leftoverOverlay, overlayNet, overlayState, replaceCheckMarkers, toggleOverlay } from './overlay';
import { autoOpenPanel, clearReport, disposePanel, forwardCheckRedraw, forwardDropTrace, forwardOverlayCommand, initPanel, panelReady, openPanel, publishState, releaseOverlay, report, setBusWarning, shareLastRun, sharedLastRun, tryFixesOn } from './panel';
import { beginRun, boardSizes, cancelRunning, checkpoint, chosenRunFolder, endRun, guarded, log, logFileProblem, logFilePath, logStartup, readStored, recordResult, runFolderStatus, runSteps, savedLog, saveLogAs, setRunFolder as storeRunFolder, timed, toast, unwrittenRun, writeStored, writeUnwrittenRun } from './runner';
import { checkStalePublicBusHandler, getServiceStatus, hasCheckedStaleBus, registerRcpServices, unregisterRcpServices, RCP_TOPICS } from './rcp/service';
import type { RcpHost } from './rcp/types';
import { roleColour } from './style';
import { dialogAsk, loggedAsk, runDcWizard, withBack, type Ask } from './wizard';
import { cancelWizardQuestion } from './wizard-window';
import { t } from './i18n';

/** Per-net HF solver time budget. Exported so tests can shorten it. */
export const hfTimeouts = { budgetMs: 60_000 };
/** Above this many nets in one HF check, ask scores-only vs full before solving. */
const HF_SCORES_ONLY_ABOVE = 10;
/** Coarser return raster for scores-only batches (12 mil vs the usual 3 mil). */
const HF_SCORES_GRID_MM = 12 * 0.0254;
const DC_BUDGET_MS = 120_000;

// eslint-disable-next-line unused-imports/no-unused-vars
export function activate(status?: 'onStartupFinished', arg?: string): void {
	logStartup();
	ensureInitialized();
}

export function deactivate(): void {
	unregisterRcpServices();
	disposePublicBus();
	disposePanel();
}

function verifyPublicBusVersion(): void {
	void checkStalePublicBusHandler().then((warn) => {
		if (warn) {
			log(warn, 'warn');
			setBusWarning(warn);
		}
		else {
			setBusWarning(undefined);
		}
	}).catch(() => {});
}

function ensureInitialized(): void {
	initPanel(panelHost);
	initPublicBus(publicExecutor);
	try {
		registerRcpServices(rcpHost);
		if (!hasCheckedStaleBus())
			verifyPublicBusVersion();
	}
	catch (e) {
		log(`mcp.rcp: registration failed: ${e instanceof Error ? e.message : String(e)}`, 'warn');
	}
}

export function about(): void {
	ensureInitialized();
	const status = getServiceStatus();
	const topics = status.topics;
	const bridge = `MCP bridge services (no PCB edits):\n${(topics.length ? topics : [...RCP_TOPICS]).join('\n')}${topics.length ? '' : '\n(not registered: see the saved log)'}`;
	const staleNote = status.staleBusWarning ? `\n\nWARNING: ${status.staleBusWarning}` : '';
	eda.sys_Dialog.showInformationMessage(`${t('Return-path overlay v${1}', extensionConfig.version)}\n\n${t('Analyses, the overlay and its colours are in the panel: Return Path > Open Panel. If the editor froze, reopen it and use Return Path > Show Saved Log.')}\n\n${bridge}${staleNote}`, t('About'));
}

function confirm(content: string, title: string, ok: string): Promise<boolean> {
	return new Promise((resolve) => {
		eda.sys_Dialog.showConfirmationMessage(content, title, ok, t('Cancel'), clicked => resolve(!!clicked));
	});
}

/** Progress of the high-frequency analysis: chains carry the bulk of the work. */
function hfPercent() {
	let chainStart = 5;
	let chainSpan = 85;
	let last = 0;
	const within: Record<string, [number, number]> = { 'band coverage': [0, 0.2], 'sampling': [0.2, 0.2], 'gaps': [0.4, 0.6] };
	return (tick: Tick) => {
		const f = tick.fraction ?? 0;
		if (tick.phase === 'reference copper') {
			last = 5 * f;
		}
		else if (tick.phase === 'chains') {
			chainSpan = 85 / (tick.steps || 1);
			chainStart = 5 + 85 * f;
			last = chainStart;
		}
		else if (tick.phase === 'vias') {
			last = 90 + 3 * f;
		}
		else if (tick.phase === 'return path') {
			last = Math.max(last, 93 + 7 * f);
		}
		else if (within[tick.phase]) {
			const [a, w] = within[tick.phase];
			last = Math.max(last, chainStart + chainSpan * (a + w * f));
		}
		return last;
	};
}

export async function showReturnPath(): Promise<void> {
	await runReturnPath(dialogAsk());
}

/** Runs a menu action as one run: its log lines and results also go to the run files. */
async function recorded(command: string, title: string, fn: () => Promise<void>): Promise<void> {
	beginRun(command);
	try {
		await guarded(title, fn);
	}
	finally {
		const path = await endRun();
		if (path)
			toast(t('Run files written to ${1}', path));
		else
			await offerRunFolder();
	}
}

let askedRunFolder: unknown;

/** Once per session, when the documents folder is unknown and no Run folder is chosen, asks for one and writes the run there. */
async function offerRunFolder(): Promise<void> {
	const run = unwrittenRun();
	if (!run?.askable || askedRunFolder === eda)
		return;
	askedRunFolder = eda;
	if (await confirm(t('The run files (.log and .results.json) could not be written: ${1}.\n\nChoose a folder for them?', run.reason), t('Run folder'), t('Choose folder...')))
		await setRunFolder();
}

/** The panel's Selected trace: the check that fits the selection, HF for a signal net and DC, without asking first, for a power rail. */
export async function showForSelectedTrace(): Promise<void> {
	await runReturnPath(dialogAsk(), true);
}

/**
 * HF check: pick the net (recognised data lines first) and its speed. With fromSelection (the panel's
 * Selected trace), every selected signal net is checked at the usual speed of its kind (more than ten:
 * scores only, coarser grid; Trace in the panel draws one net); a lone power rail goes to the DC check without asking.
 */
export async function runReturnPath(ask: Ask, fromSelection = false): Promise<void> {
	const title = t('Return path');
	const command = fromSelection ? 'Selected trace' : 'HF check';
	await recorded(command, title, async () => {
		await showPanelForRun();
		const part = fromSelection ? await readSelectedPart() : undefined;
		if (part) {
			await focusOn(part, ask, command);
			return;
		}
		const selected = await selectedNets();
		log(`${command} (v${extensionConfig.version}), selected net${selected.length === 1 ? '' : 's'} ${selected.length ? selected.join(', ') : 'none'}`);
		if (fromSelection) {
			if (!selected.length) {
				recordResult('outcome', 'nothing selected');
				eda.sys_Dialog.showInformationMessage(t('Select a track, via or pad of the net to analyse.'), title);
				return;
			}
			if (selected.length === 1) {
				await hfFor(selected[0], ask, { dcWithoutAsking: true });
				return;
			}
			await selectedTraceBatch(selected, ask);
			return;
		}
		const one = selected[0];
		// A selected ground or supply net is turned away (with the DC view offered) before the board is read.
		if (one && !hfApplicability({ pours: [] }, one).ok) {
			await hfFor(one, ask);
			return;
		}
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		if (one && !hfApplicability(board, one).ok) {
			await hfFor(one, ask, { board });
			return;
		}
		const bi = await boardInfo();
		type PickRun = { net: string; hz: number; prefilledHz: number; drivers: string[]; answered?: NetInfo['driver'] };
		const chosen = await withBack(loggedAsk(ask), async (a): Promise<{ picks: PickRun[]; scoresOnly: boolean } | undefined> => {
			const nets = await chooseNet(board, selected, a, bi.info);
			if (!nets?.length)
				return undefined;
			if (nets.length === 1) {
				const first = nets[0];
				const d = await chooseDrivers(board, first.net, a, bi.info);
				return { picks: [{ ...first, drivers: d.drivers, answered: d.answered }], scoresOnly: false };
			}
			let scoresOnly = nets.length > HF_SCORES_ONLY_ABOVE;
			if (nets.length > HF_SCORES_ONLY_ABOVE) {
				const how = await a.select(
					t('HF check'),
					t('${1} nets. Scores only ranks them with a coarser grid and no overlay; that is the faster check. Trace on a score in the panel then draws one net. A full check solves each return path as usual (up to 60 s each) and draws the last one.', String(nets.length)),
					[
						{ value: 'scores', label: t('Scores only (faster, coarser grid, no overlay)') },
						{ value: 'full', label: t('Full check (usual solver, overlay on the last net)') },
					],
					'scores',
				);
				if (!how)
					return undefined;
				scoresOnly = how === 'scores';
			}
			// Several nets: use board-info / guessed drivers; do not ask once per net.
			return { picks: nets.map(c => ({ ...c, drivers: driversQuiet(board, c.net, bi.info) })), scoresOnly };
		});
		if (!chosen?.picks.length) {
			recordResult('outcome', 'no net chosen');
			return;
		}
		const picks = chosen.picks;
		let info = bi.info;
		for (const p of picks) {
			const patch: Partial<NetInfo> = {
				...(p.hz !== p.prefilledHz ? { speedHz: p.hz } : {}),
				...(p.answered ? { driver: p.answered } : {}),
			};
			if (Object.keys(patch).length) {
				info = withNet(info, p.net, patch);
				await bi.save(info, `${p.net}: ${Object.keys(patch).join(', ')}`);
			}
		}
		if (picks.length === 1) {
			const p = picks[0];
			await hfFor(p.net, ask, { board, hz: p.hz, drivers: p.drivers, info });
			return;
		}
		await ask.close();
		await hfBatch(picks.map(p => ({ net: p.net, hz: p.hz, drivers: p.drivers })), board, info, { scoresOnly: chosen.scoresOnly });
	}).finally(ask.close);
}

/**
 * Selected trace with several nets on the canvas: every HF-applicable one at its usual speed. More
 * than ten uses scores only and the coarser grid, without a question. A selection of only rails/grounds
 * falls through to the first net's usual Selected-trace path.
 */
async function selectedTraceBatch(selected: string[], ask: Ask): Promise<void> {
	const board = await timed('read board', readBoard, boardSizes);
	await addPinNames(board);
	const bi = await boardInfo();
	const signal = uniqueNets(selected.map(n => resolveNet(board, n))).filter(n => hfApplicability(board, n).ok);
	if (!signal.length) {
		await hfFor(selected[0], ask, { board, dcWithoutAsking: true });
		return;
	}
	if (signal.length === 1) {
		await hfFor(signal[0], ask, { board, dcWithoutAsking: true, info: bi.info });
		return;
	}
	const picks = signal.map((net) => {
		const known = netInfo(bi.info, net);
		const kind = kindOf(net, classifySignal(net, board.pads.filter(p => p.net === net).map(p => p.pinName)), known) ?? GENERIC;
		const hz = known?.speedHz ?? kind.speeds[kind.dflt].hz;
		return { net, hz, drivers: driversQuiet(board, net, bi.info) };
	});
	await ask.close();
	await hfBatch(picks, board, bi.info, { scoresOnly: picks.length > HF_SCORES_ONLY_ABOVE });
}

/** Drivers without a dialog: the board info's, else as `pickDrivers` picks them (the same rule as the CLI and the tests). */
function driversQuiet(board: Board, net: string, info: BoardInfo): string[] {
	return pickDrivers(board, net, netInfo(info, net)?.driver?.parts, netInfo(info, net)?.receivers).drivers;
}

/** The kind of line a net is: as the board info gives it (protocol, or a clock), else as recognised from its name and pins. */
function kindOf(net: string, recognised: SignalKind | undefined, n: NetInfo | undefined): SignalKind | undefined {
	return (n?.protocol ? signalKindForProtocol(n.protocol) : undefined) ?? (n?.kind === 'clock' && !recognised ? CLOCK_KIND : recognised);
}

/** What the board info says about a net, for the label in the net list. */
function infoLabel(n: NetInfo | undefined, kind: SignalKind | undefined): string | undefined {
	if (!n)
		return undefined;
	return n.protocol ?? (n.kind && kind?.type !== 'clock' ? n.kind : undefined) ?? kind?.label;
}

/**
 * Lists the signal nets, recognised data lines first, each with its speeds and the usual one for its
 * kind preselected. Board info wins: its kind, protocol and speed are used, and nets it calls power
 * or ground are left out. Several nets may be ticked (Select all); more than ten then ask scores only vs a full check.
 */
async function chooseNet(board: Board, selected: string[], ask: Ask, info: BoardInfo): Promise<{ net: string; hz: number; prefilledHz: number }[] | undefined> {
	const title = t('HF check');
	const known = (net: string) => netInfo(info, net);
	const cands = hfCandidates(board)
		.filter(c => known(c.net)?.kind !== 'power' && known(c.net)?.kind !== 'ground')
		.map(c => ({ ...c, kind: kindOf(c.net, c.kind, known(c.net)), info: known(c.net) }))
		.map((c, i) => ({ c, i, first: !!(c.kind || c.info?.kind || c.info?.protocol) }))
		.sort((a, b) => Number(b.first) - Number(a.first) || a.i - b.i)
		.map(x => x.c);
	log(`HF check: ${cands.length} signal nets, ${cands.filter(c => c.kind).length} recognised as data lines`);
	if (!cands.length) {
		eda.sys_Dialog.showInformationMessage(t('No routed signal nets on this board: only ground, supply, plane and bias nets have tracks.'), title);
		return undefined;
	}
	const prefill = new Map<string, number>();
	const options = cands.map((c) => {
		const kind = c.kind ?? GENERIC;
		const hz = c.info?.speedHz ?? kind.speeds[kind.dflt].hz;
		prefill.set(c.net, hz);
		return {
			value: c.net,
			label: `${c.net} · ${infoLabel(c.info, c.kind) ?? (c.kind ? c.kind.label : t('other signal'))} · ${c.lengthMm.toFixed(0)} mm${c.info ? ` · ${t('board info')}` : ''}`,
			speeds: kind.speeds.map(s => ({ value: String(s.hz), label: t('${1} (edges ≈ ${2} ns)', s.label, String(s.riseNs)) })),
			speed: String(hz),
		};
	});
	const dflt = cands.filter(c => selected.some(s => sameNet(c.net, s))).map(c => c.net);
	const picked = await ask.netSpeed(title, t('Nets to check and each one\'s speed (bit rate or clock frequency), prefilled from the board info or with the usual speed of its kind. Tick several, or Select all. More than ${1} nets: you then choose scores only (faster, coarser grid; Trace in the panel draws one net) or a full check. The speed sets the edge time, which decides whether the trace acts as a transmission line. Recognised data lines come first; the selected nets are ticked. A speed you change is saved to the board info.', String(HF_SCORES_ONLY_ABOVE)), options, dflt.length ? dflt : cands[0].net);
	return picked?.map(p => ({ ...p, prefilledHz: prefill.get(p.net)! }));
}

/**
 * Runs an HF check for each pick. Scores-only skips the overlay, uses a coarser return grid, and
 * lists scores worst to best. A single net that hits the time budget or fails does not abort the rest.
 */
async function hfBatch(picks: { net: string; hz: number; drivers: string[] }[], board: Board, info: BoardInfo, opts: { scoresOnly: boolean }): Promise<void> {
	const title = t('Return path');
	const { scoresOnly } = opts;
	log(`HF check: ${picks.length} nets${scoresOnly ? ` (scores only, ${Math.round(HF_SCORES_GRID_MM / 0.0254)} mil grid)` : ''}`);
	recordResult('nets', picks.map(p => p.net));
	let last: { net: string; analysisLines: string[]; score: CheckView } | undefined;
	const failed: { net: string; reason: string }[] = [];
	let cancelled = false;
	let completed = 0;
	for (let i = 0; i < picks.length; i++) {
		const p = picks[i];
		log(`HF check: ${p.net} (${i + 1}/${picks.length})`);
		const draw = !scoresOnly && i === picks.length - 1;
		try {
			const out = await executeHfAnalysis(board, p.net, {
				drivers: p.drivers,
				hz: p.hz,
				info,
				draw,
				timeBudgetMs: hfTimeouts.budgetMs,
				rememberRun: i === picks.length - 1,
				returnGridMm: scoresOnly ? HF_SCORES_GRID_MM : undefined,
			});
			last = { net: p.net, analysisLines: out.lines, score: out.score };
			completed++;
		}
		catch (e) {
			if (e instanceof AnalysisAborted && e.reason === 'cancelled') {
				cancelled = true;
				log(`HF check: cancelled after ${completed}/${picks.length} net(s)`, 'warn');
				break;
			}
			const reason = e instanceof AnalysisAborted && e.reason === 'time'
				? t('timed out')
				: e instanceof Error ? e.message : String(e);
			failed.push({ net: p.net, reason });
			log(`${p.net}: ${reason}`, 'warn');
		}
	}
	const checks = readChecks().filter(c => picks.some(p => sameNet(p.net, c.net)));
	const view = viewOf(checks.length ? checks : readChecks());
	if (scoresOnly || failed.length || cancelled) {
		lastDetail = [];
		lastDetailNet = undefined;
		const lines: string[] = [];
		if (failed.length || cancelled) {
			lines.push(t('Checked ${1} net(s): ${2} completed, ${3} timed out or failed.', String(picks.length), String(completed), String(failed.length)));
			if (cancelled)
				lines.push(t('Cancelled before the remaining nets ran.'));
		}
		if (checks.length) {
			lines.push(view.header);
			lines.push(...view.rows.map(r => `${r.net}: ${r.score}/100 ${r.status}`));
		}
		else if (!failed.length && !cancelled) {
			lines.push(view.header);
		}
		lines.push(...failed.map(f => `${f.net}: ${f.reason}`));
		recordResult('report', lines);
		recordResult('batch', { total: picks.length, completed, failed: failed.length, cancelled });
		await report(title, lines, {
			score: checks.length
				? { ...view, rows: view.rows.map(r => ({ ...r, points: [], findings: [] })) }
				: undefined,
		});
		if (cancelled)
			toast(t('Cancelled after ${1} of ${2} nets.', String(completed), String(picks.length)));
		return;
	}
	if (last)
		await report(title, last.analysisLines, { score: last.score });
}

async function hfFor(net: string, ask: Ask, opts: { drivers?: string[]; hz?: number; board?: Board; dcWithoutAsking?: boolean; info?: BoardInfo } = {}): Promise<void> {
	const title = t('Return path');
	const storedDrivers = opts.drivers;
	log(`HF check: ${net}${opts.hz ? ` at ${formatHz(opts.hz)}` : ''}`);
	// The name check needs no board, so power and ground nets are turned away before the read.
	const byName = hfApplicability({ pours: [] }, net);
	const board = byName.ok ? opts.board ?? await timed('read board', readBoard, boardSizes) : undefined;
	if (board)
		net = resolveNet(board, net);
	const scope = board ? hfApplicability(board, net) : byName;
	recordResult('net', net);
	if (board)
		recordResult('board', boardSizes(board));
	if (!scope.ok) {
		recordResult('outcome', `not a signal net (${scope.kind})`);
		log(`${net}: not a signal net (${scope.kind}); high-frequency check skipped`, 'warn');
		if (scope.kind === 'bias') {
			eda.sys_Dialog.showInformationMessage(scope.message!, title);
			return;
		}
		if (opts.dcWithoutAsking || await loggedAsk(ask).confirm(title, scope.message!, t('Open DC view')))
			await runDcReturn(ask, scope.kind === 'power' ? net : undefined, scope.kind === 'power');
		return;
	}
	if (!board)
		return;
	const bi = opts.info ? undefined : await boardInfo();
	const info = opts.info ?? bi!.info;
	const known = netInfo(info, net);
	let drivers = storedDrivers;
	if (!drivers) {
		const chosen = await chooseDrivers(board, net, loggedAsk(ask), info);
		drivers = chosen.drivers;
		if (chosen.answered && bi)
			await bi.save(withNet(info, net, { driver: chosen.answered }), `${net}: driver`);
	}
	await ask.close();
	const out = await executeHfAnalysis(board, net, { drivers, hz: opts.hz, info, draw: true, timeBudgetMs: hfTimeouts.budgetMs, rememberRun: true });
	await report(title, out.lines, { score: out.score });
}

/** Full 3 mil overlay for one net from a saved score (the ranking pass does not draw). */
async function showTraceFor(net: string): Promise<void> {
	const title = t('Return path');
	await recorded('Show trace', title, async () => {
		const check = readChecks().find(c => sameNet(c.net, net));
		if (!check) {
			eda.sys_Dialog.showInformationMessage(t('No saved score for ${1}. Run HF check first.', net), title);
			return;
		}
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		net = resolveNet(board, net);
		recordResult('net', net);
		recordResult('board', boardSizes(board));
		const bi = await boardInfo();
		// A net checked from either end stores its drivers as "U1 / U2".
		const drivers = check.driver ? check.driver.split(' / ') : driversQuiet(board, net, bi.info);
		const known = netInfo(bi.info, net);
		log(`Show trace: ${net}`);
		const out = await executeHfAnalysis(board, net, {
			drivers,
			hz: known?.speedHz,
			info: bi.info,
			draw: true,
			timeBudgetMs: hfTimeouts.budgetMs,
			rememberRun: true,
		});
		await report(title, out.lines, { score: out.score });
	});
}

const CHECKS_KEY = 'hfReturnChecks';
/** The analysis text under the score, kept so a rescore does not drop it, and the net it describes. */
let lastDetail: string[] = [];
let lastDetailNet: string | undefined;

const checkLegend = () => t('Check marks: yellow hatch is a noted loop, red a flagged loop, magenta a stretch left outside ±h. White ticks and circles are minor cuts, return vias, the driver closure and choke points.');

/** Shows the stored checks in the panel, or clears it when none remain. The long text stays only for the net it describes. */
async function publishChecks(checks: NetCheck[]): Promise<void> {
	if (!checks.length) {
		clearReport();
		return;
	}
	const view = viewOf(checks);
	const focus = checks.find(c => sameNet(c.net, lastDetailNet)) ?? [...checks].sort((a, b) => a.score - b.score)[0];
	const lines = [view.header, ...reportLines(focus)];
	if (lastDetail.length && sameNet(focus.net, lastDetailNet))
		lines.push(checkLegend(), ...lastDetail);
	await report(t('Return path'), lines, { open: false, toast: false, score: view });
}

function readChecks(): NetCheck[] {
	try {
		const raw = readStored(CHECKS_KEY);
		const v = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
		if (!Array.isArray(v))
			return [];
		return v.filter((c): c is NetCheck => !!c && typeof c === 'object' && typeof (c as NetCheck).net === 'string' && typeof (c as NetCheck).edge === 'string' && Array.isArray((c as NetCheck).terms) && Array.isArray((c as NetCheck).excursions) && typeof (c as NetCheck).h === 'number');
	}
	catch {
		return [];
	}
}

async function writeChecks(checks: NetCheck[]): Promise<void> {
	await writeStored(CHECKS_KEY, JSON.stringify(checks));
}

/** Shared non-interactive HF execution used by both the panel/wizard flow and the public message bus. */
async function executeHfAnalysis(
	board: Board,
	net: string,
	opts: {
		drivers: string[];
		/** Where the drivers came from; worked out from the board info when not given. */
		driverSource?: { source: RoleSource; via: string };
		hz?: number;
		hzSource?: 'explicit' | 'config';
		info: BoardInfo;
		draw: boolean;
		timeBudgetMs: number;
		rememberRun: boolean;
		returnGridMm?: number;
		/** Roles passed with the request; they win over the board info and the guesses. */
		input?: { receivers?: string[]; supplyPin?: string; edge?: EdgeClass; drive?: DriveType };
		fixes?: boolean;
	},
): Promise<{ summary: string; lines: string[]; findings: ScoredFinding[]; hf: PublicHfResult; score: CheckView }> {
	const title = t('Return path');
	const known = netInfo(opts.info, net);
	const { drivers } = opts;
	const input = opts.input ?? {};
	const design = designFingerprint(board);
	const checkedAt = new Date().toISOString();
	const role = <T>(fromRequest: T | undefined, fromInfo: T | undefined, guess: () => T, how: string): Role<T> =>
		fromRequest !== undefined
			? { value: fromRequest, source: 'input', via: 'request' }
			: fromInfo !== undefined
				? { value: fromInfo, source: 'input', via: 'boardInfo' }
				: { value: guess(), source: 'guessed', via: how };
	if (opts.rememberRun)
		await remember({ kind: 'hf', net, drivers, hz: opts.hz });
	const ownTracks = board.tracks.filter(tr => tr.net === net).length;
	log(`${net}: ${ownTracks} track segments, ${board.vias.filter(v => v.net === net).length} vias, driver ${drivers.join(', ') || 'none'}`);
	const edgeRole = role(input.edge, known?.edge, () => guessEdge(net), 'net name');
	const driveRole = role(input.drive, known?.drive, () => guessDrive(board, net), 'net and pin names, pull-ups');
	const edge = edgeRole.value;
	const drive = driveRole.value;
	// Driver pin, supply pin and decap from the board info override the pick from the copper; a
	// supply pin passed with the request wins over the board info's.
	const infoLoop = loopHintsOf(input.receivers ? { ...(known ?? { net }), receivers: input.receivers } : known);
	const loop = input.supplyPin
		? { ...(infoLoop ?? {}), supplyPins: { ...(infoLoop?.supplyPins ?? {}), ...Object.fromEntries(drivers.map(d => [d, input.supplyPin!])) } }
		: infoLoop;
	const solve = (ds: string[]) => runSteps(analyzeNetSteps(board, net, { drivers: ds, ...(loop ? { loop } : {}), ...(opts.returnGridMm !== undefined ? { returnGridMm: opts.returnGridMm } : {}) }), { title, timeBudgetMs: opts.timeBudgetMs, percent: hfPercent() });
	// Solved and scored as core's scoreNet does it offline: each end alone when driven from either end, the worse kept.
	const solved = [];
	for (const ds of solveSets(drivers))
		solved.push({ drivers: ds, analysis: await solve(ds) });
	const scored = scoreSolved(board, solved, { edge, drive, ...(loop ? { loop } : {}) });
	const { analysis } = scored;
	// What fixing the largest deductions would score, made on a copy of the board as core's fixGains does offline.
	// Only with the panel's "Try fixes" box (or `fixes` over the bridge): each fix tried is another solve.
	const fixes = !(opts.fixes ?? tryFixesOn()) ? [] : await runSteps(fixGainsSteps(board, net, { drivers, edge, drive, ...(loop ? { loop } : {}) }, scored, opts.returnGridMm !== undefined ? { returnGridMm: opts.returnGridMm } : {}), { title: t('Trying fixes'), timeBudgetMs: opts.timeBudgetMs, percent: hfPercent() });
	const checked: NetCheck = { ...(fixes.length ? { ...scored.check, fixes } : scored.check), checkedAt, design };
	// Only checks of this design revision, on nets the board still has, stay in the board score.
	const onBoard = boardNetSet(board);
	const all = assignChokes(board, [...readChecks().filter(c => !sameNet(c.net, net) && sameDesign(c.design, design) && [...onBoard].some(n => sameNet(n, c.net))), checked]);
	await writeChecks(all);
	const mine = all.find(c => sameNet(c.net, net)) ?? checked;
	const score = viewOf(all);
	log(`${net}: ${Object.entries(analysis.stats).map(([k, v]) => `${k}=${+Number(v).toFixed(3)}`).join(' ')}; score ${mine.score} (${mine.status}), r ${mine.r.toFixed(3)}`);
	const drawn = opts.draw
		? await timed('draw markers', () => drawAnalysis(analysis, board, mine), d => `${d.markers} markers`)
		: { markers: 0, forwardLayers: [] as string[], returnLayers: [] as string[] };
	const ownLength = board.tracks.filter(tr => tr.net === net).reduce((sum, tr) => sum + Math.hypot(tr.b.x - tr.a.x, tr.b.y - tr.a.y), 0);
	const kind = kindOf(net, classifySignal(net, board.pads.filter(p => p.net === net).map(p => p.pinName)), known) ?? GENERIC;
	const explicitHz = opts.hzSource === 'config' ? undefined : opts.hz;
	const configHz = opts.hzSource === 'config' ? opts.hz : undefined;
	const hz = explicitHz ?? known?.speedHz ?? configHz ?? kind.speeds[kind.dflt].hz;
	const speedSource: 'input' | 'boardInfo' | 'config' | 'assumed' =
		explicitHz !== undefined
			? 'input'
			: known?.speedHz !== undefined
				? 'boardInfo'
				: configHz !== undefined
					? 'config'
					: 'assumed';
	const assumed = speedSource === 'assumed';
	const signal = summariseSignal(net, kind, hz, ownLength, { assumed });
	const signalData = {
		type: kind.type,
		hz,
		kneeHz: signal.kneeHz,
		criticalMm: signal.criticalMm,
		lengthMm: ownLength,
		transmissionLine: signal.transmissionLine,
		assumed,
		speedSource,
	};
	recordResult('signal', { ...signalData, chosen: speedSource === 'input', fromBoardInfo: speedSource === 'boardInfo' });
	const loops = analysis.returnPath.drivers;
	const supplyUsed = loops.find(l => l.supplyPin)?.supplyPin;
	const supplyComp = supplyUsed && board.components.find(c => c.id === supplyUsed.componentId);
	const supplyText = supplyUsed ? `${supplyComp?.designator ?? '?'}.${supplyUsed.number}${supplyUsed.pinName && supplyUsed.pinName !== supplyUsed.number ? ` (${supplyUsed.pinName})` : ''} on ${supplyUsed.net}` : null;
	const driverGuess = opts.driverSource ?? (known?.driver && known.driver.parts.length === drivers.length && known.driver.parts.every(d => drivers.includes(d)) ? { source: 'input' as const, via: 'boardInfo' } : { source: 'guessed' as const, via: 'pin names' });
	const guessedReceivers = () => uniqueNets(board.pads.filter(p => p.net && sameNet(p.net, net) && p.componentId).map(p => board.components.find(c => c.id === p.componentId)).filter((c): c is NonNullable<typeof c> => !!c && !isPassive(c) && !drivers.includes(c.designator)).map(c => c.designator));
	const roles: HfRoles = {
		driver: { value: drivers, ...driverGuess },
		receivers: role(input.receivers, known?.receivers, guessedReceivers, 'other parts on the net'),
		drive: driveRole,
		edge: edgeRole,
		supplyPin: mine.loop?.source.supplyPin === 'given'
			? { value: supplyText ?? mine.loop.supplyPin ?? null, source: 'input', via: input.supplyPin ? 'request' : 'boardInfo' }
			: { value: supplyText, source: 'guessed', via: `rail names, supply pin names, ferrites to a rail; digital supply before analog${mine.loop?.rejected?.length ? `; ignored ${mine.loop.rejected.join(', ')} (does not fit this driver)` : ''}` },
		speedHz: { value: hz, source: speedSource === 'assumed' ? 'guessed' : 'input', via: speedSource === 'input' ? 'request' : speedSource === 'assumed' ? 'net name' : speedSource },
	};
	const breakdown = breakdownOf(mine);
	const graded: ScoredFinding[] = breakdown.findings;
	const noted = known && [
		known.kind && t('kind ${1}', known.kind),
		known.diffPartner && t('diff partner ${1}', known.diffPartner),
		known.reference && t('intended reference ${1}', known.reference),
		known.target && t('target ${1}', known.target),
		known.receivers?.length && t('receivers ${1}', known.receivers.join(', ')),
		known.notes,
	].filter(Boolean).join('; ');
	recordResult('hf', { drivers, stats: analysis.stats, findings: analysis.findings, markers: drawn.markers, returnLayers: drawn.returnLayers, boardWarnings: board.warnings, score: mine.score, status: mine.status, r: mine.r, rW: mine.rW, fixes: mine.fixes ?? [] });
	const detail = [
		t('${1}: ${2} finding(s), ${3} overlay marker(s).', net, String(analysis.findings.length), String(drawn.markers)),
		assumed ? `${signal.message} ${t('(Assumed from the net name; set the real speed in BoardInfo or HF check.)')}` : signal.message,
		noted ? t('Board info: ${1}.', noted) : '',
		opts.draw
			? drawn.returnLayers.length
				? t('Current drawn where it flows, in the colour of the copper layer it flows in. Forward (the signal trace): ${1}, with a circle on each via it passes through. Return: ${2}; on the trace where it runs in the copper of another layer, beside it in a pour on the trace\'s own layer. White lines ±h from the trace bound half the return current in the plane under it. Dashed ${3}: hop between layers or into a part (via, decap, bridging cap, IC pin). ${4} over the trace: it crosses a gap, or has less than half the reference copper it needs (smaller shortfalls are listed in the result only).', drawn.forwardLayers.join(', '), drawn.returnLayers.join(', '), roleColour('hop').name, roleColour('gap').name)
				: t('No return path drawn: the trace has no reference copper.')
			: '',
		drivers.length ? t('Driver: ${1}. Its other edge is drawn dashed ${2} from its ground pin through the decap to its supply pin.', drivers.join(', '), roleColour('hop').name) : t('Driver: not chosen, so only the pin at each end closes the loop.'),
		...graded.map(f => `[${f.severity}${f.points ? ` -${f.points}` : ''}] ${f.message}${f.why ? ` (${f.why})` : ''}`),
		...board.warnings.map(w => `warning: ${w}`),
	].filter(Boolean);
	lastDetail = detail;
	lastDetailNet = net;
	const lines = [
		score.header,
		...reportLines(mine),
		checkLegend(),
		...detail,
	];
	recordResult('report', lines);
	return {
		summary: detail[0],
		lines,
		findings: graded,
		hf: {
			net,
			drivers,
			signal: signalData,
			roles,
			run: { at: checkedAt, design },
			stats: analysis.stats,
			forwardLayers: drawn.forwardLayers,
			returnLayers: drawn.returnLayers,
			markers: drawn.markers,
			warnings: [...board.warnings],
			score: mine.score,
			status: mine.status,
			r: mine.r,
			rW: mine.rW,
			// How the score was reached, so a caller over the bridge sees the same deductions as the
			// report: the driver and edge it was scored for, each deduction, and each graded item.
			scoring: {
				driver: mine.driver,
				edge: mine.edge,
				drive: mine.drive,
				lengthMm: mine.length,
				deductions: pointsOf(mine),
				findings: findingsOf(mine),
				breakdown,
				speedHz: hz,
				speedSource,
				// The supply pin and decap the push-pull edge was graded through, and whether the
				// board info named them or they were picked from the copper.
				...(mine.loop ? { loop: mine.loop } : {}),
				...(known?.receivers?.length ? { receivers: receiversOf(board, net, known.receivers) } : {}),
				// Choke points depend on which other nets were checked before (saved checks): the
				// score on this net's own copper alone is the one an offline run of this net gives.
				...chokeBreakdown(mine),
			},
			fixes: mine.fixes ?? [],
		},
		score,
	};
}

/** Named receivers as found on the board: whether the part, and the pin when given, is on the net. */
function receiversOf(board: Board, net: string, refs: string[]): { part: string; pin?: string; found: boolean }[] {
	const parts = partsOnNet(board, net);
	return refs.map(parsePinRef).map((r) => {
		const comp = board.components.find(c => c.designator === r.part);
		const found = r.pin === undefined
			? parts.has(r.part)
			: !!comp && board.pads.some(p => p.componentId === comp.id && p.number === r.pin && sameNet(p.net, net));
		return { ...r, found };
	});
}

/**
 * The parts that drive the net: guessed from the pin names (netlist), asked when the names do not
 * settle it. An empty list skips the driver loop (also when the question is closed).
 */
async function chooseDrivers(board: Board, net: string, ask: Ask, info: BoardInfo): Promise<{ drivers: string[]; answered?: NetInfo['driver'] }> {
	const given = netInfo(info, net)?.driver;
	if (given) {
		const onNet = new Set(board.pads.filter(p => p.net === net && p.componentId).map(p => board.components.find(c => c.id === p.componentId)?.designator));
		const parts = given.parts.filter(d => onNet.has(d));
		if (parts.length === given.parts.length) {
			log(`${net}: driver ${parts.join(', ') || 'none'} from the board info`);
			return { drivers: parts };
		}
		log(`${net}: board-info driver ${given.parts.join(', ')} has no pad on the net; guessing instead`, 'warn');
	}
	if (!board.pads.some(p => p.pinName))
		await addPinNames(board);
	const guess = guessDrivers(board, net, netInfo(info, net)?.receivers);
	log(`${net}: driver candidates ${guess.candidates.map(c => `${c.designator} (${c.role}: ${c.why})`).join('; ') || 'none'}; guess ${guess.drivers.join(', ') || 'none'}${guess.confident ? '' : ' (not sure)'}`);
	if (guess.confident || !guess.candidates.length)
		return { drivers: guess.drivers };
	const ALL = '*';
	const NONE = '-';
	const options = [
		...guess.candidates.map(c => ({ value: c.designator, label: `${c.designator} pad ${c.pad.number}${c.pad.pinName ? ` (${c.pad.pinName})` : ''}` })),
		...(guess.candidates.length > 1 ? [{ value: ALL, label: t('All of them (driven from either end)') }] : []),
		{ value: NONE, label: t('None: skip the driver loop') },
	];
	// The answer a run without the dialog would score (pickDrivers), so accepting it keeps live and offline in step.
	const dflt = fallbackDriver(guess)?.designator ?? options[0].value;
	const v = await ask.select(t('Return path'), t('Which part drives ${1}? Its supply pins and decap close the loop for the edge that does not return straight into its ground pin. Your answer is saved to the board info.', net), options, dflt);
	if (v === undefined)
		return { drivers: [] };
	const drivers = v === NONE ? [] : v === ALL ? guess.candidates.map(c => c.designator) : [v];
	const pad = drivers.length === 1 ? guess.candidates.find(c => c.designator === drivers[0])?.pad : undefined;
	return { drivers, answered: { parts: drivers, ...(pad ? { pin: pad.number } : {}), ...(pad?.pinName ? { pinName: pad.pinName } : {}) } };
}

/** Wizard step 1, DC solve of the chosen rail and its ground, and the DC overlay (D7). */
export async function showDcReturn(): Promise<void> {
	await runDcReturn(dialogAsk());
}

/** `railGiven`: the rail came from the selection and was judged a supply net, so the wizard does not ask for it. */
export async function runDcReturn(ask: Ask, preferredRail?: string, railGiven = false): Promise<void> {
	const title = t('DC return current');
	await recorded('DC Return Current', title, async () => {
		log(`DC Return Current (v${extensionConfig.version})`);
		await showPanelForRun();
		const rail = preferredRail ?? await timed('read selection', selectedNet, n => n ?? 'nothing selected');
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		recordResult('board', boardSizes(board));
		const last = lastRun();
		const bi = await boardInfo();
		const wiz = await withBack(loggedAsk(ask), a => runDcWizard(board, a, rail, railGiven, last?.kind === 'dc' ? last.input : undefined, bi.info));
		await ask.close();
		if (!wiz) {
			recordResult('outcome', 'wizard closed');
			return;
		}
		if (wiz.learned)
			await bi.save(wiz.learned, `${wiz.input.rail}: source ${wiz.input.source}, loads and currents`);
		await remember({ kind: 'dc', input: wiz.input });
		await dcFor(board, wiz.input);
	}).finally(ask.close);
}

async function readSelectedPart(): Promise<SelectedPart | undefined> {
	try {
		return await selectedPart();
	}
	catch (e) {
		log(`read selection: ${e instanceof Error ? e.message : String(e)}`, 'warn');
		return undefined;
	}
}

/**
 * A run for one selected pad or part: the HF check of a signal pad's net, otherwise the DC paths of
 * that part's own current alone, on the rail of the last DC run when the part is on it.
 */
async function focusOn(sel: SelectedPart, ask: Ask, command: string): Promise<void> {
	const title = t('DC return current');
	const board = await timed('read board', readBoard, boardSizes);
	await addPinNames(board);
	recordResult('board', boardSizes(board));
	const pad = sel.kind === 'pad' ? board.pads.find(p => p.id === sel.id) : undefined;
	const comp = sel.kind === 'pad' ? board.components.find(c => c.padIds.includes(sel.id)) : board.components.find(c => c.id === sel.id);
	log(`${command} (v${extensionConfig.version}), selected ${pad ? `pad ${comp?.designator ?? '?'}.${pad.number} on ${pad.net || 'no net'}` : comp?.designator ?? sel.id}`);
	if (!comp) {
		recordResult('outcome', 'selection not on a part');
		eda.sys_Dialog.showInformationMessage(t('The selected pad belongs to no part. Select a pad of a part, or the part itself.'), title);
		return;
	}
	recordResult('focus', comp.designator);
	const kind = pad?.net ? hfApplicability(board, pad.net) : undefined;
	if (pad?.net && kind?.ok) {
		await hfFor(pad.net, ask, { board });
		return;
	}
	const nets = new Set(padsOf(board, comp).map(p => p.net).filter(Boolean));
	// A pad on a supply net picks that rail; a ground pad or the whole part picks the rail it draws from.
	const wanted = kind?.kind === 'power' ? pad!.net : undefined;
	const last = lastRun();
	const lastInput = last?.kind === 'dc' ? resolveDcInput(board, last.input) : undefined;
	let input = lastInput && (wanted ? railNetsOf(lastInput).includes(wanted) : railNetsOf(lastInput).some(n => nets.has(n))) ? lastInput : undefined;
	if (!input) {
		const rails = guessRails(board).rails;
		const rail = wanted ?? rails.find(r => r.loads.some(l => l.componentId === comp.id))?.net ?? rails.find(r => nets.has(r.net))?.net;
		if (!rail) {
			recordResult('outcome', 'part not on a rail');
			eda.sys_Dialog.showInformationMessage(t('${1} has no pad on a power rail, so it draws no DC current to show.', comp.designator), title);
			return;
		}
		const bi = await boardInfo();
		const wiz = await withBack(loggedAsk(ask), a => runDcWizard(board, a, rail, true, undefined, bi.info));
		await ask.close();
		if (!wiz) {
			recordResult('outcome', 'wizard closed');
			return;
		}
		if (wiz.learned)
			await bi.save(wiz.learned, `${wiz.input.rail}: source ${wiz.input.source}, loads and currents`);
		await remember({ kind: 'dc', input: wiz.input });
		input = wiz.input;
	}
	if (input.source === comp.designator) {
		recordResult('outcome', 'source selected');
		eda.sys_Dialog.showInformationMessage(t('${1} is the source of ${2}. Select a pad of a part it supplies.', comp.designator, railLabel(input)), title);
		return;
	}
	await dcFor(board, focusInput(input, comp.designator), comp.designator);
}

/** `focus`: the one part whose current alone is solved and drawn (the last run stays as it was). */
async function dcFor(board: Board, input: DcSetupInput, focus?: string): Promise<void> {
	const out = await executeDcAnalysis(board, input, { focus, draw: true, timeBudgetMs: DC_BUDGET_MS, info: (await boardInfo()).info });
	await report(t('DC return current'), out.lines);
}

/** Shared non-interactive DC execution used by both the panel/wizard flow and the public message bus. */
async function executeDcAnalysis(
	board: Board,
	input: DcSetupInput,
	opts: { focus?: string; draw: boolean; timeBudgetMs: number; requireLoads?: boolean; info?: BoardInfo; tolerances?: Record<string, { tolerance?: number; toleranceV?: number }> },
): Promise<{ summary: string; lines: string[]; dc: PublicDcResult }> {
	const title = t('DC return current');
	const { focus } = opts;
	input = resolveDcInput(board, input);
	log(`DC setup: ${JSON.stringify(input)}`);
	await checkpoint();
	const setup = buildDcSetup(board, input);
	const rail = railLabel(setup);
	if (opts.requireLoads && !setup.loads.length)
		throw new Error(`No load components found on rail "${rail}". Pass "loads" explicitly.`);
	log(`DC ${rail}/${setup.ground}: source ${setup.source.designator}, loads ${setup.loads.map(l => `${l.designator}=${l.current} A`).join(', ')}`);
	const percent = (tick: Tick) => {
		const f = tick.fraction ?? 0;
		const at: Record<string, [number, number]> = {
			'reference copper': [0, 5],
			[`raster ${rail}`]: [5, 10],
			[`network ${rail}`]: [15, 0],
			[`solve ${rail}`]: [15, 35],
			[`raster ${setup.ground}`]: [50, 10],
			[`network ${setup.ground}`]: [60, 0],
			[`solve ${setup.ground}`]: [60, 35],
		};
		const r = at[tick.phase];
		return r ? r[0] + r[1] * f : undefined;
	};
	const res = await runSteps(solveDcSteps(board, setup), { title, timeBudgetMs: opts.timeBudgetMs, percent });
	log(`DC grid ${res.grid.nx}×${res.grid.ny} cells of ${res.grid.cell} mm; ${[res.supply, res.ret].filter(n => !!n).map(n => `${n!.net}: ${n!.nodes} nodes, ${n!.iterations} CG iterations, residual ${n!.residual.toExponential(1)}`).join('; ')}`);
	for (const n of [res.supply, res.ret]) {
		if (!n?.unconnected.length)
			continue;
		const pads = (ps: Pad[]) => ps.map(p => `${p.id} L${p.layer} (${p.at.x.toFixed(2)}, ${p.at.y.toFixed(2)})`).join(' ') || 'none';
		const which = n.role === 'supply' ? 'railPads' : 'groundPads';
		log(`${n.net}: ${n.unconnected.join(', ')} not reached from ${setup.source.designator}; source pads ${pads(setup.source[which])}; load pads ${setup.loads.map(l => `${l.designator}: ${pads(l[which])}`).join('; ')}; pours on ${n.net}: ${board.pours.filter(p => p.net === n.net).map(p => `${p.id} L${p.layer}`).join(', ') || 'none'}`, 'warn');
	}
	const streams = opts.draw
		? await timed('streamlines', async () => ({ supply: traceStreamlines(res.grid, res.supply, focus ? FOCUS_STREAMS : DRAWN_STREAMS), ret: res.ret ? traceStreamlines(res.grid, res.ret, focus ? FOCUS_STREAMS : DRAWN_STREAMS) : [] }), s => `${s.supply.length + s.ret.length} lines`)
		: { supply: [], ret: [] };
	const drawn = opts.draw
		? await timed('draw markers', () => drawDc(res, streams), d => `${d.markers} markers`)
		: { markers: 0 };
	// How well the current comes back, scored on the return (ground offsets, the supply route's loop,
	// and the drop along the returns of the nets checked for HF), not on the drop. Not for one load in focus.
	let returnScore: PublicDcResult['returnScore'];
	if (!focus && res.ret) {
		try {
			const hfReturns = readChecks().map(c => ({ net: c.net, edge: c.edge, traces: c.kept.map(k => ({ layer: k.layer, pts: k.pts })) }));
			returnScore = await timed('return score', () => runSteps(dcReturnScoreSteps(board, res, { hfReturns }), { title, timeBudgetMs: opts.timeBudgetMs, percent: () => 98 }), r => `${r.score}`);
		}
		catch (e) {
			if (e instanceof AnalysisAborted && e.reason === 'cancelled')
				throw e;
			log(`DC return score not computed: ${e instanceof Error ? e.message : String(e)}`, 'warn');
		}
	}
	const layerName = (id: number) => board.stackup.copper.find(l => l.id === id)?.name ?? `L${id}`;
	const dcData: PublicDcResult = {
		rail: setup.rail,
		...(setup.railNets && setup.railNets.length > 1 ? { railNets: setup.railNets, bridges: (setup.bridges ?? []).map(b => b.designator) } : {}),
		ground: setup.ground,
		source: setup.source.designator,
		...(focus ? { focus } : {}),
		loads: setup.loads.map(l => ({ designator: l.designator, current: l.current })),
		normalised: setup.normalised,
		grid: { nx: res.grid.nx, ny: res.grid.ny, cellMm: res.grid.cell },
		nets: [res.supply, res.ret].filter(n => !!n).map(n => ({
			net: n!.net,
			role: n!.role,
			dropV: n!.drop,
			loadDrops: n!.loadDrops.map(d => ({ designator: d.designator, dropV: d.drop })),
			bottleneck: n!.bottleneck ? { ...n!.bottleneck, layerName: layerName(n!.bottleneck.layer) } : undefined,
			unconnected: n!.unconnected,
			nodes: n!.nodes,
			iterations: n!.iterations,
			residual: n!.residual,
		})),
		streamlines: { supply: streams.supply.length, ret: streams.ret.length },
		...(returnScore ? { returnScore } : {}),
		narrow: res.narrow.map(n => ({ ...n, ...(n.layer !== undefined ? { layerName: layerName(n.layer) } : {}) })),
		markers: drawn.markers,
		warnings: [...board.warnings, ...res.warnings],
	};
	const known = opts.info ? railInfo(opts.info, setup.rail) : undefined;
	const railScore = scoreRail({
		rail: setup.rail,
		ground: setup.ground,
		voltage: known?.voltage ?? railVoltage(setup.rail),
		normalised: setup.normalised,
		loads: setup.loads.map((l) => {
			const given = opts.tolerances?.[l.designator] ?? known?.loads.find(k => k.part === l.designator);
			return { designator: l.designator, currentA: l.current, ...(given?.tolerance !== undefined ? { tolerance: given.tolerance } : {}), ...(given?.toleranceV !== undefined ? { toleranceV: given.toleranceV } : {}) };
		}),
		supply: res.supply,
		...(res.ret ? { ret: res.ret } : {}),
		narrow: res.narrow,
	});
	dcData.railScore = railScore;
	dcData.run = { at: new Date().toISOString(), design: designFingerprint(board) };
	recordResult('dc', { input, ...dcData });
	const vUnit = setup.normalised ? 'mV/A' : 'mV';
	const jUnit = setup.normalised ? 'A/mm per A' : 'A/mm';
	const netHeads = [res.supply, res.ret].filter(n => !!n).map((n) => {
		const head = carriesCurrent(n!)
			? t('${1}: drop ${2} ${3}, bottleneck ${4} ${5} on ${6}.', n!.net, (n!.drop * 1000).toFixed(2), vUnit, (n!.bottleneck?.j ?? 0).toFixed(3), jUnit, n!.bottleneck ? layerName(n!.bottleneck.layer) : '-')
			: t('${1}: no load has a copper path to ${2}; nothing is drawn for it.', n!.net, setup.source.designator);
		const drops = n!.loadDrops.filter(d => d.drop > 0).sort((a, b) => b.drop - a.drop);
		const each = drops.length > 1
			? t('Drop to each load, ${1}: ${2}.', vUnit, drops.map(d => `${d.designator} ${(d.drop * 1000).toFixed(2)}`).join(', '))
			: '';
		return { head, each };
	});
	const headLine = focus
		? t('Focus on ${1}: only its own current on ${2} / ${3} from ${4} is solved and drawn. Rerun last draws every load again.', focus, rail, setup.ground, setup.source.designator)
		: t('${1} / ${2}: source ${3}, loads ${4}.', rail, setup.ground, setup.source.designator, setup.loads.map(l => l.designator).join(', '));
	const railLines = [
		t('${1}: ${2}/100 ${3}.', setup.rail, String(railScore.score), railScore.status),
		...railScore.findings.map(f => `[${f.severity}${f.points ? ` -${f.points}` : ''}] ${f.text}${f.why ? ` (${f.why})` : ''}`),
	];
	const lines = [
		headLine,
		...railLines,
		setup.normalised ? (focus ? t('No current given for ${1}: values are per amp of its current.', focus) : t('No load currents given: 1 A total split equally; values are per amp.')) : '',
		...netHeads.flatMap(n => [n.head, n.each]),
		...(returnScore
			? [
					t('Return score ${1}/100 (${2}): ground offsets between parts that share signals, the supply route\'s loop, and the drop along the returns of nets checked for HF.', String(returnScore.score), returnScore.status),
					...returnScore.terms.slice(0, 5).map(x => `  -${x.points} ${x.text}; ${x.fix}`),
				]
			: []),
		opts.draw
			? t('Streamlines, in the colour of the copper layer the current flows in: ${1} supply ${2} on ${5} and ${3} on other layers; ${4} return ${6} on ${5} and ${7} on other layers, with a circle where it changes layer.', rail, roleColour('forwardTop').name, roleColour('forwardOther').name, setup.ground, layerName(board.stackup.copper[0].id), roleColour('returnTop').name, roleColour('returnOther').name)
			: '',
		t('${1} overlay marker(s).', String(drawn.markers)),
		...[...board.warnings, ...res.warnings].map(w => `warning: ${w}`),
	].filter(Boolean);
	recordResult('report', lines);
	const summary = [headLine, railLines[0], ...netHeads.map(n => n.head)].join(' ');
	return { summary, lines, dc: dcData };
}

type LastRun = { kind: 'hf'; net: string; drivers?: string[]; hz?: number } | { kind: 'dc'; input: DcSetupInput };
const LAST_RUN = 'lastRun';

/** Stored, so Rerun Last Analysis works after a restart too. */
async function remember(run: LastRun): Promise<void> {
	shareLastRun(run);
	await writeStored(LAST_RUN, JSON.stringify(run));
}

function lastRun(): LastRun | undefined {
	try {
		// Another instance's stored copy may not have reached this one yet; the shared one is current.
		const v = sharedLastRun() ?? readStored(LAST_RUN);
		const run = (typeof v === 'string' ? JSON.parse(v) : v) as LastRun | undefined;
		return run && (run.kind === 'hf' ? typeof run.net === 'string' : run.kind === 'dc' && !!run.input?.rail) ? run : undefined;
	}
	catch {
		return undefined;
	}
}

/** Repeats the last analysis on the board as it is now, with the same net or wizard answers. */
export async function rerunAnalysis(): Promise<void> {
	ensureInitialized();
	await panelReady();
	const run = lastRun();
	if (!run) {
		eda.sys_Dialog.showInformationMessage(t('No analysis to rerun yet: run HF check or DC check in the panel first.'), t('Rerun last analysis'));
		return;
	}
	if (run.kind === 'hf') {
		const ask = dialogAsk();
		await recorded('Rerun Last Analysis', t('Return path'), async () => {
			await showPanelForRun();
			await hfFor(run.net, ask, { drivers: run.drivers, hz: run.hz });
		}).finally(ask.close);
		return;
	}
	await recorded('Rerun Last Analysis', t('DC return current'), async () => {
		log(`Rerun DC Return Current (v${extensionConfig.version})`);
		await showPanelForRun();
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		await dcFor(board, run.input);
	});
}

/** The panel's Rerun: for the one selected pad or part when there is one, otherwise the last analysis. */
export async function rerunForSelection(): Promise<void> {
	ensureInitialized();
	await panelReady();
	const part = await readSelectedPart();
	if (!part) {
		await rerunAnalysis();
		return;
	}
	const ask = dialogAsk();
	await recorded(part.kind === 'pad' ? 'Rerun for single pad' : 'Rerun for single part', t('DC return current'), async () => {
		await showPanelForRun();
		await focusOn(part, ask, part.kind === 'pad' ? 'Rerun for single pad' : 'Rerun for single part');
	}).finally(ask.close);
}

/** Hides the overlay, or shows it again. */
export async function toggleReturnPath(): Promise<void> {
	ensureInitialized();
	await panelReady();
	if (forwardOverlayCommand('toggle'))
		return;
	await guarded(t('Return path'), async () => {
		if (overlayState() === 'none' && leftoverOverlay()) {
			await clearOverlay();
			toast(t('Removed the overlay left on the board by an earlier session. Rerun last draws it again.'));
			return;
		}
		const visible = await toggleOverlay();
		toast(visible === undefined ? t('No overlay to show: run an analysis first.') : visible ? t('Overlay shown.') : t('Overlay hidden. Use Show in the panel to show it again.'));
	});
	publishState();
}

/** Stops a running analysis (closing its progress bar does the same). */
export function cancelAnalysis(): void {
	if (cancelRunning())
		return;
	if (cancelWizardQuestion()) {
		log('cancel: ended the question waiting in the wizard window');
		return;
	}
	toast(t('No analysis is running.'));
}

export async function clearReturnPath(): Promise<void> {
	cancelRunning();
	ensureInitialized();
	await panelReady();
	forwardOverlayCommand('clear');
	await guarded(t('Return path'), async () => {
		await clearOverlay();
		await writeChecks([]);
		lastDetail = [];
		lastDetailNet = undefined;
		log('cleared every saved result and the trace');
	});
	releaseOverlay();
	clearReport();
}

/** Analyses open the panel, so their result lands there, unless the user closed it. */
async function showPanelForRun(): Promise<void> {
	ensureInitialized();
	await panelReady();
	await autoOpenPanel();
}

/** Opens the Return Path panel: last result, actions and overlay colours in a window that stays open. */
export async function showPanel(): Promise<void> {
	ensureInitialized();
	await guarded(t('Return Path'), async () => {
		if (!await openPanel())
			eda.sys_Dialog.showInformationMessage(t('This EasyEDA version did not open the panel window, and the analyses run from the panel. The saved log (Return Path > Show Saved Log) has the details.'), t('Return Path'));
	});
}

function boardNetSet(board: Board): Set<string> {
	return new Set([
		...board.nets,
		...board.tracks.map(tr => tr.net),
		...board.vias.map(v => v.net),
		...board.pads.map(p => p.net),
		...board.pours.map(p => p.net),
	].filter(Boolean));
}

/** Non-interactive HF/DC executor backing the public message bus (`returnpath.run`). */
const publicExecutor: PublicRunExecutor = {
	runHf: async (req: ParsedHfRequest) => {
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		recordResult('board', boardSizes(board));
		const allNets = boardNetSet(board);
		const net = resolveNet(board, req.net);
		if (!allNets.has(net))
			throw new Error(`Net "${req.net}" not found on the active PCB.`);
		recordResult('net', net);
		const scope = hfApplicability(board, net);
		if (!scope.ok) {
			recordResult('outcome', `not a signal net (${scope.kind})`);
			throw new Error(scope.message ?? `Net "${net}" is not a signal net (${scope.kind}).`);
		}
		const info = (await boardInfo()).info;
		const onNet = new Set(
			board.pads
				.filter(p => p.net === net && p.componentId)
				.map(p => board.components.find(c => c.id === p.componentId)?.designator)
				.filter((d): d is string => !!d),
		);
		// A driver may sit behind a series resistor or ferrite (a clock source through its damping resistor).
		const drives = (d: string) => onNet.has(d) || !!driverEntry(board, d, net);
		let drivers: string[];
		let driverSource: { source: RoleSource; via: string };
		if (req.drivers !== undefined) {
			for (const d of req.drivers) {
				if (!drives(d))
					throw new Error(`Driver "${d}" has no pad on net "${net}", directly or through a series resistor or ferrite (parts on net: ${[...onNet].join(', ') || 'none'}).`);
			}
			drivers = req.drivers;
			driverSource = { source: 'input', via: 'request' };
		}
		else {
			const given = netInfo(info, net)?.driver?.parts;
			const pick = pickDrivers(board, net, given, req.receivers ?? netInfo(info, net)?.receivers);
			drivers = pick.drivers;
			const why = pick.guess.candidates.filter(c => drivers.includes(c.designator)).map(c => c.why).join('; ');
			driverSource = pick.source === 'given'
				? { source: 'input', via: 'boardInfo' }
				: pick.source === 'guessed'
					? { source: 'guessed', via: why || 'pin names' }
					: pick.source === 'fallback'
						? { source: 'guessed', via: `not sure from the pin names; fallback: not a named receiver, most pads${why ? ` (${why})` : ''}` }
						: { source: 'guessed', via: 'no part on the net can drive it: no driver loop' };
			if (pick.rejected?.length)
				log(`${net}: board-info driver ${pick.rejected.join(', ')} has no pad on the net; guessing instead`, 'warn');
			log(`${net}: driver ${drivers.join(', ') || 'none'} (${pick.source})`);
		}
		const out = await executeHfAnalysis(board, net, {
			drivers,
			driverSource,
			input: { receivers: req.receivers, supplyPin: req.supplyPin, edge: req.edge, drive: req.drive },
			hz: req.hz,
			hzSource: req.hzSource,
			info,
			draw: req.draw,
			timeBudgetMs: req.timeoutMs ?? hfTimeouts.budgetMs,
			rememberRun: req.draw,
			...(req.fixes !== undefined ? { fixes: req.fixes } : {}),
		});
		await report(t('Return path'), out.lines, { open: false, toast: false, score: out.score });
		return out;
	},
	runDc: async (req: ParsedDcRequest) => {
		const board = await timed('read board', readBoard, boardSizes);
		await addPinNames(board);
		recordResult('board', boardSizes(board));
		const allNets = boardNetSet(board);
		const rail = resolveNet(board, req.rail);
		if (!allNets.has(rail))
			throw new Error(`Rail net "${req.rail}" not found on the active PCB.`);
		const info = (await boardInfo()).info;
		const knownRail = railInfo(info, rail);
		let railNets: string[];
		if (req.railNets?.length) {
			const resolved = req.railNets.map((n) => {
				const r = resolveNet(board, n);
				if (!allNets.has(r))
					throw new Error(`Rail net "${n}" not found on the active PCB.`);
				return r;
			});
			railNets = uniqueNets([rail, ...resolved]);
		}
		else {
			railNets = [rail];
		}
		const guess = guessRails(board);
		const group = guessRailGroup(board, railNets);
		let ground: string | undefined;
		if (req.ground !== undefined) {
			const g = resolveNet(board, req.ground);
			if (!allNets.has(g))
				throw new Error(`Ground net "${req.ground}" not found on the active PCB.`);
			ground = g;
		}
		else {
			ground = group.ground;
		}
		if (!ground)
			throw new Error(`Missing "ground" for DC rail "${rail}" and no ground net was inferred${guess.grounds.length ? ` (grounds on board: ${guess.grounds.join(', ')})` : ''}.`);
		const source = req.source ?? knownRail?.source ?? group.source?.designator;
		if (!source)
			throw new Error(`Missing "source" for DC rail "${rail}"${group.candidates.length ? ` (candidates: ${group.candidates.map(c => c.designator).join(', ')})` : ''}. Pass "source" explicitly.`);
		if (req.loads !== undefined && req.loads.length === 0)
			throw new Error('Invalid "loads": expected at least one load designator.');
		const knownLoads = knownRail?.loads
			.map(l => l.part)
			.filter(d => board.components.some(c => c.designator === d));
		const loads = req.loads ?? (knownLoads?.length ? knownLoads : undefined);
		if (req.currents) {
			for (const k of Object.keys(req.currents)) {
				if (!board.components.some(c => c.designator === k || c.id === k))
					throw new Error(`Unknown component "${k}" in "currents".`);
				if (req.loads && !req.loads.includes(k))
					throw new Error(`Component "${k}" in "currents" is not in "loads".`);
			}
		}
		const knownCurrents = knownRail?.loads.reduce<Record<string, number>>((acc, l) => {
			const a = l.typicalA ?? l.peakA;
			if (a !== undefined && (!loads || loads.includes(l.part)))
				acc[l.part] = a;
			return acc;
		}, {});
		const currents = req.currents ?? (knownCurrents && Object.keys(knownCurrents).length ? knownCurrents : undefined);
		let dcInput: DcSetupInput = {
			rail,
			...(railNets.length > 1 ? { railNets } : {}),
			ground,
			source,
			...(loads ? { loads } : {}),
			...(currents ? { currents } : {}),
		};
		if (req.focus) {
			if (req.focus === source)
				throw new Error(`"focus" ("${req.focus}") cannot be the rail source "${source}".`);
			dcInput = focusInput(dcInput, req.focus);
		}
		const out = await executeDcAnalysis(board, dcInput, {
			focus: req.focus,
			draw: req.draw,
			timeBudgetMs: req.timeoutMs ?? DC_BUDGET_MS,
			requireLoads: true,
			info,
			...(req.tolerances ? { tolerances: req.tolerances } : {}),
		});
		if (req.draw && !req.focus)
			await remember({ kind: 'dc', input: dcInput });
		await report(t('DC return current'), out.lines, { open: false, toast: false });
		return out;
	},
};

const rcpHost: RcpHost = {
	executor: publicExecutor,
	getLastRun: () => lastRun(),
	getBoardScore: (nets?: string[]) => {
		const all = readChecks();
		const checks = nets ? all.filter(c => nets.some(n => sameNet(n, c.net))) : all;
		// One design revision only: the newest one the given nets were solved on.
		const newest = [...checks].sort((a, b) => (b.checkedAt ?? '').localeCompare(a.checkedAt ?? ''))[0];
		const current = newest?.design ? checks.filter(c => sameDesign(c.design, newest.design)) : checks;
		return current.length ? viewOf(current) : undefined;
	},
	onNetPropsChanged: async (changes) => {
		const checks = readChecks();
		let touched = false;
		let lastUpdated: NetCheck | undefined;
		for (const m of changes) {
			const i = checks.findIndex(c => sameNet(c.net, m.net));
			if (i < 0)
				continue;
			checks[i] = withProps(checks[i], { edge: m.edge, drive: m.drive });
			lastUpdated = checks[i];
			touched = true;
		}
		if (!touched)
			return;
		await writeChecks(checks);
		const view = viewOf(checks);
		if (lastUpdated) {
			if (!forwardCheckRedraw(lastUpdated.net))
				await replaceCheckMarkers(lastUpdated);
			await report(t('Return path'), [view.header, ...reportLines(lastUpdated), ...lastDetail], { open: false, score: view, toast: false });
		}
	},
};

const panelHost = {
	onPanelHello: () => {
		if (!hasCheckedStaleBus())
			verifyPublicBusVersion();
	},
	setNetProp: async (m: { net: string; edge?: 'fast' | 'normal' | 'slow'; drive?: 'push-pull' | 'open-drain' }) => {
		const bi = await boardInfo();
		const patch: Partial<NetInfo> = {};
		if (m.edge)
			patch.edge = m.edge;
		if (m.drive)
			patch.drive = m.drive;
		if (patch.edge || patch.drive)
			await bi.save(withNet(bi.info, m.net, patch), `${m.net}: ${[patch.edge, patch.drive].filter(Boolean).join(', ')}`);
		const checks = readChecks();
		const i = checks.findIndex(c => sameNet(c.net, m.net));
		if (i < 0)
			return;
		checks[i] = withProps(checks[i], { edge: m.edge, drive: m.drive });
		await writeChecks(checks);
		const view = viewOf(checks);
		const mine = checks[i];
		if (!forwardCheckRedraw(m.net))
			await replaceCheckMarkers(mine);
		await report(t('Return path'), [view.header, ...reportLines(mine), ...lastDetail], { score: view, toast: false });
	},
	redrawNet: async (net: string) => {
		const check = readChecks().find(c => sameNet(c.net, net));
		if (check)
			await replaceCheckMarkers(check);
	},
	showTrace: async (net: string) => {
		await showTraceFor(net);
	},
	deleteCheck: async (net: string) => {
		const checks = readChecks();
		if (!checks.some(c => sameNet(c.net, net)))
			return;
		const next = dropCheck(checks, net);
		await writeChecks(next);
		if (sameNet(lastDetailNet, net)) {
			lastDetail = [];
			lastDetailNet = undefined;
		}
		if (!forwardDropTrace(net) && sameNet(overlayNet(), net))
			await clearOverlay();
		log(`removed the result for ${net}${next.length ? `; ${next.length} kept` : ''}`);
		await publishChecks(next);
	},
	run: async (cmd: 'hf' | 'dc' | 'trace' | 'rerun' | 'toggle' | 'clear' | 'cancel') => {
		const actions = { hf: showReturnPath, dc: showDcReturn, trace: showForSelectedTrace, rerun: rerunForSelection, toggle: toggleReturnPath, clear: clearReturnPath, cancel: async () => cancelAnalysis() };
		await actions[cmd]();
	},
	lastRunKind: () => lastRun()?.kind,
	lastRunLabel: () => {
		const run = lastRun();
		if (!run)
			return undefined;
		if (run.kind === 'hf') {
			const net = run.hz ? t('${1} at ${2}', run.net, formatHz(run.hz)) : run.net;
			return run.drivers?.length ? t('HF check: ${1}, driver ${2}', net, run.drivers.join(', ')) : t('HF check: ${1}', net);
		}
		return t('DC ${1} / ${2}, source ${3}, loads ${4}', railLabel(run.input), run.input.ground, run.input.source, (run.input.loads ?? []).join(', ') || '-');
	},
};

/** Shows the saved log, which survives an editor freeze or crash, and offers to save it as a file. */
export async function showSavedLog(): Promise<void> {
	await guarded(t('Saved log'), async () => {
		const path = await logFilePath();
		const all = savedLog();
		const problem = logFileProblem();
		const where = path
			? t('The full log is also written to: ${1}', path)
			: problem
				? t('The log file ${1} is not written: ${2}', 'returnpath-log.txt', problem)
				: t('To have the log written to a file as well, allow "External Interaction" for this extension in Advanced > Extension Manager.');
		const body = [where, '', ...all.slice(-40)].join('\n');
		if (await confirm(body, t('Saved log (last ${1} of ${2} lines)', String(Math.min(40, all.length)), String(all.length)), t('Save as file...')))
			await saveLogAs();
	});
}

/** Picks the folder for the run files (each analysis's `.log` and `.results.json`). */
export async function setRunFolder(): Promise<void> {
	const title = t('Run folder');
	await guarded(title, async () => {
		const current = chosenRunFolder();
		let folder: string | undefined;
		try {
			folder = await eda.sys_FileSystem.openReadFolderPathDialog();
		}
		catch {
			folder = await new Promise<string | undefined>((resolve) => {
				eda.sys_Dialog.showInputDialog(t('Folder for the run files (absolute path). Leave empty for the default.'), '', title, 'text', current ?? '', undefined, (v: unknown) => resolve(typeof v === 'string' ? v : undefined));
			});
			if (folder === undefined)
				return;
		}
		if (folder === undefined && current !== undefined)
			return;
		await storeRunFolder(folder?.trim() || undefined);
		const status = await runFolderStatus();
		log(`run folder: ${status.dir ?? `none (${status.reason})`}`);
		const written = status.dir !== null ? await writeUnwrittenRun() : null;
		const logPath = await logFilePath();
		eda.sys_Dialog.showInformationMessage(status.dir !== null
			? [
					t('Each analysis now writes its .log and .results.json to: ${1}', status.dir),
					...(written ? [t('The last run\'s files were written there too.')] : []),
					...(logPath ? [t('The full log is also written to: ${1}', logPath)] : []),
				].join('\n\n')
			: t('Run files are not written: ${1}', status.reason), title);
	});
}

export { loadBoardInfo, saveBoardInfo } from './board-info';
