// The Return Path panel: a floating window that does not block the editor (iframe/index.html). It
// shows the last result and sends commands back through the extension's private message bus.
//
// EasyEDA can run menu actions and the panel's commands in separate instances of this extension,
// which share neither memory nor a fresh view of the stored settings. The instances therefore keep a
// shared state (result, last run, overlay, busy, style) in step over the bus, and exactly one
// instance acts on each command: the panel's owner, which hands overlay commands to the instance
// that drew the overlay and Cancel to the one that is running.
//
// An instance may also be gone before the panel opens (EasyEDA may start one per menu action). So each
// result and overlay change is also pushed to a mailbox topic, where the bus keeps it until it is
// pulled. The panel's page pulls the mailbox and hands each snapshot to the panel's owner, which takes
// over the result, the last run and the overlay drawing.
import { sameNet, type CheckView } from '@returnpath/core';
import extensionConfig from '../extension.json' with { type: 'json' };
import { adoptOverlay, clearOverlay, forgetOverlay, leftoverOverlay, overlayGroups, overlayNet, overlayState, restyleOverlay, zoomTo, type MarkerGroup } from './overlay';
import { after, log, readStored, toast, writeStored } from './runner';
import { currentStyle, DEFAULT_STYLE, INNER_CYCLE, PALETTE, ROLE_LABELS, ROLE_USE, ROLES, saveStyle, setSharedStyle, type Role, type RoleStyle } from './style';
import { installEditorKeys, setPanelEscapeGrab } from './editor-keys';
import { t } from './i18n';

export const PANEL_ID = 'returnPathPanel';
export const PANEL_HTML = '/iframe/index.html';
export const TOPIC_COMMAND = 'returnpath.panel.command';
export const TOPIC_STATE = 'returnpath.panel.state';
export const TOPIC_SYNC = 'returnpath.panel.sync';
export const TOPIC_MAILBOX = 'returnpath.panel.mailbox';

/** What the mailbox carries: the shared fields that outlive an instance, and the overlay drawing. */
export interface Snapshot { from: string; fields: Stamped; overlay?: { groups: MarkerGroup[]; visible: boolean } }

type RunCmd = 'hf' | 'dc' | 'trace' | 'rerun' | 'toggle' | 'clear' | 'cancel';
export type PanelCommand = { to?: string } & (
	| { cmd: 'hello' }
	| { cmd: RunCmd }
	| { cmd: 'restyle' }
	| { cmd: 'style'; style: Partial<Record<Role, Partial<RoleStyle>>> }
	| { cmd: 'resetStyle' }
	| { cmd: 'tryFixes'; on: boolean }
	| { cmd: 'adopt'; snapshot: Snapshot }
	| { cmd: 'zoom'; at: { x: number; y: number } }
	| { cmd: 'netprop'; net: string; edge?: 'fast' | 'normal' | 'slow'; drive?: 'push-pull' | 'open-drain' }
	| { cmd: 'redrawCheck'; net: string }
	| { cmd: 'deleteCheck'; net: string }
	| { cmd: 'showTrace'; net: string }
	| { cmd: 'dropTrace'; net: string }
);

export interface PanelHost {
	/** Runs a panel action by command name. */
	run: (cmd: RunCmd) => Promise<void>;
	/** "DC 9V / GND, source J1" or "HF check: CLK"; undefined when nothing ran yet. */
	lastRunLabel: () => string | undefined;
	/** Kind of the last run, so the panel lists only the line kinds it draws. */
	lastRunKind?: () => 'hf' | 'dc' | undefined;
	/** Saves an edge class or drive type and rescores the stored check. The path is not re-solved. */
	setNetProp?: (m: { net: string; edge?: 'fast' | 'normal' | 'slow'; drive?: 'push-pull' | 'open-drain' }) => Promise<void>;
	/** Redraws the check marks of the net on this instance's overlay. */
	redrawNet?: (net: string) => Promise<void>;
	/** Drops one stored result, and its trace when that net is the one drawn. */
	deleteCheck?: (net: string) => Promise<void>;
	/** Solves one saved score at the usual grid and draws its return path. */
	showTrace?: (net: string) => Promise<void>;
	/** Called when the panel page connects so the extension can run deferred startup checks. */
	onPanelHello?: () => void;
}

