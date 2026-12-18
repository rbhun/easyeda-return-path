// Audit tool: runs the HF analysis and score exactly as the extension does, for one or many nets,
// and renders a zoomed per-net picture (ground copper per layer, signal, ground vias, the solved
// return coloured by layer) so a person can check the path against the copper.
//
//   npx tsx src/audit.ts <board.epro> --net SWDIO,SWO --driver U12 --out out/audit
//   npx tsx src/audit.ts <board.epro> --all --out out/audit       (every HF candidate)
//
// Drivers are picked by core's pickDrivers and each net is scored by scoreNet, as the extension
// does. --chokes (on by default with --all; --no-chokes turns it off) then runs assignChokes over
// every net checked, as the extension does over its saved checks, and prints the score without the
// choke deductions beside it. For a net below Good, each of its largest deductions gets a fix tried
// on a copy of the board (core fixGains, as the extension does) and the score with it is printed;
// --no-fixes skips that.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Resvg } from '@resvg/resvg-js';
import { assignChokes, chokeBreakdown, fixGains, guessDrive, guessEdge, hfCandidates, isGroundNet, MULTI_LAYER, pickDrivers, pointsOf, resolveNet, scoreNet, type Analysis, type Board, type NetCheck, type Paths, type Pt } from '@returnpath/core';
import { loadBoard } from './easyeda/load.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    net: { type: 'string' },
    all: { type: 'boolean' },
    driver: { type: 'string' },
    out: { type: 'string', default: 'out/audit' },
    margin: { type: 'string', default: '3' },
    'no-png': { type: 'boolean' },
    json: { type: 'boolean' },
    chokes: { type: 'boolean' },
    'no-chokes': { type: 'boolean' },
    'no-fixes': { type: 'boolean' },
  },
});
const file = positionals[0];
if (!file) {
  console.error('usage: audit <board> (--net A,B | --all) [--driver U1] [--chokes | --no-chokes] [--no-fixes] [--out dir]');
  process.exit(1);
}
const board = loadBoard(file);
const nets = values.all ? hfCandidates(board).map((c) => c.net) : (values.net ?? '').split(',').map((s) => resolveNet(board, s.trim())).filter(Boolean);
mkdirSync(values.out!, { recursive: true });


function pathD(paths: Paths, flip: (p: Pt) => Pt): string {
  return paths.map((r) => r.map((p, i) => { const q = flip(p); return `${i ? 'L' : 'M'}${q.x.toFixed(3)},${q.y.toFixed(3)}`; }).join('') + 'Z').join('');
}

