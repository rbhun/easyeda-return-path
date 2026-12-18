import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeNet, checkReturn, difference, dist, distPointSeg, pointInPaths, rect, strokePath, type Board, type Pad, type Path, type Pt, type Track } from '../src/index.js';
import { collapseTightHairpins, HAIRPIN_SPAN_MM } from '../src/returncost.js';

// Two-layer, h = 1.6 mm. The return is the least loop area, so it follows the trace instead of
// shortcutting, snaps a small gap back onto the trace, and does not change layer through a via
// that has no ground copper on one side.
const TOP = 1;
const BOT = 2;

const pad = (id: string, net: string, at: { x: number; y: number }, comp: string, pin: string, num: string): Pad => ({
  id,
  net,
  layer: TOP,
  number: num,
  at,
  shape: [rect(at.x, at.y, 0.8, 0.8)],
  holeDiameter: 0,
  componentId: comp,
  pinName: pin,
});

function board(tracks: Track[], poured: Path[], pads: Pad[], vias: Board['vias'] = []): Board {
  return {
    outline: [rect(16, 10, 40, 24)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top', index: 0, z: 0, thicknessMm: 0.035 },
        { id: BOT, name: 'Bottom', index: 1, z: 1.6, thicknessMm: 0.035 },
      ],
      dielectrics: [{ name: 'core', thicknessMm: 1.6 }],
    },
    nets: ['SIG', 'GND'],
    tracks,
    vias: [{ id: 'g0', net: 'GND', at: { x: 1, y: 8 }, drill: 0.3, diameter: 0.6, stitching: true }, ...vias],
    pads,
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 5 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 28, y: 5 }, rotation: 0, layer: TOP, padIds: ['s2'] },
    ],
    pours: [{ id: 'pb', net: 'GND', layer: BOT, name: 'GND', priority: 1, outline: [rect(16, 10, 36, 22)], poured }],
    keepouts: [],
    warnings: [],
  };
}

const ends = [
  pad('s1', 'SIG', { x: 2, y: 5 }, 'u1', 'CS', '1'),
  pad('g1', 'GND', { x: 1, y: 8 }, 'u1', 'GND', '2'),
  pad('s2', 'SIG', { x: 28, y: 5 }, 'u2', 'CS', '1'),
];

const pour = [rect(16, 10, 36, 22)];

test('the return follows a U instead of cutting across its mouth', () => {
  const pts: [number, number][] = [[2, 5], [2, 15], [12, 15], [12, 5], [28, 5]];
  const tracks: Track[] = pts.slice(1).map((p, i) => ({ id: `t${i}`, net: 'SIG', layer: TOP, a: { x: pts[i][0], y: pts[i][1] }, b: { x: p[0], y: p[1] }, width: 0.2 }));
  const an = analyzeNet(board(tracks, pour, ends), 'SIG', { drivers: ['U1'] });
  const line = an.returnPath.traces.flatMap((t) => t.pts);
  assert.ok(line.some((p) => p.y > 14), 'follows the top of the U');
  const len = an.returnPath.length;
  assert.ok(len > 30, `the long way round, not the 26 mm shortcut: ${len.toFixed(1)} mm`);
  assert.ok(an.returnPath.traces.every((t) => t.layer === BOT), 'on the ground pour under the trace');
});

/** True when a polyline reverses heading within `spanMm` of path length. */
function hasTightHairpin(pts: Pt[], spanMm = HAIRPIN_SPAN_MM): boolean {
  const reverse = -0.5;
  const step = (a: Pt, b: Pt) => {
    const L = dist(a, b);
    return L > 1e-12 ? { x: (b.x - a.x) / L, y: (b.y - a.y) / L } : null;
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const hi = step(pts[i], pts[i + 1]);
    if (!hi) continue;
    let arc = 0;
    for (let j = i + 1; j < pts.length - 1; j++) {
      arc += dist(pts[j], pts[j + 1]);
      if (arc > spanMm) break;
      if (j < i + 2) continue;
      const hj = step(pts[j], pts[j + 1]);
      if (hj && hi.x * hj.x + hi.y * hj.y <= reverse) return true;
    }
  }
  return false;
}