interface Shared {
	result: { title: string; lines: string[]; at: string; score?: CheckView } | undefined;
	lastRun: unknown;
	overlay: 'none' | 'shown' | 'hidden';
	overlayOwner: string | undefined;
	busy: string | undefined;
	busyOwner: string | undefined;
	panelOwner: string | undefined;
	/** The open panel's page has said hello, so results sent there are seen. */
	pageConnected: boolean;
	/** The user closed the panel; analyses do not reopen it until Open Panel is used. */
	closedByUser: boolean;
	style: Record<Role, RoleStyle> | undefined;
	/** One pad or part selected on the canvas, so Rerun becomes a run for it alone. */
	selection: PanelSelection | undefined;
	/** Warning banner when an older public-bus RPC handler answered mcp.rcp.info. */
	busWarning: string | undefined;
}
export interface PanelSelection {
	kind: 'pad' | 'component';
	/** "U3" or "U3 pad 4". */
	label: string;
}
type Field = keyof Shared;
export type Stamped = { [K in Field]?: { v: Shared[K]; at: number } };
/** Fields a snapshot hands on; who owns the panel or is running belongs to live instances only. */
const LASTING: Field[] = ['result', 'lastRun', 'overlay', 'overlayOwner', 'style'];
type SyncMessage = { from: string; fields?: Stamped; request?: boolean };

/** This instance. */
const me = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let host: PanelHost | undefined;
/** The bus the subscriptions are on; a new editor API object needs new subscriptions. */
let subscribed: unknown;
let panelTasks: { cancel?: () => void }[] = [];
const shared: Shared = { result: undefined, lastRun: undefined, overlay: 'none', overlayOwner: undefined, busy: undefined, busyOwner: undefined, panelOwner: undefined, pageConnected: false, closedByUser: false, style: undefined, selection: undefined, busWarning: undefined };
const stampOf: Partial<Record<Field, number>> = {};
let clock = 0;
/** Strictly increasing, so two changes in one millisecond keep their order. */
const now = () => (clock = Math.max(clock + 1, Date.now()));

function bus() {
	return (eda as unknown as { sys_MessageBus?: typeof eda.sys_MessageBus }).sys_MessageBus;
}

function publish(topic: string, message: unknown): void {
	if (!subscribed || subscribed !== bus())
		return;
	try {
		bus()!.publish(topic, message);
	}
	catch (e) {
		log(`panel: could not publish on ${topic} (${e instanceof Error ? e.message : String(e)})`, 'warn');
	}
}

function apply(fields: Stamped): void {
	for (const [k, s] of Object.entries(fields) as [Field, { v: never; at: number }][]) {
		if (!s || (stampOf[k] ?? -1) >= s.at)
			continue;
		stampOf[k] = s.at;
		(shared as unknown as Record<Field, unknown>)[k] = s.v;
		clock = Math.max(clock, s.at);
		if (k === 'style')
			setSharedStyle(s.v);
		if (k === 'overlayOwner' && s.v !== me)
			forgetOverlay();
	}
}

/** Changes shared fields here and in every other instance. */
function share(patch: Partial<Shared>): void {
	const fields: Stamped = {};
	const at = now();
	for (const [k, v] of Object.entries(patch) as [Field, never][])
		(fields as Record<Field, unknown>)[k] = { v, at };
	apply(fields);
	publish(TOPIC_SYNC, { from: me, fields } satisfies SyncMessage);
}

