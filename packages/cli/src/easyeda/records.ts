// EasyEDA Pro document lines → uniform records.
// Two encodings exist:
//   array form (older .epcb/.efoo):   ["LINE","e1",0,"CLK",1,100,200,400,200,10,0]
//   object form (current source):     {"type":"LINE","id":"e1","ticket":1}||{"netName":"CLK",...}|
// Array lines are mapped onto the object form's field names so one builder handles both.

export type Rec = { type: string; id: string; [k: string]: unknown };

export const ARRAY_FIELDS: Record<string, string[]> = {
  DOCTYPE: ['docType'],
  LAYER: ['id', 'layerType', 'layerName', 'status'],
  // Real exports put a constant (always 1) after isKeepIsland; that field is not a zIndex.
  LAYER_PHYS: ['id', 'material', 'thickness', 'permittivity', 'lossTangent', 'isKeepIsland'],
  NET: ['id', 'netType'],
  LINE: ['id', 'groupId', 'netName', 'layerId', 'startX', 'startY', 'endX', 'endY', 'width'],
  ARC: ['id', 'groupId', 'netName', 'layerId', 'startX', 'startY', 'endX', 'endY', 'angle', 'width'],
  VIA: ['id', 'groupId', 'netName', 'ruleName', 'centerX', 'centerY', 'holeDiameter', 'viaDiameter', 'viaType'],
  PAD: ['id', 'groupId', 'netName', 'layerId', 'num', 'centerX', 'centerY', 'padAngle', 'hole', 'defaultPad', 'specialPad', 'padOffsetX', 'padOffsetY', 'relativeAngle', 'plated'],
  POUR: ['id', 'groupId', 'netName', 'layerId', 'width', 'name', 'order', 'path', 'pourType', 'keepIsland'],
  POURED: ['id', 'targetId', 'strokeWidth', 'fill', 'path'],
  FILL: ['id', 'groupId', 'netName', 'layerId', 'width', 'fillStyle', 'path'],
  REGION: ['id', 'groupId', 'layerId', 'width', 'prohibitType', 'path'],
  POLY: ['id', 'groupId', 'netName', 'layerId', 'width', 'path'],
  COMPONENT: ['id', 'groupId', 'layerId', 'positionX', 'positionY', 'angle', 'attrs'],
  PAD_NET: ['id', 'padNum', 'padNet', 'padId'],
};

function fromArray(arr: unknown[]): Rec | null {
  const type = arr[0];
  if (typeof type !== 'string') return null;
  const rest = arr.slice(1);
  if (type === 'ATTR') {
    // Seen both as [id, group, parent, layer, x, y, key, value, ...] and [id, group, parent, layer, key, value, ...],
    // and in an .epro's symbols as [id, parent, key, value, x, y, ...] (no group, no layer, no key after x, y).
    const withPos = typeof rest[4] !== 'string';
    if (withPos && typeof rest[2] === 'string' && typeof rest[6] !== 'string')
      return { type, id: String(rest[0]), parentId: rest[1], layerId: undefined, key: rest[2], value: rest[3] };
    return { type, id: String(rest[0]), parentId: rest[2], layerId: rest[3], key: withPos ? rest[6] : rest[4], value: withPos ? rest[7] : rest[5] };
  }
  if (type === 'HEAD') return { type, id: '', ...(rest[0] as object) };
  const fields = ARRAY_FIELDS[type];
  if (!fields) return { type, id: String(rest[0] ?? ''), raw: rest };
  const rec: Rec = { type, id: '' };
  fields.forEach((f, i) => (rec[f] = rest[i]));
  rec.id = String(rec.id ?? '');
  if (type === 'POUR' && typeof rec.netName !== 'string') return pourFallback(rest);
  return rec;
}

/** Tolerate POUR variants that carry extra leading fields (partition, zIndex, locked). */
function pourFallback(rest: unknown[]): Rec {
  const netIdx = rest.findIndex((v, i) => i > 0 && typeof v === 'string');
  const pathIdx = rest.findIndex((v) => Array.isArray(v) && (Array.isArray(v[0]) || typeof v[0] === 'number'));
  return {
    type: 'POUR',
    id: String(rest[0]),
    netName: rest[netIdx],
    layerId: rest[netIdx + 1],
    name: rest.slice(netIdx + 1).find((v) => typeof v === 'string') ?? '',
    order: rest[pathIdx - 1],
    path: rest[pathIdx],
  };
}

function parseLoose(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    // Documentation samples (and some exports) leave trailing commas in objects.
    return JSON.parse(json.replace(/,\s*([}\]])/g, '$1'));
  }
}

/** REGION prohibit types as words (current object form) → the numbers of the array form. */
const PROHIBIT_WORDS: Record<string, number> = { COMPONENT: 2, TRACK: 5, FILL: 6, COPPER: 7, PLANE: 8 };

/**
 * Object-form differences from the array form (editor 3.2, .epro2): compound ids such as
 * ["LAYER",1] or ["PAD_NET","<component>","<pad>",…], `use` instead of a status bit, component
 * `x`/`y`, prohibit types as words, and every fill region of a pour nested in one POURED record.
 */
function fromObject(r: Rec): Rec[] {
  const key = r.id.startsWith('[') ? (parseLoose(r.id) as unknown[]) : null;
  if (key) r.id = String(key[1] ?? '');
  if (r.type === 'LAYER' && typeof r.use === 'boolean' && r.status === undefined) r.status = r.use ? 1 : 0;
  if (r.type === 'PAD_NET' && key) r.padNum ??= key[2];
  if (r.type === 'COMPONENT') {
    r.positionX ??= r.x;
    r.positionY ??= r.y;
  }
  if (r.type === 'PAD') {
    const pad = r.defaultPad as { padType?: string; width?: number; height?: number; path?: unknown } | null;
    if (pad && !Array.isArray(pad) && typeof pad === 'object')
      r.defaultPad = pad.padType === 'POLYGON' || pad.padType === 'POLY' ? [pad.padType, pad.path] : [pad.padType, pad.width, pad.height];
    const hole = r.hole as { holeType?: string; width?: number; height?: number } | null;
    if (hole && !Array.isArray(hole) && typeof hole === 'object') r.hole = [hole.holeType, hole.width, hole.height];
  }
  if (r.type === 'REGION' && Array.isArray(r.prohibitType))
    r.prohibitType = (r.prohibitType as unknown[]).map((t) => (typeof t === 'string' ? (PROHIBIT_WORDS[t] ?? t) : t));
  if (r.type === 'POURED' && Array.isArray(r.pourFill))
    return (r.pourFill as Record<string, unknown>[]).map((f, i) => ({ type: 'POURED', id: `${r.id}#${i}`, targetId: r.id, strokeWidth: f.strokeWidth, fill: f.fill, path: f.path }));
  return [r];
}

export function parseRecords(text: string): Rec[] {
  const out: Rec[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('[')) {
      const r = fromArray(parseLoose(line) as unknown[]);
      if (r) out.push(r);
    } else if (line.startsWith('{')) {
      const sep = line.indexOf('||');
      const head = parseLoose(sep >= 0 ? line.slice(0, sep) : line) as { type: string; id?: unknown };
      let body = sep >= 0 ? line.slice(sep + 2).trim() : '';
      if (body.endsWith('|')) body = body.slice(0, -1);
      const payload = body ? (parseLoose(body) as object) : {};
      out.push(...fromObject({ ...payload, type: head.type, id: String(head.id ?? '') }));
    }
  }
  return out;
}
