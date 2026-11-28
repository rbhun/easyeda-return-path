import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { analyzeNet, area, bbox } from '@returnpath/core';
import { loadBoard } from '../src/easyeda/load.js';
import { parseEasyEdaPcb } from '../src/easyeda/parse.js';
import { projectPinNames } from '../src/easyeda/project.js';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

const line = (head: object, body: object) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

/** A minimal EasyEDA Pro 3.2 project: one .epru holding the PCB and a footprint, in the object form. */
function epro2(): string {
  const pcb = [
    line({ type: 'DOCHEAD', ticket: 1 }, { docType: 'PCB', uuid: 'pcb1' }),
    line({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'SIGNAL', layerName: 'Inner1', use: false }),
    line({ type: 'NET', id: '["NET","GND"]' }, {}),
    line({ type: 'POLY', id: 'o1' }, { netName: '', layerId: 11, width: 10, path: ['R', 0, 0, 2000, 1000, 0, 0], polyType: 'BOARD_OUTLINE' }),
    line({ type: 'LINE', id: 't1' }, { netName: 'GND', layerId: 1, startX: 100, startY: -100, endX: 1900, endY: -100, width: 20 }),
    line({ type: 'POUR', id: 'p1' }, { netName: 'GND', layerId: 2, width: 0.2, name: 'POUR1', order: 1, path: [['R', 0, 0, 2000, 1000, 0, 0]] }),
    // Pour fills are in units of 10 mil; the unfilled entry is a thermal spoke stroked with its width.
    line({ type: 'POURED', id: '["POURED","p1"]' }, { pourFill: [
      { strokeWidth: 0, fill: true, path: [[5, -5, 'L', 195, -5, 195, -95, 5, -95]] },
      { strokeWidth: 1, fill: false, path: [[50, -96, 'L', 50, -99]] },
    ] }),
    line({ type: 'REGION', id: 'k1' }, { layerId: 2, prohibitType: ['COPPER', 'FILL'], path: [['R', 900, -400, 200, 200, 0, 0]], regionType: 'PROHIBIT' }),
    line({ type: 'REGION', id: 'k2' }, { layerId: 2, prohibitType: ['COMPONENT'], path: [['R', 100, -400, 200, 200, 0, 0]], regionType: 'PROHIBIT' }),
    line({ type: 'COMPONENT', id: 'c1' }, { layerId: 1, x: 1000, y: -500, angle: 0, attrs: {} }),
    line({ type: 'ATTR', id: 'a1' }, { parentId: 'c1', key: 'Footprint', value: 'fp1' }),
    line({ type: 'ATTR', id: 'a2' }, { parentId: 'c1', key: 'Designator', value: 'U1' }),
    line({ type: 'ATTR', id: 'a3' }, { parentId: 'c1', key: 'Device', value: 'dev1' }),
    line({ type: 'PAD_NET', id: '["PAD_NET","c1","1","e1"]' }, { padNet: 'GND' }),
  ];
  const footprint = [
    line({ type: 'DOCHEAD', ticket: 2 }, { docType: 'FOOTPRINT', uuid: 'fp1' }),
    line({ type: 'PAD', id: 'e1' }, { netName: '', layerId: 1, num: '1', centerX: 0, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'RECT', width: 40, height: 20 } }),
  ];
  // Pin names live in the symbol, reached through the component's device.
  const device = [
    line({ type: 'DOCHEAD', ticket: 3 }, { docType: 'DEVICE', uuid: 'dev1' }),
    line({ type: 'META', id: 'META' }, { attributes: { Symbol: 'sym1', Footprint: 'fp1' } }),
  ];
  const symbol = [
    line({ type: 'DOCHEAD', ticket: 4 }, { docType: 'SYMBOL', uuid: 'sym1' }),
    line({ type: 'PIN', id: 'pin1' }, { x: 0, y: 0 }),
    line({ type: 'ATTR', id: 'pa1' }, { parentId: 'pin1', key: 'Pin Number', value: '1' }),
    line({ type: 'ATTR', id: 'pa2' }, { parentId: 'pin1', key: 'Pin Name', value: 'GND' }),
  ];
  const dir = mkdtempSync(join(tmpdir(), 'epro2-'));
  const file = join(dir, 'board.epro2');
  writeFileSync(file, zipSync({ 'project2.json': strToU8('{}'), 'board.epru': strToU8([...footprint, ...device, ...symbol, ...pcb].join('\n')) }));
  return file;
}