function render(b: Board, an: Analysis, check: NetCheck, points: string): string {
  const own = b.tracks.filter((t) => t.net === an.net);
  const pts = [...own.flatMap((t) => [t.a, t.b]), ...an.returnPath.traces.flatMap((t) => t.pts)];
  const m = Number(values.margin);
  const minX = Math.min(...pts.map((p) => p.x)) - m, maxX = Math.max(...pts.map((p) => p.x)) + m;
  const minY = Math.min(...pts.map((p) => p.y)) - m, maxY = Math.max(...pts.map((p) => p.y)) + m;
  const W = maxX - minX, H = maxY - minY;
  const layers = b.stackup.copper;
  const scale = Math.min(50, 2400 / W);
  const sw = 1 / scale;
  const head = 70 / scale;
  const panelH = H + 16 * sw;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${(W * scale).toFixed(0)}" height="${((head + panelH * layers.length) * scale).toFixed(0)}" viewBox="0 0 ${W.toFixed(3)} ${(head + panelH * layers.length).toFixed(3)}">`);
  out.push(`<rect x="0" y="0" width="${W}" height="${head + panelH * layers.length}" fill="#0b0f18"/>`);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  out.push(`<text x="${4 * sw}" y="${20 * sw}" fill="#fff" font-size="${15 * sw}" font-family="sans-serif">${esc(`${an.net}: ${check.score}/100 ${check.status}`)}</text>`);
  out.push(`<text x="${4 * sw}" y="${40 * sw}" fill="#ddd" font-size="${11 * sw}" font-family="sans-serif">${esc(points || 'no deductions')}</text>`);
  out.push(`<text x="${4 * sw}" y="${58 * sw}" fill="#999" font-size="${10 * sw}" font-family="sans-serif">One panel per copper layer: GND copper (blue), signal on this layer (yellow, thin; other layers grey dotted), return on this layer (thick magenta, dashed = detour), white ring GND via, red ring return layer change</text>`);
  layers.forEach((layer, k) => {
    const oy = head + k * panelH;
    const flip = (p: Pt) => ({ x: p.x - minX, y: oy + 16 * sw + (maxY - p.y) });
    out.push(`<text x="${4 * sw}" y="${oy + 12 * sw}" fill="#8cf" font-size="${11 * sw}" font-family="sans-serif">${esc(layer.name)}</text>`);
    out.push(`<clipPath id="c${k}"><rect x="0" y="${oy + 16 * sw}" width="${W}" height="${H}"/></clipPath>`);
    out.push(`<rect x="0" y="${oy + 16 * sw}" width="${W}" height="${H}" fill="#0e1422" stroke="#334" stroke-width="${sw}"/>`);
    out.push(`<g clip-path="url(#c${k})">`);
    const lc = an.refCopper.get(layer.id);
    if (lc)
      for (const [net, paths] of lc.byNet) {
        const gnd = isGroundNet(net);
        out.push(`<path d="${pathD(paths, flip)}" fill="${gnd ? '#2a58c8' : '#6a4a20'}" fill-opacity="${gnd ? 0.45 : 0.3}" fill-rule="evenodd"/>`);
      }
    for (const p of b.pads) {
      if (p.at.x < minX || p.at.x > maxX || p.at.y < minY || p.at.y > maxY || !p.shape.length) continue;
      if (p.layer !== layer.id && p.layer !== MULTI_LAYER) continue;
      const gnd = p.net && isGroundNet(p.net);
      out.push(`<path d="${pathD(p.shape, flip)}" fill="${p.net === an.net ? '#ffe000' : gnd ? '#3c8' : '#777'}" fill-opacity="0.5"/>`);
    }
    for (const t of b.tracks) {
      if (t.layer !== layer.id || t.net === an.net) continue;
      const a = flip(t.a), c = flip(t.b);
      if (Math.max(t.a.x, t.b.x) < minX || Math.min(t.a.x, t.b.x) > maxX || Math.max(t.a.y, t.b.y) < minY || Math.min(t.a.y, t.b.y) > maxY) continue;
      out.push(`<line x1="${a.x}" y1="${a.y}" x2="${c.x}" y2="${c.y}" stroke="${isGroundNet(t.net) ? '#3c8' : '#555'}" stroke-width="${t.width}" stroke-linecap="round" stroke-opacity="0.7"/>`);
    }
    for (const t of own) {
      const a = flip(t.a), c = flip(t.b);
      const here = t.layer === layer.id;
      out.push(`<line x1="${a.x}" y1="${a.y}" x2="${c.x}" y2="${c.y}" stroke="${here ? '#ffe000' : '#aaa'}" stroke-width="${here ? t.width : 1.5 * sw}" ${here ? '' : `stroke-dasharray="${2 * sw},${3 * sw}"`} stroke-linecap="round" stroke-opacity="${here ? 0.6 : 0.8}"/>`);
    }
    for (const v of b.vias) {
      if (v.at.x < minX || v.at.x > maxX || v.at.y < minY || v.at.y > maxY) continue;
      const q = flip(v.at);
      const col = v.net === an.net ? '#ffe000' : isGroundNet(v.net) ? '#ffffff' : '#777';
      out.push(`<circle cx="${q.x}" cy="${q.y}" r="${v.diameter / 2}" fill="none" stroke="${col}" stroke-width="${1.5 * sw}"/>`);
    }
    for (const t of an.returnPath.traces) {
      if (t.layer !== layer.id) continue;
      const d = t.pts.map((p, i) => { const q = flip(p); return `${i ? 'L' : 'M'}${q.x.toFixed(3)},${q.y.toFixed(3)}`; }).join('');
      out.push(`<path d="${d}" fill="none" stroke="#ff30ff" stroke-width="${3.5 * sw}" stroke-linejoin="round" ${t.detour ? `stroke-dasharray="${6 * sw},${3 * sw}"` : ''}/>`);
    }
    for (const tr of an.returnPath.transitions) {
      if (tr.fromLayer !== layer.id && tr.toLayer !== layer.id) continue;
      const q = flip(tr.at);
      out.push(`<circle cx="${q.x}" cy="${q.y}" r="${6 * sw}" fill="none" stroke="#ff3030" stroke-width="${2.5 * sw}"/>`);
    }
    for (const j of an.returnPath.jumps) {
      const a = flip(j.from), c = flip(j.to);
      out.push(`<line x1="${a.x}" y1="${a.y}" x2="${c.x}" y2="${c.y}" stroke="#fff" stroke-width="${1.5 * sw}" stroke-dasharray="${4 * sw},${3 * sw}"/>`);
      out.push(`<circle cx="${c.x}" cy="${c.y}" r="${4 * sw}" fill="none" stroke="#fff" stroke-width="${sw}"/>`);
    }
    for (const c of b.components) {
      if (c.at.x < minX || c.at.x > maxX || c.at.y < minY || c.at.y > maxY) continue;
      const q = flip(c.at);
      out.push(`<text x="${q.x}" y="${q.y}" fill="#ccc" font-size="${10 * sw}" font-family="sans-serif">${c.designator}</text>`);
    }
    out.push('</g>');
  });
  out.push('</svg>');
  return out.join('\n');
}

