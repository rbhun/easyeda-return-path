import { unifyNetCase, assumedDielectricsMm, pouredScale, scalePaths, add, arcPoints, bbox, circle, decodeComplex, decodeRings, inflate, MULTI_LAYER, rect, rotate, strokePath, union, type Board, type Component, type CopperLayer, type Dielectric, type Keepout, type Pad, type Paths, type Pour, type Pt, type Track, type Via } from '@returnpath/core';
import { planeFromDocument, planeLayerIds, readPlaneRecords } from './plane.js';
import { parseRecords, type Rec } from './records.js';

export { planeFromDocument };

export interface DocumentStackup {
  stackup: Board['stackup'];
  /** EasyEDA layer ID for each dielectric gap (0 when assumed or absent). */
  dielectricIds: number[];
  /** True when every inter-layer dielectric came from LAYER_PHYS / SUBSTRATE records rather than defaults. */
  hasDielectrics: boolean;
  /** True when copper layer order came from LAYER_PHYS record order (top-to-bottom in the file). */
  orderedByPhys: boolean;
  warnings: string[];
}

/** Read the physical stackup (layer order and dielectrics) from a PCB document (`getDocumentSource()`). */
export function stackupFromDocument(text: string, opts: ParseOptions = {}): DocumentStackup | undefined {
  if (!text.trim()) return undefined;
  const recs = parseRecords(text);
  if (!recs.some((r) => r.type === 'LAYER' || r.type === 'LAYER_PHYS')) return undefined;
  const warnings: string[] = [];
  const built = buildStackupDetailed(recs, opts, warnings);
  if (built.stackup.copper.length < 2) return undefined;
  return { ...built, warnings };
}

/** EasyEDA Pro PCB data is in mil. */
export const MIL = 0.0254;

const LAYER_TOP = 1;
const LAYER_BOTTOM = 2;
const LAYER_OUTLINE = 11;
const LAYER_MULTI = 12;
/** REGION prohibit types that keep pour / plane copper out. */
const NO_POUR = new Set([4, 7, 8]);

export interface ParseOptions {
  /** Unit of LAYER_PHYS dielectric thickness. 'auto': whichever makes the board 0.2–10 mm thick; if both do, mm when any value < 1. */
  physUnit?: 'auto' | 'mil' | 'mm';
  /** Dielectric thickness used when the stackup gives none, mm. */
  defaultDielectricMm?: number;
}

export interface Sources {
  /** The PCB document text (.epcb / getDocumentSource()). */
  pcb: string;
  /** Footprint documents (.efoo) keyed by footprint uuid. */
  footprints?: Map<string, string>;
  /** Extra POURED documents (.ecop). */
  poured?: string[];
  /** Schematic pin names by device uuid, then pin number (from the .epro2's DEVICE and SYMBOL documents). */
  pinNames?: Map<string, Map<string, string>>;
}

const conv = (x: number, y: number): Pt => ({ x: x * MIL, y: y * MIL });
const num = (v: unknown, d = 0) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d);
const str = (v: unknown) => (v == null ? '' : String(v));

