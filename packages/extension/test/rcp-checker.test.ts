import assert from 'node:assert/strict';
import test from 'node:test';
import { circle, difference, rect, union, MULTI_LAYER, type Paths, type Stackup, type Track, type Via } from '@returnpath/core';
import { checkNetGeometry, type CheckBoardInput } from '../src/rcp/checker.js';
import { assessPourFillAlignment } from '../src/rcp/eda-reader.js';

function make4LayerStackup(): Stackup {
  return {
    copper: [
      { id: 1, name: 'Top Layer', index: 0, z: 0, thicknessMm: 0.035 },
      { id: 15, name: 'Inner1', index: 1, z: 0.21, thicknessMm: 0.017 },
      { id: 16, name: 'Inner2', index: 2, z: 1.275, thicknessMm: 0.017 },
      { id: 2, name: 'Bottom Layer', index: 3, z: 1.485, thicknessMm: 0.035 },
    ],
    dielectrics: [
      { name: 'Prepreg 1', thicknessMm: 0.21 },
      { name: 'Core', thicknessMm: 1.065 },
      { name: 'Prepreg 2', thicknessMm: 0.21 },
    ],
  };
}

function make2LayerStackup(): Stackup {
  return {
    copper: [
      { id: 1, name: 'Top Layer', index: 0, z: 0 },
      { id: 2, name: 'Bottom Layer', index: 1, z: 1.5 },
    ],
    dielectrics: [{ name: 'Core', thicknessMm: 1.5 }],
  };
}

test('clean trace centered over solid GND plane reports zero findings', () => {
  const gnd = union([rect(25, 25, 40, 40)]);
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 't1', net: 'SPI_CLK', layer: 1, a: { x: 12, y: 25 }, b: { x: 38, y: 25 }, width: 0.2 },
    ],
    vias: [],
    copperByLayer: new Map([[15, new Map([['GND', gnd]])]]),
  };

  const res = checkNetGeometry(input, 'SPI_CLK');
  assert.equal(res.segmentsChecked, 1);
  assert.deepEqual(res.referenceNetsUsed, ['GND']);
  assert.equal(res.findings.length, 0);
});

test('detects no_reference_plane when adjacent layer has no reference copper', () => {
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 't1', net: 'SIG_A', layer: 1, a: { x: 10, y: 10 }, b: { x: 20, y: 10 }, width: 0.2 },
      { id: 't2', net: 'SIG_A', layer: 1, a: { x: 20, y: 10 }, b: { x: 30, y: 10 }, width: 0.2 },
    ],
    vias: [],
    copperByLayer: new Map(),
  };

  const res = checkNetGeometry(input, 'sig_a');
  assert.equal(res.net, 'SIG_A');
  assert.equal(res.findings.length, 1);
  const f = res.findings[0];
  assert.equal(f.kind, 'no_reference_plane');
  assert.equal(f.severity, 'error');
  assert.equal(f.layerId, 1);
  assert.equal(f.referenceLayerId, 15);
  assert.ok(Math.abs((f.lengthMm ?? 0) - 20) < 0.1);
  assert.deepEqual(f.primitiveIds?.sort(), ['t1', 't2']);
});

test('detects plane_split_crossing between two GND islands and reports primitive IDs', () => {
  const leftPlane = rect(10, 20, 18, 30); // x in [1, 19]
  const rightPlane = rect(30, 20, 18, 30); // x in [21, 39] -> 2 mm split at x in [19, 21]
  const gnd = union([leftPlane, rightPlane]);

  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 'seg1', net: 'USB_DP', layer: 1, a: { x: 5, y: 20 }, b: { x: 20, y: 20 }, width: 0.15 },
      { id: 'seg2', net: 'USB_DP', layer: 1, a: { x: 20, y: 20 }, b: { x: 35, y: 20 }, width: 0.15 },
    ],
    vias: [],
    copperByLayer: new Map([[15, new Map([['GND', gnd]])]]),
  };

  const res = checkNetGeometry(input, 'USB_DP', { planeEdgeClearanceFactor: 0 });
  const splits = res.findings.filter((f) => f.kind === 'plane_split_crossing');
  assert.equal(splits.length, 1);
  assert.equal(splits[0].severity, 'error');
  assert.ok(Math.abs(splits[0].at.x - 20) < 0.3);
  assert.ok(Math.abs((splits[0].lengthMm ?? 0) - 2.0) < 0.35);
  assert.deepEqual(splits[0].primitiveIds?.sort(), ['seg1', 'seg2']);
});