test('collapseTightHairpins removes a 180° spur under 25 mil', () => {
  // Go east, hairpin within ~20 mil, go west a touch, then continue east — different cells in vs out.
  const mil = 0.0254;
  const hairpin: Pt[] = [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5.1, y: 0 },
    { x: 5.1, y: 10 * mil },
    { x: 5.0, y: 10 * mil },
    { x: 4.9, y: 10 * mil },
    { x: 4.9, y: 0 },
    { x: 5.2, y: 0 },
    { x: 10, y: 0 },
  ];
  assert.ok(hasTightHairpin(hairpin), 'fixture itself is a tight hairpin');
  const out = collapseTightHairpins(hairpin);
  assert.ok(!hasTightHairpin(out), 'collapsed path has no tight 180°');
  assert.ok(out[0].x === 0 && out[out.length - 1].x === 10, 'ends preserved');
  assert.ok(out.length < hairpin.length, 'points were dropped');
});

test('collapseTightHairpins keeps a 90° corner and a large U', () => {
  const corner: Pt[] = [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 5 },
  ];
  assert.equal(collapseTightHairpins(corner).length, corner.length, '90° corner kept');
  const bigU: Pt[] = [
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 0 },
    { x: 20, y: 0 },
  ];
  const kept = collapseTightHairpins(bigU);
  assert.ok(kept.some((p) => p.y > 9), 'large U top kept');
  assert.equal(kept.length, bigU.length, 'large U not collapsed');
});

test('a gap the projection crosses is routed around and marked', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const hole = rect(15, 10, 0.4, 1.0);
  const b = board(tracks, difference(pour, [hole]), ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p)));
  b.keepouts = [{ id: 'slot', layer: BOT, outline: [hole] }];
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  const minor = an.returnPath.marks.filter((m) => m.kind === 'minor');
  assert.ok(minor.length === 1, `one minor cut, got ${an.returnPath.marks.map((m) => m.kind).join(',')}`);
  assert.ok(Math.abs(minor[0].at.x - 15) < 1.5, `mark at the gap, x=${minor[0].at.x}`);
  assert.ok(minor[0].area < 1.6 * 1.6, `area ${minor[0].area} is under h²`);
  const near = an.returnPath.traces.flatMap((t) => t.pts).filter((p) => Math.abs(p.x - 15) < 0.3);
  // Off the centreline by well over a raster cell (3 mil). The drawn line clips the hole's corners
  // (the raster keeps cells the hole only partly covers), so it is not the hole's full 0.5 mm.
  assert.ok(near.length && near.some((p) => Math.abs(p.y - 10) > 0.2), 'the return goes around the cut in the projection');
  assert.ok(an.findings.some((f) => f.kind === 'minor-cut' || f.kind === 'return-detour'), 'a cut the projection hits is a finding');
});

test('a short hop on the other layer does not pull the return through an unconnected via', () => {
  const tracks: Track[] = [
    { id: 'a', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 10, y: 10 }, width: 0.2 },
    { id: 'b', net: 'SIG', layer: BOT, a: { x: 10, y: 10 }, b: { x: 16, y: 10 }, width: 0.2 },
    { id: 'c', net: 'SIG', layer: TOP, a: { x: 16, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 },
  ];
  // The bottom hop clears its own track. A ground via beside it touches the bottom pour and nothing on top.
  const poured = difference(pour, strokePath([{ x: 10, y: 10 }, { x: 16, y: 10 }], 0.5));
  const via = { id: 'gx', net: 'GND', at: { x: 13, y: 13 }, drill: 0.3, diameter: 0.6, stitching: true };
  const an = analyzeNet(
    board(tracks, poured, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p)), [via]),
    'SIG',
    { drivers: ['U1'] },
  );
  assert.deepEqual(an.returnPath.transitions, [], 'the closure via is where the return starts, not a layer change, and the hop adds none');
  assert.ok(an.returnPath.traces[0] && an.returnPath.traces[0].pts[0].x < 4, 'the return starts at the driver ground via');
  assert.ok(an.returnPath.traces.filter((t) => t.layer === BOT).length >= 1);
  const xs = an.returnPath.traces.flatMap((t) => t.pts.map((p) => p.x));
  assert.ok(Math.min(...xs) < 4 && Math.max(...xs) > 24, 'one line along the whole trace');
  assert.ok(!an.returnPath.traces.some((t) => t.pts.some((p) => dist(p, via.at) < 0.4)), 'does not dive into the unconnected via');
});