/** Pushes what should outlive this instance to the mailbox. */
function pushSnapshot(): void {
	const fields: Stamped = {};
	for (const k of LASTING) {
		if (stampOf[k] !== undefined)
			(fields as Record<Field, unknown>)[k] = { v: shared[k], at: stampOf[k] };
	}
	const mine = shared.overlayOwner === me ? overlayGroups() : undefined;
	const message: Snapshot = { from: me, fields, ...(mine ? { overlay: mine } : {}) };
	const b = bus();
	if (!b || typeof b.push !== 'function')
		return;
	try {
		b.push(TOPIC_MAILBOX, message);
	}
	catch (e) {
		log(`panel: could not push to the mailbox (${e instanceof Error ? e.message : String(e)})`, 'warn');
	}
}

/** Takes over a snapshot pulled from the mailbox: newer fields win, and its overlay drawing becomes this instance's. */
function adopt(snap: Snapshot): void {
	if (!snap || typeof snap !== 'object' || !snap.fields)
		return;
	const fields: Stamped = {};
	for (const k of LASTING) {
		if (snap.fields[k])
			(fields as Record<Field, unknown>)[k] = snap.fields[k];
	}
	const newerOverlay = (snap.fields.overlayOwner?.at ?? -1) > (stampOf.overlayOwner ?? -1);
	apply(fields);
	if (newerOverlay && snap.from !== me) {
		if (snap.overlay?.groups?.length && shared.overlay !== 'none') {
			adoptOverlay(snap.overlay.groups, snap.overlay.visible);
			share({ overlay: snap.overlay.visible ? 'shown' : 'hidden', overlayOwner: me });
		}
		else if (shared.overlay === 'none') {
			share({ overlayOwner: undefined });
		}
		log(`panel: took over the result and overlay of another instance (${snap.overlay?.groups?.length ?? 0} marker groups)`);
	}
}

function snapshot(): Stamped {
	const out: Stamped = {};
	for (const k of Object.keys(stampOf) as Field[])
		(out as Record<Field, unknown>)[k] = { v: shared[k], at: stampOf[k] };
	return out;
}

/** syncMs: how long a new instance waits for the others to send their shared state; cancelMs: how long a Cancel may take before a busy state is cleared anyway. */
export const panelTimeouts = { syncMs: 300, cancelMs: 5000 };
let synced: Promise<void> = Promise.resolve();
let markSynced = () => {};

/** Resolves once another instance has sent its shared state, or after panelTimeouts.syncMs when none answers. */
export function panelReady(): Promise<void> {
	return synced;
}

/** Listens for panel commands and shared state; safe to call more than once. A failure is logged as an error, never thrown. */
export function initPanel(h: PanelHost): void {
	host = h;
	installEditorKeys();
	try {
		startPanel();
	}
	catch (e) {
		const err = e instanceof Error ? e : new Error(String(e));
		log(`panel: init failed: ${err.message}${err.stack ? `\n${err.stack}` : ''}`, 'error');
	}
}

/** Sets or clears a panel-level warning banner (e.g. stale public-bus handler needing restart). */
export function setBusWarning(warning: string | undefined): void {
	if (shared.busWarning === warning)
		return;
	share({ busWarning: warning });
	publishState();
}

/** Cancels panel bus subscriptions on extension deactivate. */
export function disposePanel(): void {
	for (const task of panelTasks) {
		try {
			task.cancel?.();
		}
		catch {}
	}
	panelTasks = [];
	subscribed = undefined;
	setPanelEscapeGrab(false);
}

