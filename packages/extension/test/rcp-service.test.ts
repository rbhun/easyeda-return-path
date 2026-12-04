import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { rect, union, type Path, type Paths } from '@returnpath/core';
import {
  checkStalePublicBusHandler,
  getServiceStatus,
  MAX_REPLY_BYTES,
  RCP_TOPICS,
  registerRcpServices,
  resetRcpServiceState,
  unregisterRcpServices,
} from '../src/rcp/service.js';
import type {
  AnalysisJobReplyData,
  CheckNetReplyData,
  ProbeCopperReply,
  ClearMarkersReplyData,
  InfoReplyData,
  ListNetsReplyData,
  ServiceEnvelope,
  ShowFindingsReplyData,
} from '../src/rcp/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIL = 0.0254;
const toMil = (mm: number) => mm / MIL;

function ringToSource(ring: Path, unitScale = 1): unknown[] {
  const [first, ...rest] = ring;
  return [
    toMil(first.x) / unitScale,
    toMil(first.y) / unitScale,
    'L',
    ...rest.flatMap((p) => [toMil(p.x) / unitScale, toMil(p.y) / unitScale]),
  ];
}

interface MockFixtureOptions {
  documentType?: number;
  pouredUnitMil?: number;
  extraLines?: Array<{ id: string; net: string; layer: number; a: { x: number; y: number }; b: { x: number; y: number } }>;
  stackupMode?: 'getStackup' | 'physicalConfig' | 'fallback';
  /** Inner1 is a PLANE layer between Top and Bottom, with this PCB document as its zone. */
  planeDocument?: string;
  /** The bottom pour fill is an outline, a hole, and a copper island inside that hole. */
  islandInHole?: boolean;
}