test('the return goes around a via hole instead of across it', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const hole = { id: 'hole', net: '3V3', at: { x: 15, y: 10 }, drill: 0.6, diameter: 1.0, stitching: false };
  const an = analyzeNet(
    board(tracks, pour, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p)), [hole]),
    'SIG',
    { drivers: ['U1'] },
  );
  const pts = an.returnPath.traces.flatMap((t) => t.pts);
  assert.ok(pts.length > 2, 'a return is drawn');
  for (const t of an.returnPath.traces)
    for (let i = 1; i < t.pts.length; i++) {
      const d = distPointSeg(hole.at, t.pts[i - 1], t.pts[i]);
      assert.ok(d >= hole.drill / 2 - 0.02, `segment passes ${d.toFixed(3)} mm from the via centre`);
    }
});

test('a via beside the trace does not pull the return off the copper under it', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 14.2, y: 10 }, b: { x: 15.8, y: 10 }, width: 0.2 }];
  const via = { id: 'hole', net: '3V3', at: { x: 15, y: 10.6 }, drill: 0.3, diameter: 0.6, stitching: false };
  const b = board(tracks, pour, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 14.2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 15.8, y: 10 } } : p)), [via]);
  b.stackup.copper[1].z = 0.21;
  b.stackup.dielectrics = [{ name: 'prepreg', thicknessMm: 0.21 }];
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'], minBandCoverage: 0.999 });
  let seen = false;
  let off = false;
  for (const t of an.returnPath.traces)
    for (let i = 1; i < t.pts.length; i++) {
      const [a, b] = [t.pts[i - 1], t.pts[i]];
      if (Math.max(a.x, b.x) < 14.6 || Math.min(a.x, b.x) > 15.4) continue;
      seen = true;
      if (distPointSeg({ x: 15, y: 10 }, a, b) > 0.05) off = true;
    }
  assert.ok(seen && !off, 'the return stays on the projection');
  assert.ok(!an.findings.some((f) => f.kind === 'return-detour' || f.kind === 'minor-cut'), 'a hole next to the trace is not a detour');
  const info = an.findings.find((f) => f.kind === 'band-coverage');
  assert.equal(info?.severity, 'ok', an.chains.flatMap((c) => c.coverage).map((c) => c.ratio.toFixed(3)).join(',') + ' ' + an.findings.map((f) => f.kind).join(','));
  assert.match(info?.message ?? '', /pour clearance > track clearance/);
  assert.match(info?.message ?? '', /Set inner-layer pour-to-via clearance ≤ track-to-via clearance/);
});

test('a stale pour is rebuilt, and left as a warning when rebuild is off', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const via = { id: 'v', net: '3V3', at: { x: 15, y: 10 }, drill: 0.3, diameter: 0.6, stitching: false };
  const b = board(tracks, pour, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p)), [via]);
  const rebuilt = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  assert.ok(!rebuilt.provisional);
  assert.ok(!rebuilt.findings.some((f) => f.kind === 'stale-pour'), 'the fill is rebuilt, so the result is not provisional');
  const kept = analyzeNet(b, 'SIG', { drivers: ['U1'], rebuildPours: false });
  assert.equal(kept.provisional, true);
  assert.ok(kept.findings.some((f) => f.message === 'pour GND on layer Bottom is stale — rebuild copper'));
});

test('the closure starts at the nearer ground via, not a far pad', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const pads = ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p));
  const b = board(tracks, pour, pads);
  b.pads.push(pad('g2', 'GND', { x: 2, y: 18 }, 'u1', 'GND', '31'));
  b.components[0].padIds.push('g2');
  b.vias.push({ id: 'far', net: 'GND', at: { x: 2, y: 18 }, drill: 0.3, diameter: 0.6, stitching: true });
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  const start = an.returnPath.traces[0]?.pts[0];
  assert.ok(start && dist(start, { x: 1, y: 8 }) < dist(start, { x: 2, y: 18 }), `started at (${start?.x}, ${start?.y})`);
  assert.ok(an.returnPath.closureAt && dist(an.returnPath.closureAt, { x: 1, y: 8 }) < 1, 'the near via is the closure');
});

