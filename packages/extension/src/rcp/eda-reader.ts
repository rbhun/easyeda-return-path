import { planeFromDocument, stackupFromDocument } from '@returnpath/cli/parse';
import {
  arcPoints,
  area,
  assumedDielectricsMm,
  bbox,
  buildReferenceCopper,
  circle,
  decodeComplex,
  decodeRings,
  difference,
  dist,
  distPointSeg,
  dropNarrow,
  formatCaseHygieneWarning,
  inflate,
  intersect,
  isGroundNet,
  looksLikePowerNet,
  netKey,
  pointInPaths,
  pouredScale,
  sameNet,
  scalePaths,
  signedArea,
  splitIslands,
  strokePath,
  union,
  MULTI_LAYER,
  type Board,
  type CopperLayer,
  type Dielectric,
  type Keepout,
  type BBox,
  type Pad,
  type Path,
  type Paths,
  type Pt,
  type Stackup,
  type Track,
  type Via,
} from '@returnpath/core';
import { outlineCovers, outlineFromSource } from '../eda-board.js';
import { log, writeRunArtifact } from '../runner.js';
import {
  POUR_OFFSET_THRESHOLD_MM,
  round3,
  type CheckBoardInput,
  type CheckComponent,
  type CheckPad,
  type MisplacedPourInfo,
} from './checker.js';
import type { NetSummary, ProbeCopperReply, ProbePour, StackupEntry } from './types.js';

export const MIL = 0.0254;
const PCB_DOCUMENT_TYPE = 3;
const LAYER_OUTLINE = 11;
const LAYER_MULTI = 12;
const LAYER_TOP = 1;
const LAYER_BOTTOM = 2;
const INNER_LAYER_START = 15;
/** REGION rules that take copper off a plane: deprecated pour+plane, no pour, no inner plane. */
const PLANE_PROHIBIT = new Set([4, 7, 8]);
const NO_PLANES = 8;
const MIN_COPPER_WIDTH_MM = 0.1;
const CACHE_TTL_MS = 5_000;
const POURED_FETCH_BUDGET_MS = 8_000;
const POURED_SINGLE_TIMEOUT_MS = 2_500;
const COMPONENT_PINS_BUDGET_MS = 5_000;

const conv = (x: number, y: number): Pt => ({ x: x * MIL, y: y * MIL });

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function unitToMm(unit: string | undefined): number {
  switch ((unit ?? 'mm').toLowerCase()) {
    case 'mil':
      return MIL;
    case 'inch':
    case 'in':
      return 25.4;
    case 'um':
    case 'µm':
    case 'μm':
      return 0.001;
    default:
      return 1;
  }
}

function withTimeout<T>(promise: Promise<T> | T, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    Promise.resolve(promise).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export interface FocusedPcbInfo {
  uuid: string;
  tabId?: string;
}

/** Verifies a PCB document is currently focused and returns its identity. */
export async function requireFocusedPcb(): Promise<FocusedPcbInfo> {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!doc || doc.documentType !== PCB_DOCUMENT_TYPE) {
    throw new Error('Focus a PCB document first.');
  }
  return {
    uuid: String(doc.uuid ?? ''),
    tabId: typeof (doc as { tabId?: unknown }).tabId === 'string' ? (doc as { tabId: string }).tabId : undefined,
  };
}

export interface StackupReadResult {
  stackup: Stackup;
  entries: StackupEntry[];
  warnings: string[];
}

function parsePhysicalStackingConfig(
  cfg: IPCB_PhysicalStackingConfiguration | undefined,
): { copper: CopperLayer[]; dielectrics: Dielectric[]; entries: StackupEntry[]; missingDielectric: boolean } | undefined {
  if (!cfg || !Array.isArray(cfg.list) || cfg.list.length < 2) return undefined;
  const items = cfg.list.filter((raw): raw is Record<string, unknown> => Boolean(raw && typeof raw === 'object'));
  if (items.length < 2) return undefined;
  const allHaveZ = items.every((rec) => Number.isFinite(Number(rec.zIndex)));
  const ordered = allHaveZ ? [...items].sort((a, b) => Number(a.zIndex) - Number(b.zIndex)) : items;

  const copper: CopperLayer[] = [];
  const dielectrics: Dielectric[] = [];
  const entries: StackupEntry[] = [];
  let z = 0;
  let pending: Dielectric | undefined;
  let missingDielectric = false;

  for (const rec of ordered) {
    const layerId = Number(rec.layerId ?? rec.id ?? -1);
    const name = String(rec.layerName ?? rec.name ?? (layerId >= 0 ? `Layer ${layerId}` : 'Layer'));
    const kindRaw = String(rec.kind ?? rec.type ?? rec.layerType ?? '').toLowerCase();
    const thicknessRaw = Number(rec.thicknessMm ?? rec.thickness ?? NaN);
    const unit = typeof rec.unit === 'string' ? rec.unit : 'mm';
    const thicknessMm = Number.isFinite(thicknessRaw) && thicknessRaw > 0 ? round3(thicknessRaw * unitToMm(unit)) : null;

    const isExplicitDielectric =
      kindRaw === 'dielectric' || kindRaw === 'core' || kindRaw === 'prepreg' || kindRaw === 'pp' || kindRaw === 'substrate';
    const isCopper =
      !isExplicitDielectric &&
      (kindRaw === 'copper' ||
        kindRaw === 'signal' ||
        kindRaw === 'plane' ||
        kindRaw === 'top' ||
        kindRaw === 'bottom' ||
        (layerId >= 1 && (layerId === 1 || layerId === 2 || (layerId >= INNER_LAYER_START && layerId <= 46))));
    const isDielectric =
      !isCopper && (isExplicitDielectric || (!kindRaw && layerId >= 300 && thicknessMm !== null));

    if (isCopper && layerId > 0) {
      if (copper.length) {
        if (!pending) missingDielectric = true;
        dielectrics.push(pending ?? { name: 'dielectric', thicknessMm: 0.2 });
      }
      copper.push({
        id: layerId,
        name,
        index: copper.length,
        z,
        thicknessMm: thicknessMm ?? undefined,
      });
      entries.push({ layerId, name, type: 'copper', thicknessMm });
      pending = undefined;
    } else if (isDielectric && copper.length) {
      const t = thicknessMm ?? 0.2;
      z += t;
      pending = pending
        ? { name: `${pending.name}+${name}`, thicknessMm: pending.thicknessMm + t }
        : { name, thicknessMm: t };
      entries.push({ layerId: layerId > 0 ? layerId : 0, name, type: 'dielectric', thicknessMm: round3(t) });
    }
  }

  if (copper.length < 2) return undefined;
  return { copper, dielectrics, entries, missingDielectric };
}