function installMockEda(opts: MockFixtureOptions = {}) {
  const rpcs = new Map<string, (msg: unknown) => Promise<unknown> | unknown>();
  const generatedMarkers: Array<{ markers: IDMT_IndicatorMarkerShape[]; color: unknown; lineWidth?: number; zoom?: boolean }> = [];
  let removeCount = 0;

  const pouredUnit = opts.pouredUnitMil ?? 1;
  const leftGnd: Paths = union([rect(10, 20, 18, 30)]); // x in [1, 19]
  const rightGnd: Paths = union([rect(30, 20, 18, 30)]); // x in [21, 39]
  const pourOutline = union([rect(20, 20, 38, 30)]);

  const baseLines = [
    { id: 'L1', net: 'USB_DP', layer: 1, a: { x: 5, y: 20 }, b: { x: 20, y: 20 } },
    { id: 'L2', net: 'USB_DP', layer: 1, a: { x: 20, y: 20 }, b: { x: 35, y: 20 } },
    { id: 'L3', net: 'USB_DM', layer: 1, a: { x: 5, y: 24 }, b: { x: 15, y: 24 } },
    { id: 'L4', net: 'USB_DM', layer: 2, a: { x: 15, y: 24 }, b: { x: 15, y: 12 } },
    { id: 'L5', net: '3V3', layer: 1, a: { x: 2, y: 2 }, b: { x: 12, y: 2 } },
    ...(opts.extraLines ?? []),
  ];

  const lines = baseLines.map((l) => ({
    getState_PrimitiveId: () => l.id,
    getState_Net: () => l.net,
    getState_Layer: () => l.layer,
    getState_StartX: () => toMil(l.a.x),
    getState_StartY: () => toMil(l.a.y),
    getState_EndX: () => toMil(l.b.x),
    getState_EndY: () => toMil(l.b.y),
    getState_LineWidth: () => toMil(0.15),
  }));

  const vias = [
    {
      getState_PrimitiveId: () => 'V_DM',
      getState_Net: () => 'USB_DM',
      getState_X: () => toMil(15),
      getState_Y: () => toMil(24),
      getState_HoleDiameter: () => toMil(0.3),
      getState_Diameter: () => toMil(0.6),
      getState_ViaType: () => 0,
    },
  ];

  const pours = [
    {
      getState_PrimitiveId: () => 'POUR_GND_BOT',
      getState_PourName: () => 'GND_BOT',
      getState_Net: () => 'GND',
      getState_Layer: () => 2,
      getState_PourPriority: () => 0,
      getState_ComplexPolygon: () => ({ getSource: () => [ringToSource(pourOutline[0], 1)] }),
    },
  ];

  const islandOutline = rect(20, 20, 40, 40);
  const islandHole = rect(20, 20, 16, 16);
  const islandCopper = [...rect(20, 20, 6, 6)].reverse();
  if (opts.islandInHole) {
    pours[0] = {
      ...pours[0],
      getState_ComplexPolygon: () => ({ getSource: () => [ringToSource(islandOutline, 1)] }),
    };
  }

  const pouredMap = new Map<string, unknown>([
    [
      'POURED_1',
      {
        getState_PrimitiveId: () => 'POURED_1',
        getState_PourPrimitiveId: () => 'POUR_GND_BOT',
        getState_Layer: () => 2,
        getState_PourFills: () =>
          opts.islandInHole
            ? [
                {
                  fill: true,
                  path: {
                    getSource: () => [
                      ringToSource(islandOutline, pouredUnit),
                      ringToSource(islandHole, pouredUnit),
                      ringToSource(islandCopper, pouredUnit),
                    ],
                  },
                },
              ]
            : [
                { fill: true, path: { getSource: () => [ringToSource(leftGnd[0], pouredUnit)] } },
                { fill: true, path: { getSource: () => [ringToSource(rightGnd[0], pouredUnit)] } },
              ],
      },
    ],
  ]);

  const stackupMode = opts.stackupMode ?? 'getStackup';

  const mockEda = {
    sys_MessageBus: {
      rpcServicePublic: (topic: string, fn: (msg: unknown) => Promise<unknown> | unknown) => {
        rpcs.set(topic, fn);
      },
      rpcCallPublic: async (topic: string, msg: unknown) => {
        const fn = rpcs.get(topic);
        if (!fn) throw undefined;
        return await fn(msg);
      },
    },
    dmt_SelectControl: {
      getCurrentDocumentInfo: async () =>
        opts.documentType === -1
          ? null
          : { documentType: opts.documentType ?? 3, uuid: 'pcb-test-uuid', tabId: 'tab-1' },
    },
    dmt_EditorControl: {
      generateIndicatorMarkers: async (
        markers: IDMT_IndicatorMarkerShape[],
        color: unknown,
        lineWidth?: number,
        zoom?: boolean,
      ) => {
        generatedMarkers.push({ markers, color, lineWidth, zoom });
        return true;
      },
      removeIndicatorMarkers: async () => {
        removeCount += 1;
        return true;
      },
    },
    pcb_Document: {
      convertDataOriginToCanvasOrigin: async () => ({ x: 100, y: -50 }),
    },
    pcb_Layer: {
      ...(stackupMode === 'getStackup'
        ? {
            getStackup: async () => ({
              unit: 'mm',
              totalThickness: 1.6,
              layers: opts.planeDocument
                ? [
                    { layerId: 1, layerName: 'Top Layer', kind: 'copper', thickness: 0.035, zIndex: 0 },
                    { layerId: 0, layerName: 'Prepreg', kind: 'dielectric', thickness: 0.1, zIndex: 1 },
                    { layerId: 15, layerName: 'Inner1', kind: 'copper', thickness: 0.035, zIndex: 2 },
                    { layerId: 0, layerName: 'Core', kind: 'dielectric', thickness: 1.4, zIndex: 3 },
                    { layerId: 2, layerName: 'Bottom Layer', kind: 'copper', thickness: 0.035, zIndex: 4 },
                  ]
                : [
                    { layerId: 1, layerName: 'Top Layer', kind: 'copper', thickness: 0.035, zIndex: 0 },
                    { layerId: 0, layerName: 'FR4 Core', kind: 'dielectric', thickness: 1.5, zIndex: 1 },
                    { layerId: 2, layerName: 'Bottom Layer', kind: 'copper', thickness: 0.035, zIndex: 2 },
                  ],
            }),
          }
        : {}),
      ...(stackupMode === 'physicalConfig'
        ? {
            getCurrentPhysicalStackingConfiguration: async () => ({
              name: '2L-1.6mm',
              layerCount: 3,
              list: [
                { layerId: 1, layerName: 'Top Layer', kind: 'copper', thickness: 0.035, unit: 'mm' },
                { layerId: 0, layerName: 'Core', kind: 'dielectric', thickness: 1.5, unit: 'mm' },
                { layerId: 2, layerName: 'Bottom Layer', kind: 'copper', thickness: 0.035, unit: 'mm' },
              ],
            }),
          }
        : {}),
      getAllLayers: async () => [
        { id: 1, name: 'Top Layer', type: 'SIGNAL', layerStatus: 1 },
        { id: 2, name: 'Bottom Layer', type: 'SIGNAL', layerStatus: 1 },
        { id: 15, name: 'Inner1', type: opts.planeDocument ? 'PLANE' : 'SIGNAL', layerStatus: opts.planeDocument ? 1 : 0 },
      ],
      getTheNumberOfCopperLayers: async () => 2,
    },
    pcb_Net: {
      getAllNetsName: async () => ['GND', '3V3', 'USB_DP', 'USB_DM'],
    },
    pcb_PrimitiveLine: {
      getAll: async () => lines,
    },
    pcb_PrimitiveArc: {
      getAll: async () => [],
    },
    pcb_PrimitiveVia: {
      getAll: async () => vias,
    },
    pcb_PrimitivePad: {
      getAll: async () => [],
    },
    pcb_PrimitiveFill: {
      getAll: async () => [],
    },
    pcb_PrimitivePour: {
      getAll: async () => pours,
    },
    pcb_PrimitivePoured: {
      getAllPrimitiveId: async () => [...pouredMap.keys()],
      get: async (id: string) => pouredMap.get(id),
    },
    ...(opts.planeDocument !== undefined
      ? {
          sys_FileManager: {
            getDocumentSource: async () => opts.planeDocument,
          },
        }
      : {}),
  };

  (globalThis as unknown as { eda: unknown }).eda = mockEda;
  resetRcpServiceState();
  registerRcpServices();

  return {
    call: <T>(topic: string, msg?: unknown) =>
      mockEda.sys_MessageBus.rpcCallPublic(topic, msg) as Promise<ServiceEnvelope<T>>,
    rpcs,
    generatedMarkers,
    getRemoveCount: () => removeCount,
  };
}