test('a pin next to a top ground scrap closes through the same via as the pin beside it', () => {
  const IN = 15;
  const span = [rect(16, 10, 40, 20)];
  const at = (id: string, net: string, p: Pt, comp: string, pin: string, num: string): Pad => ({
    id, net, layer: TOP, number: num, at: p, shape: [rect(p.x, p.y, 0.8, 0.8)], holeDiameter: 0, componentId: comp, pinName: pin,
  });
  const viaAt = { x: 3.2, y: 14 };
  const b: Board = {
    outline: [rect(16, 10, 44, 24)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN, name: 'Inner1', index: 1, z: 0.2, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom', index: 2, z: 1.6, thicknessMm: 0.035 },
      ],
      dielectrics: [{ name: 'pp', thicknessMm: 0.2 }, { name: 'core', thicknessMm: 1.4 }],
    },
    nets: ['MOSI', 'MISO', 'GND'],
    tracks: [
      { id: 'tm', net: 'MOSI', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 },
      { id: 'ti', net: 'MISO', layer: TOP, a: { x: 2, y: 7 }, b: { x: 28, y: 7 }, width: 0.2 },
      { id: 'tg', net: 'GND', layer: TOP, a: { x: 2, y: 14 }, b: viaAt, width: 0.25 },
    ],
    vias: [{ id: 'gv', net: 'GND', at: viaAt, drill: 0.3, diameter: 0.6, stitching: true }],
    pads: [
      at('mosi', 'MOSI', { x: 2, y: 10 }, 'u1', 'MOSI', '1'),
      at('miso', 'MISO', { x: 2, y: 7 }, 'u1', 'MISO', '2'),
      at('g1', 'GND', { x: 2, y: 14 }, 'u1', 'GND', '3'),
      at('fm', 'MOSI', { x: 28, y: 10 }, 'u2', 'MOSI', '1'),
      at('fi', 'MISO', { x: 28, y: 7 }, 'u2', 'MISO', '1'),
    ],
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 10 }, rotation: 0, layer: TOP, padIds: ['mosi', 'miso', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 28, y: 10 }, rotation: 0, layer: TOP, padIds: ['fm', 'fi'] },
    ],
    pours: [
      { id: 'plane', net: 'GND', layer: IN, name: 'Inner', priority: 1, outline: span, poured: span },
      { id: 'scrap', net: 'GND', layer: TOP, name: 'Scrap', priority: 1, outline: [rect(3.4, 10.6, 1.0, 0.8)], poured: [rect(3.4, 10.6, 1.0, 0.8)] },
    ],
    keepouts: [],
    warnings: [],
  };
  const miso = analyzeNet(b, 'MISO', { drivers: ['U1'] });
  const mosi = analyzeNet(b, 'MOSI', { drivers: ['U1'] });
  assert.ok(miso.returnPath.closureAt && dist(miso.returnPath.closureAt, viaAt) < 0.5, 'MISO closes through the via');
  assert.ok(mosi.returnPath.closureAt && dist(mosi.returnPath.closureAt, viaAt) < 0.5, 'MOSI closes through the same via');
  const scored = checkReturn(b, mosi, { driver: 'U1', edge: 'normal', drive: 'push-pull' });
  assert.ok(!scored.closures.some((c) => /no ground via/.test(c.text)), JSON.stringify(scored.closures));
  assert.ok(scored.score >= 90, `MOSI score ${scored.score}`);
});

test('a ground via 100 mil outside a large pad closes the loop with no top track', () => {
  const IN = 15;
  const span = [rect(16, 10, 40, 24)];
  const at = (id: string, net: string, p: Pt, pin: string, shape: Path[]): Pad => ({
    id, net, layer: TOP, number: '1', at: p, shape, holeDiameter: 0, componentId: 'x1', pinName: pin,
  });
  // The pad copper ends at y = 12. The via is 100 mil (2.54 mm) past that edge, and nothing on top joins them.
  const viaAt = { x: 4, y: 14.54 };
  const b: Board = {
    outline: [rect(16, 10, 44, 28)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN, name: 'Inner1', index: 1, z: 0.2, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom', index: 2, z: 1.6, thicknessMm: 0.035 },
      ],
      dielectrics: [{ name: 'pp', thicknessMm: 0.2 }, { name: 'core', thicknessMm: 1.4 }],
    },
    nets: ['OSC_IN', 'GND'],
    tracks: [{ id: 't', net: 'OSC_IN', layer: TOP, a: { x: 4, y: 8 }, b: { x: 28, y: 8 }, width: 0.2 }],
    vias: [{ id: 'gv', net: 'GND', at: viaAt, drill: 0.3, diameter: 0.6, stitching: true }],
    pads: [
      at('osc', 'OSC_IN', { x: 4, y: 8 }, 'OSC', [rect(4, 8, 1.2, 1.6)]),
      at('g', 'GND', { x: 4, y: 10 }, 'GND', [rect(4, 10, 6, 4)]),
    ],
    components: [{ id: 'x1', designator: 'X1', at: { x: 4, y: 9 }, rotation: 0, layer: TOP, padIds: ['osc', 'g'] }],
    pours: [{ id: 'plane', net: 'GND', layer: IN, name: 'Inner', priority: 1, outline: span, poured: span }],
    keepouts: [],
    warnings: [],
  };
  const an = analyzeNet(b, 'OSC_IN', { drivers: ['X1'] });
  assert.ok(an.returnPath.closureAt && dist(an.returnPath.closureAt, viaAt) < 0.5, `closure at (${an.returnPath.closureAt?.x}, ${an.returnPath.closureAt?.y})`);
  const scored = checkReturn(b, an, { driver: 'X1', edge: 'fast', drive: 'push-pull' });
  assert.ok(!scored.closures.some((c) => /no ground via/.test(c.text)), JSON.stringify(scored.closures));
  assert.ok(scored.score >= 90, `score ${scored.score}`);
});