test('detects plane_split_crossing AND reference_net_change when crossing GND to 48V_PGND', () => {
  const gnd = union([rect(10, 20, 19.4, 30)]); // x in [0.3, 19.7]
  const pgnd = union([rect(30, 20, 19.4, 30)]); // x in [20.3, 39.7] -> 0.6 mm split

  const input: CheckBoardInput = {
    stackup: make2LayerStackup(),
    tracks: [
      { id: 's1', net: 'ISO_TX', layer: 1, a: { x: 5, y: 20 }, b: { x: 35, y: 20 }, width: 0.2 },
    ],
    vias: [],
    copperByLayer: new Map([
      [
        2,
        new Map<string, Paths>([
          ['GND', gnd],
          ['48V_PGND', pgnd],
        ]),
      ],
    ]),
  };

  const res = checkNetGeometry(input, 'ISO_TX', { planeEdgeClearanceFactor: 0 });
  assert.ok(res.referenceNetsUsed.includes('GND'));
  assert.ok(res.referenceNetsUsed.includes('48V_PGND'));
  assert.ok(res.findings.some((f) => f.kind === 'plane_split_crossing'));
  const netChanges = res.findings.filter((f) => f.kind === 'reference_net_change');
  assert.equal(netChanges.length, 1);
  assert.match(netChanges[0].detail, /GND.*48V_PGND/);
});

test('detects plane_void when trace runs across an interior hole/cutout in GND plane', () => {
  const planeWithHole = difference(union([rect(25, 25, 40, 40)]), union([circle({ x: 25, y: 25 }, 1.2)]));

  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 'v_seg', net: 'CLK', layer: 1, a: { x: 10, y: 25 }, b: { x: 40, y: 25 }, width: 0.15 },
    ],
    vias: [],
    copperByLayer: new Map([[15, new Map([['GND', planeWithHole]])]]),
  };

  const res = checkNetGeometry(input, 'CLK', { planeEdgeClearanceFactor: 0 });
  const voids = res.findings.filter((f) => f.kind === 'plane_void');
  assert.equal(voids.length, 1);
  assert.ok(Math.abs(voids[0].at.x - 25) < 0.3);
  assert.ok((voids[0].lengthMm ?? 0) > 2.0);
  assert.deepEqual(voids[0].primitiveIds, ['v_seg']);
});

test('detects near_plane_edge within N * dielectric height and merges along consecutive segments', () => {
  // Inner1 GND covers x in [0, 40], y in [0, 40]. Dielectric h = 0.21 mm -> 3*h = 0.63 mm.
  const gnd = union([rect(20, 20, 40, 40)]);
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 'e1', net: 'DATA0', layer: 1, a: { x: 5, y: 0.25 }, b: { x: 15, y: 0.25 }, width: 0.15 },
      { id: 'e2', net: 'DATA0', layer: 1, a: { x: 15, y: 0.25 }, b: { x: 25, y: 0.25 }, width: 0.15 },
    ],
    vias: [],
    copperByLayer: new Map([[15, new Map([['GND', gnd]])]]),
  };

  const res = checkNetGeometry(input, 'DATA0');
  const near = res.findings.filter((f) => f.kind === 'near_plane_edge');
  assert.equal(near.length, 1, 'adjacent near_plane_edge segments should merge into one finding');
  assert.equal(near[0].severity, 'warning');
  assert.ok(Math.abs((near[0].lengthMm ?? 0) - 20) < 0.3);
  assert.deepEqual(near[0].primitiveIds?.sort(), ['e1', 'e2']);
});

