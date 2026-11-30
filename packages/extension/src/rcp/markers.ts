import { MIL, readCanvasOrigin, requireFocusedPcb } from './eda-reader.js';
import type {
  ClearMarkersReplyData,
  FindingSeverity,
  ShowFindingInput,
  ShowFindingsReplyData,
  ShowFindingsRequest,
} from './types.js';

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

const MAX_SHAPES_PER_CALL = 4000;
const DEFAULT_CIRCLE_RADIUS_MM = 0.8;
const DEFAULT_LINE_WIDTH = 3;

/**
 * Marker colour is 0–1 per channel. A channel above 1 makes the whole marker white on the current
 * client, so RGB 255 was white even with alpha 1.
 */
const NAMED_COLORS: Record<string, RgbaColor> = {
  red: { r: 1, g: 0, b: 0, alpha: 1 },
  yellow: { r: 1, g: 1, b: 0, alpha: 1 },
  green: { r: 0, g: 1, b: 0, alpha: 1 },
  cyan: { r: 0, g: 1, b: 1, alpha: 1 },
  blue: { r: 0, g: 0, b: 1, alpha: 1 },
  magenta: { r: 1, g: 0, b: 1, alpha: 1 },
  white: { r: 1, g: 1, b: 1, alpha: 1 },
};

const SEVERITY_COLORS: Record<FindingSeverity, RgbaColor> = {
  error: NAMED_COLORS.red,
  warning: NAMED_COLORS.yellow,
  info: NAMED_COLORS.cyan,
};

/** 0–1. Values above 1 are treated as 0–255 bytes. */
function unitChannel(n: number): number {
  if (n > 1)
    return Math.max(0, Math.min(1, n / 255));
  return Math.max(0, Math.min(1, n));
}

export function parseMarkerColor(input: ShowFindingsRequest['color']): RgbaColor | undefined {
  if (!input) return undefined;
  if (typeof input === 'string') {
    const key = input.trim().toLowerCase();
    if (NAMED_COLORS[key]) return NAMED_COLORS[key];
    const hex = /^#?([0-9a-f]{6})$/i.exec(key);
    if (hex) {
      const v = parseInt(hex[1], 16);
      return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255, alpha: 1 };
    }
    throw new Error(`Unsupported marker color "${input}". Use a named color (${Object.keys(NAMED_COLORS).join(', ')}), #RRGGBB, or { r, g, b, alpha? }.`);
  }
  if (typeof input === 'object') {
    const r = Number(input.r);
    const g = Number(input.g);
    const b = Number(input.b);
    const a = input.alpha === undefined ? 1 : Number(input.alpha);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
      throw new Error('Marker color object must have finite numeric r, g, b (and optional alpha).');
    }
    return { r: unitChannel(r), g: unitChannel(g), b: unitChannel(b), alpha: unitChannel(a) };
  }
  return undefined;
}

function extractPoint(item: ShowFindingInput): { x: number; y: number } {
  const x = typeof item.x === 'number' ? item.x : item.at?.x;
  const y = typeof item.y === 'number' ? item.y : item.at?.y;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new Error('Each finding marker must provide finite mm coordinates as { x, y } or { at: { x, y } }.');
  }
  return { x, y };
}

/** Draws temporary indicator markers for human review. Does not modify the PCB document. */
export async function showFindingMarkers(req: ShowFindingsRequest): Promise<ShowFindingsReplyData> {
  const pcb = await requireFocusedPcb();
  if (!req || !Array.isArray(req.findings)) {
    throw new Error('Request must include a "findings" array.');
  }
  if (req.findings.length > 2000) {
    throw new Error('At most 2000 findings can be highlighted in a single showFindings call.');
  }

  const explicitColor = parseMarkerColor(req.color);
  const lineWidth =
    typeof req.lineWidth === 'number' && Number.isFinite(req.lineWidth) && req.lineWidth > 0
      ? Math.min(20, req.lineWidth)
      : DEFAULT_LINE_WIDTH;
  const zoom = Boolean(req.zoom);
  const clearExisting = req.clearExisting !== false;

  if (clearExisting) {
    await eda.dmt_EditorControl.removeIndicatorMarkers(pcb.tabId);
  }

  if (req.findings.length === 0) {
    return { shown: 0, unit: 'mm' };
  }

  const origin = await readCanvasOrigin();
  const toCanvasMil = (xMm: number, yMm: number) => ({
    x: xMm / MIL + origin.x,
    y: yMm / MIL + origin.y,
  });

  // Group shapes by color so we minimize API calls while supporting severity coloring.
  const groups = new Map<string, { color: RgbaColor; shapes: IDMT_IndicatorMarkerShape[]; count: number }>();

  for (const item of req.findings) {
    const pt = extractPoint(item);
    const center = toCanvasMil(pt.x, pt.y);
    const color = explicitColor ?? (item.severity ? SEVERITY_COLORS[item.severity] : NAMED_COLORS.red);
    const colorKey = `${color.r},${color.g},${color.b},${color.alpha}`;
    let grp = groups.get(colorKey);
    if (!grp) {
      grp = { color, shapes: [], count: 0 };
      groups.set(colorKey, grp);
    }

    const w = typeof item.w === 'number' && Number.isFinite(item.w) && item.w > 0 ? item.w : undefined;
    const h = typeof item.h === 'number' && Number.isFinite(item.h) && item.h > 0 ? item.h : undefined;
    if (w !== undefined || h !== undefined) {
      const halfW = ((w ?? h ?? 1.6) / 2) / MIL;
      const halfH = ((h ?? w ?? 1.6) / 2) / MIL;
      grp.shapes.push({
        type: 'rectangle' as EDMT_IndicatorMarkerType,
        left: center.x - halfW,
        right: center.x + halfW,
        top: center.y + halfH,
        bottom: center.y - halfH,
      });
    } else {
      const rMm =
        typeof item.r === 'number' && Number.isFinite(item.r) && item.r > 0 ? item.r : DEFAULT_CIRCLE_RADIUS_MM;
      const rMil = rMm / MIL;
      grp.shapes.push({
        type: 'circle' as EDMT_IndicatorMarkerType,
        x: center.x,
        y: center.y,
        r: rMil,
      });
    }
    grp.count += 1;
  }

  let shown = 0;
  let zoomedOnce = false;
  for (const grp of groups.values()) {
    let ok = true;
    for (let i = 0; i < grp.shapes.length; i += MAX_SHAPES_PER_CALL) {
      const chunk = grp.shapes.slice(i, i + MAX_SHAPES_PER_CALL);
      const drew = await eda.dmt_EditorControl.generateIndicatorMarkers(
        chunk,
        grp.color,
        lineWidth,
        zoom && !zoomedOnce,
        pcb.tabId,
      );
      zoomedOnce = true;
      if (!drew) ok = false;
    }
    if (ok) shown += grp.count;
  }

  return { shown, unit: 'mm' };
}

/** Removes all temporary indicator markers from the focused PCB. Idempotent. */
export async function clearFindingMarkers(): Promise<ClearMarkersReplyData> {
  const pcb = await requireFocusedPcb();
  const cleared = await eda.dmt_EditorControl.removeIndicatorMarkers(pcb.tabId);
  return { cleared: Boolean(cleared), unit: 'mm' };
}