test('a driver the trace does not land on still gets its supply loop from its ground pin', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 12, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const pads = [
    pad('s1', 'SIG', { x: 2, y: 10 }, 'u1', 'OSC_OUT', '6'),
    pad('g1', 'GND', { x: 2, y: 8 }, 'u1', 'VSS', '15'),
    pad('v1', '3V3', { x: 2, y: 12 }, 'u1', 'VDD', '1'),
    pad('csg', 'GND', { x: 3, y: 8 }, 'c1', '1', '1'),
    pad('csv', '3V3', { x: 3, y: 12 }, 'c1', '2', '2'),
    pad('s2', 'SIG', { x: 28, y: 10 }, 'u2', 'OSC', '1'),
  ];
  const b = board(tracks, pour, pads);
  b.components.push({ id: 'c1', designator: 'C1', at: { x: 3, y: 10 }, rotation: 0, layer: TOP, padIds: ['csg', 'csv'] });
  b.nets = ['SIG', 'GND', '3V3'];
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  const msg = an.findings.filter((f) => f.kind === 'driver-loop').map((f) => f.message);
  assert.ok(!msg.some((m) => /supply loop unknown/.test(m)), msg.join('\n'));
  assert.ok(msg.some((m) => /decap C1/.test(m)), msg.join('\n'));
});

test('an outline that misses the trace still draws the return', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const b = board(tracks, pour, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p)));
  // A footprint shape on the outline layer, far from the trace. The real pour is unchanged.
  b.outline = [rect(0, 0, 2, 2)];
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  assert.ok(an.returnPath.length > 20, `return drawn along the trace, got ${an.returnPath.length.toFixed(1)} mm`);
  assert.ok(!an.findings.some((f) => f.kind === 'return-path'), 'no "ground copper does not join" error');
  const ratios = an.chains.flatMap((c) => c.coverage.map((x) => x.ratio));
  assert.ok(ratios.some((r) => r > 0.5), `coverage measured on the pour, got ${ratios.map((r) => r.toFixed(2)).join(',')}`);
  const h = 1.6;
  assert.ok(pointInPaths({ x: 15, y: 10 + 0.5 * h }, an.chains.flatMap((c) => c.half)), 'the ±h band is not clipped away');
});

test('half the return current is the strip ±h around the trace', () => {
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 }];
  const an = analyzeNet(board(tracks, pour, ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p))), 'SIG', { drivers: ['U1'] });
  const h = 1.6;
  const half = an.chains.flatMap((c) => c.half);
  assert.ok(pointInPaths({ x: 15, y: 10 + 0.5 * h }, half), 'inside ±h');
  assert.ok(!pointInPaths({ x: 15, y: 10 + 1.3 * h }, half), 'outside ±h');
  assert.ok(pointInPaths({ x: 15, y: 10 + 1.3 * h }, an.chains.flatMap((c) => c.band)), 'the ±3h band still reaches there');
});

