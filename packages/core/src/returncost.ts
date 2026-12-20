// One return for a signal net: the path of least loop area through the ground copper.
//
// Cost per millimetre is eps + d/h, where d is the distance to the signal and h the nearest
// dielectric height, so walking the trace (d = 0) is almost free and any shortcut pays the area it
// encloses. A step's distance across the trace counts at half weight (stepCostOn), so a spur out to
// a via and back is paid once. Any GND plane is valid; when several cover the trace the closest in
// z is used (Bottom → Inner2 over Inner1). A via is an edge only where that via actually touches
// ground copper on both layers. Where the forward trace's centreline lies on reference copper the
// return is that centreline. The search runs only where the centreline itself is off the copper,
// and only that is a detour.
import { buildChains } from './analyze.js';
import { ticker, type Steps } from './budget.js';
import { isGroundNet, returnPads } from './dc/rails.js';
import { cellCentre, fillPaths, fillTrack, inGrid, supercover, type Grid } from './dc/raster.js';
import { driverEntry, guessDrivers, isPassive } from './driver.js';
import { dist, distPointSeg, distToPaths, pointInPaths, Polyline, union } from './geom.js';
import { sameNet } from './nets.js';
import type { LayerCopper } from './refcopper.js';
import { MULTI_LAYER, type Board, type Pad, type Path, type Paths, type Pt, type Track } from './types.js';

const MIL = 0.0254;
/**
 * A ground via this far outside the pad copper still belongs to that pad.
 * A large pad cannot hold the via any closer than this: 100 mil.
 */
export const BESIDE_PAD_MM = 100 * MIL;
/** 3 mil raster, 63 mil dielectric (a 1.6 mm two-layer board) when the stackup does not say. */
export const DEFAULT_GRID_MM = 3 * MIL;
export const DEFAULT_HEIGHT_MM = 63 * MIL;
export const DEFAULT_EPS = 0.02;
/** How far from the driver pin a plane still counts as the reference under it. */
const PLANE_REACH_MM = 4;
/** Legs past a vertex the return search looks ahead through before it commits the leg to it. */
const AHEAD = 3;
/** Looking ahead, a vertex is passed on any layer with copper within this distance of it. */
const AHEAD_REACH_MM = 0.6;

export interface ReturnCostOptions {
  /** Raster pitch, mm. */
  gridMm: number;
  /** Dielectric height for the loop-area cost, mm. 0: read the stackup, else 1.6 mm. */
  heightMm: number;
  /** Added to d/h. Following the trace then costs this per millimetre. */
  eps: number;
  /** Designators that drive the net. Empty: guessed from the pin names. */
  drivers?: string[];
}

export interface CostMark {
  at: Pt;
  kind: 'minor' | 'flagged';
  /** Extra enclosed area, mm². */
  area: number;
}

export interface CostVia {
  at: Pt;
  fromLayer: number;
  toLayer: number;
  /** Lateral distance from the signal, mm. */
  distance: number;
}

export interface CostTrace {
  layer: number;
  signalLayer: number;
  pts: Path;
  detour?: boolean;
}

export interface CostReport {
  traces: CostTrace[];
  marks: CostMark[];
  vias: CostVia[];
  /** Drawn length, mm. */
  length: number;
  /** One line per detour, minor cut and layer change, for the result list. */
  notes: { severity: 'ok' | 'warn' | 'error'; kind: string; message: string; at: Pt }[];
  /** Ground via the return leaves the reference through, when one was chosen. */
  closureAt?: Pt;
  /**
   * Stretches of the trace the return could not reach: the ground copper the return is on does not
   * join them (separate islands, no copper near the far end). Each runs from the last point reached.
   */
  unreached: { pts: Path; lengthMm: number }[];
}

interface GLayer {
  id: number;
  z: number;
  copper: Uint8Array;
}

const BIG = 1e12;

/** Squared-distance transform of one row or column. f holds 0 on a feature and BIG elsewhere. */
function dist1(f: Float64Array, out: Float64Array): void {
  const n = f.length;
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  const sep = (i: number, q: number) => ((f[q] + q * q) - (f[i] + i * i)) / (2 * q - 2 * i);
  for (let q = 1; q < n; q++) {
    let s = sep(v[k], q);
    while (k > 0 && s <= z[k]) s = sep(v[--k], q);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    out[q] = dx * dx + f[v[k]];
  }
}

/** Euclidean distance in mm from every cell to the nearest seeded cell. */
function distanceMap(seed: Uint8Array, g: Grid): Float32Array {
  const { nx, ny } = g;
  const tmp = new Float64Array(nx * ny);
  const row = new Float64Array(Math.max(nx, ny));
  const out1 = new Float64Array(Math.max(nx, ny));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) row[i] = seed[j * nx + i] ? 0 : BIG;
    dist1(row.subarray(0, nx) as Float64Array, out1.subarray(0, nx) as Float64Array);
    for (let i = 0; i < nx; i++) tmp[j * nx + i] = out1[i];
  }
  const d = new Float32Array(nx * ny);
  const col = new Float64Array(ny);
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) col[j] = tmp[j * nx + i];
    dist1(col, out1.subarray(0, ny) as Float64Array);
    for (let j = 0; j < ny; j++) d[j * nx + i] = out1[j] >= BIG / 2 ? 1e4 : Math.sqrt(out1[j]) * g.cell;
  }
  return d;
}

class Heap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];
  get size() {
    return this.ids.length;
  }
  push(id: number, key: number) {
    const { ids, keys } = this;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p];
      keys[i] = keys[p];
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }
  pop(): [number, number] {
    const { ids, keys } = this;
    const top: [number, number] = [ids[0], keys[0]];
    const id = ids.pop()!;
    const key = keys.pop()!;
    if (ids.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= ids.length) break;
        const r = l + 1;
        const c = r < ids.length && keys[r] < keys[l] ? r : l;
        if (keys[c] >= key) break;
        ids[i] = ids[c];
        keys[i] = keys[c];
        i = c;
      }
      ids[i] = id;
      keys[i] = key;
    }
    return top;
  }
}

/** Shortest path length in mm through copper cells. A cell the search never reaches stays Infinity. */
function copperDistance(seed: Uint8Array, copper: Uint8Array, g: Grid): Float64Array {
  const N = g.nx * g.ny;
  const out = new Float64Array(N);
  out.fill(Infinity);
  const heap = new Heap();
  for (let c = 0; c < N; c++) {
    if (!seed[c] || !copper[c]) continue;
    out[c] = 0;
    heap.push(c, 0);
  }
  const steps: [number, number][] = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  while (heap.size) {
    const [c, f] = heap.pop();
    if (f > out[c] + 1e-9) continue;
    const x = c % g.nx;
    const y = Math.floor(c / g.nx);
    for (const [dx, dy] of steps) {
      const qx = x + dx;
      const qy = y + dy;
      if (!inGrid(g, qx, qy)) continue;
      const nc = qy * g.nx + qx;
      if (!copper[nc]) continue;
      if (dx && dy && (!copper[y * g.nx + qx] || !copper[qy * g.nx + x])) continue;
      const nd = out[c] + Math.hypot(dx, dy) * g.cell;
      if (nd < out[nc]) {
        out[nc] = nd;
        heap.push(nc, nd);
      }
    }
  }
  return out;
}

/** True when every sample of the segment lies on the copper, not merely in a cell whose centre does. */
function segmentOnCopper(paths: Paths, a: Pt, b: Pt): boolean {
  if (!paths.length) return false;
  const n = Math.max(1, Math.ceil(dist(a, b) / 0.05));
  for (let s = 0; s <= n; s++) {
    const p = { x: a.x + ((b.x - a.x) * s) / n, y: a.y + ((b.y - a.y) * s) / n };
    if (!pointInPaths(p, paths)) return false;
  }
  return true;
}

/**
 * Like segmentOnCopper, but skips a short clearance at each end. A hop between signal vias has its
 * endpoints in the antipads; the open centreline can still lie on the plane and should snap there.
 */
function segmentOnCopperOpen(paths: Paths, a: Pt, b: Pt, endClear = 1.0): boolean {
  const L = dist(a, b);
  if (L <= 2 * endClear + 1e-9) return segmentOnCopper(paths, a, b);
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  return segmentOnCopper(paths, { x: a.x + ux * endClear, y: a.y + uy * endClear }, { x: b.x - ux * endClear, y: b.y - uy * endClear });
}

/** True when both endpoints sit on via pads — a layer hop whose antipads break a strict cover check. */
function hopBetweenVias(board: Board, a: Pt, b: Pt): boolean {
  const onVia = (p: Pt) => board.vias.some((v) => dist(v.at, p) <= v.diameter / 2 + 0.05);
  return onVia(a) && onVia(b);
}

function pathOnCopper(paths: Paths | undefined, arc: Path): boolean {
  if (!paths?.length) return false;
  if (arc.length <= 1) return arc.length === 1 && pointInPaths(arc[0], paths);
  for (let k = 1; k < arc.length; k++) if (!segmentOnCopper(paths, arc[k - 1], arc[k])) return false;
  return true;
}

/** A via sits in this pad's copper, or within 100 mil of it. The margin is from the copper edge. */
function viaInPad(at: Pt, pad: Pad): boolean {
  if (pad.shape.length && pointInPaths(at, pad.shape)) return true;
  if (pad.shape.length) return distToPaths(at, pad.shape) <= BESIDE_PAD_MM + 1e-6;
  return dist(at, pad.at) <= BESIDE_PAD_MM + 1e-6;
}

/**
 * Ground vias that are copper-connected to a driver ground pad and that reach the reference layer.
 * The cheapest reference-plus-top path wins. The next via is kept when its cost is within 1.5×.
 */