test('the Return Path extension.json stays the one shipped extension and activates on startup for the bridge', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension.json'), 'utf8'));
  assert.equal(manifest.name, 'easyeda-return-path');
  assert.equal(manifest.uuid, 'cfe3a38bdd3044659ee9f3eadd5ebbc8');
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.activationEvents?.onStartupFinished, true);
  assert.equal(fs.existsSync(path.join(__dirname, '..', '..', 'mcp-rcp')), false, 'no separate mcp-rcp extension package');
});

test('registers all 11 mcp.rcp.* topics matching the bridge topic regex, once per message bus', () => {
  const env = installMockEda();
  const topicPattern = /^mcp\.[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
  assert.equal(RCP_TOPICS.length, 11);
  for (const topic of RCP_TOPICS) {
    assert.ok(topicPattern.test(topic), `topic ${topic} must satisfy bridge regex`);
    assert.ok(env.rpcs.has(topic), `topic ${topic} should be registered on public bus`);
  }
  const before = env.rpcs.get('mcp.rcp.info');
  registerRcpServices();
  assert.equal(env.rpcs.get('mcp.rcp.info'), before, 'a second call on the same bus does not register again');
});

test('returns { ok: false, error } when a PCB document is not focused', async () => {
  const env = installMockEda({ documentType: 1 });
  const reply = await env.call<InfoReplyData>('mcp.rcp.info', {});
  assert.equal(reply.ok, false);
  if (!reply.ok) assert.match(reply.error, /Focus a PCB document first/);
});

test('mcp.rcp.info returns stackup, copperLayers, unit, and defaultRules across stackup API variants', async () => {
  for (const stackupMode of ['getStackup', 'physicalConfig', 'fallback'] as const) {
    const env = installMockEda({ stackupMode });
    const reply = await env.call<InfoReplyData>('mcp.rcp.info', null);
    assert.equal(reply.ok, true);
    if (!reply.ok) continue;
    assert.equal(reply.data.pcbUuid, 'pcb-test-uuid');
    assert.equal(reply.data.copperLayers, 2);
    assert.equal(reply.data.unit, 'mm');
    assert.equal(reply.data.stackup.filter((s) => s.type === 'copper').length, 2);
    assert.equal(reply.data.defaultRules.returnViaRadiusMm, 2.5);
    assert.equal(reply.data.defaultRules.planeEdgeClearanceFactor, 3);
    assert.deepEqual(reply.data.topics, [...RCP_TOPICS]);
  }
});

test('mcp.rcp.listNets pages results and flags power/ground nets', async () => {
  const env = installMockEda();

  // Default includePower=false filters out GND and 3V3.
  const sigPage = await env.call<ListNetsReplyData>('mcp.rcp.listNets', { offset: 0, limit: 1 });
  assert.equal(sigPage.ok, true);
  if (sigPage.ok) {
    assert.equal(sigPage.data.unit, 'mm');
    assert.equal(sigPage.data.total, 2);
    assert.equal(sigPage.data.totalAll, 4);
    assert.equal(sigPage.data.hasMore, true);
    assert.equal(sigPage.data.nets.length, 1);
    assert.equal(sigPage.data.nets[0].isPower, false);
    assert.equal(sigPage.data.nets[0].isGround, false);
  }

  // includePower=true includes GND and 3V3 with flags set.
  const allPage = await env.call<ListNetsReplyData>('mcp.rcp.listNets', { includePower: true, limit: 20 });
  assert.equal(allPage.ok, true);
  if (allPage.ok) {
    assert.equal(allPage.data.total, 4);
    assert.equal(allPage.data.hasMore, false);
    const gnd = allPage.data.nets.find((n) => n.name === 'GND');
    const pwr = allPage.data.nets.find((n) => n.name === '3V3');
    assert.equal(gnd?.isGround, true);
    assert.equal(gnd?.hasPour, true);
    assert.equal(pwr?.isPower, true);
  }
});

test('mcp.rcp.checkNet detects split crossing even with EasyEDA 10-mil poured fill units', async () => {
  const env = installMockEda({ pouredUnitMil: 10 });
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', {
    net: 'usb_dp',
    rules: { planeEdgeClearanceFactor: 0 },
  });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.equal(reply.data.net, 'USB_DP');
    assert.equal(reply.data.unit, 'mm');
    assert.equal(reply.data.segmentsChecked, 2);
    const splits = reply.data.findings.filter((f) => f.kind === 'plane_split_crossing');
    assert.equal(splits.length, 1);
    assert.ok(Math.abs(splits[0].at.x - 20) < 0.3);
    assert.deepEqual(splits[0].primitiveIds?.sort(), ['L1', 'L2']);
    assert.ok(Buffer.byteLength(JSON.stringify(reply), 'utf8') <= MAX_REPLY_BYTES);
  }

  // Missing net returns { ok: false, error }.
  const bad = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', { net: 'NONEXISTENT' });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /not found/);
});