test('a Bottom chain returns on Inner2, not the first GND plane in the stack', () => {
  // 4-layer DIN-like hop: Top → Bottom → Top. Both inners have GND; Bottom must use Inner2 (0.21 mm),
  // not Inner1 (1.3 mm away) just because Inner1 also covers the segment.
  const IN1 = 15;
  const IN2 = 16;
  const sheet = [rect(20, 10, 44, 24)];
  const tracks: Track[] = [
    { id: 't0', net: 'SIG', layer: TOP, a: { x: 2, y: 10 }, b: { x: 10, y: 10 }, width: 0.2 },
    { id: 't1', net: 'SIG', layer: BOT, a: { x: 10, y: 10 }, b: { x: 18, y: 10 }, width: 0.2 },
    { id: 't2', net: 'SIG', layer: TOP, a: { x: 18, y: 10 }, b: { x: 28, y: 10 }, width: 0.2 },
  ];
  const pads = ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 2, y: 10 } } : p.id === 's2' ? { ...p, at: { x: 28, y: 10 } } : p));
  const b: Board = {
    outline: [rect(20, 10, 48, 28)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN1, name: 'Inner1', index: 1, z: 0.21, thicknessMm: 0.017 },
        { id: IN2, name: 'Inner2', index: 2, z: 1.275, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom Layer', index: 3, z: 1.485, thicknessMm: 0.035 },
      ],
      dielectrics: [
        { name: 'pp1', thicknessMm: 0.21 },
        { name: 'core', thicknessMm: 1.065 },
        { name: 'pp2', thicknessMm: 0.21 },
      ],
    },
    nets: ['SIG', 'GND'],
    tracks,
    vias: [
      { id: 'g0', net: 'GND', at: { x: 1, y: 8 }, drill: 0.3, diameter: 0.6, stitching: true },
      { id: 'sv0', net: 'SIG', at: { x: 10, y: 10 }, drill: 0.3, diameter: 0.6, stitching: false },
      { id: 'sv1', net: 'SIG', at: { x: 18, y: 10 }, drill: 0.3, diameter: 0.6, stitching: false },
      { id: 'g1', net: 'GND', at: { x: 10.8, y: 10.8 }, drill: 0.3, diameter: 0.6, stitching: true },
      { id: 'g2', net: 'GND', at: { x: 17.2, y: 9.2 }, drill: 0.3, diameter: 0.6, stitching: true },
    ],
    pads,
    components: [
      { id: 'u1', designator: 'U1', at: { x: 2, y: 10 }, rotation: 0, layer: TOP, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 28, y: 10 }, rotation: 0, layer: TOP, padIds: ['s2'] },
    ],
    pours: [
      { id: 'p1', net: 'GND', layer: IN1, name: 'Inner1 GND', priority: 1, outline: sheet, poured: sheet },
      { id: 'p2', net: 'GND', layer: IN2, name: 'Inner2 GND', priority: 1, outline: sheet, poured: sheet },
    ],
    keepouts: [],
    warnings: [],
  };
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  const bottom = an.chains.find((c) => c.chain.layer === BOT);
  assert.ok(bottom, 'a Bottom chain exists');
  assert.equal(bottom!.ref?.layer, IN2, 'Bottom references Inner2 (nearest above), not Inner1');
  const bottomReturn = an.returnPath.traces.filter((t) => t.layer === IN2 && t.pts.some((p) => p.x >= 10 && p.x <= 18));
  assert.ok(bottomReturn.length, 'a return stretch under the Bottom hop on Inner2');
  assert.ok(
    !an.returnPath.traces.some((t) => t.layer === IN1 && t.pts.some((p) => p.x > 11 && p.x < 17)),
    'no Inner1 return along the open Bottom centreline',
  );
});