/** Reads physical stackup using getStackup(), document LAYER_PHYS records, getCurrentPhysicalStackingConfiguration(), or active copper layers. */
export async function readStackup(): Promise<StackupReadResult> {
  const warnings: string[] = [];
  const copper: CopperLayer[] = [];
  const dielectrics: Dielectric[] = [];
  const entries: StackupEntry[] = [];
  let missingDielectric = false;

  // 1. Prefer eda.pcb_Layer.getStackup() when it returns both copper order and dielectrics.
  if (typeof eda.pcb_Layer?.getStackup === 'function') {
    try {
      const s = await eda.pcb_Layer.getStackup();
      if (s?.layers?.length) {
        const k = unitToMm(s.unit);
        let z = 0;
        let pending: Dielectric | undefined;
        for (const l of [...s.layers].sort((a, b) => a.zIndex - b.zIndex)) {
          if (l.kind === 'copper') {
            if (copper.length) {
              if (!pending) missingDielectric = true;
              dielectrics.push(pending ?? { name: 'unknown', thicknessMm: 0.2 });
            }
            const t = l.thickness > 0 ? round3(l.thickness * k) : null;
            const plausible = t !== null && t >= 0.005 && t <= 0.21 ? t : null;
            copper.push({
              id: l.layerId,
              name: l.layerName,
              index: copper.length,
              z,
              thicknessMm: plausible ?? undefined,
            });
            entries.push({ layerId: l.layerId, name: l.layerName, type: 'copper', thicknessMm: plausible });
            pending = undefined;
          } else if (l.kind === 'dielectric' && copper.length) {
            const t = l.thickness > 0 ? l.thickness * k : 0;
            if (t > 0) {
              z += t;
              pending = pending
                ? { name: `${pending.name}+${l.layerName}`, thicknessMm: pending.thicknessMm + t, er: l.permittivity }
                : { name: l.layerName, thicknessMm: t, er: l.permittivity, lossTangent: l.lossTangent };
              entries.push({
                layerId: l.layerId ?? 0,
                name: l.layerName,
                type: 'dielectric',
                thicknessMm: round3(t),
              });
            }
          }
        }
      }
    } catch {
      // Fall through to next source.
    }
  }

  const completeFromApi = copper.length >= 2 && !missingDielectric && dielectrics.length === copper.length - 1;
  if (completeFromApi) {
    return { stackup: { copper, dielectrics }, entries, warnings };
  }

  // 2. When getStackup() is unavailable, short, or lacks dielectrics, read LAYER_PHYS records from the document source.
  const docText = await documentText();
  if (docText) {
    const fromDoc = stackupFromDocument(docText);
    if (fromDoc && (fromDoc.hasDielectrics || (copper.length < 2 && fromDoc.orderedByPhys))) {
      const docEntries: StackupEntry[] = [];
      fromDoc.stackup.copper.forEach((c, i) => {
        if (i > 0) {
          const d = fromDoc.stackup.dielectrics[i - 1];
          docEntries.push({
            layerId: fromDoc.dielectricIds[i - 1] ?? 0,
            name: d.name,
            type: 'dielectric',
            thicknessMm: round3(d.thicknessMm),
          });
        }
        docEntries.push({
          layerId: c.id,
          name: c.name,
          type: 'copper',
          thicknessMm: c.thicknessMm !== undefined ? round3(c.thicknessMm) : null,
        });
      });
      return {
        stackup: fromDoc.stackup,
        entries: docEntries,
        warnings: [...warnings, ...fromDoc.warnings],
      };
    }
  }

  // 3. Try eda.pcb_Layer.getCurrentPhysicalStackingConfiguration()
  if (typeof eda.pcb_Layer?.getCurrentPhysicalStackingConfiguration === 'function') {
    try {
      const cfg = await eda.pcb_Layer.getCurrentPhysicalStackingConfiguration();
      const parsed = parsePhysicalStackingConfig(cfg);
      if (parsed && (!parsed.missingDielectric || copper.length < 2)) {
        return {
          stackup: { copper: parsed.copper, dielectrics: parsed.dielectrics },
          entries: parsed.entries,
          warnings,
        };
      }
    } catch {
      // Fall through to layer list fallback.
    }
  }

  // Keep partial getStackup() copper order if no later source provided dielectrics.
  if (copper.length >= 2) {
    return { stackup: { copper, dielectrics }, entries, warnings };
  }

  // 4. Fallback to getAllLayers() + getTheNumberOfCopperLayers() + standard 1.6 mm stack assumption.
  if (copper.length < 2) {
    copper.length = 0;
    dielectrics.length = 0;
    entries.length = 0;

    const rawLayers = await eda.pcb_Layer.getAllLayers();
    const all = rawLayers.filter((l) => {
      const t = typeof l.type === 'string' ? l.type.toUpperCase() : '';
      if (t) return t === 'SIGNAL' || t === 'PLANE' || t === 'COPPER';
      return l.id === 1 || l.id === 2 || (l.id >= INNER_LAYER_START && l.id <= 46);
    });
    let count: number | undefined;
    if (typeof eda.pcb_Layer.getTheNumberOfCopperLayers === 'function') {
      try {
        count = await eda.pcb_Layer.getTheNumberOfCopperLayers();
      } catch {
        // Ignore; filter by layerStatus.
      }
    }

    const active = all.filter(
      (l) =>
        (l.layerStatus as number | undefined) !== 0 &&
        (!count || l.id === 1 || l.id === 2 || (l.id >= INNER_LAYER_START && l.id < INNER_LAYER_START + count - 2)),
    );
    const order = (id: number) => (id === 1 ? -1 : id === 2 ? 1000 : id);
    active.sort((a, b) => order(a.id) - order(b.id));

    const gaps = assumedDielectricsMm(active.length);
    let z = 0;
    active.forEach((l, i) => {
      if (i > 0) {
        const g = gaps[i - 1] ?? 0.2;
        z += g;
        dielectrics.push({ name: `Dielectric ${i}`, thicknessMm: g });
        entries.push({ layerId: 0, name: `Dielectric ${i}`, type: 'dielectric', thicknessMm: round3(g), assumed: true });
      }
      copper.push({ id: l.id, name: l.name, index: i, z });
      entries.push({ layerId: l.id, name: l.name, type: 'copper', thicknessMm: null, assumed: true });
    });

    warnings.push(
      `Physical stackup unavailable from EasyEDA API; assuming 1.6 mm board dielectrics (${gaps.map((g) => `${g} mm`).join(', ')}).`,
    );
  }

  return { stackup: { copper, dielectrics }, entries, warnings };
}

type PouredLike = {
  getState_PrimitiveId(): string;
  getState_Layer(): number | undefined;
  getState_PourPrimitiveId(): string | undefined;
  getState_PourFills(): Array<{ fill?: boolean; path?: unknown; lineWidth?: number; strokeWidth?: number }>;
};

/** Pour primitive ids whose raw `PCB_PrimitivePoured.get` payload is written to the run folder. */
const DUMP_POUR_PRIMITIVE_IDS = new Set(['3f9f54f8a192530b']);
const dumpedPourIds = new Set<string>();