function startPanel(): void {
	const b = bus();
	if (!b || subscribed === b)
		return;
	panelTasks = [];
	// A new editor API object means a new editor session: nothing shared earlier applies.
	Object.assign(shared, { result: undefined, lastRun: undefined, overlay: 'none', overlayOwner: undefined, busy: undefined, busyOwner: undefined, panelOwner: undefined, pageConnected: false, closedByUser: false, style: undefined, selection: undefined, busWarning: undefined });
	for (const k of Object.keys(stampOf) as Field[])
		delete stampOf[k];
	setSharedStyle(undefined);
	synced = new Promise((resolve) => {
		const cancel = after(panelTimeouts.syncMs, resolve);
		markSynced = () => {
			cancel();
			resolve();
		};
	});
	try {
		const t1 = b.subscribe(TOPIC_COMMAND, (m: PanelCommand) => void onCommand(m).catch(e => commandFailed(m, e)));
		const t2 = b.subscribe(TOPIC_SYNC, (m: SyncMessage) => {
			try {
				onSync(m);
			}
			catch (e) {
				log(`panel: shared state from another instance not taken: ${e instanceof Error ? e.message : String(e)}`, 'error');
			}
		});
		if (t1 && typeof (t1 as { cancel?: () => void }).cancel === 'function')
			panelTasks.push(t1 as { cancel?: () => void });
		if (t2 && typeof (t2 as { cancel?: () => void }).cancel === 'function')
			panelTasks.push(t2 as { cancel?: () => void });
		subscribed = b;
	}
	catch (e) {
		log(`panel: message bus not available (${e instanceof Error ? e.message : String(e)})`, 'warn');
		return;
	}
	publish(TOPIC_SYNC, { from: me, request: true } satisfies SyncMessage);
	watchSelection();
	const left = leftoverOverlay();
	if (left)
		log(`overlay: markers drawn by v${left} may still be on the canvas; Clear or Hide removes them`);
}

interface MouseProp {
	primitiveType?: string;
	designator?: string;
	parentComponentDesignator?: string;
	padNumber?: string;
}

/** What the panel calls a single selected pad or part; undefined for anything else. */
export function selectionOf(props: MouseProp[] | undefined): PanelSelection | undefined {
	if (!Array.isArray(props) || props.length !== 1)
		return undefined;
	const p = props[0];
	if ((p.primitiveType === 'ComponentPad' || p.primitiveType === 'Pad') && p.parentComponentDesignator)
		return { kind: 'pad', label: p.padNumber ? `${p.parentComponentDesignator} pad ${p.padNumber}` : p.parentComponentDesignator };
	if (p.primitiveType === 'Component' && p.designator)
		return { kind: 'component', label: p.designator };
	return undefined;
}

/** Follows the canvas selection, so the panel can offer a run for a selected pad or part. */
function watchSelection(): void {
	const events = (eda as unknown as { pcb_Event?: { addMouseEventListener?: (id: string, type: string, cb: (type: string, props: MouseProp[]) => void, once?: boolean) => unknown } }).pcb_Event;
	if (typeof events?.addMouseEventListener !== 'function')
		return;
	try {
		events.addMouseEventListener('returnpath-selection', 'all', (type, props) => {
			if (type !== 'selected' && type !== 'clearSelected')
				return;
			const next = type === 'selected' ? selectionOf(props) : undefined;
			if (next?.label === shared.selection?.label && next?.kind === shared.selection?.kind)
				return;
			share({ selection: next });
			publishState();
		}, false);
	}
	catch (e) {
		log(`panel: cannot follow the selection (${e instanceof Error ? e.message : String(e)})`, 'warn');
	}
}

function onSync(m: SyncMessage): void {
	if (!m || typeof m !== 'object' || m.from === me)
		return;
	if (m.fields) {
		apply(m.fields);
		markSynced();
	}
	if (m.request && Object.keys(stampOf).length)
		publish(TOPIC_SYNC, { from: me, fields: snapshot() } satisfies SyncMessage);
}

/** The instance that acts on a command from the page. */
function handler(m: PanelCommand): string | undefined {
	if (m.to)
		return m.to;
	if (!shared.panelOwner)
		return m.cmd === 'hello' ? me : undefined;
	if (shared.panelOwner !== me)
		return undefined;
	// Clear stays here: removing the markers works from any instance, and the owner may be gone.
	if ((m.cmd === 'toggle' || m.cmd === 'restyle' || m.cmd === 'zoom' || m.cmd === 'redrawCheck' || m.cmd === 'dropTrace') && shared.overlayOwner)
		return shared.overlayOwner;
	if (m.cmd === 'cancel' && shared.busyOwner)
		return shared.busyOwner;
	return me;
}