test('a short gap does not pull the return off the plane for the rest of the trace', () => {
  // Bottom trace over a full Inner2 plane, with one 1 mm hole. The rest of the centreline
  // is on that plane, so the return stays under the trace. The hole is the only detour.
  const IN1 = 15;
  const IN2 = 16;
  const sheet = [rect(20, 10, 50, 24)];
  const hole = rect(18, 10, 1, 1.2);
  const tracks: Track[] = [{ id: 't', net: 'SIG', layer: BOT, a: { x: 4, y: 10 }, b: { x: 36, y: 10 }, width: 0.2 }];
  const pads = ends.map((p) => (p.id === 's1' ? { ...p, at: { x: 4, y: 10 }, layer: BOT } : p.id === 's2' ? { ...p, at: { x: 36, y: 10 }, layer: BOT } : p));
  const b: Board = {
    outline: [rect(20, 10, 52, 28)],
    stackup: {
      copper: [
        { id: TOP, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 },
        { id: IN1, name: 'Inner1', index: 1, z: 0.21, thicknessMm: 0.017 },
        { id: IN2, name: 'Inner2', index: 2, z: 1.275, thicknessMm: 0.017 },
        { id: BOT, name: 'Bottom Layer', index: 3, z: 1.485, thicknessMm: 0.035 },
      ],
      dielectrics: [
        { name: 'pp1', thicknessMm: 0.21 },
        { name: 'core', thicknessMm: 1.065 },
        { name: 'pp2', thicknessMm: 0.21 },
      ],
    },
    nets: ['SIG', 'GND'],
    tracks,
    vias: [{ id: 'g0', net: 'GND', at: { x: 3, y: 8 }, drill: 0.3, diameter: 0.6, stitching: true }],
    pads,
    components: [
      { id: 'u1', designator: 'U1', at: { x: 4, y: 10 }, rotation: 0, layer: BOT, padIds: ['s1', 'g1'] },
      { id: 'u2', designator: 'U2', at: { x: 36, y: 10 }, rotation: 0, layer: BOT, padIds: ['s2'] },
    ],
    pours: [
      { id: 'p1', net: 'GND', layer: IN1, name: 'Inner1 GND', priority: 1, outline: sheet, poured: sheet },
      { id: 'p2', net: 'GND', layer: IN2, name: 'Inner2 GND', priority: 1, outline: sheet, poured: difference(sheet, [hole]) },
    ],
    keepouts: [],
    warnings: [],
  };
  const an = analyzeNet(b, 'SIG', { drivers: ['U1'] });
  const off = an.returnPath.traces.flatMap((t) => t.pts).filter((p) => p.x > 6 && p.x < 16 && Math.abs(p.y - 10) > 0.5);
  assert.equal(off.length, 0, `return leaves the plane before the hole: ${off.map((p) => `(${p.x.toFixed(1)},${p.y.toFixed(1)})`).join(' ')}`);
  const check = checkReturn(b, an, { edge: 'normal', drive: 'push-pull', driver: 'U1' });
  assert.ok(check.score >= 90, `score ${check.score}`);
});

test('collapseTightHairpins resumes a span back and gives the same route as restarting from the start', () => {
  // The previous algorithm: every pass rescans from the first point.
  const reference = (pts: Pt[], span = HAIRPIN_SPAN_MM): Pt[] => {
    let cur = pts;
    for (let pass = 0; pass < 64; pass++) {
      let next = cur;
      scan: for (let i = 0; i < cur.length - 1; i++) {
        const hx = cur[i + 1].x - cur[i].x;
        const hy = cur[i + 1].y - cur[i].y;
        if (!hx && !hy) continue;
        let arc = 0;
        for (let j = i + 1; j < cur.length - 1; j++) {
          arc += dist(cur[j], cur[j + 1]);
          if (arc > span) break;
          if (j < i + 2) continue;
          const jx = cur[j + 1].x - cur[j].x;
          const jy = cur[j + 1].y - cur[j].y;
          if (!jx && !jy) continue;
          if ((hx * jx + hy * jy) / (Math.hypot(hx, hy) * Math.hypot(jx, jy)) > -0.5) continue;
          next = cur.slice(0, i + 1).concat(cur.slice(j));
          break scan;
        }
      }
      if (next.length === cur.length) break;
      cur = next;
    }
    return cur;
  };
  // A long route with many tight folds of different sizes, some within a span of each other.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pts: Pt[] = [{ x: 0, y: 0 }];
  const c = 0.0762;
  for (let k = 0; k < 400; k++) {
    const p = pts[pts.length - 1];
    const r = rnd();
    if (r < 0.15) {
      // A fold: a cell or two sideways, then back.
      const n = 1 + Math.floor(rnd() * 3);
      for (let m = 1; m <= n; m++) pts.push({ x: p.x, y: p.y + m * c });
      pts.push({ x: p.x + c, y: p.y + (n - 1) * c * rnd() });
    } else pts.push({ x: p.x + c, y: p.y + (r < 0.3 ? c : 0) });
  }
  const want = reference(pts);
  assert.ok(want.length < pts.length, 'the fixture has folds to collapse');
  assert.deepEqual(collapseTightHairpins(pts), want);
});