const chokes = values['no-chokes'] ? false : values.chokes ?? !!values.all;
const solved: { net: string; drivers: string[]; source: string; an: Analysis; check: NetCheck; ms: number }[] = [];
for (const net of nets) {
  const pick = pickDrivers(board, net, values.driver?.split(',').map((d) => d.trim()).filter(Boolean));
  if (pick.rejected) console.error(`${net}: --driver ${pick.rejected.join(',')} has no pad on the net; using ${pick.drivers.join(',') || 'none'} (${pick.source})`);
  const t0 = Date.now();
  try {
    const props = { drivers: pick.drivers, edge: guessEdge(net), drive: guessDrive(board, net) };
    const scored = scoreNet(board, net, props, {}, { timeBudgetMs: 120_000 });
    const { analysis: an } = scored;
    const fixes = values['no-fixes'] ? [] : fixGains(board, net, props, scored, {}, {}, { timeBudgetMs: 600_000 });
    const check = fixes.length ? { ...scored.check, fixes } : scored.check;
    solved.push({ net, drivers: pick.drivers, source: pick.source, an, check, ms: Date.now() - t0 });
  } catch (e) {
    console.log(`${net}\tERROR ${(e as Error).message}`);
  }
}
// Choke points join the returns of several nets, so they are found once every net is checked.
if (chokes) {
  const all = assignChokes(board, solved.map((s) => s.check));
  solved.forEach((s, i) => (s.check = all[i]));
}
const rows: unknown[] = [];
for (const { net, drivers, source, an, check, ms } of solved) {
  const points = pointsOf(check).map((p) => `-${p.points} ${p.text}`).join('; ');
  const layersUsed = [...new Set(an.returnPath.traces.map((t) => t.layer))].join('/');
  const k = chokeBreakdown(check);
  const alone = k.chokePoints.length ? ` (${k.scoreWithoutChokes} without chokes)` : '';
  const fixed = (check.fixes ?? []).map((f) => (f.kind === 'all' ? `all fixes → ${f.score}` : `${f.text} → ${f.score}`)).join('; ');
  console.log(`${net}\t${check.score}${alone}\tdriver ${drivers.join(',') || '-'} (${source})\ttraces ${an.returnPath.traces.length}\tlayers ${layersUsed}\tvias ${an.returnPath.transitions.length}\t${ms}ms\t${points}${fixed ? `\tfixes: ${fixed}` : ''}`);
  rows.push({ net, score: check.score, ...k, fixes: check.fixes ?? [], drivers, driverSource: source, points: pointsOf(check), traces: an.returnPath.traces.map((t) => ({ layer: t.layer, detour: !!t.detour, pts: t.pts.length, from: t.pts[0], to: t.pts[t.pts.length - 1] })), transitions: an.returnPath.transitions });
  const svg = render(board, an, check, points);
  const base = join(values.out!, net.replace(/\W+/g, '_'));
  writeFileSync(`${base}.svg`, svg);
  if (!values['no-png']) writeFileSync(`${base}.png`, new Resvg(svg).render().asPng());
}
if (values.json) writeFileSync(join(values.out!, 'audit.json'), JSON.stringify(rows, null, 2));