async function onCommand(m: PanelCommand): Promise<void> {
	if (!m || typeof m !== 'object')
		return;
	if (m.cmd === 'hello' && !shared.pageConnected)
		log('panel: page connected');
	if (m.cmd === 'hello')
		apply({ pageConnected: { v: true, at: now() } });
	const target = handler(m);
	if (m.cmd === 'cancel' && !m.to && shared.busy && shared.busyOwner && shared.panelOwner === me)
		expireBusy(shared.busyOwner);
	if (target !== me) {
		// The owner hands the command on, so the instance holding the overlay or the run gets it.
		if (target && !m.to && shared.panelOwner === me)
			publish(TOPIC_COMMAND, { ...m, to: target });
		return;
	}
	if (m.cmd === 'hello') {
		share({ panelOwner: me, pageConnected: true });
		publishState();
		host?.onPanelHello?.();
		return;
	}
	if (m.cmd === 'style' || m.cmd === 'resetStyle') {
		share({ style: await saveStyle(m.cmd === 'resetStyle' ? 'reset' : m.style) });
		if (shared.overlayOwner && shared.overlayOwner !== me)
			publish(TOPIC_COMMAND, { cmd: 'restyle', to: shared.overlayOwner });
		else
			await restyleOverlay();
		publishState();
		return;
	}
	if (m.cmd === 'tryFixes') {
		await writeStored(TRY_FIXES_KEY, m.on ? '1' : '0');
		publishState();
		return;
	}
	if (m.cmd === 'adopt') {
		adopt(m.snapshot);
		publishState();
		return;
	}
	if (m.cmd === 'restyle') {
		await restyleOverlay();
		publishState();
		return;
	}
	if (m.cmd === 'zoom') {
		await zoomTo(m.at);
		return;
	}
	if (m.cmd === 'redrawCheck') {
		await host?.redrawNet?.(m.net);
		return;
	}
	if (m.cmd === 'dropTrace') {
		if (sameNet(overlayNet(), m.net)) {
			await clearOverlay();
			publishState();
		}
		return;
	}
	if (shared.busy && m.cmd !== 'cancel') {
		toast(t('Busy: ${1}', shared.busy));
		return;
	}
	if (m.cmd === 'netprop') {
		await host?.setNetProp?.(m);
		publishState();
		return;
	}
	if (m.cmd === 'deleteCheck') {
		await host?.deleteCheck?.(m.net);
		publishState();
		return;
	}
	if (m.cmd === 'showTrace') {
		try {
			share({ busy: t('Show trace'), busyOwner: me });
			publishState();
			if (!host)
				throw new Error('the panel has no extension host to run it');
			await host.showTrace?.(m.net);
		}
		finally {
			share({ busy: undefined, busyOwner: undefined });
			publishState();
		}
		return;
	}
	const labels: Record<string, string> = { hf: 'HF check', dc: 'DC check', trace: 'Selected trace', rerun: 'Rerun', toggle: '', clear: '', cancel: '' };
	const busy = labels[m.cmd] || undefined;
	try {
		if (busy)
			share({ busy, busyOwner: me });
		publishState();
		if (!host)
			throw new Error('the panel has no extension host to run it');
		await host.run(m.cmd);
	}
	finally {
		if (busy)
			share({ busy: undefined, busyOwner: undefined });
		publishState();
	}
}

/** A command from the page that failed outside the analysis's own error handling: logged and shown, never silent. */
function commandFailed(m: PanelCommand, e: unknown): void {
	const err = e instanceof Error ? e : new Error(String(e));
	log(`panel: command "${m?.cmd}" failed: ${err.message}${err.stack ? `\n${err.stack}` : ''}`, 'error');
	toast(t('Return Path panel: ${1} failed: ${2}. Details are in the log.', String(m?.cmd), err.message));
}

/** Busy set by an instance that does not answer a Cancel (it is gone or stuck): cleared, so the panel's buttons work again. */
function expireBusy(owner: string): void {
	const at = stampOf.busy;
	after(panelTimeouts.cancelMs, () => {
		if (!shared.busy || shared.busyOwner !== owner || stampOf.busy !== at)
			return;
		log(`panel: the instance running "${shared.busy}" did not answer Cancel within ${panelTimeouts.cancelMs} ms; clearing its busy state`, 'error');
		share({ busy: undefined, busyOwner: undefined });
		publishState();
	});
}