test('mcp.rcp.checkNet keeps a trace on a copper island inside a pour hole off plane_void', async () => {
  const env = installMockEda({
    islandInHole: true,
    extraLines: [{ id: 'ISLE', net: 'SIG', layer: 1, a: { x: 18, y: 20 }, b: { x: 22, y: 20 } }],
  });
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', {
    net: 'SIG',
    rules: { planeEdgeClearanceFactor: 0 },
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.ok(reply.data.segmentsChecked >= 1);
  const voids = reply.data.findings.filter((f) => f.kind === 'plane_void');
  assert.equal(voids.length, 0, voids.map((f) => `${f.lengthMm} ${f.detail}`).join('; '));
  assert.notEqual(reply.data.assessed, false);
  // Properly aligned pour fills do not emit false-alarm pouredScale warnings.
  assert.ok(!reply.data.warnings?.some((w) => /pouredScale/.test(w)));
});

test('mcp.rcp.probeCopper reports the island as GND and the hole around it as empty', async () => {
  const env = installMockEda({ islandInHole: true });
  const onIsland = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2, x: 20, y: 20, radiusMm: 1 });
  assert.equal(onIsland.ok, true);
  if (!onIsland.ok) return;
  assert.deepEqual(onIsland.data.nets, ['GND']);
  assert.equal(onIsland.data.unit, 'mm');
  const pour = onIsland.data.pours.find((p) => p.id === 'POUR_GND_BOT');
  assert.ok(pour, onIsland.data.verdict);
  assert.equal(pour.scale, 1);
  assert.equal(pour.depthAfterScale % 2, 1);
  assert.equal(pour.inDecoded, true);
  assert.ok(pour.outlineBBox && pour.rawBBox && pour.scaledBBox);
  assert.ok(Math.abs(pour.centerShiftMm?.x ?? 99) < 0.05 && Math.abs(pour.centerShiftMm?.y ?? 99) < 0.05);
  assert.ok(pour.rings.some((r) => r.containsPointScaled && r.ringIndex === 2));
  assert.match(pour.note, /getState_PourFills\(\) has copper/);

  const inHole = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2, x: 14, y: 20, radiusMm: 1 });
  assert.equal(inHole.ok, true);
  if (!inHole.ok) return;
  assert.deepEqual(inHole.data.nets, []);
  const holePour = inHole.data.pours.find((p) => p.id === 'POUR_GND_BOT');
  assert.ok(holePour);
  assert.equal(holePour.depthAfterScale % 2, 0);
  assert.equal(holePour.inDecoded, false);
  assert.match(holePour.note, /stored fill is a hole/);
  assert.match(inHole.data.verdict, /Decoded copper does not cover this point/);
});

test('mcp.rcp.probeCopper keeps a 10-mil pour fill on the outline', async () => {
  const env = installMockEda({ islandInHole: true, pouredUnitMil: 10 });
  const reply = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2, x: 20, y: 20 });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  assert.deepEqual(reply.data.nets, ['GND']);
  assert.equal(reply.data.radiusMm, 2);
  const pour = reply.data.pours.find((p) => p.id === 'POUR_GND_BOT');
  assert.ok(pour);
  assert.equal(pour.scale, 10);
  assert.equal(pour.depthBeforeScale % 2, 0, 'before scale the 10-mil fill sits near the origin');
  assert.equal(pour.depthAfterScale % 2, 1);
  assert.ok(Math.abs(pour.centerShiftMm?.x ?? 99) < 0.05);
});

test('mcp.rcp.probeCopper rejects a request without a point', async () => {
  const env = installMockEda();
  const reply = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2 });
  assert.equal(reply.ok, false);
  if (!reply.ok) assert.match(reply.error, /x/);
});

test('mcp.rcp.checkNet treats an Inner1 PLANE layer as one sheet with keepouts cut out', async () => {
  const mil = (mm: number) => mm / MIL;
  const rec = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
  const board = ['R', mil(0), mil(40), mil(50), mil(40), 0, 0];
  const slot = ['R', mil(14), mil(24), mil(8), mil(8), 0, 0];
  const doc = [
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'POLY', id: 'outline' }, { layerId: 11, width: 6, path: board }),
    rec({ type: 'FILL', id: 'zone' }, { netName: 'GND', layerId: 15, fillStyle: 2, path: board }),
    rec({ type: 'REGION', id: 'slot' }, { layerId: 15, prohibitType: ['PLANE'], path: slot }),
  ].join('\n');
  const env = installMockEda({ planeDocument: doc });
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', {
    net: 'USB_DP',
    rules: { planeEdgeClearanceFactor: 0 },
  });
  assert.equal(reply.ok, true);
  if (!reply.ok) return;
  const onInner = reply.data.findings.filter((f) => f.referenceLayerId === 15);
  const gap = onInner.find((f) => f.kind === 'plane_void' || f.kind === 'plane_split_crossing');
  assert.ok(gap, reply.data.findings.map((f) => `${f.kind} L${f.referenceLayerId} ${f.lengthMm} ${f.detail}`).join('\n'));
  assert.ok((gap.lengthMm ?? 0) > 4 && (gap.lengthMm ?? 0) < 15, String(gap.lengthMm));
  assert.ok(gap.detail.includes('Inner1'));
  assert.equal(
    reply.data.findings.filter((f) => f.kind === 'no_reference_plane' && f.referenceLayerId === 15).length,
    0,
  );
});

