// In-memory stand-in for the subset of the EasyEDA Pro API the extension uses, serving a core
// Board as API primitives (mil, Y up). Lets the extension run under Node without EasyEDA.
import { buildReferenceCopper, defaultOptions, intersect, scalePaths, splitIslands, unifyNetCase, type Board, type Path, type Paths, type Pt } from '@returnpath/core';

const MIL = 0.0254;
const m = (mm: number) => mm / MIL;
const ring = (r: Path, origin: Pt = { x: 0, y: 0 }): unknown[] => {
	const [f, ...rest] = r;
	return [m(f.x - origin.x), m(f.y - origin.y), 'L', ...rest.flatMap(p => [m(p.x - origin.x), m(p.y - origin.y)])];
};
const complex = (paths: Paths) => splitIslands(paths).map(island => island.map(r => ring(r)));

/** What the currents page sends back when OK is pressed on its prefilled fields. */
const currentsText = (designators: string[], values: string[]) => designators.map((d, i) => values[i] ? `${d}=${values[i]}` : '').filter(Boolean).join(', ');

/** Pours on `planeLayers` are served like EasyEDA plane layers: poured copper without a pour ID, plus mode-2 fills carrying the net. */
export interface DialogCall {
	kind: 'select' | 'multi' | 'input' | 'confirm' | 'currents' | 'nets';
	prompt: string;
	title: string;
	options: { value: string; displayContent: string }[];
	dflt: string | string[] | undefined;
}

/** Returned from `answer` to press Back in the wizard window. */
export const BACK_ANSWER = Symbol('back');
/** Returned from `answer` to leave the wizard window's question unanswered (the window went away unnoticed). */
export const NO_ANSWER = Symbol('no answer');

export interface MockHost {
	/** Extension config storage; pass the same map to a second mock to simulate a restart. */
	storage?: Map<string, unknown>;
	/** 'denied' throws like a client without the external-interaction permission; omitted = browser (no file system). */
	fileSystem?: 'allowed' | 'denied';
	/** Unit of pour-fill coordinates in mil (EasyEDA Pro 3.2 stores and returns 10); default 1. */
	pouredUnitMil?: number;
	/** Thermal spokes served as unfilled pour-fill strokes (mm, with their pour id). */
	spokes?: { pourId: string; a: Pt; b: Pt; width: number }[];
	/** The wizard window's page: 'page' (default) answers like a user, 'silent' never connects, 'refused' is not opened. */
	wizardWindow?: 'page' | 'silent' | 'refused';
	/** The open project; null: none is open. Default: a demo project. */
	project?: { uuid: string; friendlyName: string } | null;
	/** The file the open-file dialog returns; omitted: the user closes the dialog. */
	openFile?: { name: string; text: string };
	/** Canvas position of the data origin (mil); default 0, 0. */
	canvasOrigin?: Pt;
	/** How many data-to-canvas conversions work; after that both conversions throw from inside, as with no PCB canvas. */
	originWorksFor?: number;
	/** Active editor document returned by dmt_SelectControl.getCurrentDocumentInfo; null simulates no document focused. */
	documentInfo?: { documentType: number; uuid: string; tabId?: string } | null;
}

