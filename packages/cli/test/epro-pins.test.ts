// Pin names from an .epro (devices in project.json, symbols in SYMBOL/*.esym): the CLI names pins
// as EasyEDA's netlist names them for the extension, so the driver guess is the same live and offline.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, unzipSync } from 'fflate';
import { loadBoard } from '../src/easyeda/load.js';
import { projectPinNames, symbolPinNames } from '../src/easyeda/project.js';
import { parseRecords } from '../src/easyeda/records.js';

// The array form EasyEDA writes in an .epro's symbols: ATTR [id, parent pin, key, value, x, y, ...].
const esym = [
  '["DOCTYPE","SYMBOL","1.1"]',
  '["PIN","e0",1,null,20,0,10,180,null,0,0]',
  '["ATTR","e1","e0","NAME","USART1_TX",0,0,null,null,0,"st1",0]',
  '["ATTR","e2","e0","NUMBER","1",0,0,null,null,0,"st2",0]',
  '["ATTR","e3","e0","Pin Type","OUT",0,0,null,null,0,"st2",0]',
  '["PIN","e4",1,null,-20,0,10,0,null,0,0]',
  '["ATTR","e5","e4","NAME","2",0,0,null,null,0,"st2",0]',
  '["ATTR","e6","e4","NUMBER","2",0,0,null,null,0,"st1",0]',
  '["ATTR","e17","","Designator","U?",0,0,null,null,0,"st2",0]',
].join('\n');

test('.epro symbol ATTRs are read as [id, parent, key, value]; PCB ATTRs keep their layout', () => {
  const [name] = parseRecords(esym).filter((r) => r.type === 'ATTR');
  assert.deepEqual([name.parentId, name.key, name.value], ['e0', 'NAME', 'USART1_TX']);
  const [pcb] = parseRecords('["ATTR","e392",0,"e390",3,null,null,"Device","665b131bcda0e39d",0,0,"default",45]');
  assert.deepEqual([pcb.parentId, pcb.layerId, pcb.key, pcb.value], ['e390', 3, 'Device', '665b131bcda0e39d']);
  // A pin named only by its number carries no name.
  assert.deepEqual([...symbolPinNames(esym)], [['1', 'USART1_TX']]);
});

test('.epro pin names by device: project.json links each device to its symbol', () => {
  const project = { devices: { dev1: { uuid: 'dev1', attributes: { Symbol: 'sym1' } }, dev2: { uuid: 'dev2', attributes: { Symbol: 'missing' } } } };
  const names = projectPinNames({ 'project.json': strToU8(JSON.stringify(project)), 'SYMBOL/sym1.esym': strToU8(esym) });
  assert.deepEqual([...names.byDevice.keys()], ['dev1']);
  assert.deepEqual([...names.byDevice.get('dev1')!], [['1', 'USART1_TX']]);
});

const here = dirname(fileURLToPath(import.meta.url));
const file = process.env.RP_BOARD ?? join(here, '../../../sample/PCB1.epro');
const skip = existsSync(file) && file.endsWith('.epro') ? false : `no .epro board at ${file} (set RP_BOARD)`;

test('real .epro: the loaded pads carry the names the extension reads by designator', { skip }, () => {
  const board = loadBoard(file);
  const byDesignator = projectPinNames(unzipSync(new Uint8Array(readFileSync(file)))).byDesignator;
  assert.ok(byDesignator.size > 0, 'the project names some parts');
  const comps = new Map(board.components.map((c) => [c.id, c.designator]));
  const named = board.pads.filter((p) => p.pinName);
  assert.ok(named.length > 0, 'some pads named');
  for (const p of board.pads) {
    if (!p.componentId) continue;
    assert.equal(p.pinName, byDesignator.get(comps.get(p.componentId)!)?.get(p.number), `${comps.get(p.componentId)} pad ${p.number}`);
  }
});