test('mcp.rcp.showFindings and mcp.rcp.clearMarkers draw temporary markers with canvas origin offset', async () => {
  const env = installMockEda();
  const showReply = await env.call<ShowFindingsReplyData>('mcp.rcp.showFindings', {
    findings: [
      { x: 10, y: 20, w: 2, h: 1 },
      { at: { x: 25, y: 20 }, severity: 'warning' },
    ],
    color: 'red',
  });
  assert.equal(showReply.ok, true);
  if (showReply.ok) {
    assert.equal(showReply.data.shown, 2);
    assert.equal(showReply.data.unit, 'mm');
  }
  // Idempotent: cleared existing markers before drawing.
  assert.equal(env.getRemoveCount(), 1);
  assert.equal(env.generatedMarkers.length, 1);
  assert.equal(env.generatedMarkers[0].markers.length, 2);
  assert.equal(env.generatedMarkers[0].markers[0].type, 'rectangle');
  assert.equal(env.generatedMarkers[0].markers[1].type, 'circle');
  // Check canvasOrigin offset (+100, -50 mil) was applied to x=25mm, y=20mm.
  const circleMarker = env.generatedMarkers[0].markers[1];
  assert.ok(Math.abs((circleMarker.x ?? 0) - (toMil(25) + 100)) < 1e-6);
  assert.ok(Math.abs((circleMarker.y ?? 0) - (toMil(20) - 50)) < 1e-6);

  const clearReply = await env.call<ClearMarkersReplyData>('mcp.rcp.clearMarkers', {});
  assert.equal(clearReply.ok, true);
  if (clearReply.ok) {
    assert.equal(clearReply.data.cleared, true);
    assert.equal(clearReply.data.unit, 'mm');
  }
  assert.equal(env.getRemoveCount(), 2);
});

test('mcp.rcp.checkNet truncates oversized findings cleanly below the 256 KiB bridge limit', async () => {
  const extraLines = [];
  for (let i = 0; i < 1200; i++) {
    const x = 60 + (i % 60) * 5;
    const y = 60 + Math.floor(i / 60) * 5;
    extraLines.push({
      id: `HUGE_${i}_${'x'.repeat(30)}`,
      net: 'HUGE_NET',
      layer: 1,
      a: { x, y },
      b: { x: x + 2, y },
    });
  }
  const env = installMockEda({ extraLines });
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', { net: 'HUGE_NET' });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    const bytes = Buffer.byteLength(JSON.stringify(reply), 'utf8');
    assert.ok(bytes <= MAX_REPLY_BYTES, `expected reply <= ${MAX_REPLY_BYTES} bytes, got ${bytes}`);
    assert.equal(reply.data.truncated, true);
    assert.ok(reply.data.findings.length > 0);
    assert.ok(reply.data.findings.length < 1200);
  }
});

test('mcp.rcp.startAnalysis truncates oversized analysis replies cleanly below the 256 KiB bridge limit', async () => {
  const env = installMockEda();
  registerRcpServices({
    executor: {
      runHf: async (req) => ({
        summary: `${req.net}: 2500 findings`,
        lines: Array.from({ length: 200 }, (_, i) => `line ${i} ${'z'.repeat(80)}`),
        findings: Array.from({ length: 2500 }, (_, i) => ({
          kind: 'gap' as const,
          severity: 'error' as const,
          solverSeverity: 'error' as const,
          message: `Gap ${i} ${'m'.repeat(120)}`,
          at: { x: i, y: i },
          layer: 1,
          lengthMm: 1.5,
        })),
        hf: {
          net: req.net,
          drivers: req.drivers ?? [],
          signal: { type: 'clock', hz: 25_000_000, kneeHz: 50_000_000, criticalMm: 100, lengthMm: 20, transmissionLine: false },
          stats: { lengthMm: 20, coveredPct: 50, maxDetourMm: 5, gapCount: 2500, viaCount: 0, returnViaCount: 0 } as never,
          forwardLayers: ['Top'],
          returnLayers: ['Bottom'],
          markers: 0,
          warnings: [],
        },
      }),
      runDc: async () => {
        throw new Error('unused');
      },
    },
  });

  const reply = await env.call<AnalysisJobReplyData>('mcp.rcp.startAnalysis', {
    kind: 'hf',
    net: 'BIG_CLK',
    waitMs: 5_000,
  });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    const bytes = Buffer.byteLength(JSON.stringify(reply), 'utf8');
    assert.ok(bytes <= MAX_REPLY_BYTES, `expected reply <= ${MAX_REPLY_BYTES} bytes, got ${bytes}`);
    assert.equal(reply.data.status, 'completed');
    assert.equal(reply.data.truncated, true);
    assert.ok(reply.data.result && 'batch' in reply.data.result && !reply.data.result.batch);
    if (reply.data.result && 'batch' in reply.data.result && !reply.data.result.batch) {
      assert.ok(reply.data.result.findings.length > 0);
      assert.ok(reply.data.result.findings.length < 2500);
    }
  }
});