/** Hands Hide/Show or Clear from a menu to the instance that drew the overlay; false when this one holds it or none does. */
/** Asks the instance that drew the overlay to redraw one net's check marks. False when this instance holds the overlay. */
/** Asks the instance that drew the overlay to remove it when it is this net's trace. False when this instance holds the overlay. */
export function forwardDropTrace(net: string): boolean {
	if (overlayState() !== 'none' || !shared.overlayOwner || shared.overlayOwner === me || !subscribed)
		return false;
	publish(TOPIC_COMMAND, { cmd: 'dropTrace', net, to: shared.overlayOwner });
	return true;
}

export function forwardCheckRedraw(net: string): boolean {
	if (overlayState() !== 'none' || !shared.overlayOwner || shared.overlayOwner === me || !subscribed)
		return false;
	publish(TOPIC_COMMAND, { cmd: 'redrawCheck', net, to: shared.overlayOwner });
	return true;
}

export function forwardOverlayCommand(cmd: 'toggle' | 'clear'): boolean {
	if (overlayState() !== 'none' || !shared.overlayOwner || shared.overlayOwner === me || !subscribed)
		return false;
	publish(TOPIC_COMMAND, { cmd, to: shared.overlayOwner });
	return true;
}

/** After a Clear here: no instance holds an overlay any more, even when the one that drew it is gone. */
export function releaseOverlay(): void {
	if (!shared.overlayOwner || shared.overlayOwner === me)
		return;
	share({ overlay: 'none', overlayOwner: undefined });
	pushSnapshot();
}

/** Markers on the canvas that no live instance holds: drawn before an update or a reload of the extension. */
function leftover(): string | undefined {
	return overlayState() === 'none' && !shared.overlayOwner ? leftoverOverlay() : undefined;
}

/** The last analysis as seen by any instance; undefined when none has shared one. */
export function sharedLastRun(): unknown {
	return shared.lastRun;
}

export function shareLastRun(run: unknown): void {
	share({ lastRun: run });
}

/** True when any instance currently reports an analysis running. */
export function isPanelBusy(): boolean {
	return !!shared.busy;
}

/** Marks an external (e.g. message-bus) run as busy in the panel, or clears it when undefined. */
export function setPanelBusy(label: string | undefined): void {
	share({ busy: label, busyOwner: label ? me : undefined });
	publishState();
}

/** The overlay as this instance holds it, or as the instance that drew it reported. */
function overlayNow(): Shared['overlay'] {
	const local = overlayState();
	if (local !== 'none' || shared.overlayOwner === me)
		return local;
	return shared.overlayOwner ? shared.overlay : leftover() ? 'shown' : 'none';
}

const TRY_FIXES_KEY = 'tryFixes';

/**
 * The panel's "Try fixes" box: an HF check also tries a fix for each of the largest deductions and
 * scores the net again with it. Off by default, as each fix tried is another solve of the net.
 */
export function tryFixesOn(): boolean {
	return readStored(TRY_FIXES_KEY) === '1';
}

export function publishState(): void {
	if (!subscribed || subscribed !== bus())
		return;
	try {
		publishStateNow();
	}
	catch (e) {
		const err = e instanceof Error ? e : new Error(String(e));
		log(`panel: state not sent to the page: ${err.message}${err.stack ? `\n${err.stack}` : ''}`, 'error');
		// Busy left out: whatever the page shows, its buttons must still work.
		publish(TOPIC_STATE, { version: extensionConfig.version, error: err.message });
	}
}