function pickClosure(
  g: Grid,
  layers: GLayer[],
  refLi: number,
  topLi: number,
  pads: Pad[],
  signalAt: Pt | undefined,
  board: Board,
  nodeOf: (li: number, c: number) => number,
): { nodes: number[]; at?: Pt; top: Path; topLayer: number; cands: { node: number; at: Pt; cost: number; top: () => Path }[] } {
  const none = { nodes: [] as number[], top: [] as Path, topLayer: 0, cands: [] };
  if (!pads.length || !signalAt) return none;
  const padNets = new Set(pads.map((p) => p.net).filter((n): n is string => !!n));
  // A through-hole ground pin joins every layer itself: it is a closure via at the pin, with
  // no lead on top. Leaving it out sent the return to the nearest real via, 16 mm away.
  const thPads = pads.filter((p) => p.layer === MULTI_LAYER && p.holeDiameter > 0 && !!p.net);
  const vias = [
    ...board.vias.filter((v) => !!v.net && pads.some((p) => p.net && sameNet(v.net, p.net))),
    ...thPads.map((p) => ({ at: p.at, net: p.net!, diameter: Math.max(p.holeDiameter + 0.3, 0.6) })),
  ];
  if (!vias.length) return none;
  const N = g.nx * g.ny;
  const ref = layers[refLi];
  const top = topLi >= 0 ? layers[topLi] : undefined;
  const topSeed = new Uint8Array(N);
  if (top)
    for (const pad of pads) {
      if (pad.layer !== top.id && pad.layer !== MULTI_LAYER) continue;
      for (const c of padCells(g, top.copper, pad)) topSeed[c] = 1;
    }
  const topDist = top && topSeed.some((s) => s) ? copperDistance(topSeed, top.copper, g) : null;
  const refSeed = new Uint8Array(N);
  const pinC = nearestCell(g, ref.copper, signalAt, PLANE_REACH_MM);
  if (pinC >= 0) refSeed[pinC] = 1;
  const refDist = pinC >= 0 ? copperDistance(refSeed, ref.copper, g) : null;
  const scored: { at: Pt; cost: number; cell: number; topC: number; joined: boolean }[] = [];
  for (const v of vias) {
    const touched = pads.some((p) => p.net && sameNet(p.net, v.net) && viaInPad(v.at, p));
    let topMm = touched ? 0 : Infinity;
    let topC = -1;
    if (top && topDist) {
      const c = nearestCell(g, top.copper, v.at, Math.max(v.diameter / 2, g.cell * 2));
      if (c >= 0 && topDist[c] < topMm) {
        topMm = topDist[c];
        topC = c;
      }
    }
    if (!Number.isFinite(topMm)) continue;
    const refC = nearestCell(g, ref.copper, v.at, Math.max(v.diameter / 2, g.cell * 2) + g.cell);
    if (refC < 0) continue;
    // The pin can sit on a different island than the via (a scrap of ground next to one pin,
    // the plane under the next pin). A via on this reference copper that the pad already
    // reaches is still the closure; it must not lose to "no ground via".
    const joined = !!refDist && Number.isFinite(refDist[refC]);
    const refMm = joined ? refDist![refC] : dist(signalAt, v.at);
    scored.push({ at: v.at, cost: refMm + topMm, cell: refC, topC, joined });
  }
  const joined = scored.filter((s) => s.joined);
  const pool = joined.length ? joined : scored;
  pool.sort((a, b) => a.cost - b.cost || a.at.x - b.at.x || a.at.y - b.at.y);
  if (!pool.length) return none;
  const best = pool[0].cost;
  const kept = joined.length ? pool.filter((s) => s.cost <= best * 1.5 + 1e-9) : [pool[0]];
  const topFor = (pick: (typeof pool)[number]): Path => {
    if (!top || !topSeed.some((s) => s) || pick.topC < 0) return [];
    const path = traceToSeed(topSeed, top.copper, g, pick.topC);
    const home = pads.filter((p) => p.net && padNets.has(p.net)).sort((a, b) => dist(a.at, pick.at) - dist(b.at, pick.at))[0];
    if (home && (!path.length || dist(path[0], home.at) > 0.15)) path.unshift(home.at);
    return path;
  };
  return {
    nodes: kept.map((s) => nodeOf(refLi, s.cell)),
    at: pool[0].at,
    top: topFor(pool[0]),
    topLayer: top?.id ?? ref.id,
    // The search may start from any kept via; the lead drawn on top must be the one to that via.
    cands: kept.map((s) => ({ node: nodeOf(refLi, s.cell), at: s.at, cost: s.cost, top: () => topFor(s) })),
  };
}

/** Cells from `goal` back to the nearest seeded copper cell, in seed → goal order. */
function traceToSeed(seed: Uint8Array, copper: Uint8Array, g: Grid, goal: number): Path {
  if (!copper[goal]) return [];
  const N = g.nx * g.ny;
  const parent = new Int32Array(N);
  parent.fill(-2);
  const distA = new Float64Array(N);
  distA.fill(Infinity);
  const heap = new Heap();
  for (let c = 0; c < N; c++) {
    if (!seed[c] || !copper[c]) continue;
    distA[c] = 0;
    parent[c] = -1;
    heap.push(c, 0);
  }
  const steps: [number, number][] = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  while (heap.size && parent[goal] === -2) {
    const [c, f] = heap.pop();
    if (f > distA[c] + 1e-9) continue;
    const x = c % g.nx;
    const y = Math.floor(c / g.nx);
    for (const [dx, dy] of steps) {
      const qx = x + dx;
      const qy = y + dy;
      if (!inGrid(g, qx, qy)) continue;
      const nc = qy * g.nx + qx;
      if (!copper[nc]) continue;
      if (dx && dy && (!copper[y * g.nx + qx] || !copper[qy * g.nx + x])) continue;
      const nd = distA[c] + Math.hypot(dx, dy) * g.cell;
      if (nd < distA[nc]) {
        distA[nc] = nd;
        parent[nc] = c;
        heap.push(nc, nd);
      }
    }
  }
  if (parent[goal] === -2) return [];
  const pts: Path = [];
  for (let c = goal, guard = 0; c >= 0 && guard < N; guard++) {
    pts.push(cellCentre(g, c % g.nx, Math.floor(c / g.nx)));
    const p = parent[c];
    if (p < 0) break;
    c = p;
  }
  pts.reverse();
  return pts;
}