test('detects layer_change_no_return when no GND stitching via is within radius, and clears when one is added', () => {
  const gndIn1 = union([rect(25, 25, 40, 40)]);
  const gndIn2 = union([rect(25, 25, 40, 40)]);

  const tracks: Track[] = [
    { id: 'top1', net: 'ETH_TX', layer: 1, a: { x: 10, y: 25 }, b: { x: 25, y: 25 }, width: 0.15 },
    { id: 'bot1', net: 'ETH_TX', layer: 2, a: { x: 25, y: 25 }, b: { x: 38, y: 25 }, width: 0.15 },
  ];
  const signalVia: Via = { id: 'sv1', net: 'ETH_TX', at: { x: 25, y: 25 }, drill: 0.3, diameter: 0.6, stitching: false };
  const farGndVia: Via = { id: 'gv_far', net: 'GND', at: { x: 33, y: 25 }, drill: 0.3, diameter: 0.6, stitching: true };

  const baseInput: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks,
    vias: [signalVia, farGndVia],
    copperByLayer: new Map([
      [15, new Map([['GND', gndIn1]])],
      [16, new Map([['GND', gndIn2]])],
    ]),
  };

  const resFail = checkNetGeometry(baseInput, 'ETH_TX', { returnViaRadiusMm: 2.5 });
  const viaFindings = resFail.findings.filter((f) => f.kind === 'layer_change_no_return');
  assert.equal(viaFindings.length, 1);
  assert.equal(viaFindings[0].severity, 'error');
  assert.deepEqual(viaFindings[0].primitiveIds, ['sv1']);
  assert.match(viaFindings[0].detail, /8 mm away/);

  // Adding a GND via 1.2 mm away satisfies the 2.5 mm radius.
  const nearGndVia: Via = { id: 'gv_near', net: 'GND', at: { x: 26.2, y: 25 }, drill: 0.3, diameter: 0.6, stitching: true };
  const resPass = checkNetGeometry({ ...baseInput, vias: [signalVia, farGndVia, nearGndVia] }, 'ETH_TX', {
    returnViaRadiusMm: 2.5,
  });
  assert.equal(resPass.findings.filter((f) => f.kind === 'layer_change_no_return').length, 0);

  // A through-hole GND pad within radius also satisfies return via requirement.
  const resPad = checkNetGeometry(
    {
      ...baseInput,
      pads: [{ id: 'pad_gnd', net: 'GND', layer: MULTI_LAYER, at: { x: 25, y: 26.5 }, holeDiameter: 0.8 }],
    },
    'ETH_TX',
    { returnViaRadiusMm: 2.5 },
  );
  assert.equal(resPad.findings.filter((f) => f.kind === 'layer_change_no_return').length, 0);
});

test('does not flag layer_change_no_return when both signal layers share the same reference plane', () => {
  // 4-layer stack: Top (1) and Inner2 (16) both sit directly adjacent to Inner1 (15) GND!
  const gndIn1 = union([rect(25, 25, 40, 40)]);
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [
      { id: 't_top', net: 'SHARED_REF', layer: 1, a: { x: 10, y: 25 }, b: { x: 25, y: 25 }, width: 0.15 },
      { id: 't_in2', net: 'SHARED_REF', layer: 16, a: { x: 25, y: 25 }, b: { x: 38, y: 25 }, width: 0.15 },
    ],
    vias: [{ id: 'sv_shared', net: 'SHARED_REF', at: { x: 25, y: 25 }, drill: 0.3, diameter: 0.6, stitching: false }],
    copperByLayer: new Map([[15, new Map([['GND', gndIn1]])]]),
  };

  const res = checkNetGeometry(input, 'SHARED_REF', { planeEdgeClearanceFactor: 0 });
  assert.equal(res.findings.filter((f) => f.kind === 'layer_change_no_return').length, 0);
});