test('when getStackup is short, mcp.rcp.info reads Top → Inner1 → Inner2 → Bottom and h from document LAYER_PHYS (361–363) without SUBSTRATE layers', async () => {
  const rec = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
  const doc = [
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",16]' }, { layerId: 16, layerType: 'PLANE', layerName: 'Inner2', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",5]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { material: null, thickness: 1.379, permittivity: null, lossTangent: null }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4, lossTangent: 0.02 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",15]' }, { material: null, thickness: 0.689, permittivity: null, lossTangent: null }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",362]' }, { material: 'FR4', thickness: 44.0, permittivity: 4.5, lossTangent: 0.02 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",16]' }, { material: null, thickness: 0.689, permittivity: null, lossTangent: null }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",363]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4, lossTangent: 0.02 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { material: null, thickness: 1.378, permittivity: null, lossTangent: null }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",6]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02 }),
  ].join('\n');

  const env = installMockEda({ stackupMode: 'fallback', planeDocument: doc });
  // Simulate getStackup returning fewer than two copper layers.
  ((globalThis as unknown as { eda: { pcb_Layer: Record<string, unknown> } }).eda.pcb_Layer).getStackup = async () => ({
    unit: 'mm',
    totalThickness: 0,
    layers: [{ layerId: 1, layerName: 'Top Layer', kind: 'copper', thickness: 0.035, zIndex: 1000 }],
  });

  const reply = await env.call<InfoReplyData>('mcp.rcp.info');
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.equal(reply.data.copperLayers, 4);
    assert.deepEqual(
      reply.data.stackup.filter((s) => s.type === 'copper').map((s) => s.layerId),
      [1, 15, 16, 2],
    );
    const dielectrics = reply.data.stackup.filter((s) => s.type === 'dielectric');
    assert.deepEqual(dielectrics.map((d) => d.layerId), [361, 362, 363]);
    assert.deepEqual(dielectrics.map((d) => d.thicknessMm), [0.191, 1.118, 0.191]);
  }
});

test('getStackup is preferred over document LAYER_PHYS when getStackup returns copper order and dielectrics', async () => {
  const rec = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
  const doc = [
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { thickness: 1.379 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'PP', thickness: 9.84 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",15]' }, { thickness: 0.689 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",362]' }, { material: 'FR4', thickness: 39.37 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { thickness: 1.378 }),
  ].join('\n');

  const env = installMockEda({ stackupMode: 'getStackup', planeDocument: doc });
  const reply = await env.call<InfoReplyData>('mcp.rcp.info');
  assert.equal(reply.ok, true);
  if (reply.ok) {
    // getStackup mock uses 0.1 mm and 1.4 mm, whereas doc uses 0.25 mm and 1.0 mm.
    const dielectrics = reply.data.stackup.filter((s) => s.type === 'dielectric');
    assert.deepEqual(dielectrics.map((d) => d.thicknessMm), [0.1, 1.4]);
  }
});

test('checkNet picks Inner1 for Top chains and Inner2 for Bottom chains when stackup comes from LAYER_PHYS', async () => {
  const { parseEasyEdaPcb } = await import('@returnpath/cli/parse');
  const { buildCopperByLayerFromBoard, checkNetGeometry } = await import('../src/rcp/checker.js');
  const rec = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
  const pcb = [
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",16]' }, { layerId: 16, layerType: 'PLANE', layerName: 'Inner2', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { thickness: 1.379 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'PP', thickness: 8.27, permittivity: 4.4 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",15]' }, { thickness: 0.689 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",362]' }, { material: 'FR4', thickness: 41.93, permittivity: 4.5 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",16]' }, { thickness: 0.689 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",363]' }, { material: 'PP', thickness: 8.27, permittivity: 4.4 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { thickness: 1.378 }),
    rec({ type: 'NET', id: '["NET","GND"]' }, {}),
    rec({ type: 'NET', id: '["NET","TOP_SIG"]' }, {}),
    rec({ type: 'NET', id: '["NET","BOT_SIG"]' }, {}),
    rec({ type: 'POLY', id: 'o1' }, { layerId: 11, width: 10, path: ['R', 0, 0, 2000, 1000, 0, 0] }),
    // Inner1 has a full split across x = 900..1100 mil; Inner2 is solid GND.
    rec({ type: 'FILL', id: 'p15' }, { netName: 'GND', layerId: 15, width: 0, fillStyle: 2, path: ['R', 0, 0, 2000, 1000, 0, 0] }),
    rec({ type: 'REGION', id: 'split15' }, { layerId: 15, prohibitType: ['PLANE'], path: ['R', 900, 0, 200, 1000, 0, 0] }),
    rec({ type: 'FILL', id: 'p16' }, { netName: 'GND', layerId: 16, width: 0, fillStyle: 2, path: ['R', 0, 0, 2000, 1000, 0, 0] }),
    rec({ type: 'LINE', id: 'l_top' }, { netName: 'TOP_SIG', layerId: 1, startX: 200, startY: -500, endX: 1800, endY: -500, width: 10 }),
    rec({ type: 'LINE', id: 'l_bot' }, { netName: 'BOT_SIG', layerId: 2, startX: 200, startY: -500, endX: 1800, endY: -500, width: 10 }),
  ].join('\n');

  const board = parseEasyEdaPcb({ pcb });
  const input = {
    stackup: board.stackup,
    tracks: board.tracks,
    vias: board.vias,
    pads: board.pads,
    copperByLayer: buildCopperByLayerFromBoard(board),
    warnings: board.warnings,
  };
  const topRes = checkNetGeometry(input, 'TOP_SIG');
  const botRes = checkNetGeometry(input, 'BOT_SIG');
  assert.ok(topRes.findings.some((f) => f.referenceLayerId === 15 && /Inner1/.test(f.detail)), JSON.stringify(topRes.findings));
  assert.equal(botRes.findings.length, 0, `Bottom trace over solid Inner2 should have no findings: ${JSON.stringify(botRes.findings)}`);
});