/** Answers every dialog with its default unless `answer` says otherwise. */
export function createMockEda(board: Board, selectedNet: string | string[], planeLayers: number[] = [], answer: (d: DialogCall) => unknown = d => d.dflt, host: MockHost = {}) {
	const selectedNets = Array.isArray(selectedNet) ? selectedNet : selectedNet ? [selectedNet] : [];
	const dialogs: { kind: string; prompt: string; options: string[]; dflt: unknown }[] = [];
	// EasyEDA serves computed fills (clearances, keepouts and priorities applied); stand in for them
	// with the core's own computation so pours without a stored fill still match the file pipeline.
	// EasyEDA fills by net case-insensitively (gnd and GND are one net), so the fills come from a
	// copy with one spelling per net; the board itself is served with its spellings as given.
	const refCopper = buildReferenceCopper(unifyNetCase(structuredClone(board)), { clearance: defaultOptions.clearance });
	const fillOf = (p: Board['pours'][number]): Paths => p.poured ?? intersect(refCopper.get(p.layer)?.byNet.get(p.net) ?? [], p.outline);
	const isPlane = (p: Board['pours'][number]) => planeLayers.includes(p.layer);

	const markers: { shape: Record<string, unknown>; color: unknown; width?: number; zoom?: boolean }[] = [];
	/** Information dialogs, and each new result shown in the panel (the result dialog it replaced). */
	const messages: string[] = [];
	let resultStamp: unknown;
	const infoDialogs: string[] = [];
	const logs: { message: string; type: string }[] = [];
	const progress: { progress?: number; title?: string }[] = [];
	const toasts: string[] = [];
	const storage = host.storage ?? new Map<string, unknown>();
	let originCalls = 0;
	let noCanvas = false;
	const files = new Map<string, string>();
	const downloads: { name?: string; text: string }[] = [];
	const counts = { boardReads: 0 };
	const subscribers = new Map<string, ((m: unknown) => void)[]>();
	const published: { topic: string; message: any }[] = [];
	/** Messages pushed with no puller waiting, and pullers waiting for a message (sys_MessageBus.push / pullAsync). */
	const queues = new Map<string, unknown[]>();
	const pullers = new Map<string, ((m: unknown) => void)[]>();
	/** Public message bus channels, kept separate from the private bus (as in EasyEDA Pro). */
	const publicSubscribers = new Map<string, ((m: unknown) => void)[]>();
	const publicPublished: { topic: string; message: any }[] = [];
	const publicQueues = new Map<string, unknown[]>();
	const publicPullers = new Map<string, ((m: unknown) => void)[]>();
	const publicRpcs = new Map<string, (m: unknown) => unknown | Promise<unknown>>();
	/** Set with select(): what the canvas has selected, as primitive type and id. */
	let selection: { type: string; id: string }[] | undefined;
	const mouseListeners = new Map<string, (type: string, props: unknown[]) => void>();
	/** Selects pads or parts on the canvas and tells the mouse listeners, as a click would. */
	const select = (items: { type: string; id: string }[] | undefined) => {
		selection = items;
		const props = (items ?? []).map((i) => {
			const comp = i.type === 'Component' ? board.components.find(c => c.id === i.id) : board.components.find(c => c.padIds.includes(i.id));
			return { primitiveId: i.id, primitiveType: i.type, ...(i.type === 'Component' ? { designator: comp?.designator } : { parentComponentPrimitiveId: comp?.id, parentComponentDesignator: comp?.designator }) };
		});
		for (const fn of mouseListeners.values()) fn(items?.length ? 'selected' : 'clearSelected', props);
	};
	const iframes = new Map<string, { html: string; width: number; height: number; props: Record<string, unknown>; shown: boolean }>();
	/** Sends a message as the panel would. */
	const panelSend = (message: unknown) => {
		for (const fn of subscribers.get('returnpath.panel.command') ?? []) fn(message);
	};
	const wizardPages: { id: string; kind: DialogCall['kind']; title: string; prompt: string; options: { value: string; label: string; speed?: string }[]; value: string | string[]; ok: string; back: boolean; labels: Record<string, string> }[] = [];
	const wizard = { opens: 0 };
	/** The wizard window's page: records each question like the system dialog would and answers with `answer`. */
	const wizardPage = (q: typeof wizardPages[number]) => {
		if (!iframes.has('returnPathWizard'))
			return;
		wizardPages.push(q);
		const options = q.options.map(o => ({ value: o.value, displayContent: o.label }));
		const netsDflt = () => {
			const selected = Array.isArray(q.value) ? q.value as string[] : q.value ? [q.value as string] : [];
			return selected.flatMap(net => [net, q.options.find(o => o.value === net)?.speed ?? '']);
		};
		const dflt = q.kind === 'select' ? q.value || undefined : q.kind === 'confirm' ? undefined : q.kind === 'currents' ? currentsText(q.options.map(o => o.value), q.value as string[]) : q.kind === 'nets' ? netsDflt() : q.value;
		dialogs.push({ kind: q.kind, prompt: q.prompt, options: options.map(o => o.value), dflt });
		const v = answer({ kind: q.kind, prompt: q.prompt, title: q.title, options, dflt });
		if (v === NO_ANSWER)
			return;
		const reply = v === BACK_ANSWER ? { cmd: 'back', id: q.id } : q.kind === 'confirm' ? { cmd: 'answer', id: q.id, value: !!v } : v === undefined ? { cmd: 'cancel', id: q.id } : { cmd: 'answer', id: q.id, value: v };
		queueMicrotask(() => eda.sys_MessageBus.publish('returnpath.wizard.reply', reply));
	};
	const fsCall = <T>(fn: () => T) => async () => {
		if (host.fileSystem === 'denied')
			throw new Error('external interaction is not allowed');
		return fn();
	};
	const progressListeners = new Map<string, (p: { action: string }) => void>();
	const getters = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`getState_${k}`, () => v]));
	const padObj = (p: Board['pads'][number]) => getters({
		PrimitiveId: p.id,
		Net: p.net,
		Layer: p.layer === -1 ? 12 : p.layer,
		PadNumber: p.number,
		X: m(p.at.x),
		Y: m(p.at.y),
		Rotation: 0,
		Pad: ['POLYGON', p.shape.map(r => ring(r, p.at))],
		Hole: p.holeDiameter ? ['ROUND', m(p.holeDiameter)] : null,
	});

	const stackLayers: Record<string, unknown>[] = [];
	board.stackup.copper.forEach((l, i) => {
		stackLayers.push({ layerId: l.id, layerName: l.name, kind: 'copper', thickness: 0.035, zIndex: stackLayers.length });
		const d = board.stackup.dielectrics[i];
		if (d)
			stackLayers.push({ layerId: 100 + i, layerName: d.name, kind: 'dielectric', thickness: d.thicknessMm, permittivity: d.er ?? 4.5, lossTangent: 0.02, zIndex: stackLayers.length });
	});

	const pouredObjs = () => board.pours.map(p => getters({
		PrimitiveId: `${p.id}-fill`,
		PourPrimitiveId: isPlane(p) ? undefined : p.id,
		Layer: p.layer,
		PourFills: [
			...complex(scalePaths(fillOf(p), 1 / (host.pouredUnitMil ?? 1))).map((source, i) => ({ id: `${i}`, fill: true, lineWidth: 0, path: { getSource: () => source } })),
			...(host.spokes ?? []).filter(k => k.pourId === p.id).map((k, i) => {
				const u = MIL * (host.pouredUnitMil ?? 1);
				return { id: `spoke${i}`, fill: false, lineWidth: k.width / u, path: { getSource: () => [[k.a.x / u, k.a.y / u, 'L', k.b.x / u, k.b.y / u]] } };
			}),
		],
	}));
	const eda = {
		sys_I18n: { text: (key: string, _ns?: string, _lang?: string, ...args: string[]) => args.reduce((s, a, i) => s.replace(`\${${i + 1}}`, a), key) },
		sys_Log: { add: (message: string, type = 'info') => void logs.push({ message, type }) },
		sys_LoadingAndProgressBar: {
			showProgressBar: (p?: number, title?: string) => void progress.push({ progress: p, title }),
			destroyProgressBar: () => void progress.push({}),
		},
		sys_Event: {
			addProgressBarEventListener: (id: string, fn: (p: { action: string }) => void) => void progressListeners.set(id, fn),
			removeEventListener: (id: string) => progressListeners.delete(id),
		},
		sys_Storage: {
			getExtensionUserConfig: (k: string) => storage.get(k),
			setExtensionUserConfig: async (k: string, v: unknown) => {
				storage.set(k, structuredClone(v));
				return true;
			},
		},
		sys_FileSystem: {
			saveFile: async (data: Blob, name?: string) => void downloads.push({ name, text: await data.text() }),
			openReadFileDialog: async () => (host.openFile ? new File([host.openFile.text], host.openFile.name) : undefined),
			...(host.fileSystem
				? {
						getEdaPath: fsCall(() => 'C:\\Users\\me\\Documents\\EasyEDA-Pro'),
						createDirectoryInFileSystem: fsCall(() => true),
						saveFileToFileSystem: async (uri: string, data: Blob) => {
							if (host.fileSystem === 'denied')
								throw new Error('external interaction is not allowed');
							files.set(uri, await data.text());
							return true;
						},
					}
				: {}),
		},
		sys_Message: { showToastMessage: (m: string) => void toasts.push(m) },
		sys_MessageBus: {
			subscribe: (topic: string, fn: (m: unknown) => void) => {
				(subscribers.get(topic) ?? subscribers.set(topic, []).get(topic)!).push(fn);
				return { cancel: () => {} };
			},
			publish: (topic: string, message: unknown) => {
				published.push({ topic, message: JSON.parse(JSON.stringify(message ?? null)) });
				const state = message as { result?: { lines: string[] }; stamps?: { result: unknown } } | null;
				if (topic === 'returnpath.panel.state' && state?.result && state.stamps?.result !== resultStamp) {
					resultStamp = state.stamps?.result;
					messages.push(state.result.lines.join('\n'));
				}
				for (const fn of subscribers.get(topic) ?? []) fn(message);
			},
			push: (topic: string, message: unknown) => {
				const copy = JSON.parse(JSON.stringify(message ?? null));
				const waiting = pullers.get(topic)?.shift();
				if (waiting)
					waiting(copy);
				else
					(queues.get(topic) ?? queues.set(topic, []).get(topic)!).push(copy);
			},
			pullAsync: (topic: string) => new Promise((resolve) => {
				const queued = queues.get(topic)?.shift();
				if (queued !== undefined)
					resolve(queued);
				else
					(pullers.get(topic) ?? pullers.set(topic, []).get(topic)!).push(resolve);
			}),
			subscribePublic: (topic: string, fn: (m: unknown) => void) => {
				const list = publicSubscribers.get(topic) ?? publicSubscribers.set(topic, []).get(topic)!;
				list.push(fn);
				return { cancel: () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } };
			},
			subscribeOncePublic: (topic: string, fn: (m: unknown) => void) => {
				const list = publicSubscribers.get(topic) ?? publicSubscribers.set(topic, []).get(topic)!;
				const wrapped = (m: unknown) => {
					const i = list.indexOf(wrapped);
					if (i >= 0)
						list.splice(i, 1);
					fn(m);
				};
				list.push(wrapped);
				return { cancel: () => { const i = list.indexOf(wrapped); if (i >= 0) list.splice(i, 1); } };
			},
			publishPublic: (topic: string, message: unknown) => {
				const copy = JSON.parse(JSON.stringify(message ?? null));
				publicPublished.push({ topic, message: copy });
				for (const fn of [...(publicSubscribers.get(topic) ?? [])]) fn(message);
			},
			pushPublic: (topic: string, message: unknown) => {
				const copy = JSON.parse(JSON.stringify(message ?? null));
				const waiting = publicPullers.get(topic)?.shift();
				if (waiting)
					waiting(copy);
				else
					(publicQueues.get(topic) ?? publicQueues.set(topic, []).get(topic)!).push(copy);
			},
			pullPublic: (topic: string, fn: (m: unknown) => void) => {
				const queued = publicQueues.get(topic)?.shift();
				if (queued !== undefined) {
					fn(queued);
					return { cancel: () => {} };
				}
				const list = publicPullers.get(topic) ?? publicPullers.set(topic, []).get(topic)!;
				list.push(fn);
				return { cancel: () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } };
			},
			pullAsyncPublic: (topic: string) => new Promise((resolve) => {
				const queued = publicQueues.get(topic)?.shift();
				if (queued !== undefined)
					resolve(queued);
				else
					(publicPullers.get(topic) ?? publicPullers.set(topic, []).get(topic)!).push(resolve);
			}),
			rpcServicePublic: (topic: string, fn: (m: unknown) => unknown | Promise<unknown>) => {
				publicRpcs.set(topic, fn);
			},
			rpcCallPublic: async (topic: string, message?: unknown) => {
				const fn = publicRpcs.get(topic);
				if (!fn)
					throw new Error(`no public RPC service on ${topic}`);
				return await fn(message);
			},
		},
		sys_IFrame: {
			openIFrame: async (html: string, width: number, height: number, id: string, props: Record<string, unknown>) => {
				if (html === '/iframe/wizard.html') {
					wizard.opens++;
					if (host.wizardWindow === 'refused')
						return false;
					if (!subscribers.get('returnpath.wizard.ask')?.includes(wizardPage as (m: unknown) => void))
						eda.sys_MessageBus.subscribe('returnpath.wizard.ask', wizardPage as (m: unknown) => void);
					if (host.wizardWindow !== 'silent')
						queueMicrotask(() => eda.sys_MessageBus.publish('returnpath.wizard.reply', { cmd: 'hello' }));
				}
				iframes.set(id, { html, width, height, props, shown: true });
				return true;
			},
			isIFrameAlreadyExist: async (id: string) => iframes.has(id),
			showIFrame: async (id: string) => {
				const f = iframes.get(id);
				if (f)
					f.shown = true;
				return !!f;
			},
			closeIFrame: async (id: string) => iframes.delete(id),
		},
		sys_Dialog: {
			showInformationMessage: (content: string) => void (messages.push(content), infoDialogs.push(content)),
			showConfirmationMessage: (content: string, title: string, _ok: string, _cancel: string, cb: (ok: boolean) => void) => {
				dialogs.push({ kind: 'confirm', prompt: content, options: [], dflt: undefined });
				cb(!!answer({ kind: 'confirm', prompt: content, title, options: [], dflt: undefined }));
			},
			showSelectDialog: (options: { value: string; displayContent: string }[], before: string, _after: unknown, title: string, dflt: string | string[] | undefined, multiple: boolean, cb: (v: unknown) => void) => {
				dialogs.push({ kind: multiple ? 'multi' : 'select', prompt: before, options: options.map(o => o.value), dflt });
				cb(answer({ kind: multiple ? 'multi' : 'select', prompt: before, title, options, dflt }));
			},
			showInputDialog: (before: string, _after: unknown, title: string, _type: string, value: string, _props: unknown, cb: (v: unknown) => void) => {
				dialogs.push({ kind: 'input', prompt: before, options: [], dflt: value });
				cb(answer({ kind: 'input', prompt: before, title, options: [], dflt: value }));
			},
		},
		dmt_SelectControl: {
			getCurrentDocumentInfo: async () => (noCanvas ? undefined : host.documentInfo === null ? undefined : host.documentInfo ?? { documentType: 3, uuid: 'demo-pcb', tabId: 'demo-pcb' }),
		},
		dmt_Project: {
			getCurrentProjectInfo: async () => (host.project === null ? undefined : host.project ?? { uuid: 'demo-project', friendlyName: 'Demo board' }),
		},
		dmt_EditorControl: {
			generateIndicatorMarkers: async (shapes: Record<string, unknown>[], color: unknown, width?: number, zoom?: boolean) => {
				markers.push(...shapes.map(shape => ({ shape, color, width, zoom })));
				return true;
			},
			removeIndicatorMarkers: async () => {
				markers.length = 0;
				return true;
			},
		},
		pcb_Document: {
			convertDataOriginToCanvasOrigin: async (x: number, y: number) => {
				noCanvas = ++originCalls > (host.originWorksFor ?? Infinity);
				if (noCanvas)
					return (null as unknown as Pt).x as never;
				return { x: x + (host.canvasOrigin?.x ?? 0), y: y + (host.canvasOrigin?.y ?? 0) };
			},
			convertCanvasOriginToDataOrigin: async (x: number, y: number) => {
				if (noCanvas)
					return (null as unknown as Pt).x as never;
				return { x: x - (host.canvasOrigin?.x ?? 0), y: y - (host.canvasOrigin?.y ?? 0) };
			},
		},
		pcb_SelectControl: {
			getAllSelectedPrimitives: async () => selection
				? selection.map(i => ({ getState_PrimitiveType: () => i.type, getState_PrimitiveId: () => i.id, getState_Net: () => board.pads.find(p => p.id === i.id)?.net ?? board.tracks.find(t => t.id === i.id)?.net ?? board.vias.find(v => v.id === i.id)?.net }))
				: selectedNets.map(net => ({ getState_Net: () => net })),
		},
		pcb_Event: { addMouseEventListener: (id: string, _type: string, fn: (type: string, props: unknown[]) => void) => void mouseListeners.set(id, fn) },
		pcb_Layer: {
			getStackup: async () => ({ layers: stackLayers, totalThickness: 1.6, unit: 'mm' }),
			getAllLayers: async () => board.stackup.copper.map(l => ({ id: l.id, name: l.name, type: planeLayers.includes(l.id) ? 'PLANE' : 'SIGNAL', layerStatus: 1 })),
			getTheNumberOfCopperLayers: async () => board.stackup.copper.length,
		},
		pcb_PrimitiveLine: {
			getAll: async () => (counts.boardReads++, board.tracks.map(t => getters({ PrimitiveId: t.id, Net: t.net, Layer: t.layer, StartX: m(t.a.x), StartY: m(t.a.y), EndX: m(t.b.x), EndY: m(t.b.y), LineWidth: m(t.width) }))),
		},
		pcb_PrimitiveArc: { getAll: async () => [] },
		pcb_PrimitiveVia: {
			getAll: async () => board.vias.map(v => getters({ PrimitiveId: v.id, Net: v.net, X: m(v.at.x), Y: m(v.at.y), HoleDiameter: m(v.drill), Diameter: m(v.diameter), ViaType: v.stitching ? 1 : 0 })),
		},
		pcb_PrimitivePad: { getAll: async () => board.pads.filter(p => !p.componentId).map(padObj) },
		pcb_PrimitiveComponent: {
			getAll: async () => board.components.map(c => getters({ PrimitiveId: c.id, Designator: c.designator, Name: c.name, X: m(c.at.x), Y: m(c.at.y), Rotation: c.rotation, Layer: c.layer })),
			getAllPinsByPrimitiveId: async (id: string) => board.pads.filter(p => p.componentId === id).map(padObj),
		},
		pcb_Net: {
			getNetlist: async () => JSON.stringify({
				version: '2.0.0',
				components: Object.fromEntries(board.components.map(c => [`gge${c.id}`, {
					props: { Designator: c.designator },
					pinInfoMap: Object.fromEntries(board.pads.filter(p => p.componentId === c.id && p.pinName).map(p => [p.number, { name: p.pinName, number: p.number, net: p.net }])),
				}])),
			}),
		},
		pcb_PrimitivePoured: {
			getAllPrimitiveId: async () => board.pours.map(p => `${p.id}-fill`),
			get: async (id: string) => pouredObjs().find(o => o.getState_PrimitiveId() === id),
			getAll: async () => pouredObjs(),
		},
		pcb_PrimitivePolyline: {
			getAll: async (_net?: string, layer?: number) => board.outline
				.filter(() => layer === undefined || layer === 11)
				.map((r, i) => getters({ PrimitiveId: `outline-${i}`, Net: '', Layer: 11, Polygon: { getSource: () => ring(r) } })),
		},
		pcb_PrimitiveRegion: {
			getAll: async () => board.keepouts.map(k => getters({
				PrimitiveId: k.id,
				Layer: k.layer === -1 ? 12 : k.layer,
				RuleType: [7],
				ComplexPolygon: { getSource: () => complex(k.outline)[0] ?? [] },
			})),
		},
		pcb_PrimitivePour: {
			getAll: async () => board.pours.filter(p => !isPlane(p)).map(p => getters({
				PrimitiveId: p.id,
				Net: p.net,
				Layer: p.layer,
				PourName: p.name,
				PourPriority: p.priority,
				ComplexPolygon: { getSource: () => complex(p.outline)[0] ?? [] },
			})),
		},
		pcb_PrimitiveFill: {
			getAll: async () => board.pours.filter(isPlane).map(p => getters({
				PrimitiveId: `${p.id}-plane`,
				Net: p.net,
				Layer: p.layer,
				FillMode: 2,
				ComplexPolygon: { getSource: () => complex(p.outline)[0] ?? [] },
			})),
		},
	};
	/** Simulates the user closing the progress bar. */
	const closeProgressBar = () => progressListeners.forEach(fn => fn({ action: 'close' }));
	return { eda, select, markers, messages, infoDialogs, dialogs, logs, progress, toasts, closeProgressBar, storage, files, downloads, counts, published, publicPublished, publicQueues, iframes, panelSend, queues, wizardPages, wizard };
}