function jsonSafe(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[max depth]';
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => jsonSafe(v, depth + 1));
  if (typeof value !== 'object') return String(value);
  const o = value as Record<string, unknown>;
  if (typeof o.getSource === 'function') {
    try {
      return { getSource: jsonSafe(o.getSource(), depth + 1) };
    } catch (e) {
      return { getSourceError: e instanceof Error ? e.message : String(e) };
    }
  }
  const out: Record<string, unknown> = {};
  const keys = new Set<string>(Object.keys(o));
  for (const name of Object.getOwnPropertyNames(o)) keys.add(name);
  // EasyEDA primitives often expose state only through getState_* methods.
  for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(o) ?? {})) {
    if (key.startsWith('getState_') || key === 'getSource') keys.add(key);
  }
  for (const key of [...keys].sort()) {
    if (key === 'constructor') continue;
    try {
      const v = o[key];
      out[key] = typeof v === 'function' ? jsonSafe((v as () => unknown).call(o), depth + 1) : jsonSafe(v, depth + 1);
    } catch (e) {
      out[key] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return out;
}

function pourIdOfRaw(raw: unknown): string | undefined {
  const o = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
  if (!o || typeof o !== 'object') return undefined;
  try {
    const fromFn = typeof o.getState_PourPrimitiveId === 'function' ? (o.getState_PourPrimitiveId as () => unknown)() : undefined;
    if (typeof fromFn === 'string' && fromFn) return fromFn;
  } catch {
    // ignore
  }
  const v = o.pourPrimitiveId ?? o.PourPrimitiveId;
  return typeof v === 'string' && v ? v : undefined;
}

async function maybeDumpPouredRaw(raw: unknown, pouredId: string): Promise<void> {
  const pourId = pourIdOfRaw(raw);
  if (!pourId || !DUMP_POUR_PRIMITIVE_IDS.has(pourId) || dumpedPourIds.has(pourId)) return;
  dumpedPourIds.add(pourId);
  const payload = {
    capturedAt: new Date().toISOString(),
    pourPrimitiveId: pourId,
    pouredPrimitiveId: pouredId,
    note: 'Raw PCB_PrimitivePoured.get payload for POUR2; used to confirm live EasyEDA 4.1 fill units/frame.',
    raw: jsonSafe(raw),
  };
  const name = `pcb-primitive-poured-${pourId}.json`;
  const path = await writeRunArtifact(name, `${JSON.stringify(payload, null, 2)}\n`);
  if (path) log(`checkNet: dumped raw PCB_PrimitivePoured.get for pour ${pourId} to ${path}`);
  else log(`checkNet: could not dump raw PCB_PrimitivePoured.get for pour ${pourId}`, 'warn');
}

function asPoured(x: unknown): PouredLike | undefined {
  const o = (Array.isArray(x) ? x[0] : x) as Record<string, unknown> | undefined;
  if (!o || typeof o !== 'object') return undefined;
  if (typeof o.getState_PourFills === 'function') {
    return {
      getState_PrimitiveId: () => String((o.getState_PrimitiveId as (() => unknown) | undefined)?.() ?? o.primitiveId ?? ''),
      getState_Layer: () => {
        const v = (o.getState_Layer as (() => unknown) | undefined)?.() ?? o.layer;
        return typeof v === 'number' ? v : undefined;
      },
      getState_PourPrimitiveId: () => {
        const v = (o.getState_PourPrimitiveId as (() => unknown) | undefined)?.() ?? o.pourPrimitiveId;
        return typeof v === 'string' && v ? v : undefined;
      },
      getState_PourFills: () => {
        const v = (o.getState_PourFills as () => unknown)();
        return Array.isArray(v) ? (v as PouredLike['getState_PourFills'] extends () => infer R ? R : never) : [];
      },
    };
  }
  const fills = o.pourFills ?? o.PourFills;
  if (!Array.isArray(fills)) return undefined;
  return {
    getState_PrimitiveId: () => String(o.primitiveId ?? o.PrimitiveId ?? ''),
    getState_Layer: () => (typeof o.layer === 'number' ? o.layer : typeof o.Layer === 'number' ? o.Layer : undefined),
    getState_PourPrimitiveId: () => {
      const v = o.pourPrimitiveId ?? o.PourPrimitiveId;
      return typeof v === 'string' && v ? v : undefined;
    },
    getState_PourFills: () => fills as ReturnType<PouredLike['getState_PourFills']>,
  };
}

function fillSource(f: { path?: unknown }): unknown {
  const path = f.path as { getSource?: () => unknown; source?: unknown } | unknown[] | undefined;
  if (Array.isArray(path)) return path;
  return typeof path?.getSource === 'function' ? path.getSource() : path?.source;
}

type PlanePartition = { net: string; layer: number; shape: Paths };

function matchPlanePartition(
  island: Paths,
  layer: number,
  planes: PlanePartition[],
  boxes: ReturnType<typeof bbox>[],
): PlanePartition | undefined {
  const b = bbox(island);
  const near = planes.filter(
    (p, i) =>
      p.layer === layer &&
      boxes[i].minX <= b.maxX &&
      boxes[i].maxX >= b.minX &&
      boxes[i].minY <= b.maxY &&
      boxes[i].maxY >= b.minY,
  );
  if (near.length <= 1) return near[0];
  const probe = island[0]?.[0];
  if (probe) {
    const inside = near.filter((p) => pointInPaths(probe, p.shape));
    if (inside.length === 1) return inside[0];
  }
  let best: PlanePartition | undefined;
  let bestArea = 0;
  for (const p of near) {
    const overlap = area(intersect(island, p.shape));
    if (overlap > bestArea) {
      bestArea = overlap;
      best = p;
    }
  }
  return best;
}

async function readPouredPrimitives(warnings: string[]): Promise<PouredLike[]> {
  const api = eda.pcb_PrimitivePoured;
  if (!api) return [];
  const out: PouredLike[] = [];
  try {
    if (typeof api.getAllPrimitiveId === 'function' && typeof api.get === 'function') {
      const ids = (await withTimeout(api.getAllPrimitiveId(), POURED_FETCH_BUDGET_MS, 'pcb_PrimitivePoured.getAllPrimitiveId')) ?? [];
      const t0 = nowMs();
      for (const id of ids) {
        if (nowMs() - t0 > POURED_FETCH_BUDGET_MS) {
          warnings.push('Fetching computed pour fills exceeded time budget; remaining pours use outlines.');
          break;
        }
        try {
          const raw = await withTimeout(api.get(id), POURED_SINGLE_TIMEOUT_MS, `pcb_PrimitivePoured.get(${id})`);
          await maybeDumpPouredRaw(raw, id);
          const parsed = asPoured(raw);
          if (parsed) out.push(parsed);
        } catch (err) {
          warnings.push(
            `Pour fill ${id} could not be fetched (${err instanceof Error ? err.message : String(err)}); falling back to pour outline.`,
          );
        }
      }
      return out;
    }
    if (typeof api.getAll === 'function') {
      const all = (await withTimeout(api.getAll(), POURED_FETCH_BUDGET_MS, 'pcb_PrimitivePoured.getAll')) ?? [];
      for (const item of all) {
        const parsed = asPoured(item);
        if (parsed) out.push(parsed);
      }
    }
  } catch (err) {
    warnings.push(
      `Computed pour fills unavailable (${err instanceof Error ? err.message : String(err)}); falling back to pour outlines.`,
    );
  }
  return out;
}

interface CapturedRing {
  fillIndex: number;
  ringIndex: number;
  fill: boolean;
  id?: string;
  lineWidthMm?: number;
  ring: Path;
}

interface CapturedFill {
  id: string;
  net: string;
  layer: number;
  mode?: number;
  paths: Paths;
}

interface CapturedPour {
  id: string;
  name: string;
  net: string;
  layer: number;
  scale: number | null;
  outline: Paths;
  effectiveOutline: Paths;
  raw: Paths;
  scaled: Paths;
  decoded: Paths;
  protrusionMm: number | null;
  shortedObstacles: number;
  misplaced: boolean;
  misplacedReason?: string;
  rings: CapturedRing[];
}

interface CopperCapture {
  pours: CapturedPour[];
  fills: CapturedFill[];
}

export interface PourAlignmentAssessment {
  effectiveOutline: Paths;
  protrusionMm: number;
  outsideFraction: number;
  centerShiftMm: { x: number; y: number } | null;
  rawCenterShiftMm: { x: number; y: number } | null;
  shortedObstacles: number;
  totalOtherObstacles: number;
  misplaced: boolean;
  reason?: string;
}

interface OutlineFit {
  effectiveOutline: Paths;
  protrusionMm: number;
  outsideArea: number;
  outsideFraction: number;
  centerShiftMm: { x: number; y: number } | null;
  overlapArea: number;
  fillArea: number;
  shortedObstacles: number;
  totalOtherObstacles: number;
  misplaced: boolean;
  reason?: string;
}

function fitFillToOutline(
  effectiveOutline: Paths,
  scaled: Paths,
  layer: number,
  net: string,
  vias: Via[],
  pads: CheckPad[],
): OutlineFit {
  const effBox = bbox(effectiveOutline);
  const sb = bbox(scaled);
  const centerShiftMm = centerShift(effBox, sb);
  const fillArea = Math.abs(area(scaled));
  const overlapArea = Math.abs(area(intersect(scaled, effectiveOutline)));
  const protrusionMm =
    finiteBox(effBox) && finiteBox(sb)
      ? round3(
          Math.max(
            0,
            effBox.minX - sb.minX,
            sb.maxX - effBox.maxX,
            effBox.minY - sb.minY,
            sb.maxY - effBox.maxY,
          ),
        )
      : 0;

  let outsideArea = 0;
  let outsideFraction = 0;
  if (fillArea > 1e-4 && effectiveOutline.length) {
    const padded = inflate(effectiveOutline, 0.25);
    const outside = difference(scaled, padded);
    outsideArea = Math.abs(area(outside));
    outsideFraction = outsideArea / fillArea;
  }

  let shortedObstacles = 0;
  let totalOtherObstacles = 0;
  if (effectiveOutline.length && scaled.length) {
    for (const v of vias) {
      if (!v.net || sameNet(v.net, net)) continue;
      if (!pointInPaths(v.at, effectiveOutline)) continue;
      totalOtherObstacles += 1;
      if (pointInPaths(v.at, scaled)) shortedObstacles += 1;
    }
    for (const p of pads) {
      if (!p.net || sameNet(p.net, net)) continue;
      if (p.layer !== layer && p.layer !== MULTI_LAYER) continue;
      if (!pointInPaths(p.at, effectiveOutline)) continue;
      totalOtherObstacles += 1;
      if (pointInPaths(p.at, scaled)) shortedObstacles += 1;
    }
  }

  const shiftDistMm = centerShiftMm ? Math.hypot(centerShiftMm.x, centerShiftMm.y) : 0;
  let misplaced = false;
  let reason: string | undefined;
  if (fillArea > 0 && overlapArea <= 1e-4) {
    misplaced = true;
    reason = 'computed fill has zero overlap with its pour outline';
  } else if (protrusionMm > POUR_OFFSET_THRESHOLD_MM && (outsideArea > 0.5 || outsideFraction > 0.02)) {
    misplaced = true;
    reason = `computed fill protrudes ${protrusionMm} mm outside its pour/board outline (threshold ${POUR_OFFSET_THRESHOLD_MM} mm)`;
  } else if (outsideFraction > 0.05) {
    misplaced = true;
    reason = `${Math.round(outsideFraction * 100)}% of computed fill area lies outside its pour/board outline`;
  } else if (
    shortedObstacles >= 2 ||
    (shortedObstacles >= 1 && (protrusionMm > 0.1 || shiftDistMm > POUR_OFFSET_THRESHOLD_MM))
  ) {
    misplaced = true;
    reason = `computed fill covers ${shortedObstacles}/${totalOtherObstacles} other-net via/pad centers inside outline (antipads misaligned)`;
  }

  return {
    effectiveOutline,
    protrusionMm,
    outsideArea,
    outsideFraction,
    centerShiftMm,
    overlapArea,
    fillArea,
    shortedObstacles,
    totalOtherObstacles,
    misplaced,
    reason,
  };
}

/**
 * Verifies whether a scaled computed pour fill actually aligns with its effective outline
 * (`outline ∩ boardOutline`) and board antipads (other-net vias/pads), instead of assuming
 * a raw outline-vs-fill bbox difference is a misplacement (pours drawn larger than the board
 * outline legitimately clip to the board edge with zero protrusion and zero shorted antipads).
 *
 * When clipping to the board outline makes the fill look wildly misplaced while the pour outline
 * itself fits (typical of a footprint polyline wrongly used as the board outline), the board
 * outline clip is ignored for that pour.
 */
export function assessPourFillAlignment(
  outline: Paths,
  boardOutline: Paths,
  scaled: Paths,
  layer: number,
  net: string,
  vias: Via[],
  pads: CheckPad[],
): PourAlignmentAssessment {
  const againstPour = fitFillToOutline(outline, scaled, layer, net, vias, pads);
  const rawCenterShiftMm = centerShift(bbox(outline), bbox(scaled));

  let clippedOutline = outline;
  if (boardOutline.length && outline.length) {
    const clipped = intersect(outline, boardOutline);
    if (Math.abs(area(clipped)) > 1e-4) clippedOutline = clipped;
  }

  if (clippedOutline === outline) {
    return {
      effectiveOutline: againstPour.effectiveOutline,
      protrusionMm: againstPour.protrusionMm,
      outsideFraction: againstPour.outsideFraction,
      centerShiftMm: againstPour.centerShiftMm,
      rawCenterShiftMm,
      shortedObstacles: againstPour.shortedObstacles,
      totalOtherObstacles: againstPour.totalOtherObstacles,
      misplaced: againstPour.misplaced,
      reason: againstPour.reason,
    };
  }

  const againstBoard = fitFillToOutline(clippedOutline, scaled, layer, net, vias, pads);
  // Footprint-as-board-outline: identical huge protrusions on every pour. Prefer the pour outline
  // when it fits and the board clip adds a large false protrusion.
  if (
    againstBoard.misplaced &&
    !againstPour.misplaced &&
    againstBoard.protrusionMm > againstPour.protrusionMm + 5
  ) {
    return {
      effectiveOutline: againstPour.effectiveOutline,
      protrusionMm: againstPour.protrusionMm,
      outsideFraction: againstPour.outsideFraction,
      centerShiftMm: againstPour.centerShiftMm,
      rawCenterShiftMm,
      shortedObstacles: againstPour.shortedObstacles,
      totalOtherObstacles: againstPour.totalOtherObstacles,
      misplaced: false,
      reason: undefined,
    };
  }

  return {
    effectiveOutline: againstBoard.effectiveOutline,
    protrusionMm: againstBoard.protrusionMm,
    outsideFraction: againstBoard.outsideFraction,
    centerShiftMm: againstBoard.centerShiftMm,
    rawCenterShiftMm,
    shortedObstacles: againstBoard.shortedObstacles,
    totalOtherObstacles: againstBoard.totalOtherObstacles,
    misplaced: againstBoard.misplaced,
    reason: againstBoard.reason,
  };
}

function finiteBox(b: BBox): boolean {
  return [b.minX, b.minY, b.maxX, b.maxY].every((n) => Number.isFinite(n));
}

function boxDist(b: BBox, p: Pt): number {
  if (!finiteBox(b)) return Infinity;
  const dx = p.x < b.minX ? b.minX - p.x : p.x > b.maxX ? p.x - b.maxX : 0;
  const dy = p.y < b.minY ? b.minY - p.y : p.y > b.maxY ? p.y - b.maxY : 0;
  return Math.hypot(dx, dy);
}

function fmtBox(b: BBox): string {
  if (!finiteBox(b)) return 'empty';
  return `x ${round3(b.minX)}..${round3(b.maxX)} y ${round3(b.minY)}..${round3(b.maxY)}`;
}

function centerShift(outline: BBox, scaled: BBox): { x: number; y: number } | null {
  if (!finiteBox(outline) || !finiteBox(scaled)) return null;
  return {
    x: round3((scaled.minX + scaled.maxX) / 2 - (outline.minX + outline.maxX) / 2),
    y: round3((scaled.minY + scaled.maxY) / 2 - (outline.minY + outline.maxY) / 2),
  };
}

function bboxDelta(outline: BBox, scaled: BBox): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (!finiteBox(outline) || !finiteBox(scaled)) return null;
  return {
    minX: round3(scaled.minX - outline.minX),
    minY: round3(scaled.minY - outline.minY),
    maxX: round3(scaled.maxX - outline.maxX),
    maxY: round3(scaled.maxY - outline.maxY),
  };
}