test('.epro2 (one .epru, object form): layers in use, tracks, 10 mil pour fills with spokes, keepout words, footprint pads', () => {
  const b = loadBoard(epro2());
  assert.deepEqual(b.stackup.copper.map((c) => c.id), [1, 2]);
  assert.equal(b.tracks.length, 1);
  const pour = b.pours.find((p) => p.id === 'p1')!;
  const f = bbox(pour.poured!);
  assert.ok(Math.abs(f.maxX - 195 * 0.254) < 1e-6 && Math.abs(f.minY + 99 * 0.254 + 0.127) < 0.01, JSON.stringify(f));
  assert.ok(Math.abs(area(pour.poured!) - (190 * 90 + 3 * 1) * 0.254 ** 2) < 0.2, String(area(pour.poured!)));
  assert.deepEqual(b.keepouts.map((k) => k.id), ['k1']);
  const pad = b.pads.find((p) => p.componentId === 'c1')!;
  assert.equal(pad.net, 'GND');
  assert.ok(Math.abs(area(pad.shape) - 40 * 20 * 0.0254 ** 2) < 1e-6);
  assert.equal(b.components[0].designator, 'U1');
  assert.equal(pad.pinName, 'GND', 'pin name from the symbol of the device');
});

test('.epro2 pin names by designator, through the device of each PCB component and its symbol', () => {
  const names = projectPinNames(unzipSync(new Uint8Array(readFileSync(epro2()))));
  assert.deepEqual([...names.byDesignator.get('U1') ?? []], [['1', 'GND']]);
  assert.deepEqual([...names.byDevice.get('dev1') ?? []], [['1', 'GND']]);
});

test('4-layer .epro2: LAYER_PHYS record order (3,7,5,1,361,15,362,16,363,2,6,8,4) sets Top → Inner1 → Inner2 → Bottom and dielectrics without SUBSTRATE LAYER records', () => {
  const pcb = [
    line({ type: 'DOCHEAD', ticket: 1 }, { docType: 'PCB', uuid: 'pcb4' }),
    // Scrambled LAYER file order: Inner2 (16) appears before Inner1 (15), and no active SUBSTRATE LAYER records exist.
    line({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",3]' }, { layerId: 3, layerType: 'TOP_SILK', layerName: 'Top Silkscreen', use: true }),
    line({ type: 'LAYER', id: '["LAYER",4]' }, { layerId: 4, layerType: 'BOT_SILK', layerName: 'Bottom Silkscreen', use: true }),
    line({ type: 'LAYER', id: '["LAYER",5]' }, { layerId: 5, layerType: 'TOP_SOLDER_MASK', layerName: 'Top Solder Mask', use: true }),
    line({ type: 'LAYER', id: '["LAYER",6]' }, { layerId: 6, layerType: 'BOT_SOLDER_MASK', layerName: 'Bottom Solder Mask', use: true }),
    line({ type: 'LAYER', id: '["LAYER",7]' }, { layerId: 7, layerType: 'TOP_PASTE_MASK', layerName: 'Top Paste Mask', use: true }),
    line({ type: 'LAYER', id: '["LAYER",8]' }, { layerId: 8, layerType: 'BOT_PASTE_MASK', layerName: 'Bottom Paste Mask', use: true }),
    line({ type: 'LAYER', id: '["LAYER",16]' }, { layerId: 16, layerType: 'PLANE', layerName: 'Inner2', use: true }),
    line({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    line({ type: 'LAYER', id: '["LAYER",17]' }, { layerId: 17, layerType: 'SIGNAL', layerName: 'Inner3', use: false }),
    line({ type: 'LAYER', id: '["LAYER",361]' }, { layerId: 361, layerType: 'SUBSTRATE', layerName: 'Dielectric1', use: false }),
    // Real EasyEDA export LAYER_PHYS order (top-to-bottom). The trailing constant after isKeepIsland is 1 on every record, not a zIndex.
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",3]' }, { material: null, thickness: 0, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",7]' }, { material: null, thickness: 0, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",5]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { material: null, thickness: 1.378, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",15]' }, { material: null, thickness: 0.689, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",362]' }, { material: 'FR4', thickness: 44.0, permittivity: 4.5, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",16]' }, { material: null, thickness: 0.689, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",363]' }, { material: 'PP', thickness: 7.5, permittivity: 4.4, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { material: null, thickness: 1.378, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",6]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",8]' }, { material: null, thickness: 0, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",4]' }, { material: null, thickness: 0, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'NET', id: '["NET","GND"]' }, {}),
    line({ type: 'NET', id: '["NET","SIG_TOP"]' }, {}),
    line({ type: 'NET', id: '["NET","SIG_BOT"]' }, {}),
    line({ type: 'POLY', id: 'o1' }, { netName: '', layerId: 11, width: 10, path: ['R', 0, 0, 2000, 1000, 0, 0], polyType: 'BOARD_OUTLINE' }),
    // Inner1 has a wide slot across the middle; Inner2 is solid GND.
    line({ type: 'FILL', id: 'p15' }, { netName: 'GND', layerId: 15, width: 0, fillStyle: 2, path: ['R', 0, 0, 2000, 1000, 0, 0] }),
    line({ type: 'REGION', id: 'slot15' }, { layerId: 15, prohibitType: ['PLANE'], path: ['R', 800, 0, 400, 1000, 0, 0] }),
    line({ type: 'FILL', id: 'p16' }, { netName: 'GND', layerId: 16, width: 0, fillStyle: 2, path: ['R', 0, 0, 2000, 1000, 0, 0] }),
    // Identical horizontal traces on Top and Bottom crossing x = 800..1200 mil.
    line({ type: 'LINE', id: 't_top' }, { netName: 'SIG_TOP', layerId: 1, startX: 200, startY: -500, endX: 1800, endY: -500, width: 10 }),
    line({ type: 'LINE', id: 't_bot' }, { netName: 'SIG_BOT', layerId: 2, startX: 200, startY: -500, endX: 1800, endY: -500, width: 10 }),
  ].join('\n');

  const b = parseEasyEdaPcb({ pcb });
  assert.deepEqual(b.stackup.copper.map((c) => c.id), [1, 15, 16, 2]);
  assert.deepEqual(b.stackup.copper.map((c) => c.name), ['Top Layer', 'Inner1', 'Inner2', 'Bottom Layer']);
  assert.equal(b.stackup.dielectrics.length, 3);
  assert.ok(Math.abs(b.stackup.dielectrics[0].thicknessMm - 7.5 * 0.0254) < 1e-6);
  assert.ok(Math.abs(b.stackup.dielectrics[1].thicknessMm - 44.0 * 0.0254) < 1e-6);
  assert.ok(Math.abs(b.stackup.dielectrics[2].thicknessMm - 7.5 * 0.0254) < 1e-6);
  assert.ok(Math.abs(b.stackup.copper[0].thicknessMm! - 1.378 * 0.0254) < 1e-6, 'copper thickness is mil');
  assert.ok(!b.warnings.some((w) => /no layer stack/i.test(w)), b.warnings.join('\n'));
  assert.ok(b.warnings.some((w) => /copper thickness read as mil/.test(w)), b.warnings.join('\n'));

  // Top chain's nearest plane is Inner1 (sees the slot); Bottom chain's nearest plane is Inner2 (solid, no gap).
  const topAn = analyzeNet(b, 'SIG_TOP');
  const botAn = analyzeNet(b, 'SIG_BOT');
  assert.equal(topAn.chains[0].ref?.layer, 15);
  assert.ok(Math.abs(topAn.chains[0].ref!.h - 7.5 * 0.0254) < 1e-6);
  assert.ok(topAn.chains[0].gaps.length > 0, 'Top trace should see the Inner1 slot');
  assert.equal(botAn.chains[0].ref?.layer, 16);
  assert.ok(Math.abs(botAn.chains[0].ref!.h - 7.5 * 0.0254) < 1e-6);
  assert.equal(botAn.chains[0].gaps.length, 0, 'Bottom trace over solid Inner2 should have no gap');
});