test('respects skipNets and minSegmentLengthMm rules', () => {
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [{ id: 'short1', net: 'SHORT_SIG', layer: 1, a: { x: 10, y: 10 }, b: { x: 10.2, y: 10 }, width: 0.15 }],
    vias: [],
    copperByLayer: new Map(),
  };

  const skipped = checkNetGeometry(input, 'short_sig', { skipNets: ['SHORT_SIG'] });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.findings.length, 0);

  const filtered = checkNetGeometry(input, 'SHORT_SIG', { minSegmentLengthMm: 0.5 });
  assert.equal(filtered.findings.length, 0);

  const reported = checkNetGeometry(input, 'SHORT_SIG', { minSegmentLengthMm: 0.1 });
  assert.equal(reported.findings.length, 1);
});

test('Item 2: misplaced live pour on a relevant layer reports net as not assessed instead of 0 findings', () => {
  const gndIn1 = union([rect(25, 25, 40, 40)]);
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [{ id: 't_sck', net: 'SCK', layer: 1, a: { x: 10, y: 25 }, b: { x: 38, y: 25 }, width: 0.15 }],
    vias: [],
    copperByLayer: new Map([[15, new Map([['GND', gndIn1]])]]),
    misplacedPours: [
      {
        id: 'POUR5',
        name: 'GND_IN1',
        net: 'GND',
        layer: 15,
        scale: 10,
        protrusionMm: 7.3,
        centerShiftMm: { x: 7.3, y: 0 },
        shortedObstacles: 2,
        reason: 'computed fill protrudes 7.3 mm outside its pour/board outline (threshold 0.5 mm)',
      },
    ],
  };

  const blocked = checkNetGeometry(input, 'SCK');
  assert.equal(blocked.assessed, false);
  assert.ok(blocked.notAssessedReason && /GND_IN1/.test(blocked.notAssessedReason) && /7\.3/.test(blocked.notAssessedReason));
  assert.equal(blocked.findings.length, 0);
  assert.ok(blocked.warnings.some((w) => /not assessed/i.test(w)));

  // A misplaced pour on an unrelated layer (e.g. Bottom layer 2 when trace is on Top over Inner1) does not block assessment.
  const unrelated = checkNetGeometry(
    {
      ...input,
      misplacedPours: [{ ...input.misplacedPours![0], layer: 2 }],
    },
    'SCK',
  );
  assert.notEqual(unrelated.assessed, false);
  assert.equal(unrelated.findings.length, 0);
});

test('Item 3: reference ground defaults to driver ground pin, flags domain_crossing over 48V_PGND, and honors BoardInfo override', () => {
  // Inner1 has GND on left (x in [0, 20]) and 48V_PGND on right (x in [20.5, 40]).
  const gndLeft = union([rect(10, 20, 20, 30)]);
  const pgndRight = union([rect(30.25, 20, 19.5, 30)]);
  const input: CheckBoardInput = {
    stackup: make4LayerStackup(),
    tracks: [{ id: 't1', net: 'SCK', layer: 1, a: { x: 5, y: 20 }, b: { x: 35, y: 20 }, width: 0.15 }],
    vias: [],
    components: [{ id: 'c_u1', designator: 'U1', padIds: ['p_sig', 'p_gnd', 'p_vdd'] }],
    pads: [
      { id: 'p_sig', net: 'SCK', layer: 1, at: { x: 5, y: 20 }, holeDiameter: 0, componentId: 'c_u1', pinName: 'SCK' },
      { id: 'p_gnd', net: 'GND', layer: 1, at: { x: 5, y: 22 }, holeDiameter: 0, componentId: 'c_u1', pinName: 'GND' },
      { id: 'p_vdd', net: '3V3', layer: 1, at: { x: 5, y: 18 }, holeDiameter: 0, componentId: 'c_u1', pinName: 'VDD' },
    ],
    copperByLayer: new Map([
      [
        15,
        new Map([
          ['GND', gndLeft],
          ['48V_PGND', pgndRight],
        ]),
      ],
    ]),
  };

  // Default reference = driver U1's ground pin net (GND), NOT ["48V_PGND", "GND"].
  const res = checkNetGeometry(input, 'SCK', { planeEdgeClearanceFactor: 0 });
  assert.deepEqual(res.referenceNetsUsed, ['GND']);
  const crossings = res.findings.filter((f) => f.kind === 'domain_crossing');
  assert.equal(crossings.length, 1);
  assert.equal(crossings[0].severity, 'error');
  assert.match(crossings[0].detail, /48V_PGND/);

  // BoardInfo overrides the default reference ground domain.
  const overridden = checkNetGeometry(
    {
      ...input,
      boardInfo: {
        nets: [{ net: 'SCK', reference: '48V_PGND on In1' }],
        loads: [],
        layers: [],
      },
    },
    'SCK',
    { planeEdgeClearanceFactor: 0 },
  );
  assert.deepEqual(overridden.referenceNetsUsed, ['48V_PGND']);
  const gndCrossings = overridden.findings.filter((f) => f.kind === 'domain_crossing');
  assert.equal(gndCrossings.length, 1);
  assert.match(gndCrossings[0].detail, /GND/);
});