test('when getStackup returns copper layers without dielectrics, mcp.rcp.info falls back to document LAYER_PHYS', async () => {
  const rec = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
  const doc = [
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",16]' }, { layerId: 16, layerType: 'PLANE', layerName: 'Inner2', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { thickness: 1.379 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",15]' }, { thickness: 0.689 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",362]' }, { material: 'FR4', thickness: 44.0, permittivity: 4.5 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",16]' }, { thickness: 0.689 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",363]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4 }),
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { thickness: 1.378 }),
  ].join('\n');

  const env = installMockEda({ stackupMode: 'fallback', planeDocument: doc });
  ((globalThis as unknown as { eda: { pcb_Layer: Record<string, unknown> } }).eda.pcb_Layer).getStackup = async () => ({
    unit: 'mm',
    totalThickness: 0,
    layers: [
      { layerId: 1, layerName: 'Top Layer', kind: 'copper', thickness: 0.035, zIndex: 1000 },
      { layerId: 15, layerName: 'Inner1', kind: 'copper', thickness: 0.0175, zIndex: 1002 },
      { layerId: 16, layerName: 'Inner2', kind: 'copper', thickness: 0.0175, zIndex: 1004 },
      { layerId: 2, layerName: 'Bottom Layer', kind: 'copper', thickness: 0.035, zIndex: 9000 },
    ],
  });

  const reply = await env.call<InfoReplyData>('mcp.rcp.info');
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.deepEqual(
      reply.data.stackup.filter((s) => s.type === 'copper').map((s) => s.layerId),
      [1, 15, 16, 2],
    );
    assert.deepEqual(
      reply.data.stackup.filter((s) => s.type === 'dielectric').map((s) => s.thicknessMm),
      [0.191, 1.118, 0.191],
    );
  }
});

test('Item 1: unregisterRcpServices cancels bus tasks and checkStalePublicBusHandler warns on older version', async () => {
  resetRcpServiceState();
  const cancelled: string[] = [];
  let infoVersion = '0.1.92';
  (globalThis as unknown as Record<string, unknown>).eda = {
    sys_MessageBus: {
      rpcServicePublic: (topic: string) => ({
        cancel: () => {
          cancelled.push(topic);
        },
      }),
      rpcCallPublic: async (topic: string) => {
        if (topic === 'mcp.rcp.info') return { ok: true, data: { version: infoVersion } };
        throw new Error('unexpected topic');
      },
    },
  };

  registerRcpServices();
  assert.ok(getServiceStatus().registeredAt);

  const warn = await checkStalePublicBusHandler(1000);
  assert.ok(warn && /0\.1\.92/.test(warn) && /Restart EasyEDA/i.test(warn), String(warn));
  assert.equal(getServiceStatus().staleBusWarning, warn);

  // When current version answers, no stale warning is returned.
  infoVersion = getServiceStatus().version;
  const ok = await checkStalePublicBusHandler(1000);
  assert.equal(ok, null);
  assert.equal(getServiceStatus().staleBusWarning, null);

  // Unregistering cancels every rpcServicePublic task handle.
  unregisterRcpServices();
  assert.equal(getServiceStatus().registeredAt, null);
  assert.equal(cancelled.length, RCP_TOPICS.length);
});

test('Item 2: misplaced live pour fill (>0.5 mm offset) marks checkNet not assessed and probeCopper flags misplaced', async () => {
  const env = installMockEda({ pouredUnitMil: 10 });
  // Shift the computed fill 7.3 mm to the right of its pour outline (like GND POUR5 Bottom).
  const shiftedFill = rect(27.3, 20, 38, 30);
  const edaObj = (globalThis as unknown as { eda: Record<string, Record<string, unknown>> }).eda;
  edaObj.pcb_PrimitivePoured.get = async () => ({
    getState_PrimitiveId: () => 'POURED_SHIFTED',
    getState_PourPrimitiveId: () => 'POUR_GND_BOT',
    getState_Layer: () => 2,
    getState_PourFills: () => [{ fill: true, path: { getSource: () => [ringToSource(shiftedFill, 10)] } }],
  });

  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', { net: 'USB_DP' });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.equal(reply.data.assessed, false);
    assert.ok(reply.data.notAssessedReason && /POUR_GND_BOT|GND_BOT/.test(reply.data.notAssessedReason));
    assert.equal(reply.data.findings.length, 0);
  }

  const probe = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2, x: 20, y: 20, radiusMm: 1 });
  assert.equal(probe.ok, true);
  if (probe.ok) {
    const p = probe.data.pours.find((x) => x.id === 'POUR_GND_BOT');
    assert.ok(p);
    assert.equal(p.misplaced, true);
    assert.ok((p.protrusionMm ?? 0) > 7);
  }
});