function scaleRing(ring: Path, k: number): Path {
  return k === 1 ? ring : ring.map((p) => ({ x: p.x * k, y: p.y * k }));
}

/** Even-odd depth of the point in one pour's filled rings. Odd is copper. */
function evenOddDepth(rings: CapturedRing[], at: Pt, k: number): number {
  const byFill = new Map<number, number>();
  for (const r of rings) {
    if (!r.fill) continue;
    if (!pointInPaths(at, [scaleRing(r.ring, k)])) continue;
    byFill.set(r.fillIndex, (byFill.get(r.fillIndex) ?? 0) + 1);
  }
  let copper = 0;
  let other = 0;
  for (const d of byFill.values()) {
    if (d % 2 === 1) copper = Math.max(copper, d);
    else other = Math.max(other, d);
  }
  return copper || other;
}

/**
 * Board outline for pour-fill alignment. Same rules as `readOutline` in eda-board:
 * reject footprint polylines that do not cover copper, prefer the document BOARD_OUTLINE.
 */
async function readBoardOutline(
  rawLines: IPCB_PrimitiveLine[] | undefined,
  copperPts: Pt[],
  warnings: string[],
): Promise<Paths> {
  const rings: Paths = [];
  const api = eda.pcb_PrimitivePolyline;
  const fromPolylines = async (label: string, layer?: number) => {
    if (typeof api?.getAll !== 'function') return;
    const all = (await api.getAll(undefined, layer as never)) ?? [];
    const onOutline = all.filter((pl) => (pl.getState_Layer() as number) === LAYER_OUTLINE);
    log(`checkNet: ${label}: ${all.length} polylines, ${onOutline.length} on the outline layer`);
    for (const pl of onOutline) {
      for (const r of decodeRings(pl.getState_Polygon().getSource(), conv, MIL)) {
        if (r.length >= 3) rings.push(r);
      }
    }
  };

  if (typeof api?.getAll === 'function') {
    try {
      await fromPolylines('board outline', LAYER_OUTLINE);
      if (!rings.length) await fromPolylines('board outline, all layers');
    } catch (e) {
      log(`checkNet: board outline not readable (${e instanceof Error ? e.message : String(e)})`, 'warn');
    }
  }

  const fromApi = rings.length ? union(rings) : [];
  if (outlineCovers(fromApi, copperPts)) {
    log(`checkNet: board outline from polylines ${fmtBox(bbox(fromApi))}`);
    return fromApi;
  }

  const text = await documentText();
  if (text) {
    const fromDoc = outlineFromSource(text);
    log(`checkNet: board outline from the document source: ${fromDoc.length} ring(s) in ${text.length} characters`);
    if (fromDoc.length && (outlineCovers(fromDoc, copperPts) || !fromApi.length)) {
      if (fromApi.length) {
        log(
          'checkNet: the polyline outline does not cover the copper; using the board outline from the document source',
          'warn',
        );
        warnings.push(
          'Board outline polyline does not cover copper (likely a footprint); using BOARD_OUTLINE from the document source.',
        );
      }
      const united = union(fromDoc);
      log(`checkNet: board outline ${fmtBox(bbox(united))}`);
      return united;
    }
  }

  if (fromApi.length) {
    log(`checkNet: board outline from polylines (coverage weak) ${fmtBox(bbox(fromApi))}`, 'warn');
    return fromApi;
  }

  const outlinePts: Pt[] = [];
  for (const l of rawLines ?? []) {
    if ((l.getState_Layer() as number) !== LAYER_OUTLINE) continue;
    outlinePts.push(conv(l.getState_StartX(), l.getState_StartY()), conv(l.getState_EndX(), l.getState_EndY()));
  }
  if (outlinePts.length >= 4) {
    const b = bbox([outlinePts]);
    if (finiteBox(b) && b.maxX > b.minX && b.maxY > b.minY) {
      warnings.push('Board outline built from line segments; using their bounding box.');
      return [[
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
      ]];
    }
  }

  warnings.push('No board outline found; pour fill alignment is checked against pour outlines only.');
  return [];
}