function publishStateNow(): void {
	const local = overlayState();
	if (local !== 'none' && (shared.overlayOwner !== me || shared.overlay !== local)) {
		share({ overlay: local, overlayOwner: me });
		pushSnapshot();
	}
	else if (local === 'none' && shared.overlayOwner === me) {
		share({ overlay: 'none', overlayOwner: undefined });
		pushSnapshot();
	}
	const style = currentStyle();
	const kind = host?.lastRunKind?.();
	publish(TOPIC_STATE, {
		version: extensionConfig.version,
		busy: shared.busy,
		...(shared.busWarning ? { busWarning: shared.busWarning } : {}),
		overlay: overlayNow(),
		leftover: leftover(),
		lastRun: host?.lastRunLabel(),
		tryFixes: tryFixesOn(),
		selection: shared.selection,
		result: shared.result,
		roles: ROLES.filter(r => !kind || ROLE_USE[r].includes(kind)).map(r => ({ role: r, label: t(ROLE_LABELS[r]), colour: style[r].colour, width: style[r].width, visible: style[r].visible, isDefault: style[r].colour === DEFAULT_STYLE[r].colour && style[r].width === DEFAULT_STYLE[r].width && style[r].visible === DEFAULT_STYLE[r].visible })),
		palette: Object.keys(PALETTE),
		innerCycle: INNER_CYCLE,
		// The page compares these with the newest mailbox snapshot it holds and hands it on when this is older.
		stamps: { result: stampOf.result ?? -1, overlayOwner: stampOf.overlayOwner ?? -1, lastRun: stampOf.lastRun ?? -1 },
	});
}

/** Opens the panel, or brings it back if it is open but hidden or minimised. False when EasyEDA refused. */
export async function openPanel(): Promise<boolean> {
	if (shared.closedByUser)
		share({ closedByUser: false });
	if (await panelIsOpen()) {
		// The instance that opened it may be gone; this one answers the page from now on.
		share({ panelOwner: me });
		setPanelEscapeGrab(true);
		await eda.sys_IFrame.showIFrame(PANEL_ID);
		publishState();
		return true;
	}
	share({ pageConnected: false, panelOwner: me });
	let opened: unknown;
	try {
		setPanelEscapeGrab(true);
		opened = await eda.sys_IFrame.openIFrame(PANEL_HTML, 420, 780, PANEL_ID, {
			title: t('Return Path'),
			minimizeButton: true,
			maximizeButton: false,
			grayscaleMask: false,
			buttonCallbackFn: (button) => {
				if (button === 'close') {
					share({ closedByUser: true, pageConnected: false });
					// The dialog's key grab survives the close for one more Escape. Put focus on the board now.
					setPanelEscapeGrab(false);
				}
			},
		});
	}
	catch (e) {
		setPanelEscapeGrab(false);
		log(`panel: openIFrame failed (${e instanceof Error ? e.message : String(e)})`, 'warn');
		return false;
	}
	if (opened === false)
		setPanelEscapeGrab(false);
	log(`panel: openIFrame returned ${JSON.stringify(opened)}`, opened === false ? 'warn' : 'info');
	return opened !== false;
}

/** Opens the panel at the start of an analysis, unless the user closed it; failures are only logged. */
export async function autoOpenPanel(): Promise<void> {
	if (shared.closedByUser || await panelIsOpen())
		return;
	await openPanel();
}

export async function panelIsOpen(): Promise<boolean> {
	try {
		return !!(await eda.sys_IFrame.isIFrameAlreadyExist(PANEL_ID));
	}
	catch {
		return false;
	}
}

/** Clears the result in the panel, so no score cards and no text remain. */
export function clearReport(): void {
	share({ result: undefined });
	publishState();
	pushSnapshot();
}

/** Shows a result in the panel, opening it unless the user closed it (or opts.open is false); there is no result dialog. */
export async function report(title: string, lines: string[], opts: { open?: boolean; toast?: boolean; score?: CheckView } = {}): Promise<void> {
	share({ result: { title, lines, at: new Date().toLocaleTimeString(), ...(opts.score ? { score: opts.score } : {}) } });
	publishState();
	pushSnapshot();
	if (opts.open !== false)
		await autoOpenPanel();
	if (opts.toast !== false) {
		toast(await panelIsOpen()
			? t('${1}: done; the result is in the Return Path panel.', title)
			: t('${1}: done; open the Return Path panel to see the result.', title));
	}
}