test('2-layer .epro2 with inactive SUBSTRATE LAYER 361 reads h from LAYER_PHYS without "no layer stack" warning', () => {
  const pcb = [
    line({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",361]' }, { layerId: 361, layerType: 'SUBSTRATE', layerName: 'Dielectric1', use: false }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",5]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { material: null, thickness: 1.378, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",361]' }, { material: 'FR4', thickness: 59.449, permittivity: 4.5, lossTangent: 0, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",2]' }, { material: null, thickness: 1.378, permittivity: null, lossTangent: null, isKeepIsland: true }),
    line({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",6]' }, { material: '', thickness: 0.394, permittivity: 3.3, lossTangent: 0.02, isKeepIsland: true }),
  ].join('\n');
  const b = parseEasyEdaPcb({ pcb });
  assert.deepEqual(b.stackup.copper.map((c) => c.id), [1, 2]);
  assert.ok(Math.abs(b.stackup.dielectrics[0].thicknessMm - 59.449 * 0.0254) < 1e-6);
  assert.equal(b.stackup.dielectrics[0].er, 4.5);
  assert.ok(!b.warnings.some((w) => /no layer stack/i.test(w)), b.warnings.join('\n'));
});

test('out-of-order inner LAYER records without LAYER_PHYS still fall back to ID order Inner1 before Inner2', () => {
  const pcb = [
    line({ type: 'LAYER', id: '["LAYER",1]' }, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true }),
    line({ type: 'LAYER', id: '["LAYER",16]' }, { layerId: 16, layerType: 'PLANE', layerName: 'Inner2', use: true }),
    line({ type: 'LAYER', id: '["LAYER",15]' }, { layerId: 15, layerType: 'PLANE', layerName: 'Inner1', use: true }),
    line({ type: 'LAYER', id: '["LAYER",2]' }, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
  ].join('\n');
  const b = parseEasyEdaPcb({ pcb });
  assert.deepEqual(b.stackup.copper.map((c) => c.id), [1, 15, 16, 2]);
});