async function readCopperByLayer(
  copperIds: Set<number>,
  boardOutline: Paths,
  vias: Via[],
  pads: CheckPad[],
  warnings: string[],
  misplacedPours: MisplacedPourInfo[],
  capture?: CopperCapture,
): Promise<Map<number, Map<string, Paths>>> {
  const byLayer = new Map<number, Map<string, Paths>>();
  const addCopper = (layer: number, net: string, paths: Paths) => {
    if (!paths.length || !net || !copperIds.has(layer)) return;
    let map = byLayer.get(layer);
    if (!map) {
      map = new Map<string, Paths>();
      byLayer.set(layer, map);
    }
    const existing = map.get(net);
    map.set(net, existing ? union(existing, paths) : union(paths));
  };

  // 1. Read solid fills and plane-layer partitions (mode 2 = INNER_ELECTRICAL_LAYER).
  const planePartitions: PlanePartition[] = [];
  if (typeof eda.pcb_PrimitiveFill?.getAll === 'function') {
    for (const f of (await eda.pcb_PrimitiveFill.getAll()) ?? []) {
      const layer = f.getState_Layer() as number;
      const net = f.getState_Net();
      if (!copperIds.has(layer) || !net) continue;
      const shape = decodeComplex(f.getState_ComplexPolygon().getSource(), conv, MIL);
      if (capture) {
        capture.fills.push({
          id: f.getState_PrimitiveId(),
          net,
          layer,
          mode: f.getState_FillMode() as number | undefined,
          paths: shape,
        });
      }
      if ((f.getState_FillMode() as number | undefined) === 2) {
        planePartitions.push({ net, layer, shape });
      } else {
        addCopper(layer, net, dropNarrow(shape, MIN_COPPER_WIDTH_MM));
      }
    }
  }

  // 2. Read computed poured copper fills (PCB_PrimitivePoured).
  const ringsByPour = new Map<string, Paths>();
  const islandsByPlane = new Map<string, { plane: PlanePartition; islands: Paths }>();
  const planeBoxes = planePartitions.map((p) => bbox(p.shape));

  const pouredAll = await readPouredPrimitives(warnings);
  const sourceByPour = capture ? new Map<string, CapturedRing[]>() : undefined;
  for (const poured of pouredAll) {
    const rings: Paths = [];
    const source: CapturedRing[] = [];
    let fillIndex = 0;
    for (const f of poured.getState_PourFills()) {
      const src = fillSource(f);
      if (!src) continue;
      const strokeW = Number(f.lineWidth ?? f.strokeWidth) * MIL;
      const decoded = f.fill
        ? decodeComplex(src, conv, MIL)
        : strokeW > 0
          ? union(
              ...decodeRings(src, conv, MIL)
                .filter((r) => r.length >= 2)
                .map((r) => strokePath(r.length > 2 ? [...r, r[0]] : r, strokeW)),
            )
          : [];
      for (const r of decoded) {
        if (r.length >= 3 && r.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) {
          rings.push(r);
        }
      }
      if (sourceByPour) {
        const width = Number(f.lineWidth ?? f.strokeWidth);
        const id = (f as { id?: unknown }).id;
        const raw = decodeRings(src, conv, MIL).filter(
          (r) => r.length >= 3 && r.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)),
        );
        raw.forEach((ring, ringIndex) => {
          source.push({
            fillIndex,
            ringIndex,
            fill: Boolean(f.fill),
            id: typeof id === 'string' ? id : undefined,
            lineWidthMm: Number.isFinite(width) ? width * MIL : undefined,
            ring,
          });
        });
        fillIndex++;
      }
    }
    if (!rings.length) continue;

    const pourId = poured.getState_PourPrimitiveId();
    if (pourId) {
      const existing = ringsByPour.get(pourId) ?? [];
      for (const r of rings) existing.push(r);
      ringsByPour.set(pourId, existing);
      if (sourceByPour && source.length) {
        const list = sourceByPour.get(pourId) ?? [];
        const base = list.reduce((m, r) => Math.max(m, r.fillIndex + 1), 0);
        for (const r of source) list.push({ ...r, fillIndex: r.fillIndex + base });
        sourceByPour.set(pourId, list);
      }
      continue;
    }

    const layer = poured.getState_Layer();
    if (layer === undefined || !copperIds.has(layer)) continue;
    for (const island of splitIslands(rings)) {
      const plane = matchPlanePartition(island, layer, planePartitions, planeBoxes);
      if (!plane) continue;
      const key = `${layer}:${plane.net}`;
      const entry = islandsByPlane.get(key) ?? { plane, islands: [] };
      for (const r of island) entry.islands.push(r);
      islandsByPlane.set(key, entry);
    }
  }

  for (const { plane, islands } of islandsByPlane.values()) {
    addCopper(plane.layer, plane.net, dropNarrow(union(islands), MIN_COPPER_WIDTH_MM));
  }
  for (const plane of planePartitions) {
    if (!islandsByPlane.has(`${plane.layer}:${plane.net}`)) {
      warnings.push(`Plane ${plane.net} on layer ${plane.layer} has no computed copper; using its outline.`);
      addCopper(plane.layer, plane.net, dropNarrow(plane.shape, MIN_COPPER_WIDTH_MM));
    }
  }

  // 3. Read pours (PCB_PrimitivePour) and pair with computed fills (with 10-mil scaling fix).
  if (typeof eda.pcb_PrimitivePour?.getAll === 'function') {
    for (const p of (await eda.pcb_PrimitivePour.getAll()) ?? []) {
      const id = p.getState_PrimitiveId();
      const layer = p.getState_Layer() as number;
      const net = p.getState_Net();
      if (!copperIds.has(layer) || !net) continue;
      const outline = decodeComplex(p.getState_ComplexPolygon().getSource(), conv, MIL);
      const rawRings = ringsByPour.get(id);
      const name = p.getState_PourName() || id;
      let fill: Paths | undefined;
      let merged: Paths = [];
      let scaled: Paths = [];
      let k: number | null = null;
      let alignment: PourAlignmentAssessment | undefined;
      if (rawRings?.length) {
        merged = union(rawRings);
        k = pouredScale(outline, merged);
        scaled = scalePaths(merged, k);
        alignment = assessPourFillAlignment(outline, boardOutline, scaled, layer, net, vias, pads);
        const ob = bbox(outline);
        const sb = bbox(scaled);
        const eb = bbox(alignment.effectiveOutline);
        const bb = boardOutline.length ? bbox(boardOutline) : null;
        const shift = alignment.centerShiftMm;
        const delta = bboxDelta(ob, sb);
        const diag =
          `Pour "${name}" (${id}) on layer ${layer}, net ${net}: pouredScale k=${k}; outline bbox ${fmtBox(ob)}; effective outline bbox ${fmtBox(eb)}; board outline bbox ${bb ? fmtBox(bb) : 'none'}; raw fill bbox ${fmtBox(bbox(merged))}; scaled fill bbox ${fmtBox(sb)}; protrusion ${alignment.protrusionMm} mm; shorted obstacles ${alignment.shortedObstacles}/${alignment.totalOtherObstacles}; center shift dx ${shift?.x ?? 'n/a'} mm, dy ${shift?.y ?? 'n/a'} mm; bbox delta min dx ${delta?.minX ?? 'n/a'} dy ${delta?.minY ?? 'n/a'}, max dx ${delta?.maxX ?? 'n/a'} dy ${delta?.maxY ?? 'n/a'}.`;
        if (alignment.misplaced) {
          const msg = `Misplaced pour fill — ${alignment.reason}: ${diag}`;
          warnings.push(msg);
          log(`checkNet: ${msg}`, 'warn');
          misplacedPours.push({
            id,
            name,
            net,
            layer,
            scale: k,
            protrusionMm: alignment.protrusionMm,
            centerShiftMm: alignment.centerShiftMm,
            shortedObstacles: alignment.shortedObstacles,
            reason: alignment.reason ?? 'pour fill misaligned',
          });
          // Do not feed a known-misplaced fill into copper — fall back to the pour outline.
          fill = outline;
        } else {
          log(`checkNet: ${diag}`);
          // Aligned fill (after pouredScale when the API still returns 10-mil units) is used directly.
          fill = Math.abs(area(scaled)) > 0 ? scaled : undefined;
        }
      }
      if (capture) {
        capture.pours.push({
          id,
          name,
          net,
          layer,
          scale: k,
          outline,
          effectiveOutline: alignment?.effectiveOutline ?? outline,
          raw: merged,
          scaled,
          decoded: dropNarrow(fill ?? outline, MIN_COPPER_WIDTH_MM),
          protrusionMm: alignment ? alignment.protrusionMm : null,
          shortedObstacles: alignment?.shortedObstacles ?? 0,
          misplaced: alignment?.misplaced ?? false,
          misplacedReason: alignment?.reason,
          rings: sourceByPour?.get(id) ?? [],
        });
      }
      if (!fill) {
        warnings.push(`Pour "${name}" (${net}) on layer ${layer} has no computed fill; using outline.`);
        fill = outline;
      }
      addCopper(layer, net, dropNarrow(fill, MIN_COPPER_WIDTH_MM));
    }
  }

  return byLayer;
}

/** Copper layers EasyEDA set up as a negative plane. Unused layers (status 0) are left out. */
async function usedPlaneLayers(copperIds: Set<number>): Promise<Set<number>> {
  const ids = new Set<number>();
  if (typeof eda.pcb_Layer?.getAllLayers !== 'function') return ids;
  try {
    const all = await eda.pcb_Layer.getAllLayers();
    for (const l of all) {
      const t = typeof l.type === 'string' ? l.type.toUpperCase() : '';
      if (t === 'PLANE' && (l.layerStatus as number | undefined) !== 0 && copperIds.has(l.id)) ids.add(l.id);
    }
  } catch {
    // The layer list is optional; a board with no plane layers simply has none.
  }
  return ids;
}

async function documentText(): Promise<string | undefined> {
  const api = eda.sys_FileManager;
  if (typeof api?.getDocumentSource !== 'function') return undefined;
  try {
    return (await api.getDocumentSource()) ?? '';
  } catch {
    return undefined;
  }
}