export function parseEasyEdaPcb(src: Sources, opts: ParseOptions = {}): Board {
  const recs = parseRecords(src.pcb);
  for (const extra of src.poured ?? []) recs.push(...parseRecords(extra).filter((r) => r.type === 'POURED'));
  const warnings: string[] = [];

  const stackup = buildStackup(recs, opts, warnings);
  const copperIds = new Set(stackup.copper.map((l) => l.id));
  const planeIds = planeLayerIds(recs);

  const nets = new Set<string>();
  const tracks: Track[] = [];
  const vias: Via[] = [];
  const pads: Pad[] = [];
  const pours: Pour[] = [];
  const keepouts: Keepout[] = [];
  const outlineRings: Paths = [];
  const outlineSegs: Track[] = [];
  const pouredByPour = new Map<string, Paths[]>();

  for (const r of recs) {
    switch (r.type) {
      case 'NET':
        nets.add(r.id);
        break;
      case 'LINE':
      case 'ARC': {
        const layer = num(r.layerId);
        const a = conv(num(r.startX), num(r.startY));
        const b = conv(num(r.endX), num(r.endY));
        const width = num(r.width) * MIL;
        const pts = r.type === 'ARC' ? [a, ...arcPoints(a, b, num(r.angle))] : [a, b];
        // A line on a plane layer is negative film: it cuts copper, it is not a trace.
        const target = planeIds.has(layer) ? null : layer === LAYER_OUTLINE ? outlineSegs : copperIds.has(layer) ? tracks : null;
        if (!target) break;
        for (let i = 1; i < pts.length; i++)
          target.push({ id: pts.length > 2 ? `${r.id}#${i}` : r.id, net: str(r.netName), layer, a: pts[i - 1], b: pts[i], width });
        break;
      }
      case 'VIA':
        vias.push({
          id: r.id,
          net: str(r.netName),
          at: conv(num(r.centerX), num(r.centerY)),
          drill: num(r.holeDiameter) * MIL,
          diameter: num(r.viaDiameter) * MIL,
          stitching: num(r.viaType) === 1,
        });
        break;
      case 'PAD':
        pads.push(buildPad(r, { at: { x: 0, y: 0 }, angle: 0, mirror: false }, str(r.netName), copperIds));
        break;
      case 'POUR':
        pours.push({
          id: r.id,
          net: str(r.netName),
          layer: num(r.layerId),
          name: str(r.name),
          priority: num(r.order),
          outline: decodeComplex(r.path, conv, MIL),
        });
        break;
      case 'FILL': {
        const layer = num(r.layerId);
        // A fill on a plane layer is the zone, not a solid sheet. readPlaneRecords turns it into a pour.
        if (planeIds.has(layer) || !copperIds.has(layer)) break;
        // Solid copper fills act like a pre-poured pour of their net.
        const fill = decodeComplex(r.path, conv, MIL);
        pours.push({ id: r.id, net: str(r.netName), layer, name: 'FILL', priority: -1, outline: fill, poured: fill });
        break;
      }
      case 'POURED': {
        const target = str(r.targetId);
        const sw = num(r.strokeWidth) * MIL;
        let paths: Paths;
        if (typeof r.fill === 'boolean' ? r.fill : num(r.fill, 1)) paths = decodeComplex(r.path, conv, MIL);
        else if (sw > 0) paths = union(...decodeRings(r.path, conv, MIL).map((ring) => strokePath([...ring, ring[0]], sw)));
        else break;
        pouredByPour.set(target, [...(pouredByPour.get(target) ?? []), paths]);
        break;
      }
      case 'REGION': {
        const types = Array.isArray(r.prohibitType) ? (r.prohibitType as unknown[]).map((x) => num(x)) : [];
        if (!types.some((t) => NO_POUR.has(t))) break;
        const layer = num(r.layerId);
        keepouts.push({ id: r.id, layer: layer === LAYER_MULTI ? MULTI_LAYER : layer, outline: decodeComplex(r.path, conv, MIL) });
        break;
      }
      case 'POLY':
        if (num(r.layerId) === LAYER_OUTLINE) outlineRings.push(...decodeRings(r.path, conv, MIL));
        break;
    }
  }

  const plane = readPlaneRecords(recs, planeIds);
  pours.push(...plane.pours);
  keepouts.push(...plane.cuts);

  for (const p of pours) {
    const fills = pouredByPour.get(p.id);
    if (fills) {
      const merged = union(...fills);
      p.poured = scalePaths(merged, pouredScale(p.outline, merged));
    }
  }
  const unpoured = pours.filter((p) => !p.poured);
  if (unpoured.some((p) => p.name !== 'plane'))
    warnings.push('Some pours have no stored fill (POURED); their copper was recomputed from outlines with a uniform clearance.');
  if (unpoured.some((p) => p.name === 'plane'))
    warnings.push('A plane layer has no rebuilt copper; its sheet is the zone minus keepouts, split lines and the clearance around other nets.');
  const zoned = new Set(plane.pours.map((p) => p.layer));
  for (const id of planeIds) {
    if (!zoned.has(id)) warnings.push(`Layer ${id} is a plane layer with no zone net, so its copper is not read.`);
  }

  const components = buildComponents(recs, src.footprints ?? new Map(), copperIds, pads, warnings, src.pinNames);
  for (const t of tracks) nets.add(t.net);
  for (const p of pads) if (p.net) nets.add(p.net);

  let outline: Paths = union(outlineRings.filter((r) => r.length >= 3));
  if (!outline.length && outlineSegs.length) {
    const b = bbox(outlineSegs.map((s) => [s.a, s.b]));
    outline = [rect((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, b.maxX - b.minX, b.maxY - b.minY)];
    warnings.push('Board outline built from line segments; using their bounding box.');
  }
  if (!outline.length) {
    const b = bbox([...tracks.map((t) => [t.a, t.b]), ...pours.flatMap((p) => p.outline)]);
    outline = inflate([rect((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, b.maxX - b.minX, b.maxY - b.minY)], 1);
    warnings.push('No board outline found; using the copper bounding box.');
  }
  for (const p of pours) if (p.name === 'plane' && !p.outline.length && outline.length) p.outline = outline;

  nets.delete('');
  return unifyNetCase({ outline, stackup, nets: [...nets].sort(), tracks, vias, pads, components, pours, keepouts, warnings });
}

function buildStackup(recs: Rec[], opts: ParseOptions, warnings: string[]): Board['stackup'] {
  return buildStackupDetailed(recs, opts, warnings).stackup;
}

function buildStackupDetailed(
  recs: Rec[],
  opts: ParseOptions,
  warnings: string[],
): { stackup: Board['stackup']; dielectricIds: number[]; hasDielectrics: boolean; orderedByPhys: boolean } {
  const recId = (r: Rec) => num(r.id, num(r.layerId, NaN));
  const allLayers = recs.filter((r) => r.type === 'LAYER');
  const layerById = new Map<number, Rec>();
  for (const r of allLayers) {
    const id = recId(r);
    if (isFinite(id)) layerById.set(id, r);
  }
  const activeLayers = [...layerById.values()].filter((r) => num(r.status, 1) & 1);
  // Preserve LAYER_PHYS file order: epro2 object records also carry zIndex, while epro3 array
  // records have no zIndex and list the stack top-to-bottom (e.g. 3,7,5,1,361,15,362,16,363,2,6,8,4).
  const physOrdered: Array<{ id: number; phys: Rec }> = [];
  const physIndex = new Map<number, number>();
  const phys = new Map<number, Rec>();
  for (const r of recs) {
    if (r.type !== 'LAYER_PHYS') continue;
    const id = recId(r);
    if (!isFinite(id)) continue;
    phys.set(id, r);
    const prev = physIndex.get(id);
    if (prev !== undefined) {
      physOrdered[prev] = { id, phys: r };
    } else {
      physIndex.set(id, physOrdered.length);
      physOrdered.push({ id, phys: r });
    }
  }

  const top = activeLayers.find((l) => l.layerType === 'TOP') ?? { type: 'LAYER', id: String(LAYER_TOP), layerType: 'TOP', layerName: 'Top Layer' };
  const bottom = activeLayers.find((l) => l.layerType === 'BOTTOM') ?? { type: 'LAYER', id: String(LAYER_BOTTOM), layerType: 'BOTTOM', layerName: 'Bottom Layer' };
  const activeInnerCopper = activeLayers.filter((l) => l.layerType === 'SIGNAL' || l.layerType === 'PLANE');
  const activeCopper: Rec[] = [top, ...activeInnerCopper, bottom];
  const activeCopperById = new Map(activeCopper.map((l) => [recId(l), l]));

  const isDielectricPhys = (id: number, p: Rec): boolean => {
    if (activeCopperById.has(id)) return false;
    const l = layerById.get(id);
    if (l) return l.layerType === 'SUBSTRATE';
    const t = num(p.thickness, NaN);
    return (isFinite(t) && t > 0) || (typeof p.material === 'string' && p.material.trim() !== '');
  };
  const dielectricName = (id: number, p?: Rec): string =>
    str(layerById.get(id)?.layerName) || str(p?.material) || `Dielectric ${id}`;
  const copperName = (l: Rec, id: number): string => str(l.layerName) || `L${id}`;

  type StackEntry = { kind: 'copper' | 'dielectric'; id: number; name: string; phys?: Rec };
  let seq: StackEntry[];
  let orderedByPhys = false;

  const topId = recId(top);
  const bottomId = recId(bottom);

  // 1. epro2 object-form LAYER_PHYS carries distinct zIndex values (e.g. 1000..9000): sort by zIndex.
  const zOf = (p: Rec): number => {
    const z = num(p.zIndex, NaN);
    return isFinite(z) ? z : NaN;
  };
  const topPhys = phys.get(topId);
  const bottomPhys = phys.get(bottomId);
  const topZ = topPhys ? zOf(topPhys) : NaN;
  const bottomZ = bottomPhys ? zOf(bottomPhys) : NaN;
  const betweenZ =
    isFinite(topZ) && isFinite(bottomZ) && topZ !== bottomZ
      ? physOrdered
          .filter((e) => {
            const z = zOf(e.phys);
            return isFinite(z) && (topZ < bottomZ ? z >= topZ && z <= bottomZ : z <= topZ && z >= bottomZ);
          })
          .sort((a, b) => (topZ < bottomZ ? zOf(a.phys) - zOf(b.phys) : zOf(b.phys) - zOf(a.phys)))
      : [];
  const distinctZCount = new Set(betweenZ.map((e) => zOf(e.phys))).size;
  const fromPhysZ =
    betweenZ.length >= 3 &&
    distinctZCount === betweenZ.length &&
    betweenZ.slice(1, -1).some((e) => isDielectricPhys(e.id, e.phys));

  // 2. epro3 array-form LAYER_PHYS has no zIndex: use LAYER_PHYS record order between Top and Bottom inclusive.
  const topPhysIdx = physOrdered.findIndex((e) => e.id === topId);
  const bottomPhysIdx = physOrdered.findIndex((e) => e.id === bottomId);
  const fromPhysOrder =
    !fromPhysZ &&
    topPhysIdx >= 0 &&
    bottomPhysIdx > topPhysIdx &&
    physOrdered.slice(topPhysIdx + 1, bottomPhysIdx).some((e) => isDielectricPhys(e.id, e.phys));

  if (fromPhysZ || fromPhysOrder) {
    orderedByPhys = true;
    const physSlice = fromPhysZ ? betweenZ : physOrdered.slice(topPhysIdx, bottomPhysIdx + 1);
    seq = [];
    for (const { id, phys: p } of physSlice) {
      const copper = activeCopperById.get(id);
      if (copper) {
        seq.push({ kind: 'copper', id, name: copperName(copper, id), phys: p });
        continue;
      }
      if (isDielectricPhys(id, p)) seq.push({ kind: 'dielectric', id, name: dielectricName(id, p), phys: p });
    }
  } else if (activeLayers.some((l) => l.layerType === 'SUBSTRATE')) {
    // Synthetic / older files: active SUBSTRATE LAYER records between copper in LAYER file order.
    const middle = activeLayers.filter((l) => l.layerType === 'SIGNAL' || l.layerType === 'PLANE' || l.layerType === 'SUBSTRATE');
    seq = [top, ...middle, bottom].map((l) => {
      const id = recId(l);
      return l.layerType === 'SUBSTRATE'
        ? { kind: 'dielectric' as const, id, name: dielectricName(id, phys.get(id)), phys: phys.get(id) }
        : { kind: 'copper' as const, id, name: copperName(l, id), phys: phys.get(id) };
    });
  } else {
    // Last fallback: numeric inner-layer ID order (15, 16, …) with matching LAYER_PHYS dielectrics when present.
    const orderedCopper: Rec[] = [top, ...[...activeInnerCopper].sort((a, b) => recId(a) - recId(b)), bottom];
    const physDielectrics = [...phys.entries()]
      .filter(([id, p]) => isDielectricPhys(id, p) && (layerById.get(id)?.layerType === 'SUBSTRATE' || (!layerById.has(id) && id >= 300)))
      .sort(([a], [b]) => a - b);
    seq = [];
    for (let i = 0; i < orderedCopper.length; i++) {
      const l = orderedCopper[i];
      const id = recId(l);
      seq.push({ kind: 'copper', id, name: copperName(l, id), phys: phys.get(id) });
      if (i < orderedCopper.length - 1 && physDielectrics.length === orderedCopper.length - 1) {
        const [did, dp] = physDielectrics[i];
        seq.push({ kind: 'dielectric', id: did, name: dielectricName(did, dp), phys: dp });
      }
    }
  }

  const subThk = seq
    .filter((e) => e.kind === 'dielectric')
    .map((e) => num(e.phys?.thickness, NaN))
    .filter((t) => isFinite(t) && t > 0);
  let unit = opts.physUnit ?? 'auto';
  if (unit === 'auto') {
    // A board is roughly 0.2–10 mm thick: pick the unit that makes the stack plausible.
    const total = subThk.reduce((a, t) => a + t, 0);
    if (total * MIL < 0.2) unit = 'mm';
    else if (total > 10) unit = 'mil';
    else unit = subThk.some((t) => t < 1) ? 'mm' : 'mil';
  }
  const toMm = (v: number) => (unit === 'mm' ? v : v * MIL);
  const dflt = opts.defaultDielectricMm ?? 0.2;

  const copper: CopperLayer[] = [];
  const dielectrics: Dielectric[] = [];
  const dielectricIds: number[] = [];
  let pending: Array<Dielectric & { id: number; assumed?: boolean }> = [];
  let anyAssumed = false;
  let z = 0;
  for (const e of seq) {
    if (e.kind === 'dielectric') {
      const p = e.phys;
      const t = num(p?.thickness, NaN);
      const valid = isFinite(t) && t > 0;
      if (!valid) anyAssumed = true;
      pending.push({ id: e.id, name: e.name, thicknessMm: valid ? toMm(t) : dflt, er: num(p?.permittivity, NaN) || undefined, lossTangent: num(p?.lossTangent, NaN) || undefined, assumed: !valid });
      continue;
    }
    if (copper.length) {
      if (!pending.length) {
        warnings.push(`No dielectric between ${copper[copper.length - 1].name} and ${e.name}; assuming ${dflt} mm.`);
        pending = [{ id: 0, name: 'assumed', thicknessMm: dflt, assumed: true }];
        anyAssumed = true;
      }
      const thk = pending.reduce((s, d) => s + d.thicknessMm, 0);
      dielectrics.push({ name: pending.map((d) => d.name).join('+'), thicknessMm: thk, er: pending[0].er, lossTangent: pending[0].lossTangent });
      dielectricIds.push(pending.length === 1 ? pending[0].id : 0);
      z += thk;
    }
    pending = [];
    copper.push({ id: e.id, name: e.name, index: copper.length, z, thicknessMm: copperThicknessMm(num(e.phys?.thickness, NaN)) });
  }
  // No dielectric anywhere in the file: assume the same 1.6 mm board as the extension does.
  if (opts.defaultDielectricMm === undefined && dielectrics.length && dielectrics.every((d) => d.name === 'assumed')) {
    const gaps = assumedDielectricsMm(copper.length);
    dielectrics.forEach((d, i) => (d.thicknessMm = gaps[i]));
    let zz = 0;
    copper.forEach((c, i) => (c.z = i ? (zz += gaps[i - 1]) : 0));
    for (let i = warnings.length - 1; i >= 0; i--) if (warnings[i].startsWith('No dielectric between')) warnings.splice(i, 1);
    warnings.push(`The file has no layer stack; assuming a 1.6 mm board with dielectrics of ${gaps.map((g) => `${g} mm`).join(', ')}.`);
  }
  if (subThk.length) warnings.push(`LAYER_PHYS dielectric thickness read as ${unit}.`);
  if (copper.some((c) => c.thicknessMm)) warnings.push('LAYER_PHYS copper thickness read as mil (1.378 ≈ 1 oz).');
  const hasDielectrics = dielectrics.length > 0 && !anyAssumed && subThk.length > 0;
  return { stackup: { copper, dielectrics }, dielectricIds, hasDielectrics, orderedByPhys };
}

/** Copper LAYER_PHYS thickness is mil (live getStackup() reports unit: "mil"; 1.378 mil ≈ 1 oz, 0.598 mil ≈ ½ oz). */
function copperThicknessMm(t: number): number | undefined {
  if (!isFinite(t) || t <= 0) return undefined;
  return t * MIL;
}

interface Xform {
  at: Pt;
  angle: number;
  mirror: boolean;
}

function buildPad(r: Rec, xf: Xform, net: string, copperIds: Set<number>, idPrefix = ''): Pad {
  let layer = num(r.layerId);
  if (xf.mirror && (layer === LAYER_TOP || layer === LAYER_BOTTOM)) layer = layer === LAYER_TOP ? LAYER_BOTTOM : LAYER_TOP;
  if (layer === LAYER_MULTI || !copperIds.has(layer)) layer = MULTI_LAYER;
  const local = conv(num(r.centerX), num(r.centerY));
  const place = (p: Pt): Pt => add(rotate(xf.mirror ? { x: -p.x, y: p.y } : p, xf.angle), xf.at);
  const at = place(local);
  const padAngle = num(r.padAngle);
  const shape = Array.isArray(r.defaultPad) ? (r.defaultPad as unknown[]) : ['ROUND', 0, 0];
  const kind = str(shape[0]);
  const w = num(shape[1]) * MIL;
  const h = num(shape[2], num(shape[1])) * MIL;
  let outline: Paths;
  const toWorld = (pts: Pt[]) => pts.map((p) => place(add(rotate(p, padAngle), local)));
  if (kind === 'RECT') outline = [toWorld(rect(0, 0, w, h))];
  else if (kind === 'NGON') {
    const n = Math.max(3, num(shape[2], 6));
    outline = [toWorld(circle({ x: 0, y: 0 }, w / 2, n))];
  } else if (kind === 'POLY' || kind === 'POLYGON') {
    outline = decodeComplex(shape[1], (x, y) => conv(x, y), MIL).map(toWorld);
  } else {
    // ROUND / ELLIPSE / OVAL: stadium of w × h.
    const r0 = Math.min(w, h) / 2;
    const dx = w > h ? (w - h) / 2 : 0;
    const dy = h > w ? (h - w) / 2 : 0;
    outline = strokePath([{ x: -dx, y: -dy }, { x: dx, y: dy }], 2 * r0).map(toWorld);
    if (!dx && !dy) outline = [toWorld(circle({ x: 0, y: 0 }, r0))];
  }
  const hole = Array.isArray(r.hole) ? (r.hole as unknown[]) : null;
  return {
    id: idPrefix + r.id,
    net,
    layer,
    number: str(r.num),
    at,
    shape: union(outline),
    holeDiameter: hole ? num(hole[1]) * MIL : 0,
  };
}

function buildComponents(recs: Rec[], footprints: Map<string, string>, copperIds: Set<number>, pads: Pad[], warnings: string[], pinNames?: Map<string, Map<string, string>>): Component[] {
  const attrs = new Map<string, Map<string, string>>();
  for (const r of recs) {
    if (r.type !== 'ATTR') continue;
    const parent = str(r.parentId);
    if (!attrs.has(parent)) attrs.set(parent, new Map());
    attrs.get(parent)!.set(str(r.key).toLowerCase(), str(r.value));
  }
  const padNets = new Map<string, Map<string, string>>();
  for (const r of recs) {
    if (r.type !== 'PAD_NET') continue;
    if (!padNets.has(r.id)) padNets.set(r.id, new Map());
    padNets.get(r.id)!.set(str(r.padNum), str(r.padNet));
  }
  const fpCache = new Map<string, Rec[]>();
  const comps: Component[] = [];
  let missing = 0;
  for (const r of recs) {
    if (r.type !== 'COMPONENT') continue;
    const a = attrs.get(r.id) ?? new Map<string, string>();
    const attrMap = (r.attrs ?? {}) as Record<string, unknown>;
    const fpId = a.get('footprint') ?? str(attrMap['Footprint']);
    const layer = num(r.layerId, LAYER_TOP);
    const xf: Xform = { at: conv(num(r.positionX), num(r.positionY)), angle: num(r.angle), mirror: layer === LAYER_BOTTOM };
    const name = a.get('name') || str(attrMap['Name']) || a.get('manufacturer part') || undefined;
    const comp: Component = { id: r.id, designator: a.get('designator') || str(attrMap['Designator']) || r.id, name, at: xf.at, rotation: xf.angle, layer, padIds: [] };
    const fpText = footprints.get(fpId);
    if (!fpText) {
      missing++;
      comps.push(comp);
      continue;
    }
    if (!fpCache.has(fpId)) fpCache.set(fpId, parseRecords(fpText).filter((x) => x.type === 'PAD'));
    const nets = padNets.get(r.id) ?? new Map<string, string>();
    const names = pinNames?.get(a.get('device') ?? str(attrMap['Device']));
    for (const pr of fpCache.get(fpId)!) {
      const pad = buildPad(pr, xf, nets.get(str(pr.num)) ?? str(pr.netName), copperIds, r.id);
      pad.componentId = r.id;
      const pinName = names?.get(pad.number);
      if (pinName) pad.pinName = pinName;
      pads.push(pad);
      comp.padIds.push(pad.id);
    }
    comps.push(comp);
  }
  if (missing) warnings.push(`${missing} component(s) without footprint data: their pads (and decap candidates) are missing. Load the .epro to include footprints.`);
  return comps;
}