test('Item 2: properly aligned live pour clipped by board outline (large raw outline shift, 0 protrusion) assesses without false warning', async () => {
  const env = installMockEda({ pouredUnitMil: 10 });
  // Oversized pour outline extends 10 mm to the right past the board outline (x in [0, 40]);
  // the real computed fill is cleanly clipped inside the board outline (center shifted by 5 mm vs raw outline, 0 protrusion).
  const edaObj = (globalThis as unknown as { eda: Record<string, Record<string, unknown>> }).eda;
  const boardOutlinePoly = rect(20, 20, 40, 32); // x in [0, 40], y in [4, 36]
  const oversizedPourOutline = rect(25, 20, 50, 30); // x in [0, 50], y in [5, 35]
  const clippedFill = rect(20, 20, 38, 30); // x in [1, 39], y in [5, 35]
  edaObj.pcb_PrimitivePolyline = {
    getAll: async () => [
      {
        getState_PrimitiveId: () => 'OUTLINE_1',
        getState_Layer: () => 11,
        getState_Polygon: () => ({ getSource: () => [ringToSource(boardOutlinePoly, 1)] }),
      },
    ],
  };
  edaObj.pcb_PrimitivePour.getAll = async () => [
    {
      getState_PrimitiveId: () => 'POUR_GND_BOT',
      getState_PourName: () => 'POUR5',
      getState_Net: () => 'GND',
      getState_Layer: () => 2,
      getState_PourPriority: () => 0,
      getState_ComplexPolygon: () => ({ getSource: () => [ringToSource(oversizedPourOutline, 1)] }),
    },
  ];
  edaObj.pcb_PrimitivePoured.get = async () => ({
    getState_PrimitiveId: () => 'POURED_CLIPPED',
    getState_PourPrimitiveId: () => 'POUR_GND_BOT',
    getState_Layer: () => 2,
    getState_PourFills: () => [{ fill: true, path: { getSource: () => [ringToSource(clippedFill, 10)] } }],
  });

  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', {
    net: 'USB_DP',
    rules: { planeEdgeClearanceFactor: 0 },
  });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.notEqual(reply.data.assessed, false);
    assert.ok(!reply.data.warnings?.some((w) => /pouredScale|misplaced/i.test(w)), String(reply.data.warnings));
  }

  const probe = await env.call<ProbeCopperReply>('mcp.rcp.probeCopper', { layer: 2, x: 20, y: 20, radiusMm: 1 });
  assert.equal(probe.ok, true);
  if (probe.ok) {
    const p = probe.data.pours.find((x) => x.id === 'POUR_GND_BOT');
    assert.ok(p);
    assert.equal(p.misplaced, false);
    assert.equal(p.protrusionMm, 0);
  }
});

test('Item 5: case-only net name variants emit net-hygiene warning in mcp.rcp.checkNet', async () => {
  const env = installMockEda({
    extraLines: [{ id: 'L_LOWER', net: 'gnd', layer: 1, a: { x: 2, y: 30 }, b: { x: 8, y: 30 } }],
  });
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', { net: 'USB_DP' });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.ok(
      reply.data.warnings?.some((w) => /Net hygiene: nets GND and gnd differ only in case; probably merged by EasyEDA, rename for clarity\./.test(w)),
      String(reply.data.warnings),
    );
  }
});

test('0.1.98: footprint polyline as board outline does not mark aligned pours misplaced', async () => {
  const env = installMockEda({ pouredUnitMil: 10 });
  const edaObj = (globalThis as unknown as { eda: Record<string, unknown> }).eda;
  // Chip footprint polyline on the outline layer, inside the pours. The 0.1.97 reader used this as
  // boardOutline, so every GND pour clipped to the same small box and reported identical ~92 mm
  // protrusions / −41/−30 mm centre shifts while the pour-vs-fill bboxes were only 3–7 mm apart.
  const footprint = rect(10, 20, 10, 10);
  edaObj.pcb_PrimitivePolyline = {
    getAll: async () => [
      {
        getState_PrimitiveId: () => 'FP_OUTLINE',
        getState_Layer: () => 11,
        getState_Polygon: () => ({ getSource: () => [ringToSource(footprint, 1)] }),
      },
    ],
  };

  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', {
    net: 'USB_DP',
    rules: { planeEdgeClearanceFactor: 0 },
  });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.notEqual(reply.data.assessed, false, reply.data.notAssessedReason ?? String(reply.data.warnings));
    assert.ok(!reply.data.warnings?.some((w) => /Misplaced pour fill|protrudes \d/i.test(w)), String(reply.data.warnings));
    assert.equal(reply.data.findings.filter((f) => f.kind === 'plane_split_crossing').length, 1);
  }
});

test('0.1.98: mcp.rcp.checkNet reports speedHz and speedSource for bridge assumed-speed checks', async () => {
  const env = installMockEda();
  const reply = await env.call<CheckNetReplyData>('mcp.rcp.checkNet', { net: 'USB_DP' });
  assert.equal(reply.ok, true);
  if (reply.ok) {
    assert.equal(reply.data.speedSource, 'assumed');
    assert.equal(reply.data.speedHz, 12e6);
  }
});