function boxOf(pts: Pt[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * Grid extent. The board outline when it actually meets this net, so the raster covers the pour.
 * An outline that misses the trace (a footprint shape the polyline API put on the outline layer,
 * instead of the board) would otherwise put the grid somewhere else and the return would not be drawn.
 */
function bounds(board: Board, tracks: Track[]): { minX: number; minY: number; maxX: number; maxY: number } {
  const nets = new Set(tracks.map((t) => t.net));
  const comps = new Set(board.pads.filter((p) => p.net && nets.has(p.net) && p.componentId).map((p) => p.componentId!));
  const local = boxOf([
    ...tracks.flatMap((t) => [t.a, t.b]),
    ...board.pads.filter((p) => (p.net && nets.has(p.net)) || (p.componentId && comps.has(p.componentId))).map((p) => p.at),
  ]);
  const outline = boxOf(board.outline.flat());
  if (!local) return outline ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const meets = outline && local.minX <= outline.maxX && outline.minX <= local.maxX && local.minY <= outline.maxY && outline.minY <= local.maxY;
  if (meets && outline) {
    return {
      minX: Math.min(local.minX, outline.minX),
      minY: Math.min(local.minY, outline.minY),
      maxX: Math.max(local.maxX, outline.maxX),
      maxY: Math.max(local.maxY, outline.maxY),
    };
  }
  // Room for a detour and a ground pad a little off the trace.
  const m = 15;
  return { minX: local.minX - m, minY: local.minY - m, maxX: local.maxX + m, maxY: local.maxY + m };
}

function copperPaths(board: Board, ref: Map<number, LayerCopper>, layer: number, nets: Set<string>): Paths {
  const pours = board.pours.filter((p) => p.layer === layer && nets.has(p.net));
  // A pour whose stored fill was dropped is rebuilt into the reference copper. Use that
  // whenever any pour of these nets has no fill, so a rebuilt sheet is not skipped.
  // The stored fills are merged first: the raster fills even-odd, so where two pours overlapped
  // (a second GND pour over the main one) the overlap was a hole the return could not cross.
  if (pours.length && pours.every((p) => p.poured?.length)) return pours.length > 1 ? union(...pours.map((p) => p.poured!)) : pours[0].poured!;
  const parts: Paths = [];
  for (const n of nets) {
    const c = ref.get(layer)?.byNet.get(n);
    if (c) parts.push(...c);
  }
  return parts;
}

/** Ground pours the return can flow in: the reference nets that are ground, else the reference nets. */
function groundNets(board: Board): Set<string> {
  const pourNets = [...new Set(board.pours.map((p) => p.net))];
  const grounds = pourNets.filter((n) => isGroundNet(n));
  return new Set(grounds.length ? grounds : pourNets);
}

function heightBetween(board: Board, signalLayer: number, groundLayers: number[], override: number): { h: number; thickness: number } {
  const zOf = (id: number) => board.stackup.copper.find((l) => l.id === id)?.z ?? 0;
  const zs = board.stackup.copper.map((l) => l.z);
  const span = zs.length ? Math.max(...zs) - Math.min(...zs) : 0;
  let h = override;
  if (!(h > 0)) {
    const sz = zOf(signalLayer);
    let best = Infinity;
    for (const id of groundLayers) if (id !== signalLayer) best = Math.min(best, Math.abs(zOf(id) - sz));
    h = best < Infinity && best > 0.01 ? best : span > 0.01 ? span : DEFAULT_HEIGHT_MM;
  }
  const thickness = span > 0.01 ? span : h;
  return { h, thickness };
}

interface Line {
  layer: number;
  line: Polyline;
}

function signalLines(tracks: Track[]): Line[] {
  return buildChains(tracks)
    .filter((c) => c.pts.length > 1)
    .map((c) => ({ layer: c.layer, line: new Polyline(c.pts) }));
}

function project(lines: Line[], p: Pt): { line: Line; s: number; d: number } | null {
  let best: { line: Line; s: number; d: number } | null = null;
  for (const line of lines) {
    const s = line.line.project(p);
    const d = dist(p, line.line.at(s));
    if (!best || d < best.d) best = { line, s, d };
  }
  return best;
}

/** The signal arc from a to b, in that direction, when both sit on one chain. */
function signalArc(lines: Line[], a: Pt, b: Pt): Path | null {
  let best: Path | null = null;
  let bestLen = Infinity;
  for (const { line } of lines) {
    const sa = line.project(a);
    const sb = line.project(b);
    if (dist(line.at(sa), a) > 1.2 || dist(line.at(sb), b) > 1.2) continue;
    const len = Math.abs(sb - sa);
    if (len >= bestLen) continue;
    const arc = sa <= sb ? line.slice(sa, sb) : [...line.slice(sb, sa)].reverse();
    best = arc;
    bestLen = len;
  }
  return best;
}

function straighten(pts: Path, tol: number): Path {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let far = -1;
    let md = tol;
    for (let k = i + 1; k < j; k++) {
      const d = distPointSeg(pts[k], pts[i], pts[j]);
      if (d > md) {
        md = d;
        far = k;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([i, far], [far, j]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Cells whose centre lies inside a drill are not copper. */
function clearHole(g: Grid, mask: Uint8Array, at: Pt, radius: number): void {
  if (!(radius > 0)) return;
  const i0 = Math.max(0, Math.floor((at.x - radius - g.x0) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.ceil((at.x + radius - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((at.y - radius - g.y0) / g.cell));
  const j1 = Math.min(g.ny - 1, Math.ceil((at.y + radius - g.y0) / g.cell));
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++)
      if (dist(cellCentre(g, i, j), at) <= radius) mask[j * g.nx + i] = 0;
}

function nearestCell(g: Grid, copper: Uint8Array, at: Pt, radius: number): number {
  const i0 = Math.max(0, Math.floor((at.x - radius - g.x0) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.ceil((at.x + radius - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((at.y - radius - g.y0) / g.cell));
  const j1 = Math.min(g.ny - 1, Math.ceil((at.y + radius - g.y0) / g.cell));
  let best = -1;
  let bd = Infinity;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const c = j * g.nx + i;
      if (!copper[c]) continue;
      const d = dist(cellCentre(g, i, j), at);
      if (d <= radius && d < bd) {
        bd = d;
        best = c;
      }
    }
  return best;
}

function padCells(g: Grid, copper: Uint8Array, pad: Pad): number[] {
  let minX = pad.at.x - 0.4;
  let minY = pad.at.y - 0.4;
  let maxX = pad.at.x + 0.4;
  let maxY = pad.at.y + 0.4;
  for (const path of pad.shape)
    for (const p of path) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  const i0 = Math.max(0, Math.floor((minX - g.x0) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.ceil((maxX - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((minY - g.y0) / g.cell));
  const j1 = Math.min(g.ny - 1, Math.ceil((maxY - g.y0) / g.cell));
  const inside: number[] = [];
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const c = j * g.nx + i;
      if (!copper[c]) continue;
      const p = cellCentre(g, i, j);
      if ((pad.shape.length && pointInPaths(p, pad.shape)) || dist(p, pad.at) <= Math.max(g.cell, 0.3)) inside.push(c);
    }
  if (inside.length) return inside;
  const c = nearestCell(g, copper, pad.at, 0.8);
  return c >= 0 ? [c] : [];
}

interface Raw {
  x: number;
  y: number;
  layer: number;
  d: number;
}

/** Remove loops that enter a pocket and leave through the same cell. */
function dropRevisits(pts: Raw[]): Raw[] {
  const out: Raw[] = [];
  const seen = new Map<string, number>();
  const key = (p: Raw) => `${p.layer}:${Math.round(p.x * 1000)}:${Math.round(p.y * 1000)}`;
  for (const p of pts) {
    const k = key(p);
    const prev = seen.get(k);
    if (prev !== undefined && prev < out.length - 1) {
      for (let i = prev + 1; i < out.length; i++) seen.delete(key(out[i]));
      out.length = prev + 1;
      continue;
    }
    if (prev === undefined) seen.set(k, out.length);
    out.push(p);
  }
  return out.length >= 2 ? out : pts;
}

/** Span under which a ~180° fold is a hairpin and is collapsed (25 mil). */
export const HAIRPIN_SPAN_MM = 25 * MIL;

/** Heading change of 120° or more counts as reversing (cos 120° = −0.5). */
const HAIRPIN_REVERSE_DOT = -0.5;

function unitStep(a: Pt, b: Pt): Pt | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1e-12) return null;
  return { x: dx / L, y: dy / L };
}

/**
 * Drop folds that reverse heading inside a short path length. A 90° corner and a large U of
 * the signal are kept; a spur that turns ~180° within a few tens of mil (a dead-end pocket the
 * search entered and left through different cells) is not.
 */
export function collapseTightHairpins<T extends Pt>(
  pts: T[],
  spanMm = HAIRPIN_SPAN_MM,
  sameGroup: (a: T, b: T) => boolean = () => true,
): T[] {
  if (pts.length < 4) return pts;
  let cur = pts;
  // Each pass collapses the first hairpin from `start` on. Nothing before the last one collapsed
  // changed except within one span of it, so the next pass starts a span back, not at the
  // beginning: restarting from 0 made a long route with many folds quadratic (hundreds of ms
  // without a yield on a 600-segment net).
  let start = 0;
  for (let pass = 0; pass < 64; pass++) {
    const hit = collapseTightHairpinsOnce(cur, spanMm, sameGroup, start);
    if (!hit) return cur.length >= 2 ? cur : pts;
    cur = hit.pts;
    let k = hit.at;
    for (let arc = 0; k > 0 && arc <= spanMm; k--) arc += dist(cur[k - 1], cur[k]);
    start = Math.max(0, k - 1);
  }
  return cur.length >= 2 ? cur : pts;
}

function collapseTightHairpinsOnce<T extends Pt>(
  pts: T[],
  spanMm: number,
  sameGroup: (a: T, b: T) => boolean,
  start: number,
): { pts: T[]; at: number } | null {
  // Heading at segment i is pts[i] → pts[i+1]. A ~180° within spanMm of path length is a hairpin.
  for (let i = start; i < pts.length - 1; i++) {
    const hi = unitStep(pts[i], pts[i + 1]);
    if (!hi) continue;
    let arc = 0;
    for (let j = i + 1; j < pts.length - 1; j++) {
      if (!sameGroup(pts[j], pts[i])) break;
      arc += dist(pts[j], pts[j + 1]);
      if (arc > spanMm) break;
      if (j < i + 2) continue;
      const hj = unitStep(pts[j], pts[j + 1]);
      if (!hj) continue;
      if (hi.x * hj.x + hi.y * hj.y > HAIRPIN_REVERSE_DOT) continue;
      // Drop the interior of the fold; keep the segment start and the first point of the reverse heading.
      return { pts: pts.slice(0, i + 1).concat(pts.slice(j)), at: i };
    }
  }
  return null;
}

function traceBranches(given: Track[], from: Pt, prefer?: Pt): Pt[][] {
  const key = (p: Pt) => `${Math.round(p.x * 50)},${Math.round(p.y * 50)}`;
  // A track whose end lands part-way along another (a T onto the middle of a segment) joins it
  // there: split the run at that point, or the branch is cut off from the tree and never traced.
  const tracks: Track[] = [];
  const trackEnds = given.flatMap((o, i) => [{ p: o.a, i, layer: o.layer }, { p: o.b, i, layer: o.layer }]);
  for (const [ti, t] of given.entries()) {
    const tol = Math.max(0.02, t.width / 2);
    const x0 = Math.min(t.a.x, t.b.x) - tol;
    const x1 = Math.max(t.a.x, t.b.x) + tol;
    const y0 = Math.min(t.a.y, t.b.y) - tol;
    const y1 = Math.max(t.a.y, t.b.y) + tol;
    const len2 = (t.b.x - t.a.x) ** 2 + (t.b.y - t.a.y) ** 2;
    const cuts: { s: number; p: Pt }[] = [];
    for (const { p, i, layer } of trackEnds) {
      // On the same layer only: an end over a track on another layer crosses it, without a via it does not join.
      if (i === ti || layer !== t.layer || len2 < 1e-9 || p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
      if (distPointSeg(p, t.a, t.b) > tol || dist(p, t.a) <= 0.02 || dist(p, t.b) <= 0.02) continue;
      cuts.push({ s: ((p.x - t.a.x) * (t.b.x - t.a.x) + (p.y - t.a.y) * (t.b.y - t.a.y)) / len2, p });
    }
    cuts.sort((u, v) => u.s - v.s);
    let a = t.a;
    for (const c of cuts) {
      if (dist(c.p, a) > 0.02) tracks.push({ ...t, a, b: c.p });
      a = c.p;
    }
    tracks.push({ ...t, a, b: t.b });
  }
  const pos = new Map<string, Pt>();
  const adj = new Map<string, { to: string; len: number }[]>();
  for (const t of tracks) {
    const ka = key(t.a);
    const kb = key(t.b);
    pos.set(ka, pos.get(ka) ?? t.a);
    pos.set(kb, pos.get(kb) ?? t.b);
    if (ka === kb) continue;
    const len = dist(t.a, t.b);
    (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push({ to: kb, len });
    (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push({ to: ka, len });
  }
  let root = '';
  for (const [k, p] of pos) if (!root || dist(p, from) < dist(pos.get(root)!, from)) root = k;
  if (!root) return [];
  // Shortest copper distance from the driver (Dijkstra; nets are small).
  const far = new Map<string, number>([[root, 0]]);
  const prev = new Map<string, string>();
  const open = new Set([root]);
  while (open.size) {
    let k = '';
    for (const o of open) if (!k || far.get(o)! < far.get(k)!) k = o;
    open.delete(k);
    for (const e of adj.get(k) ?? []) {
      const nd = far.get(k)! + e.len;
      if (nd < (far.get(e.to) ?? Infinity)) {
        far.set(e.to, nd);
        prev.set(e.to, k);
        open.add(e.to);
      }
    }
  }
  const ends = [...far.keys()].filter((k) => k !== root && (adj.get(k)?.length ?? 0) <= 1);
  if (!ends.length) return [];
  let main = ends.reduce((a, b) => (far.get(b)! > far.get(a)! ? b : a));
  if (prefer) {
    const near = ends.filter((k) => dist(pos.get(k)!, prefer) <= 0.5);
    if (near.length) main = near.reduce((a, b) => (far.get(b)! > far.get(a)! ? b : a));
  }
  const listed = new Set<string>([root]);
  const out: Pt[][] = [];
  const add = (end: string) => {
    const chain: string[] = [];
    let k: string | undefined = end;
    while (k !== undefined && !listed.has(k)) {
      chain.push(k);
      k = prev.get(k);
    }
    if (k === undefined) return;
    chain.push(k);
    chain.reverse();
    // A stub under half a millimetre past its junction is a pad fanout, not a branch.
    let len = 0;
    for (let i = 1; i < chain.length; i++) len += dist(pos.get(chain[i - 1])!, pos.get(chain[i])!);
    if (out.length && len < 0.5) return;
    for (const c of chain) listed.add(c);
    out.push(chain.map((c) => pos.get(c)!));
  };
  add(main);
  for (const e of ends.sort((a, b) => far.get(b)! - far.get(a)!)) if (!listed.has(e)) add(e);
  return out;
}

/** The signal's tracks in order from the driver pin to the receiver pin. */
function orderTrace(tracks: Track[], from: Pt, to: Pt): Pt[] {
  const key = (p: Pt) => `${Math.round(p.x * 50)},${Math.round(p.y * 50)}`;
  const pos = new Map<string, Pt>();
  const adj = new Map<string, string[]>();
  const join = (a: Pt, b: Pt) => {
    const ka = key(a);
    const kb = key(b);
    pos.set(ka, pos.get(ka) ?? a);
    pos.set(kb, pos.get(kb) ?? b);
    if (ka === kb) return;
    (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push(kb);
    (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push(ka);
  };
  for (const t of tracks) join(t.a, t.b);
  let ks = '';
  let kt = '';
  let ds = Infinity;
  let dt = Infinity;
  for (const [k, p] of pos) {
    const df = dist(p, from);
    const dtgt = dist(p, to);
    if (df < ds) {
      ds = df;
      ks = k;
    }
    if (dtgt < dt) {
      dt = dtgt;
      kt = k;
    }
  }
  if (!ks || !kt) return [from, to];
  const prev = new Map<string, string | null>([[ks, null]]);
  const q = [ks];
  for (let i = 0; i < q.length && !prev.has(kt); i++)
    for (const n of adj.get(q[i]) ?? [])
      if (!prev.has(n)) {
        prev.set(n, q[i]);
        q.push(n);
      }
  if (!prev.has(kt)) return [from, to];
  const pts: Pt[] = [];
  for (let k: string | null = kt; k; k = prev.get(k) ?? null) pts.push(pos.get(k)!);
  pts.reverse();
  return pts;
}

/** One stretch of the trace the search is costed against: see `stretch` in solveReturnCost. */
interface Stretch {
  sa: Pt;
  sb: Pt;
  h: number;
  /** Per ground layer, its height above or below this stretch's signal layer (0 on that layer). */
  dzl: number[];
  /** Height of the nearest plane: the ideal return. */
  base: number;
}

/** Area per millimetre along the trace, over h, of a return on layer li at distance d from the stretch. */
function areaRate(sg: Stretch, li: number, d: number): number {
  const dz = sg.dzl[li];
  // On the nearest plane keep the linear d/h (it follows the trace tightly); elsewhere the
  // extra separation over that ideal.
  return dz <= sg.base + 1e-9 && dz > 0 ? d / sg.h : Math.max(d / sg.h, (Math.hypot(d, dz) - sg.base) / sg.h);
}

/**
 * The share of a step from a to b that sweeps loop area against a stretch: the part of the step
 * along the trace. Beside the stretch the loop grows by d per millimetre the return moves along
 * it, and not at all while it moves straight away from the trace or back. Past an end it grows
 * as a sector round that end, by d/2 per millimetre moved round it.
 */
export function sweptShare(sg: { sa: Pt; sb: Pt }, a: Pt, b: Pt): number {
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const len = Math.hypot(sx, sy);
  if (len < 1e-12) return 0;
  const ux = sg.sb.x - sg.sa.x;
  const uy = sg.sb.y - sg.sa.y;
  const ul = Math.hypot(ux, uy);
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const t = ul > 1e-12 ? ((m.x - sg.sa.x) * ux + (m.y - sg.sa.y) * uy) / (ul * ul) : -1;
  if (t >= 0 && t <= 1) return Math.abs(sx * ux + sy * uy) / (len * ul);
  const foot = t < 0 || ul <= 1e-12 ? sg.sa : sg.sb;
  const rx = m.x - foot.x;
  const ry = m.y - foot.y;
  const rl = Math.hypot(rx, ry);
  if (rl < 1e-12) return ul > 1e-12 ? Math.abs(sx * ux + sy * uy) / (len * ul) : 0;
  return (0.5 * Math.abs(rx * sy - ry * sx)) / (rl * len);
}

/** Weight of a step's movement straight toward or away from the trace, against movement along it. */
const ACROSS_WEIGHT = 0.5;

/**
 * Loop area, over h, that one step of the search from a to b adds on layer li: the area rate at its
 * ends against the nearest stretch, times hypot(along, ACROSS_WEIGHT × across), where along is the
 * part of the step along the stretch and across its change of distance from it. Costed by its whole
 * length, a spur out to a ground via and back on the other plane paid its distance from the trace
 * twice, d²/2 going out and again coming back, though the two legs lie over each other and the loop
 * between them is the via's own cost (its distance times the plane spacing): about twice its area.
 * At half weight across, the spur pays d²/2 once. Movement across still counts, so a long thin
 * walk round a slot, which encloses little area but is a long loop, is still priced, the search
 * does not fan out across the board, and a diagonal still beats a staircase of the same cells.
 */
function stepCostOn(segs: Stretch[]) {
  const n = segs.length;
  // Unit direction of each stretch (zero for a point).
  const tx = new Float64Array(n);
  const ty = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const ul = dist(segs[k].sa, segs[k].sb);
    if (ul > 1e-12) {
      tx[k] = (segs[k].sb.x - segs[k].sa.x) / ul;
      ty[k] = (segs[k].sb.y - segs[k].sa.y) / ul;
    }
  }
  const dA = new Float64Array(n);
  let from: Pt = { x: NaN, y: NaN };
  return {
    /** The cell the next steps leave from: its distance from each stretch, worked out once. */
    from(a: Pt): void {
      from = a;
      for (let k = 0; k < n; k++) dA[k] = distPointSeg(a, segs[k].sa, segs[k].sb);
    },
    /** Area over h that the step from `from` to b, len long, adds on layer li. */
    step(li: number, b: Pt, len: number): number {
      let ca = Infinity;
      let cb = Infinity;
      let near = 0;
      let nearSum = Infinity;
      let db = 0;
      for (let k = 0; k < n; k++) {
        const sg = segs[k];
        const pb = distPointSeg(b, sg.sa, sg.sb);
        const ra = areaRate(sg, li, dA[k]);
        const rb = areaRate(sg, li, pb);
        if (ra < ca) ca = ra;
        if (rb < cb) cb = rb;
        // The stretch the step is nearest to sets which way is along the trace.
        if (ra + rb < nearSum) {
          nearSum = ra + rb;
          near = k;
          db = pb;
        }
      }
      const rate = (ca + cb) / 2;
      if (rate === 0) return 0;
      const sx = b.x - from.x;
      const sy = b.y - from.y;
      const sg = segs[near];
      const mx = (from.x + b.x) / 2 - sg.sa.x;
      const my = (from.y + b.y) / 2 - sg.sa.y;
      const ux = sg.sb.x - sg.sa.x;
      const uy = sg.sb.y - sg.sa.y;
      const t = mx * ux + my * uy;
      // Beside the stretch the swept share is the step's part along it; past an end, half its
      // movement round that end (as sweptShare, inlined: this runs for every step of the search).
      let along: number;
      if ((tx[near] || ty[near]) && t >= 0 && t <= ux * ux + uy * uy) along = Math.abs(sx * tx[near] + sy * ty[near]);
      else {
        const rx = t > 0 ? mx - ux : mx;
        const ry = t > 0 ? my - uy : my;
        const rl = Math.hypot(rx, ry);
        along = rl < 1e-12 ? Math.abs(sx * tx[near] + sy * ty[near]) : (0.5 * Math.abs(rx * sy - ry * sx)) / rl;
      }
      return rate * Math.min(len, Math.hypot(along, ACROSS_WEIGHT * Math.abs(db - dA[near])));
    },
  };
}

/**
 * Least-loop-area return of `signal` through the ground copper, from the driver's ground pad to
 * the receiver end of the trace. Null when the ground copper does not join the two.
 */
export function* solveReturnCost(board: Board, signal: string, ref: Map<number, LayerCopper>, opt: ReturnCostOptions): Steps<CostReport | null> {
  const tick = { phase: 'return path' } as const;
  const tracks = board.tracks.filter((t) => t.net === signal);
  if (!tracks.length) return null;
  const allGround = groundNets(board);
  const comps = new Map(board.components.map((c) => [c.id, c]));
  const named = opt.drivers?.length ? opt.drivers : guessDrivers(board, signal).drivers;
  const driverSet = new Set(named);
  const onSignal = board.pads.filter((p) => p.net === signal && p.componentId && comps.get(p.componentId) && !isPassive(comps.get(p.componentId)!));
  // A named driver behind a series resistor drives the net at that resistor's pad, and its own
  // ground pads start the return.
  const behind = named.map((d) => driverEntry(board, d, signal)).find((e) => e?.through);
  const direct = onSignal.find((p) => driverSet.has(comps.get(p.componentId!)!.designator));
  const driverPad = direct ?? behind?.pad ?? onSignal[0];
  const driverComp = direct ? comps.get(direct.componentId!) : behind ? behind.comp : driverPad ? comps.get(driverPad.componentId!) : undefined;
  const own = driverComp ? board.pads.filter((p) => p.componentId === driverComp.id) : [];
  // The return starts on the driver's ground pads, and only flows in the ground those pads are on.
  const startPads: Pad[] = [];
  const nets = new Set<string>();
  for (const n of allGround) {
    const pads = returnPads(own, n).pads;
    if (!pads.length) continue;
    startPads.push(...pads);
    nets.add(n);
  }
  if (!nets.size) for (const n of allGround) nets.add(n);
  const cell = opt.gridMm > 0 ? opt.gridMm : DEFAULT_GRID_MM;
  const box = bounds(board, tracks);
  const g: Grid = {
    x0: Math.floor(box.minX / cell) * cell,
    y0: Math.floor(box.minY / cell) * cell,
    cell,
    nx: 0,
    ny: 0,
  };
  g.nx = Math.max(1, Math.ceil((box.maxX - g.x0) / cell));
  g.ny = Math.max(1, Math.ceil((box.maxY - g.y0) / cell));
  const N = g.nx * g.ny;
  yield tick;

  const layers: GLayer[] = [];
  const sheets = new Map<number, Paths>();
  for (const copper of board.stackup.copper) {
    const paths = copperPaths(board, ref, copper.id, nets);
    sheets.set(copper.id, paths);
    const w = new Float32Array(N);
    yield tick;
    if (paths.length) fillPaths(g, w, paths);
    for (const t of board.tracks) if (t.layer === copper.id && nets.has(t.net)) fillTrack(g, w, t.a, t.b, t.width);
    for (const p of board.pads) if ((p.layer === copper.id || p.layer === MULTI_LAYER) && p.net && nets.has(p.net)) fillPaths(g, w, p.shape.length ? p.shape : []);
    const mask = new Uint8Array(N);
    for (let c = 0; c < N; c++) if (w[c] > 0) mask[c] = 1;
    // The drill is empty. Anything the pour still calls copper stays passable, including a
    // cell that sits next to a hole or a copper edge. The pad diameter is not added on.
    for (const v of board.vias) clearHole(g, mask, v.at, v.drill / 2);
    for (const p of board.pads) if (p.holeDiameter > 0) clearHole(g, mask, p.at, p.holeDiameter / 2);
    let any = false;
    for (let c = 0; c < N; c++) if (mask[c]) {
      any = true;
      break;
    }
    if (any) layers.push({ id: copper.id, z: copper.z, copper: mask });
  }
  if (!layers.length) return null;
  yield tick;

  const seed = new Uint8Array(N);
  for (const t of tracks) supercover(g, t.a, t.b, (i, j) => (seed[j * g.nx + i] = 1));
  const dMap = distanceMap(seed, g);
  const lines = signalLines(tracks);
  const signalLayer = lines.reduce((a, b) => (a.line.length >= b.line.length ? a : b)).layer;
  const groundLayers = layers.map((l) => l.id);
  const { h, thickness } = heightBetween(board, signalLayer, groundLayers, opt.heightMm);
  const eps = opt.eps > 0 ? opt.eps : DEFAULT_EPS;

  // A via (or a through-hole ground pad) joins two layers only where ground copper touches it on both.
  const viaAt = new Map<number, { to: number; cost: number }[]>();
  const addVia = (from: number, to: number, cost: number) => {
    const list = viaAt.get(from);
    if (list) list.push({ to, cost });
    else viaAt.set(from, [{ to, cost }]);
  };
  // Every copper cell the via actually touches, not only the nearest. The drill leaves a
  // corner of the fanout track that is copper but cut off from the rest of it; linking only
  // that corner would never be reached from the pad.
  const cellsTouching = (copper: Uint8Array, at: Pt, radius: number): number[] => {
    const i0 = Math.max(0, Math.floor((at.x - radius - g.x0) / cell));
    const i1 = Math.min(g.nx - 1, Math.ceil((at.x + radius - g.x0) / cell));
    const j0 = Math.max(0, Math.floor((at.y - radius - g.y0) / cell));
    const j1 = Math.min(g.ny - 1, Math.ceil((at.y + radius - g.y0) / cell));
    const out: number[] = [];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const c = j * g.nx + i;
        if (copper[c] && dist(cellCentre(g, i, j), at) <= radius) out.push(c);
      }
    return out;
  };
  const link = (at: Pt, radius: number) => {
    const cells = layers.map((l) => cellsTouching(l.copper, at, radius));
    const [ix, iy] = [Math.round((at.x - g.x0) / cell - 0.5), Math.round((at.y - g.y0) / cell - 0.5)];
    const dc = inGrid(g, ix, iy) ? dMap[iy * g.nx + ix] : 0;
    for (let a = 0; a < layers.length; a++)
      for (let b = a + 1; b < layers.length; b++) {
        if (!cells[a].length || !cells[b].length) continue;
        const dz = Math.abs(layers[a].z - layers[b].z) || thickness;
        const cost = (dz * dc) / h;
        const closest = (list: number[]) => {
          let best = list[0];
          let bd = Infinity;
          for (const c of list) {
            const d = dist(cellCentre(g, c % g.nx, Math.floor(c / g.nx)), at);
            if (d < bd) {
              bd = d;
              best = c;
            }
          }
          return best;
        };
        const na = closest(cells[a]);
        const nb = closest(cells[b]);
        for (const ca of cells[a]) addVia(a * N + ca, b * N + nb, cost);
        for (const cb of cells[b]) addVia(b * N + cb, a * N + na, cost);
      }
  };
  for (const v of board.vias) if (nets.has(v.net)) link(v.at, v.diameter / 2 + 2 * cell);
  for (const p of board.pads) if (p.layer === MULTI_LAYER && p.net && nets.has(p.net)) link(p.at, Math.max(p.holeDiameter / 2, 0.3) + cell);
  yield tick;

  // Receiver end: the signal pad at the other end of the trace.
  const receiverPad =
    onSignal.filter((p) => p !== driverPad).sort((a, b) => dist(b.at, driverPad?.at ?? a.at) - dist(a.at, driverPad?.at ?? b.at))[0] ?? null;


  const node = (li: number, c: number) => li * N + c;
  // Connected ground copper, across layers through the vias (diagonal steps need both orthogonal
  // cells, so 4-connectivity is the same). A look-ahead goal on copper the search cannot reach made
  // it settle the whole board, phase by phase, before giving up.
  let compCache: Int32Array | null = null;
  const comp = (): Int32Array => {
    if (compCache) return compCache;
    const par = new Int32Array(layers.length * N);
    for (let i = 0; i < par.length; i++) par[i] = i;
    const find = (a: number) => {
      while (par[a] !== a) a = par[a] = par[par[a]];
      return a;
    };
    const join = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) par[ra] = rb;
    };
    for (let li = 0; li < layers.length; li++) {
      const cu = layers[li].copper;
      for (let y = 0; y < g.ny; y++)
        for (let x = 0; x < g.nx; x++) {
          const c = y * g.nx + x;
          if (!cu[c]) continue;
          if (x + 1 < g.nx && cu[c + 1]) join(li * N + c, li * N + c + 1);
          if (y + 1 < g.ny && cu[c + g.nx]) join(li * N + c, li * N + c + g.nx);
        }
    }
    for (const [from, list] of viaAt) for (const e of list) join(from, e.to);
    for (let i = 0; i < par.length; i++) par[i] = find(i);
    return (compCache = par);
  };
  const sigZ = board.stackup.copper.find((l) => l.id === signalLayer)?.z ?? 0;
  const pinLayer = driverPad && driverPad.layer !== MULTI_LAYER ? driverPad.layer : signalLayer;
  const pinZ = board.stackup.copper.find((l) => l.id === pinLayer)?.z ?? sigZ;
  const pinAt = driverPad?.at ?? tracks[0].a;
  // The reference is a plane on another layer, not the ground pad on the pin's own layer.
  // A scrap of top ground next to one pin used to become the reference (it is closer in z),
  // and the via the neighbouring pin closes through was then unreachable.
  const planeReach = PLANE_REACH_MM;
  const padReach = 1.5;
  let refLi = -1;
  let refDz = Infinity;
  const takeRef = (allowPinLayer: boolean, reach: number) => {
    for (let li = 0; li < layers.length; li++) {
      if (!allowPinLayer && layers[li].id === pinLayer) continue;
      if (nearestCell(g, layers[li].copper, pinAt, reach) < 0) continue;
      const dz = Math.abs(layers[li].z - pinZ);
      if (refLi < 0 || dz < refDz) {
        refDz = dz;
        refLi = li;
      }
    }
  };
  takeRef(false, planeReach);
  if (refLi < 0) takeRef(true, padReach);
  if (refLi < 0) refLi = 0;
  const topId = driverPad && driverPad.layer !== MULTI_LAYER ? driverPad.layer : signalLayer;
  const topLi = layers.findIndex((l) => l.id === topId);
  // Closure vias: every ground via that reaches the reference and touches a driver ground pad
  // (inside the pad counts; a track is not required). Cost is the reference path from under the
  // signal pin plus the top-copper path from the via to that pad. The cheapest starts the return,
  // and the next one too when it is within 1.5×.
  const closurePick = pickClosure(g, layers, refLi, topLi, startPads, driverPad?.at, board, node);
  const starts: number[] = [...closurePick.nodes];
  const bestLead = Math.min(...closurePick.cands.map((c) => c.cost), Infinity);
  const startPen = new Map(closurePick.cands.map((c) => [c.node, (c.cost - bestLead) * (1 + eps)] as const));
  if (!starts.length) {
    for (const pad of startPads)
      for (let li = 0; li < layers.length; li++) {
        if (pad.layer !== layers[li].id && pad.layer !== MULTI_LAYER) continue;
        for (const c of padCells(g, layers[li].copper, pad)) starts.push(node(li, c));
      }
  }
  if (!starts.length) {
    // No ground via or pad to start from: the driver end of the trace, on whichever layer has copper there.
    const p0 = driverPad?.at ?? tracks[0].a;
    for (let li = 0; li < layers.length; li++) {
      const c = nearestCell(g, layers[li].copper, p0, 1.5);
      if (c >= 0) starts.push(node(li, c));
    }
  }
  const endPt = receiverPad?.at ?? tracks[tracks.length - 1].b;
  const beginPt = driverPad?.at ?? tracks[0].a;
  // Vertices in order from the driver pin to the receiver pin. A single search to the far end would
  // skip a fold of the trace, since a later part of it is also at distance zero. Each vertex is a
  // goal, so the trace is followed and a gap is only the detour between the vertices it separates.
  // Every branch of the trace carries return current under it: the main run to the receiver,
  // then each other branch from its junction (a series resistor, a second load, a test point).
  // Only the run to the farthest non-passive pin was solved, so a trace ending in a resistor or
  // a coupling cap had most of its length without any return.
  const dedupe = (pts: Pt[]) => pts.filter((p, i, a) => i === 0 || dist(p, a[i - 1]) > cell);
  const branches = traceBranches(tracks, beginPt, receiverPad?.at).map(dedupe).filter((b) => b.length > 1);
  if (!branches.length) {
    const only = dedupe(orderTrace(tracks, beginPt, endPt));
    if (!only.length) only.push(endPt);
    if (dist(only[only.length - 1], endPt) > cell) only.push(endPt);
    branches.push(only);
  }

  const steps: [number, number][] = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  const gScore = new Float64Array((AHEAD + 1) * layers.length * N);
  gScore.fill(Infinity);
  const parent = new Int32Array((AHEAD + 1) * layers.length * N);
  parent.fill(-1);
  const touched: number[] = [];
  const wipe = () => {
    for (const id of touched) {
      gScore[id] = Infinity;
      parent[id] = -1;
    }
    touched.length = 0;
  };
  // The goal of a vertex is the copper cell nearest to it, not every cell within that distance:
  // a wide disk would let the path arrive on a different part of the trace.
  // The goal of a vertex is the copper cell nearest to it on each ground layer, not every cell
  // within that distance: a wide disk would let the path arrive on a different part of the trace.
  // Every layer whose nearest cell is about as close counts, so the search, which prices the
  // plane's distance from the signal, picks the layer. Taking only the overall nearest cell let a
  // tie go to the first layer (Top), and the return was forced up there.
  const goalsFor = (pt: Pt, maxDist: number, prefer?: number, stay: number[] = [], ahead = false): { nodes: Set<number>; slack: number } | null => {
    const near: { li: number; c: number; d: number }[] = [];
    // The look-ahead's wider reach only where a plane lies under the signal layer: on a 2-layer
    // board the vertex keeps its own reach, so a coplanar return is not pulled off the trace.
    const pz0 = prefer === undefined ? undefined : (board.stackup.copper.find((l) => l.id === prefer)?.z ?? sigZ);
    const wide = ahead && pz0 !== undefined && layers.some((l) => l.id !== prefer && Math.abs(l.z - pz0) <= 0.5);
    for (let li = 0; li < layers.length; li++) {
      const lim = wide ? Math.max(maxDist, AHEAD_REACH_MM) : maxDist;
      let found = -1;
      for (let rad = cell; found < 0 && rad / 2 <= lim + 1e-9; rad *= 2) found = nearestCell(g, layers[li].copper, pt, rad);
      if (found < 0) continue;
      const d = dist(cellCentre(g, found % g.nx, Math.floor(found / g.nx)), pt);
      if (d <= lim) near.push({ li, c: found, d });
    }
    if (!near.length) return null;
    // The return arrives on the plane nearest in z to the signal layer that has copper here: the
    // plane under a Top trace, not a pour 1.5 mm away. The search then has to find the ground via
    // that gets it there. Only with no other plane does the signal's own layer (coplanar) count.
    // A plane across thick dielectric (a 2-layer board's other side, 1.5 mm away) loses to the
    // coplanar pour beside the trace: there the pick is by separation, lateral or through the core.
    let pick = near;
    if (prefer !== undefined) {
      const pz = board.stackup.copper.find((l) => l.id === prefer)?.z ?? sigZ;
      const dzOf = (n: { li: number }) => Math.abs(layers[n.li].z - pz);
      const planes = near.filter((n) => layers[n.li].id !== prefer && dzOf(n) <= 0.5);
      if (planes.length) {
        const dzMin = Math.min(...planes.map(dzOf));
        pick = planes.filter((n) => dzOf(n) <= dzMin + 1e-6);
      } else {
        const sep = (n: { li: number; d: number }) => (layers[n.li].id === prefer ? n.d : Math.hypot(n.d, dzOf(n)));
        const sMin = Math.min(...near.map(sep));
        pick = near.filter((n) => sep(n) <= sMin + Math.max(0.25, 2 * cell));
      }
    }
    const bestD = Math.min(...pick.map((n) => n.d));
    // The plane the return is already on also ends this leg (when it has copper here and is not
    // the signal's own layer): forcing a hop onto a scrap of the nearer plane sent the return
    // to the nearest via and back. The cost charges the farther plane, so the search still hops
    // when the nearer plane is worth it.
    const keep = pick.filter((n) => n.d <= bestD + Math.max(0.25, 2 * cell));
    for (const n of near) if (stay.includes(n.li) && layers[n.li].id !== prefer && !keep.includes(n) && n.d <= Math.max(0.3, bestD + 2 * cell)) keep.push(n);
    // Looking ahead, the vertex is passed on any layer with copper near it and the cost of the legs
    // picks the plane: a goal limited to the plane nearest in z here sent the return to a far via
    // where that plane is cut further on. Only where a plane lies under the signal layer (within
    // 0.5 mm in z): on a 2-layer board the plane across the core is not the ideal the stretch cost
    // takes it for, and the pick above (by separation, coplanar first) stands.
    if (ahead && prefer !== undefined) {
      const pz = board.stackup.copper.find((l) => l.id === prefer)?.z ?? sigZ;
      if (near.some((n) => layers[n.li].id !== prefer && Math.abs(layers[n.li].z - pz) <= 0.5)) {
        keep.length = 0;
        keep.push(...near);
      } else {
        // Every plane whose return here is no farther from the signal than a coplanar return beside
        // it may end the leg; the signal's own layer only where that coplanar return is about the
        // nearest there is. A plane across the core stays out while coplanar copper is at hand.
        const sep = (n: { li: number; d: number }) => (layers[n.li].id === prefer ? n.d : Math.hypot(n.d, layers[n.li].z - pz));
        const cop = Math.min(...near.filter((n) => layers[n.li].id === prefer).map(sep), Infinity);
        const tol = Math.max(0.25, 2 * cell);
        const sMin = Math.min(...near.map(sep));
        for (const n of near) {
          if (keep.includes(n)) continue;
          if (layers[n.li].id === prefer ? cop <= sMin + tol : sep(n) <= cop + tol) keep.push(n);
        }
      }
    }
    const nodes = new Set<number>();
    for (const { li, c } of keep) {
      const at = cellCentre(g, c % g.nx, Math.floor(c / g.nx));
      const i0 = Math.max(0, Math.floor((at.x - cell - g.x0) / cell));
      const i1 = Math.min(g.nx - 1, Math.ceil((at.x + cell - g.x0) / cell));
      const j0 = Math.max(0, Math.floor((at.y - cell - g.y0) / cell));
      const j1 = Math.min(g.ny - 1, Math.ceil((at.y + cell - g.y0) / cell));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * g.nx + i;
          if (layers[li].copper[k] && dist(cellCentre(g, i, j), at) <= cell * 1.5) nodes.add(node(li, k));
        }
    }
    return nodes.size ? { nodes, slack: cell } : null;
  };

  let raw: Raw[] = [];
  const unreached: CostReport['unreached'] = [];
  const miss = (pts: Pt[]) => {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
    if (len > cell) unreached.push({ pts: pts.map((p) => ({ x: p.x, y: p.y })), lengthMm: len });
  };
  const raws: Raw[][] = [];
  let frontier = starts;
  // Where the return was at each vertex it reached: a later branch starts from its junction.
  const passed: { at: Pt; frontier: number[] }[] = [];
  // Per stretch of the trace: its signal layer's vertical penalty per ground layer. A return on a
  // plane farther from the signal layer than the nearest ground plane encloses (dz - dzMin) more
  // area per millimetre, so it costs that much more. Without this the search swapped planes for
  // free wherever a via sat on the trace (a Bottom trace returning on Top).
  const stretch = (sa: Pt, sb: Pt): Stretch => {
    const mid = { x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2 };
    const layer = project(lines, mid)?.line.layer ?? signalLayer;
    const z = board.stackup.copper.find((l) => l.id === layer)?.z ?? sigZ;
    const dzs = layers.map((l) => Math.abs(l.z - z));
    const dzMin = Math.min(...layers.map((l, li) => (l.id === layer ? Infinity : dzs[li])));
    const hh = Number.isFinite(dzMin) && dzMin > 0.01 ? dzMin : h;
    // Separation of the forward and return filaments, per layer: hypot(d, dz). The cost per mm is
    // the loop area beyond the ideal (the nearest plane right under the trace), over h.
    const dzl = layers.map((l, li) => (l.id === layer ? 0 : dzs[li]));
    const base = Number.isFinite(dzMin) ? dzMin : 0;
    return { sa, sb, h: hh, dzl, base };
  };
  // Index of the last vertex the return reached. A vertex in a gap is skipped, and the next
  // search is then costed against every stretch since, not only the last short one.
  for (const [bi, waypoints] of branches.entries()) {
  if (bi > 0) {
    let best: (typeof passed)[number] | undefined;
    for (const q of passed) if (!best || dist(q.at, waypoints[0]) < dist(best.at, waypoints[0])) best = q;
    // The junction was never reached, so neither is this branch.
    if (!best || dist(best.at, waypoints[0]) > 2) {
      miss(waypoints);
      continue;
    }
    frontier = best.frontier;
    raw = [];
  }
  let reached = 0;
  for (let wi = bi > 0 ? 1 : 0; wi < waypoints.length; wi++) {
    const wp = waypoints[wi];
    // Cost against these stretches only, so a later fold of the trace is not a free shortcut back to an earlier vertex.
    const segs = wi === 0
      ? [stretch(wp, waypoints[1] ?? wp)]
      : waypoints.slice(Math.min(reached, wi - 1), wi + 1).slice(1).map((p, k) => stretch(waypoints[Math.min(reached, wi - 1) + k], p));
    const costAt = stepCostOn(segs);
    // On copper, the return is the forward projection on the closest GND plane that covers it
    // (any plane is valid; nearer in z wins, so Bottom → Inner2 over Inner1). A gap falls through
    // to the search, whose cost also prefers the closer plane.
    if (wi > 0 && reached === wi - 1) {
      const prev = waypoints[wi - 1];
      const zOf = (id: number | undefined) => board.stackup.copper.find((l) => l.id === id)?.z ?? sigZ;
      // Layer of this stretch: the chain under the midpoint. Via junctions sit on two layers, so
      // projecting the endpoints alone would call a Bottom hop a Top hop and pick Inner1.
      const mid = { x: (prev.x + wp.x) / 2, y: (prev.y + wp.y) / 2 };
      const sigLayer = project(lines, mid)?.line.layer ?? project(lines, wp)?.line.layer;
      const z = zOf(sigLayer);
      let cover = -1;
      let coverZ = Infinity;
      const viaHop = hopBetweenVias(board, prev, wp);
      const nearestDz = Math.min(...layers.map((l) => Math.abs(l.z - z)));
      // Only the nearest plane may take the projection. A farther plane that happens to cover the
      // whole stretch is not the reference; a gap in the nearest plane goes to the search.
      const hasNear = (li: number) => nearestCell(g, layers[li].copper, mid, 1.0) >= 0;
      const planeDz = layers.map((l, li) => (l.id !== sigLayer && hasNear(li) ? Math.abs(l.z - z) : Infinity));
      const nearestPlane = Math.min(...planeDz);
      for (let li = 0; li < layers.length; li++) {
        if (Number.isFinite(nearestPlane) && planeDz[li] > nearestPlane + 1e-9) continue;
        const sheet = sheets.get(layers[li].id) ?? [];
        // Antipads at a via-to-via hop break the strict check. Only the plane nearest in z may then
        // cover it open; a farther plane must cover strictly, else the search keeps the return on
        // the trace's own layer around a slot. A single via end never opens cover.
        const on =
          segmentOnCopper(sheet, prev, wp) ||
          (viaHop && Math.abs(layers[li].z - z) <= nearestDz + 1e-9 && segmentOnCopperOpen(sheet, prev, wp));
        if (!on) continue;
        const dz = Math.abs(layers[li].z - z);
        if (dz < coverZ - 1e-9) {
          coverZ = dz;
          cover = li;
        }
      }
      // The projection is only valid on the plane the return is already on. Writing it onto another
      // plane changed layer with no via (a broken line in the overlay); the search finds the via.
      const onCover = cover >= 0 && frontier.some((f) => Math.floor(f / N) === cover);
      if (cover >= 0 && onCover) {
        const n = Math.max(1, Math.ceil(dist(prev, wp) / cell));
        for (let s = 1; s <= n; s++) {
          const p = { x: prev.x + ((wp.x - prev.x) * s) / n, y: prev.y + ((wp.y - prev.y) * s) / n };
          const last = raw[raw.length - 1];
          if (last && dist(last, p) < cell * 0.25) continue;
          raw.push({ x: p.x, y: p.y, layer: layers[cover].id, d: 0 });
        }
        // Via antipads clear the grid at wp; seed the next search from copper just before the hole.
        const inset = dist(prev, wp) > cell * 4
          ? { x: wp.x - ((wp.x - prev.x) / dist(prev, wp)) * cell * 3, y: wp.y - ((wp.y - prev.y) / dist(prev, wp)) * cell * 3 }
          : wp;
        let c = nearestCell(g, layers[cover].copper, inset, cell * 4);
        if (c < 0) c = nearestCell(g, layers[cover].copper, wp, cell * 8);
        if (c >= 0) frontier = [node(cover, c)];
        reached = wi;
        passed.push({ at: wp, frontier });
        continue;
      }
    }
    if (!frontier.length) break;
    // A vertex sitting in a gap (no ground within 0.3 mm) is not a stop: the detour is between the
    // grounded vertices on either side, and diving into the nearest dead-end cell makes a hairpin.
    const lastSeg = segs[segs.length - 1];
    const goalLayer = project(lines, { x: (lastSeg.sa.x + lastSeg.sb.x) / 2, y: (lastSeg.sa.y + lastSeg.sb.y) / 2 })?.line.layer;
    // The first vertex is the driver pin: the closure pick already chose its layer.
    // A signal via is a stop even though its antipad clears the plane round it: skipping it let
    // the next leg cut across the corner, scored against the nearest of several trace stretches.
    const sigVia = board.vias.find((v) => !!v.net && sameNet(v.net, signal) && dist(v.at, wp) < cell);
    const reach = wi === 0 || wi === waypoints.length - 1 ? 4 : sigVia ? Math.max(0.3, sigVia.diameter / 2 + 0.6) : 0.3;
    // Staying on the plane the return is on is allowed only where the nearer plane is a scrap
    // along this stretch (under half of it on copper): a solid nearer plane must take it.
    const prevWp = waypoints[Math.max(0, wi - 1)];
    const scrap = (li: number) => {
      const n = Math.max(2, Math.ceil(dist(prevWp, wp) / cell));
      let on = 0;
      for (let k = 0; k <= n; k++) {
        const q = { x: prevWp.x + ((wp.x - prevWp.x) * k) / n, y: prevWp.y + ((wp.y - prevWp.y) * k) / n };
        if (nearestCell(g, layers[li].copper, q, cell * 1.5) >= 0) on++;
      }
      return on / (n + 1) < 0.5;
    };
    const goalZ = board.stackup.copper.find((l) => l.id === goalLayer)?.z ?? sigZ;
    const nearer = layers.map((l, li) => li).filter((li) => layers[li].id !== goalLayer && Math.abs(layers[li].z - goalZ) <= 0.5);
    const onLayers = wi > 0 && nearer.length && nearer.every(scrap) ? [...new Set(frontier.map((f) => Math.floor(f / N)))] : [];
    // Look-ahead: the search runs on past this vertex through up to AHEAD more (phase k, costed
    // against the stretch to vertex wi + k) and only the leg to this vertex is kept. Solved alone,
    // a leg forced onto the plane nearest here dived to a far ground via where that plane is cut
    // further on, though another plane carried the return on. On a 2-layer board the goal is still
    // chosen by separation (goalsFor with `ahead`): a coplanar pour beside the trace beats the plane
    // across the core. Not at the driver pin (the closure pick chose its layer) nor at the last vertex.
    // One leg was not enough (0.1.129): a wrong plane chosen here can cost most on the stretch after next,
    // e.g. a Bottom stretch into a Top one whose only ground vias are either side of the signal
    // via, where the return stayed on the Bottom pour under the Top stretch.
    // Goal cells on copper joined to where this search starts; none, and there is no goal.
    const starts = new Set(frontier.map((f) => comp()[f]));
    const reachable = (gl: { nodes: Set<number>; slack: number } | null) => {
      if (!gl) return null;
      const nodes = new Set([...gl.nodes].filter((b) => starts.has(comp()[b])));
      return nodes.size ? { nodes, slack: gl.slack } : null;
    };
    const legs: { goal: { nodes: Set<number>; slack: number }; at: Pt; segs: ReturnType<typeof stretch>[] }[] = [];
    const layerOf = (a: Pt, b: Pt) => project(lines, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })?.line.layer;
    const ahead = wi > 0 && wi < waypoints.length - 1 && goalLayer !== undefined;
    if (ahead) {
      for (let k = 1; k <= AHEAD && wi + k < waypoints.length; k++) {
        const v = waypoints[wi + k];
        const u = waypoints[wi + k - 1];
        const lay = layerOf(u, v);
        if (lay === undefined) break;
        const nVia = board.vias.find((x) => !!x.net && sameNet(x.net, signal) && dist(x.at, v) < cell);
        const nReach = wi + k === waypoints.length - 1 ? 4 : nVia ? Math.max(0.3, nVia.diameter / 2 + 0.6) : 0.3;
        // The return may stay on the plane it arrives on where the nearer plane is a scrap along this
        // stretch, as the vertex's own search allows; which plane that is is not known yet.
        const lz = board.stackup.copper.find((l) => l.id === lay)?.z ?? sigZ;
        const nearerK = layers.map((_, li) => li).filter((li) => layers[li].id !== lay && Math.abs(layers[li].z - lz) <= 0.5);
        const scrapK = (li: number) => {
          const n = Math.max(2, Math.ceil(dist(u, v) / cell));
          let on = 0;
          for (let j = 0; j <= n; j++) if (nearestCell(g, layers[li].copper, { x: u.x + ((v.x - u.x) * j) / n, y: u.y + ((v.y - u.y) * j) / n }, cell * 1.5) >= 0) on++;
          return on / (n + 1) < 0.5;
        };
        const stayK = nearerK.length && nearerK.every(scrapK) ? layers.map((_, li) => li) : [];
        const goal = reachable(goalsFor(v, nReach, lay, stayK, true));
        if (!goal) break;
        legs.push({ goal, at: v, segs: [stretch(u, v)] });
      }
    }
    const plain = goalsFor(wp, reach, wi === 0 ? undefined : goalLayer, onLayers);
    const wide = legs.length ? reachable(goalsFor(wp, reach, goalLayer, onLayers, true)) : null;
    if (!plain) continue;
    const legCost = legs.map((l) => stepCostOn(l.segs));
    let hit = -1;
    // Phase-k nodes are offset by k * M. With no way on through every leg, fewer are tried, down to
    // a plain search.
    const M = layers.length * N;
    // A deep search that finds no way through every leg has still settled every phase it reached:
    // the best arrival at the goal of the last phase it got past is the answer at that depth, so
    // only a search that never left phase 0 is run again (as a plain search).
    const depths = wide ? [legs.length, 0] : [0];
    for (const deep of depths) {
    let maxPh = 0;
    const goal = deep ? wide! : plain;
    const goalOf = (ph: number) => (ph ? legs[ph - 1].goal : goal);
    const target = (ph: number) => (ph ? legs[ph - 1].at : wp);
    wipe();
    const heap = new Heap();
    const hOf = (id: number) => {
      const ph = Math.floor(id / M);
      const at = cellOf(g, id % N);
      return eps * Math.max(0, dist(at, target(ph)) - goalOf(ph).slack);
    };
    for (const s of frontier) {
      if (gScore[s] === Infinity) touched.push(s);
      // A closure via farther than the best starts behind by its longer lead (as a stretch of
      // return about h from the trace): free starts let the search take a via 6 mm from the pin.
      gScore[s] = wi === 0 ? (startPen.get(s) ?? 0) : 0;
      parent[s] = -1;
      heap.push(s, gScore[s] + hOf(s));
    }
    const relax = (from: number, to: number, ng: number) => {
      if (ng < gScore[to]) {
        if (gScore[to] === Infinity) touched.push(to);
        gScore[to] = ng;
        parent[to] = from;
        heap.push(to, ng + hOf(to));
      }
    };
    for (let n = 0; heap.size; n++) {
      if (n % 4096 === 0) yield tick;
      const [id, f] = heap.pop();
      if (f > gScore[id] + hOf(id) + 1e-9) continue;
      const ph = Math.floor(id / M);
      const base = id - ph * M;
      if (ph > maxPh) maxPh = ph;
      if (ph === deep && goalOf(ph).nodes.has(base)) {
        hit = id;
        break;
      }
      // Reaching a vertex's goal switches to the next phase at no cost.
      if (ph < deep && goalOf(ph).nodes.has(base)) relax(id, base + (ph + 1) * M, gScore[id]);
      const li = Math.floor(base / N);
      const c = base % N;
      const x = c % g.nx;
      const y = Math.floor(c / g.nx);
      const copper = layers[li].copper;
      const cost = ph ? legCost[ph - 1] : costAt;
      cost.from(cellCentre(g, x, y));
      for (const [dx, dy] of steps) {
        const qx = x + dx;
        const qy = y + dy;
        if (!inGrid(g, qx, qy)) continue;
        const nc = qy * g.nx + qx;
        if (!copper[nc]) continue;
        if (dx && dy && (!copper[y * g.nx + qx] || !copper[qy * g.nx + x])) continue;
        const step = Math.hypot(dx, dy) * cell;
        relax(id, node(li, nc) + ph * M, gScore[id] + step * eps + cost.step(li, cellCentre(g, qx, qy), step));
      }
      for (const e of viaAt.get(base) ?? []) relax(id, e.to + ph * M, gScore[id] + e.cost);
    }
    if (hit < 0 && deep && maxPh > 1) {
      const ph = maxPh - 1;
      let best = Infinity;
      for (const b of goalOf(ph).nodes) if (gScore[b + ph * M] < best) { best = gScore[b + ph * M]; hit = b + ph * M; }
    }
    if (hit >= 0) break;
    }
    if (hit < 0) continue;
    // Keep only the leg to this vertex: back up to where the path left phase 0.
    while (hit >= M) hit = parent[hit];
    reached = wi;
    const leg: Raw[] = [];
    for (let id = hit; id >= 0; id = parent[id]) {
      const c = id % N;
      const li = Math.floor(id / N);
      const p = cellCentre(g, c % g.nx, Math.floor(c / g.nx));
      leg.push({ x: p.x, y: p.y, layer: layers[li].id, d: dMap[c] });
    }
    leg.reverse();
    const skip = raw.length && dist(raw[raw.length - 1], leg[0]) < 1e-6 ? 1 : 0;
    for (let i = skip; i < leg.length; i++) raw.push(leg[i]);
    frontier = [hit];
    passed.push({ at: wp, frontier });
  }
  // A stop the search could not reach is skipped; the next one may be reached round a gap. When the
  // branch ends before its last stop, the rest of it has no return on this ground.
  if (reached < waypoints.length - 1) miss(waypoints.slice(reached));
  if (raw.length > 1) raws.push(raw);
  }
  const unreachedNote = (): CostReport['notes'] =>
    unreached.length
      ? [{ severity: 'error', kind: 'return-path', message: `${signal}: the ground copper does not join the two ends under ${unreached.reduce((s, u) => s + u.lengthMm, 0).toFixed(1)} mm of the trace, so no return is drawn there`, at: unreached[0].pts[0] }]
      : [];
  // Not even the start was reached: nothing is drawn, and the whole trace is unreached.
  if (!raws.length) return { traces: [], marks: [], vias: [], length: 0, notes: unreachedNote(), unreached };
  const drawns: PostResult[] = [];
  for (const [ri, raw] of raws.entries()) {
  // A later stop can sit in a dead-end pocket of the pour. The search is then forced in and back
  // out through the same cells: a 180 with no enclosed area. Dropping that loop leaves the path
  // that actually continues. A real detour goes around and does not come back through its entrance.
  // When entry and exit use different cells, dropRevisits misses it; collapseTightHairpins then
  // removes any ~180° fold whose span is under a few tens of mil.
  const sameLayer = (a: Raw, b: Raw) => a.layer === b.layer;
  // Dropping a bounce can leave the walk to that via and back on one layer: a hairpin again.
  let route = collapseTightHairpins(dropRevisits(dropBounces(collapseTightHairpins(dropRevisits(raw), HAIRPIN_SPAN_MM, sameLayer))), HAIRPIN_SPAN_MM, sameLayer);
  if (ri === 0 && closurePick.cands.length > 1) {
    let pick = closurePick.cands[0];
    for (const c of closurePick.cands) if (dist(cellOf(g, c.node % N), raw[0]) < dist(cellOf(g, pick.node % N), raw[0])) pick = c;
    if (closurePick.at && dist(pick.at, closurePick.at) > 1e-6) {
      closurePick.at = pick.at;
      closurePick.top = pick.top();
    }
  }
  if (ri === 0 && closurePick.top.length) {
    const dAt = (p: Pt) => {
      const i = Math.floor((p.x - g.x0) / cell);
      const j = Math.floor((p.y - g.y0) / cell);
      return inGrid(g, i, j) ? dMap[j * g.nx + i] : 1e3;
    };
    const head: Raw[] = closurePick.top.map((p) => ({ x: p.x, y: p.y, layer: closurePick.topLayer, d: dAt(p) }));
    const rest = route.length && dist(head[head.length - 1], route[0]) < cell ? route.slice(1) : route;
    route = [...head, ...rest];
  }

  const one = yield* post(route, lines, h, cell, sheets);
  if (closurePick.at) {
    const at = closurePick.at;
    one.vias = one.vias.filter((v) => dist(v.at, at) > 0.75);
  }
  drawns.push(one);
  }
  const drawn = {
    pts: drawns.flatMap((d) => d.pts),
    marks: drawns.flatMap((d) => d.marks),
    detours: drawns.flatMap((d) => d.detours),
    vias: drawns.flatMap((d) => d.vias),
  };
  const notes: CostReport['notes'] = [];
  const length = drawns.reduce((sum, d) => sum + d.pts.reduce((s, p, i) => (i ? s + dist(p, d.pts[i - 1]) : 0), 0), 0);
  if (drawn.pts.length) notes.push({ severity: 'ok', kind: 'return-length', message: `Return path ${length.toFixed(1)} mm`, at: drawn.pts[0] });
  const mil2 = (mm2: number) => mm2 / (MIL * MIL);
  for (const m of drawn.marks) {
    const area = `${m.area.toFixed(2)} mm² (${mil2(m.area).toFixed(0)} mil²)`;
    notes.push(
      m.kind === 'minor'
        ? { severity: 'ok', kind: 'minor-cut', message: `Minor cut: the trace crosses other copper, ${area}, under h² (${(h * h).toFixed(2)} mm²), so the return is drawn on the trace`, at: m.at }
        : { severity: 'error', kind: 'return-detour', message: `Detour over 9h²: extra loop area ${area}`, at: m.at },
    );
  }
  for (const det of drawn.detours)
    notes.push({ severity: 'warn', kind: 'return-detour', message: `Detour: extra loop area ${det.area.toFixed(2)} mm² (${mil2(det.area).toFixed(0)} mil²)`, at: det.at });
  const farVia = Math.max(3 * h, 1);
  for (const v of drawn.vias)
    notes.push({
      severity: v.distance <= farVia ? 'ok' : 'warn',
      kind: 'return-via',
      message: `Layer change through a ground via ${v.distance.toFixed(2)} mm from the trace`,
      at: v.at,
    });

  const layerOf = (p: Pt) => project(lines, p)?.line.layer ?? signalLayer;
  const traces: CostTrace[] = [];
  let run: { layer: number; detour: boolean; pts: Path } | null = null;
  // Pieces meet: a new piece starts where the last one ended, and at a layer change both end at
  // the centre of the via (or through-hole ground pad) that joins them. Split apart, the line
  // looked broken at every via and at every end of a detour.
  const joinAt = (a: Pt, b: Pt): Pt => {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    let best: Pt = mid;
    let bd = Math.max(1, dist(a, b));
    for (const v of board.vias) if (nets.has(v.net) && dist(v.at, mid) < bd) (best = v.at), (bd = dist(v.at, mid));
    for (const pd of board.pads) if (pd.layer === MULTI_LAYER && pd.net && nets.has(pd.net) && dist(pd.at, mid) < bd) (best = pd.at), (bd = dist(pd.at, mid));
    return best;
  };
  // A branch starts on the return already drawn: its search began at the raw frontier at the
  // junction, which the drawn line may have been snapped away from by up to a millimetre or two.
  const onDrawn = (p: Pt & { layer: number }): Pt | undefined => {
    let best: Pt | undefined;
    let bd = 2.5;
    for (const t of traces) {
      if (t.layer !== p.layer) continue;
      for (let i = 1; i < t.pts.length; i++) {
        const a = t.pts[i - 1];
        const b = t.pts[i];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const L = vx * vx + vy * vy;
        const u = L ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L)) : 0;
        const q = { x: a.x + u * vx, y: a.y + u * vy };
        if (dist(q, p) < bd) (bd = dist(q, p)), (best = q);
      }
    }
    return best;
  };
  for (const [di, d] of drawns.entries()) {
  if (run && run.pts.length > 1) traces.push({ layer: run.layer, signalLayer: layerOf(run.pts[0]), pts: straighten(run.pts, cell * 0.6), ...(run.detour ? { detour: true } : {}) });
  run = null;
  const first = d.tagged[0];
  const join = di > 0 && first ? onDrawn(first) : undefined;
  // The junction can lie on a side walk that was dropped from the earlier branch as a dead end. This
  // branch does use it, so it is drawn from where it leaves the line.
  if (di > 0 && first && !join) d.tagged.unshift(...sideWalk(raws.slice(0, di), first, onDrawn));
  if (join && first && dist(join, first) > 1e-4) run = { layer: first.layer, detour: first.detour, pts: [join] };
  for (const p of d.tagged) {
    if (!run || run.layer !== p.layer || run.detour !== p.detour) {
      const cur = run as { layer: number; detour: boolean; pts: Path } | null;
      const prev: Pt | undefined = cur ? cur.pts[cur.pts.length - 1] : undefined;
      let head: Pt | undefined = prev;
      if (run && prev && run.layer !== p.layer && dist(prev, p) < 3) {
        head = joinAt(prev, p);
        if (dist(head, prev) > 1e-4) run.pts.push(head);
      }
      if (run && run.pts.length > 1) traces.push({ layer: run.layer, signalLayer: layerOf(run.pts[0]), pts: straighten(run.pts, cell * 0.6), ...(run.detour ? { detour: true } : {}) });
      run = { layer: p.layer, detour: p.detour, pts: head && cur && (cur.layer === p.layer || dist(head, p) < 3) ? [head] : [] };
    }
    const last = run.pts[run.pts.length - 1];
    if (!last || dist(last, p) > 1e-4) run.pts.push(p);
  }
  }
  if (run && run.pts.length > 1) traces.push({ layer: run.layer, signalLayer: layerOf(run.pts[0]), pts: straighten(run.pts, cell * 0.6), ...(run.detour ? { detour: true } : {}) });
  notes.push(...unreachedNote());
  return { traces, marks: drawn.marks, vias: drawn.vias, length, notes, unreached, ...(closurePick.at ? { closureAt: closurePick.at } : {}) };
}

/** The part of an earlier branch's search path from the line already drawn out to `to`, in path order. */
function sideWalk(earlier: Raw[][], to: Pt & { layer: number }, onDrawn: (p: Pt & { layer: number }) => Pt | undefined): Tagged[] {
  let walk: Raw[] = [];
  let at = -1;
  let bd = 1;
  for (const raw of earlier)
    for (const [k, p] of raw.entries())
      if (p.layer === to.layer && dist(p, to) < bd) (bd = dist(p, to)), (walk = raw), (at = k);
  if (at < 0) return [];
  // Out along the walk that led here, or back along the one that left it: the shorter.
  const follow = (step: 1 | -1): Tagged[] | null => {
    const out: Tagged[] = [];
    for (let k = at; k >= 0 && k < walk.length; k += step) {
      const p = walk[k];
      const join = onDrawn(p);
      out.unshift({ x: p.x, y: p.y, layer: p.layer, detour: false });
      if (join && dist(join, p) <= 0.5) return [{ ...join, layer: p.layer, detour: false }, ...out];
    }
    return null;
  };
  const a = follow(-1);
  const b = follow(1);
  return (a && b ? (a.length <= b.length ? a : b) : a ?? b) ?? [];
}

/**
 * Drops a step through a via onto another layer and straight back (a cell or two on the other
 * layer, then the same layer again): it carries no current anywhere, but drew as a piece of line
 * and a pair of layer changes at one via.
 */
export function dropBounces<T extends Pt & { layer: number }>(route: T[]): T[] {
  let out = route;
  for (let changed = true; changed; ) {
    changed = false;
    const runs: [number, number][] = [];
    for (let i = 0; i < out.length; ) {
      let j = i;
      while (j < out.length && out[j].layer === out[i].layer) j++;
      runs.push([i, j]);
      i = j;
    }
    // A bounce is one or more short runs huddled at one spot (a via the search stepped through
    // and back, possibly via several layers) between two runs on the same layer.
    outer: for (let r = 1; r < runs.length - 1; r++) {
      const a = runs[r][0];
      const before = out[runs[r - 1][1] - 1];
      for (let s = r; s < runs.length - 1; s++) {
        const [sa, sb] = runs[s];
        let span = 0;
        for (let k = sa; k < sb; k++) span = Math.max(span, dist(out[a], out[k]));
        if (sb - sa > 3 || span > 1) break;
        const after = out[runs[s + 1][0]];
        if (before.layer === after.layer && dist(before, after) <= 1.5) {
          out = [...out.slice(0, a), ...out.slice(sb)];
          changed = true;
          break outer;
        }
      }
    }
  }
  return out;
}

function cellOf(g: Grid, c: number): Pt {
  return cellCentre(g, c % g.nx, Math.floor(c / g.nx));
}

interface Tagged extends Pt {
  layer: number;
  detour: boolean;
}

interface PostResult {
  pts: Path;
  tagged: Tagged[];
  marks: CostMark[];
  detours: { at: Pt; area: number }[];
  vias: CostVia[];
}

function* post(
  raw: Raw[],
  lines: Line[],
  h: number,
  cell: number,
  sheets: Map<number, Paths>,
): Steps<PostResult> {
  // Projecting a long route onto the trace takes hundreds of ms on a large net: tick as it goes.
  const tick = ticker('return path', 64);
  // On the projected trace: the seeded cells. Anything past one cell has left it.
  const left = (d: number) => d > cell * 1.25;
  const tagged: Tagged[] = [];
  const marks: CostMark[] = [];
  const detours: { at: Pt; area: number }[] = [];
  const vias: CostVia[] = [];
  const h2 = h * h;
  let i = 0;
  while (i < raw.length) {
    yield* tick.tick();
    if (!left(raw[i].d)) {
      tagged.push({ ...raw[i], detour: false });
      i++;
      continue;
    }
    let j = i;
    while (j < raw.length && left(raw[j].d) && raw[j].layer === raw[i].layer) j++;
    const back = i > 0 && j < raw.length && raw[i - 1].layer === raw[i].layer && raw[j].layer === raw[i].layer;
    const arc = back ? signalArc(lines, raw[i - 1], raw[j]) : null;
    const sheet = sheets.get(raw[i].layer) ?? [];
    // The projection is the trace centreline. Where that centreline lies on copper the return is
    // the centreline, even when a void reaches into the trace width. A detour is recorded only
    // when the centreline itself leaves the copper.
    const blocked = arc !== null && !pathOnCopper(sheet, arc);
    if (back && arc && !blocked) {
      for (const p of arc) {
        const last = tagged[tagged.length - 1];
        if (!last || dist(last, p) > cell * 0.4) tagged.push({ ...p, layer: raw[i].layer, detour: false });
      }
      i = j;
      continue;
    }
    // One gap used to mark the whole arc as off this sheet, so the search path stayed beside
    // the plane for the rest of the track. A sample goes back to the centreline only when that
    // centreline lies on this same sheet. Another layer's plane is not a reason to drop a
    // coplanar walk, such as the path into a ground pin. A sample that leaves this sheet stays
    // a detour.
    const coverOf = (foot: Pt): { layer: number; at: Pt } | null =>
      pointInPaths(foot, sheet) ? { layer: raw[i].layer, at: foot } : null;
    const emit = (p: Pt, layer: number) => {
      const last = tagged[tagged.length - 1];
      if (!last || last.layer !== layer || dist(last, p) > cell * 0.4) tagged.push({ x: p.x, y: p.y, layer, detour: false });
    };
    const markOff = (pts: Raw[], at: Pt) => {
      let area = 0;
      for (let t = 0; t < pts.length - 1; t++) area += dist(pts[t], pts[t + 1]) * 0.5 * (pts[t].d + pts[t + 1].d);
      let peak = pts[0];
      for (const p of pts) if (p.d > peak.d) peak = p;
      const detour = area >= h2;
      if (area >= 9 * h2) marks.push({ at: peak, kind: 'flagged', area });
      else if (area >= h2) detours.push({ at: peak, area });
      else if (area > 0) marks.push({ at: at, kind: 'minor', area });
      for (const p of pts) tagged.push({ ...p, detour });
    };
    if (arc && arc.length > 1) {
      const pl = new Polyline(arc);
      const step = Math.max(0.05, cell);
      const n = Math.max(1, Math.ceil(pl.length / step));
      const spans: { on: boolean; s0: number; s1: number }[] = [];
      for (let k = 0; k <= n; k++) {
        yield* tick.tick();
        const s = (pl.length * k) / n;
        const on = coverOf(pl.at(s)) !== null;
        const last = spans[spans.length - 1];
        if (last && last.on === on) last.s1 = s;
        else spans.push({ on, s0: s, s1: s });
      }
      // In path order: sorting by the foot scrambled a detour that goes out and comes back (its
      // far end became the last point, and the walk back was lost: a broken line).
      const placed: { p: Raw; s: number }[] = [];
      for (const p of raw.slice(i, j)) {
        yield* tick.tick();
        placed.push({ p, s: pl.project(p) });
      }
      let offFrom = 0;
      for (const span of spans) {
        if (span.on) {
          const layer = raw[i].layer;
          const m = Math.max(1, Math.ceil((span.s1 - span.s0) / (cell * 2)));
          for (let t = 0; t <= m; t++) emit(pl.at(span.s0 + ((span.s1 - span.s0) * t) / m), layer);
        } else {
          const ks = placed.flatMap((r, k) => (r.s >= span.s0 - step && r.s <= span.s1 + step ? [k] : []));
          let pts: Raw[] = [];
          if (ks.length) {
            // From where the walk leaves the centreline to where it is back on it: the walk back can
            // run beside a stretch whose centreline is on copper, and cutting it there left the far
            // end of the detour hanging (a broken line).
            const nearest = (to: Pt, k0: number, k1: number) => {
              let best = k0;
              for (let k = k0; k <= k1; k++) if (dist(placed[k].p, to) < dist(placed[best].p, to)) best = k;
              return best;
            };
            const a = nearest(pl.at(span.s0), offFrom, Math.min(...ks));
            const b = nearest(pl.at(span.s1), Math.max(...ks), placed.length - 1);
            pts = placed.slice(a, b + 1).map((r) => r.p);
            offFrom = b;
          }
          if (pts.length) markOff(pts, pl.at((span.s0 + span.s1) / 2));
        }
      }
    } else {
      // No centreline arc: the run does not rejoin the trace. Snap it back only when the
      // feet travel along the trace. A run that projects to one point is the path arriving
      // at the trace, and collapsing it would erase that path. A tail that leaves the sheet
      // is not drawn on: it does not rejoin, so it is not a second detour.
      const pts = raw.slice(i, j);
      const on: Pt[] = [];
      // The centreline stands in for the walk only where the whole of it lies on this sheet, with no
      // jump from one foot to the next across a gap. Snapping the covered feet and dropping the
      // rest erased a way round of 40 mm, and the stretch it went round looked clean.
      let whole = true;
      for (const p of pts) {
        yield* tick.tick();
        const hit = project(lines, p);
        const foot = hit ? hit.line.line.at(hit.s) : null;
        const cover = foot ? coverOf(foot) : null;
        if (!cover) {
          whole = false;
          continue;
        }
        const last = on[on.length - 1];
        if (last && dist(last, cover.at) > 2 * cell) {
          const between = signalArc(lines, last, cover.at);
          if (!between || !pathOnCopper(sheet, between)) whole = false;
        }
        on.push(cover.at);
      }
      let span = 0;
      for (let t = 1; t < on.length; t++) span = Math.max(span, dist(on[0], on[t]));
      // A run that starts or ends at a layer change is the lead from the ground via to the trace.
      // Snapping it onto the trace moved the drawn layer change away from the via.
      const lead = (i > 0 && raw[i - 1].layer !== raw[i].layer) || (j < raw.length && raw[j].layer !== raw[j - 1].layer);
      if (span > cell && whole && !lead) for (const p of on) emit(p, raw[i].layer);
      else for (const p of pts) tagged.push({ ...p, detour: false });
    }
    i = j;
  }
  for (let k = 1; k < raw.length; k++)
    if (raw[k].layer !== raw[k - 1].layer) vias.push({ at: raw[k], fromLayer: raw[k - 1].layer, toLayer: raw[k].layer, distance: raw[k].d });
  return { pts: tagged, tagged, marks, detours, vias };
}