/** Keepouts and negative-film lines that remove copper from a plane layer. */
async function planeCuts(
  planeIds: Set<number>,
  tracks: Track[],
): Promise<Keepout[]> {
  const cuts: Keepout[] = [];
  for (const t of tracks) {
    if (!planeIds.has(t.layer)) continue;
    const outline = strokePath([t.a, t.b], Math.max(t.width, 0.05));
    if (outline.length) cuts.push({ id: `${t.id}-cut`, layer: t.layer, outline });
  }
  if (typeof eda.pcb_PrimitivePolyline?.getAll === 'function') {
    for (const layer of planeIds) {
      try {
        const all = (await eda.pcb_PrimitivePolyline.getAll(undefined, layer as never)) ?? [];
        for (const pl of all) {
          if ((pl.getState_Layer() as number) !== layer) continue;
          const width = Math.max(Number((pl as { getState_LineWidth?: () => number }).getState_LineWidth?.() ?? 0) * MIL, 0.05);
          let n = 0;
          for (const ring of decodeRings(pl.getState_Polygon().getSource(), conv, MIL)) {
            if (ring.length < 2) continue;
            const closed = ring.length > 2 ? [...ring, ring[0]] : ring;
            const outline = strokePath(closed, width);
            if (outline.length) cuts.push({ id: `${pl.getState_PrimitiveId()}#${n++}-cut`, layer, outline });
          }
        }
      } catch {
        // A missing polyline list leaves the zone intact; region keepouts still apply.
      }
    }
  }
  if (typeof eda.pcb_PrimitiveRegion?.getAll === 'function') {
    try {
      for (const r of (await eda.pcb_PrimitiveRegion.getAll()) ?? []) {
        const rules = (r.getState_RuleType() ?? []) as number[];
        if (!rules.some((rule) => PLANE_PROHIBIT.has(rule))) continue;
        const layer = r.getState_Layer() as number;
        const outline = decodeComplex(r.getState_ComplexPolygon().getSource(), conv, MIL);
        if (!outline.length) continue;
        const id = r.getState_PrimitiveId();
        const targets =
          layer === LAYER_MULTI
            ? rules.includes(NO_PLANES) && !rules.includes(7) && !rules.includes(4)
              ? [...planeIds]
              : [MULTI_LAYER]
            : [layer];
        for (const l of targets) {
          if (l !== MULTI_LAYER && !planeIds.has(l)) continue;
          if (l === LAYER_TOP || l === LAYER_BOTTOM) continue;
          cuts.push({ id: targets.length > 1 ? `${id}@${l}` : id, layer: l, outline });
        }
      }
    } catch {
      // Regions are also read from the document below.
    }
  }
  return cuts;
}

/**
 * A PLANE layer is one sheet of copper, not a POUR. Where the editor API has no zone and no
 * rebuilt copper, the sheet is the zone in the board document minus keepouts, split lines and
 * the clearance around other nets.
 */
async function addPlaneLayerCopper(
  byLayer: Map<number, Map<string, Paths>>,
  copperIds: Set<number>,
  stackup: Stackup,
  tracks: Track[],
  vias: Via[],
  pads: CheckPad[],
  warnings: string[],
): Promise<Track[]> {
  const planeIds = await usedPlaneLayers(copperIds);
  if (!planeIds.size) return tracks.slice();
  const cuts = await planeCuts(planeIds, tracks);
  const signalTracks = tracks.filter((t) => !planeIds.has(t.layer));
  const missing = [...planeIds].filter((id) => {
    const have = byLayer.get(id);
    return !have || ![...have.values()].some((paths) => paths.length);
  });
  if (!missing.length) return signalTracks;

  const text = await documentText();
  if (text === undefined) {
    for (const id of missing) warnings.push(`Layer ${id} is a plane layer with no zone net, so its copper is not read.`);
    return signalTracks;
  }
  const doc = planeFromDocument(text, missing);
  const padsForSheet: Pad[] = pads.map((p) => ({
    id: p.id,
    net: p.net,
    layer: p.layer,
    number: '',
    at: p.at,
    shape: [circle(p.at, Math.max(p.holeDiameter / 2, 0.25))],
    holeDiameter: p.holeDiameter,
  }));
  for (const layer of missing) {
    const pours = doc.pours.filter((p) => p.layer === layer);
    if (!pours.length) {
      warnings.push(`Layer ${layer} is a plane layer with no zone net, so its copper is not read.`);
      continue;
    }
    const outline = doc.outline.length ? doc.outline : pours.flatMap((p) => p.outline);
    for (const p of pours) if (!p.outline.length && doc.outline.length) p.outline = doc.outline;
    const board: Board = {
      outline,
      stackup,
      nets: [],
      tracks: signalTracks,
      vias,
      pads: padsForSheet,
      components: [],
      pours,
      keepouts: [
        ...cuts.filter((k) => k.layer === layer || k.layer === MULTI_LAYER),
        ...doc.cuts.filter((k) => k.layer === layer),
        ...doc.keepouts.filter((k) => k.layer === layer || k.layer === MULTI_LAYER),
      ],
      warnings: [],
    };
    const copper = buildReferenceCopper(board, { clearance: 0.25 });
    const byNet = copper.get(layer)?.byNet;
    if (!byNet?.size) continue;
    let map = byLayer.get(layer);
    if (!map) {
      map = new Map<string, Paths>();
      byLayer.set(layer, map);
    }
    for (const [net, paths] of byNet) {
      if (paths.length) map.set(net, paths);
    }
  }
  return signalTracks;
}

function canonicalizeNetNames(names: string[], warnings?: string[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const n of names) {
    if (!n) continue;
    const k = netKey(n);
    const m = counts.get(k) ?? new Map<string, number>();
    m.set(n, (m.get(n) ?? 0) + 1);
    counts.set(k, m);
  }
  const canon = new Map<string, string>();
  for (const [k, m] of counts) {
    let best = '';
    let bestCount = -1;
    for (const [spelling, count] of m) {
      if (count > bestCount) {
        best = spelling;
        bestCount = count;
      }
    }
    if (best) canon.set(k, best);
    if (warnings && m.size >= 2) {
      warnings.push(formatCaseHygieneWarning([...m.keys()]));
    }
  }
  return canon;
}