test('one covered via center does not mark an aligned fill misplaced', () => {
  const outline = [rect(50, 40, 100, 80)];
  // 0.15 mm of shift, and one other-net center left inside the copper: the 1-of-203 case.
  let fill: Paths = [rect(50.15, 40, 100, 80)];
  const vias: Via[] = [];
  for (let i = 0; i < 203; i++) {
    const at = { x: 8 + (i % 20) * 4.2, y: 10 + Math.floor(i / 20) * 6 };
    vias.push({ id: `v${i}`, net: 'SIG', at, drill: 0.2, diameter: 0.45, stitching: false });
    if (i !== 0)
      fill = difference(fill, [circle(at, 0.35)]);
  }
  const fit = assessPourFillAlignment(outline, [], fill, 2, 'GND', vias, []);
  assert.equal(fit.shortedObstacles, 1, fit.reason ?? '');
  assert.ok(fit.totalOtherObstacles >= 200, `centers ${fit.totalOtherObstacles}`);
  assert.equal(fit.misplaced, false, fit.reason ?? '');
});

test('a shifted fill that covers many other-net centers is misplaced', () => {
  const outline = [rect(50, 40, 100, 80)];
  // Centre moved 0.6 mm, but the fill stays inside the 0.5 mm protrusion limit, so only the antipads can catch it.
  const fill = [rect(50.6, 40, 99, 80)];
  const vias: Via[] = [];
  for (let i = 0; i < 40; i++)
    vias.push({ id: `v${i}`, net: 'SIG', at: { x: 12 + (i % 10) * 7, y: 16 + Math.floor(i / 10) * 12 }, drill: 0.2, diameter: 0.45, stitching: false });
  const fit = assessPourFillAlignment(outline, [], fill, 2, 'GND', vias, []);
  assert.ok((fit.shortedObstacles ?? 0) >= 4, `shorted ${fit.shortedObstacles}`);
  assert.equal(fit.misplaced, true, fit.reason ?? '');
  assert.match(fit.reason ?? '', /antipads/);
});

test('0.1.98: assessPourFillAlignment ignores a footprint-sized board outline that would invent a huge protrusion', () => {
  const pourOutline = [rect(60, 40, 124, 80)]; // ~board-sized pour
  const fill = [rect(59, 40, 118, 74)]; // inset a few mm — not protruding
  // Chip footprint polyline on the outline layer, inside every pour — the 0.1.97 false-alarm frame.
  const footprintBoard = [rect(20, 15, 12, 12)];
  const fit = assessPourFillAlignment(pourOutline, footprintBoard, fill, 2, 'GND', [], []);
  assert.equal(fit.misplaced, false);
  assert.ok(fit.protrusionMm < 0.5, `protrusion ${fit.protrusionMm}`);
});