/** Reads per-net summaries (trackCount, viaCount, layers, power/ground flags) from the focused PCB. */
export async function readNetSummaries(): Promise<{ pcbUuid: string; nets: NetSummary[] }> {
  const pcb = await requireFocusedPcb();
  const { stackup } = await readStackup();
  const copperIds = new Set(stackup.copper.map((c) => c.id));

  const [allNetNames, lines, arcs, vias, pours, fills] = await Promise.all([
    typeof eda.pcb_Net?.getAllNetsName === 'function' ? eda.pcb_Net.getAllNetsName() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveLine?.getAll === 'function' ? eda.pcb_PrimitiveLine.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveArc?.getAll === 'function' ? eda.pcb_PrimitiveArc.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveVia?.getAll === 'function' ? eda.pcb_PrimitiveVia.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitivePour?.getAll === 'function' ? eda.pcb_PrimitivePour.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveFill?.getAll === 'function' ? eda.pcb_PrimitiveFill.getAll() : Promise.resolve([]),
  ]);

  const rawNames: string[] = [...(allNetNames ?? [])];
  for (const l of lines ?? []) {
    const n = l.getState_Net();
    if (n) rawNames.push(n);
  }
  for (const a of arcs ?? []) {
    const n = a.getState_Net();
    if (n) rawNames.push(n);
  }
  for (const v of vias ?? []) {
    const n = v.getState_Net();
    if (n) rawNames.push(n);
  }
  for (const p of pours ?? []) {
    const n = p.getState_Net();
    if (n) rawNames.push(n);
  }
  for (const f of fills ?? []) {
    const n = f.getState_Net();
    if (n) rawNames.push(n);
  }

  const canon = canonicalizeNetNames(rawNames);
  const acc = new Map<
    string,
    { name: string; trackCount: number; viaCount: number; layers: Set<number>; totalLengthMm: number; hasPour: boolean }
  >();

  const ensure = (rawNet: string | undefined) => {
    if (!rawNet) return undefined;
    const k = netKey(rawNet);
    let entry = acc.get(k);
    if (!entry) {
      entry = { name: canon.get(k) ?? rawNet, trackCount: 0, viaCount: 0, layers: new Set(), totalLengthMm: 0, hasPour: false };
      acc.set(k, entry);
    }
    return entry;
  };

  for (const name of allNetNames ?? []) ensure(name);

  for (const l of lines ?? []) {
    const layer = l.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const e = ensure(l.getState_Net());
    if (!e) continue;
    e.trackCount += 1;
    e.layers.add(layer);
    const a = conv(l.getState_StartX(), l.getState_StartY());
    const b = conv(l.getState_EndX(), l.getState_EndY());
    e.totalLengthMm += dist(a, b);
  }

  for (const a of arcs ?? []) {
    const layer = a.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const e = ensure(a.getState_Net());
    if (!e) continue;
    e.trackCount += 1;
    e.layers.add(layer);
    const start = conv(a.getState_StartX(), a.getState_StartY());
    const end = conv(a.getState_EndX(), a.getState_EndY());
    const pts = [start, ...arcPoints(start, end, a.getState_ArcAngle())];
    for (let i = 1; i < pts.length; i++) e.totalLengthMm += dist(pts[i - 1], pts[i]);
  }

  for (const v of vias ?? []) {
    const e = ensure(v.getState_Net());
    if (!e) continue;
    e.viaCount += 1;
  }

  for (const p of pours ?? []) {
    const layer = p.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const e = ensure(p.getState_Net());
    if (!e) continue;
    e.hasPour = true;
    e.layers.add(layer);
  }

  for (const f of fills ?? []) {
    const layer = f.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const e = ensure(f.getState_Net());
    if (!e) continue;
    e.hasPour = true;
    e.layers.add(layer);
  }

  const planeIds = await usedPlaneLayers(copperIds);
  if (planeIds.size) {
    const text = await documentText();
    if (text !== undefined) {
      for (const p of planeFromDocument(text, [...planeIds]).pours) {
        if (!planeIds.has(p.layer)) continue;
        const e = ensure(p.net);
        if (!e) continue;
        e.hasPour = true;
        e.layers.add(p.layer);
      }
    }
  }

  const nets: NetSummary[] = [...acc.values()]
    .map((e) => ({
      name: e.name,
      trackCount: e.trackCount,
      viaCount: e.viaCount,
      layers: [...e.layers].sort((a, b) => a - b),
      totalLengthMm: round3(e.totalLengthMm),
      isPower: looksLikePowerNet(e.name),
      isGround: isGroundNet(e.name),
      hasPour: e.hasPour,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { pcbUuid: pcb.uuid, nets };
}

interface CachedBoardSnapshot {
  pcbUuid: string;
  fetchedAt: number;
  knownNets: Map<string, string>;
  stackup: Stackup;
  tracks: Track[];
  vias: Via[];
  pads: CheckPad[];
  components: CheckComponent[];
  copperByLayer: Map<number, Map<string, Paths>>;
  misplacedPours: MisplacedPourInfo[];
  warnings: string[];
}

async function readComponentsForCheck(pads: CheckPad[], rawNames: string[]): Promise<CheckComponent[]> {
  const api = eda.pcb_PrimitiveComponent;
  if (typeof api?.getAll !== 'function') return [];
  const rawComps = (await api.getAll().catch(() => [])) ?? [];
  if (!rawComps.length) return [];

  const padsById = new Map<string, CheckPad>(pads.map((p) => [p.id, p]));
  const components: CheckComponent[] = [];
  const t0 = nowMs();

  for (const c of rawComps) {
    const compId = c.getState_PrimitiveId();
    const designator = c.getState_Designator() || compId;
    const padIds: string[] = [];
    if (typeof api.getAllPinsByPrimitiveId === 'function' && nowMs() - t0 < COMPONENT_PINS_BUDGET_MS) {
      try {
        const pins = (await withTimeout(api.getAllPinsByPrimitiveId(compId), 1000, `getAllPinsByPrimitiveId(${compId})`)) ?? [];
        for (const p of pins) {
          const padId = p.getState_PrimitiveId();
          const net = p.getState_Net() ?? '';
          if (net) rawNames.push(net);
          padIds.push(padId);
          const existing = padsById.get(padId);
          if (existing) {
            existing.componentId = compId;
            if (!existing.net && net) existing.net = net;
          } else {
            const layer = p.getState_Layer() as number;
            const hole = p.getState_Hole();
            const added: CheckPad = {
              id: padId,
              net,
              layer: layer === LAYER_MULTI ? MULTI_LAYER : layer,
              at: conv(p.getState_X(), p.getState_Y()),
              holeDiameter: hole ? Number(hole[1] ?? 0) * MIL : 0,
              componentId: compId,
            };
            pads.push(added);
            padsById.set(padId, added);
          }
        }
      } catch {
        // Optional per-component pin lookup; skip cleanly on API failure.
      }
    }
    components.push({ id: compId, designator, padIds });
  }

  return components;
}

let boardCache: CachedBoardSnapshot | undefined;

export function clearBoardCache(): void {
  boardCache = undefined;
}

/** Reads board geometry needed by checkNet, using a short-lived cache for rapid multi-net agent loops. */
export async function readBoardForCheck(refresh = false, capture?: CopperCapture): Promise<CachedBoardSnapshot> {
  const pcb = await requireFocusedPcb();
  if (!capture && !refresh && boardCache && boardCache.pcbUuid === pcb.uuid && nowMs() - boardCache.fetchedAt < CACHE_TTL_MS) {
    return boardCache;
  }

  const { stackup, warnings } = await readStackup();
  const copperIds = new Set(stackup.copper.map((c) => c.id));

  const [allNetNames, rawLines, rawArcs, rawVias, rawPads] = await Promise.all([
    typeof eda.pcb_Net?.getAllNetsName === 'function' ? eda.pcb_Net.getAllNetsName() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveLine?.getAll === 'function' ? eda.pcb_PrimitiveLine.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveArc?.getAll === 'function' ? eda.pcb_PrimitiveArc.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitiveVia?.getAll === 'function' ? eda.pcb_PrimitiveVia.getAll() : Promise.resolve([]),
    typeof eda.pcb_PrimitivePad?.getAll === 'function' ? eda.pcb_PrimitivePad.getAll() : Promise.resolve([]),
  ]);

  const rawNames: string[] = [...(allNetNames ?? [])];
  const tracks: Track[] = [];
  for (const l of rawLines ?? []) {
    const layer = l.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const net = l.getState_Net() ?? '';
    if (net) rawNames.push(net);
    tracks.push({
      id: l.getState_PrimitiveId(),
      net,
      layer,
      a: conv(l.getState_StartX(), l.getState_StartY()),
      b: conv(l.getState_EndX(), l.getState_EndY()),
      width: l.getState_LineWidth() * MIL,
    });
  }

  for (const arc of rawArcs ?? []) {
    const layer = arc.getState_Layer() as number;
    if (!copperIds.has(layer)) continue;
    const net = arc.getState_Net() ?? '';
    if (net) rawNames.push(net);
    const start = conv(arc.getState_StartX(), arc.getState_StartY());
    const end = conv(arc.getState_EndX(), arc.getState_EndY());
    const pts = [start, ...arcPoints(start, end, arc.getState_ArcAngle())];
    for (let i = 1; i < pts.length; i++) {
      tracks.push({
        id: `${arc.getState_PrimitiveId()}#${i}`,
        net,
        layer,
        a: pts[i - 1],
        b: pts[i],
        width: arc.getState_LineWidth() * MIL,
      });
    }
  }

  const vias: Via[] = (rawVias ?? []).map((v) => {
    const net = v.getState_Net() ?? '';
    if (net) rawNames.push(net);
    return {
      id: v.getState_PrimitiveId(),
      net,
      at: conv(v.getState_X(), v.getState_Y()),
      drill: v.getState_HoleDiameter() * MIL,
      diameter: v.getState_Diameter() * MIL,
      stitching: (v.getState_ViaType() as number) === 1,
    };
  });

  const pads: CheckPad[] = (rawPads ?? []).map((p) => {
    const net = p.getState_Net() ?? '';
    if (net) rawNames.push(net);
    const layer = p.getState_Layer() as number;
    const hole = p.getState_Hole();
    return {
      id: p.getState_PrimitiveId(),
      net,
      layer: layer === LAYER_MULTI ? MULTI_LAYER : layer,
      at: conv(p.getState_X(), p.getState_Y()),
      holeDiameter: hole ? Number(hole[1] ?? 0) * MIL : 0,
    };
  });

  const components = await readComponentsForCheck(pads, rawNames);
  const copperPts: Pt[] = [
    ...tracks.flatMap((t) => [t.a, t.b]),
    ...pads.map((p) => p.at),
    ...vias.map((v) => v.at),
  ];
  const boardOutline = await readBoardOutline(rawLines, copperPts, warnings);
  const misplacedPours: MisplacedPourInfo[] = [];
  const copperByLayer = await readCopperByLayer(copperIds, boardOutline, vias, pads, warnings, misplacedPours, capture);
  const signalTracks = await addPlaneLayerCopper(copperByLayer, copperIds, stackup, tracks, vias, pads, warnings);
  tracks.length = 0;
  tracks.push(...signalTracks);
  for (const map of copperByLayer.values()) {
    for (const net of map.keys()) rawNames.push(net);
  }

  const knownNets = canonicalizeNetNames(rawNames, warnings);
  const fixNet = (n: string) => (n ? knownNets.get(netKey(n)) ?? n : n);
  for (const t of tracks) t.net = fixNet(t.net);
  for (const v of vias) v.net = fixNet(v.net);
  for (const p of pads) p.net = fixNet(p.net);
  for (const mp of misplacedPours) mp.net = fixNet(mp.net);
  for (const [layerId, byNet] of copperByLayer) {
    const unified = new Map<string, Paths>();
    for (const [net, paths] of byNet) {
      const cname = fixNet(net);
      const prev = unified.get(cname);
      unified.set(cname, prev ? union(prev, paths) : paths);
    }
    copperByLayer.set(layerId, unified);
  }

  // Warm canvasOrigin while PCB is definitely focused.
  await readCanvasOrigin();

  boardCache = {
    pcbUuid: pcb.uuid,
    fetchedAt: nowMs(),
    knownNets,
    stackup,
    tracks,
    vias,
    pads,
    components,
    copperByLayer,
    misplacedPours,
    warnings,
  };
  return boardCache;
}

function boxOf(b: BBox): ProbePour['outlineBBox'] {
  if (!finiteBox(b)) return null;
  return { minX: round3(b.minX), minY: round3(b.minY), maxX: round3(b.maxX), maxY: round3(b.maxY) };
}

function pourNote(p: CapturedPour, at: Pt, before: number, after: number, inScaled: boolean, inDecoded: boolean): string {
  const shift = centerShift(bbox(p.outline), bbox(p.scaled));
  const placed = `pouredScale k=${p.scale ?? 'none'}, center shift dx ${shift?.x ?? 'n/a'} mm, dy ${shift?.y ?? 'n/a'} mm`;
  if (p.scale === null) {
    return `${p.name}: getState_PourFills() returned no fill. The check uses the pour outline.`;
  }
  if (before % 2 === 1 && after % 2 === 0) {
    return `${p.name}: getState_PourFills() has copper at this point before pouredScale (depth ${before}) and none after. ${placed}.`;
  }
  if (after % 2 === 1 && inDecoded) {
    return `${p.name}: getState_PourFills() has copper at this point (depth ${after} after pouredScale), and the decoded copper keeps it. ${placed}.`;
  }
  if (after % 2 === 1 && inScaled && !inDecoded) {
    return `${p.name}: the placed fill has copper at this point, and the narrow-copper filter removes it. ${placed}.`;
  }
  if (after % 2 === 0 && (inScaled || boxDist(bbox(p.scaled), at) === 0 || boxDist(bbox(p.outline), at) === 0)) {
    return `${p.name}: getState_PourFills() has no copper at this point (even-odd depth ${after}). The stored fill is a hole here. ${placed}.`;
  }
  return `${p.name}: this pour's fill does not cover this point. ${placed}.`;
}

function summarizePour(p: CapturedPour, at: Pt, radius: number): ProbePour {
  const before = evenOddDepth(p.rings, at, 1);
  const after = p.scale === null ? 0 : evenOddDepth(p.rings, at, p.scale);
  const inScaled = pointInPaths(at, p.scaled);
  const inDecoded = pointInPaths(at, p.decoded);
  const nearby = p.rings.filter((r) => pointInPaths(at, [r.ring]) || boxDist(bbox([r.ring]), at) <= radius || boxDist(bbox([scaleRing(r.ring, p.scale ?? 1)]), at) <= radius);
  nearby.sort((a, b) => {
    const da = pointInPaths(at, [scaleRing(a.ring, p.scale ?? 1)]) ? 0 : 1;
    const db = pointInPaths(at, [scaleRing(b.ring, p.scale ?? 1)]) ? 0 : 1;
    if (da !== db) return da - db;
    return boxDist(bbox([scaleRing(a.ring, p.scale ?? 1)]), at) - boxDist(bbox([scaleRing(b.ring, p.scale ?? 1)]), at);
  });
  const limited = nearby.slice(0, 40);
  const shift = centerShift(bbox(p.effectiveOutline), bbox(p.scaled));
  return {
    id: p.id,
    name: p.name,
    net: p.net,
    scale: p.scale,
    depthBeforeScale: before,
    depthAfterScale: after,
    inScaled,
    inDecoded,
    outlineBBox: boxOf(bbox(p.outline)),
    effectiveOutlineBBox: boxOf(bbox(p.effectiveOutline)),
    rawBBox: boxOf(bbox(p.raw)),
    scaledBBox: boxOf(bbox(p.scaled)),
    centerShiftMm: shift,
    bboxDeltaMm: bboxDelta(bbox(p.outline), bbox(p.scaled)),
    protrusionMm: p.protrusionMm,
    shortedObstacles: p.shortedObstacles,
    misplaced: p.misplaced,
    ...(nearby.length > limited.length ? { ringsTruncated: true } : {}),
    rings: limited.map((r) => {
      const scaled = scaleRing(r.ring, p.scale ?? 1);
      return {
        fillIndex: r.fillIndex,
        ringIndex: r.ringIndex,
        fill: r.fill,
        ...(r.id ? { id: r.id } : {}),
        ...(r.lineWidthMm !== undefined ? { lineWidthMm: round3(r.lineWidthMm) } : {}),
        points: r.ring.length,
        signedAreaMm2: round3(signedArea(r.ring)),
        containsPointRaw: pointInPaths(at, [r.ring]),
        containsPointScaled: pointInPaths(at, [scaled]),
        rawBBox: boxOf(bbox([r.ring])),
        scaledBBox: boxOf(bbox([scaled])),
      };
    }),
    note: pourNote(p, at, before, after, inScaled, inDecoded),
  };
}

/**
 * Live copper at one point. Reads the editor's current pour fills and does not rebuild them.
 * `nets` is the copper checkNet uses. The pour notes say whether getState_PourFills() itself
 * has copper there, and what pouredScale did to the outline and the fill.
 */
export async function probeCopper(layer: number, x: number, y: number, radiusMm: number): Promise<ProbeCopperReply> {
  const capture: CopperCapture = { pours: [], fills: [] };
  const snap = await readBoardForCheck(true, capture);
  const at: Pt = { x, y };
  const nets: string[] = [];
  for (const [net, paths] of snap.copperByLayer.get(layer) ?? []) {
    if (pointInPaths(at, paths)) nets.push(net);
  }
  nets.sort();

  const tracks = snap.tracks
    .filter((t) => t.layer === layer)
    .map((t) => ({ t, d: distPointSeg(at, t.a, t.b) }))
    .filter((s) => s.d <= radiusMm + s.t.width / 2)
    .sort((a, b) => a.d - b.d)
    .slice(0, 24)
    .map(({ t, d }) => ({
      id: t.id,
      net: t.net,
      widthMm: round3(t.width),
      distMm: round3(d),
      a: { x: round3(t.a.x), y: round3(t.a.y) },
      b: { x: round3(t.b.x), y: round3(t.b.y) },
    }));

  const pours = capture.pours
    .filter((p) => p.layer === layer && (pointInPaths(at, p.outline) || pointInPaths(at, p.decoded) || pointInPaths(at, p.scaled) || boxDist(bbox(p.outline), at) <= radiusMm || p.rings.some((r) => boxDist(bbox([scaleRing(r.ring, p.scale ?? 1)]), at) <= radiusMm)))
    .map((p) => summarizePour(p, at, radiusMm));

  const fills = capture.fills
    .filter((f) => f.layer === layer && (pointInPaths(at, f.paths) || boxDist(bbox(f.paths), at) <= radiusMm))
    .slice(0, 20)
    .map((f) => ({
      id: f.id,
      net: f.net,
      mode: f.mode ?? null,
      containsPoint: pointInPaths(at, f.paths),
      bbox: boxOf(bbox(f.paths)),
    }));

  const head = nets.length
    ? `Decoded copper at this point: ${nets.join(', ')}.`
    : 'Decoded copper does not cover this point.';
  const verdict = [head, ...pours.map((p) => p.note)].join(' ');

  return {
    unit: 'mm',
    layer,
    x: round3(x),
    y: round3(y),
    radiusMm: round3(radiusMm),
    nets,
    verdict,
    tracks,
    pours,
    fills,
  };
}

export function snapshotToCheckInput(snap: CachedBoardSnapshot): CheckBoardInput {
  return {
    stackup: snap.stackup,
    tracks: snap.tracks,
    vias: snap.vias,
    pads: snap.pads,
    components: snap.components,
    copperByLayer: snap.copperByLayer,
    misplacedPours: snap.misplacedPours,
    warnings: snap.warnings,
  };
}

let cachedOrigin: { api: unknown; pt: Pt } | undefined;

/** Returns data origin (0, 0) in canvas coordinates (mil), gracefully handling EasyEDA 3.2/4.x quirks. */
export async function readCanvasOrigin(): Promise<Pt> {
  const isPt = (p: unknown): p is Pt =>
    !!p && typeof p === 'object' && Number.isFinite((p as Pt).x) && Number.isFinite((p as Pt).y);

  try {
    if (typeof eda.pcb_Document?.convertDataOriginToCanvasOrigin === 'function') {
      const p = await eda.pcb_Document.convertDataOriginToCanvasOrigin(0, 0);
      if (isPt(p)) {
        cachedOrigin = { api: eda, pt: { x: p.x, y: p.y } };
        return cachedOrigin.pt;
      }
    }
  } catch {
    // Try inverse conversion next.
  }

  try {
    if (typeof eda.pcb_Document?.convertCanvasOriginToDataOrigin === 'function') {
      const d = await eda.pcb_Document.convertCanvasOriginToDataOrigin(0, 0);
      if (isPt(d)) {
        cachedOrigin = { api: eda, pt: { x: -d.x, y: -d.y } };
        return cachedOrigin.pt;
      }
    }
  } catch {
    // Fall back to cached origin or (0, 0).
  }

  return cachedOrigin?.api === eda ? cachedOrigin.pt : { x: 0, y: 0 };
}
