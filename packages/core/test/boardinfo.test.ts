import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { formatBoardInfoCsv, infoRails, mergeBoardInfo, netInfo, parseAmps, parseBoardInfoCsv, parseReferenceNets, parseVolts, railInfo, signalKindForProtocol, splitCsv, withNet, withRail } from '../src/index.js';

const sample = readFileSync(new URL('../../extension/examples/board-info-sample.csv', import.meta.url), 'utf8');

test('board info: the sample CSV reads without warnings into nets, loads and layers', () => {
  const { info, warnings } = parseBoardInfoCsv(sample);
  assert.deepEqual(warnings, []);
  assert.equal(info.nets.length, 11);
  assert.equal(info.loads.length, 5);
  assert.equal(info.layers.length, 4);
  const scl = netInfo(info, 'I2C_SCL')!;
  assert.deepEqual(scl, { net: 'I2C_SCL', kind: 'clock', protocol: 'I2C', speedHz: 400e3, driver: { parts: ['U1'], pin: '12', pinName: 'PB6' }, receivers: ['U4', 'U5'], reference: 'GND on In1', notes: 'pull-ups R7/R8 4.7k to 3V3' });
  assert.equal(netInfo(info, 'USB_DP')!.kind, 'diff pair');
  assert.equal(netInfo(info, 'USB_DP')!.diffPartner, 'USB_DN');
  assert.deepEqual(netInfo(info, 'LED_STATUS')!.driver, { parts: [] }, 'driver "none": no driver loop');
  assert.deepEqual(railInfo(info, '3V3'), { voltage: 3.3, source: 'U2', loads: [{ part: 'U1', typicalA: 0.045, peakA: 0.12 }, { part: 'U4', typicalA: 0.002, peakA: 0.005 }, { part: 'U5', typicalA: 0.015, peakA: 0.03 }, { part: 'U6', typicalA: 0.008, peakA: 0.025 }] });
  assert.deepEqual(infoRails(info).sort(), ['3V3', 'VBUS']);
  assert.equal(info.layers.find(l => l.layer === 'In2')!.splits, '3V3 / VBUS split under U2');
});

test('board info: export writes the same CSV format, and reading it back gives the same info', () => {
  const { info } = parseBoardInfoCsv(sample);
  const csv = formatBoardInfoCsv(info);
  assert.ok(csv.startsWith('row,net,kind,protocol,speed,'));
  assert.deepEqual(parseBoardInfoCsv(csv), { info, warnings: [] });
});

test('board info: header names are matched loosely, Excel semicolon files and quoted cells are read, bad cells are reported by line', () => {
  const text = '\uFEFFRow;Net;Kind;Speed;Driver part;Typical current;Notes;Colour\r\nnet;CLK;Clock;8 MHz;U1;;"say ""hi""; twice";red\r\nnet;X;wobbly;fast;;;;\r\nload;3V3;;;;lots;;\r\nfoo;;;;;;;\r\n';
  const { info, warnings } = parseBoardInfoCsv(text);
  assert.deepEqual(netInfo(info, 'CLK'), { net: 'CLK', kind: 'clock', speedHz: 8e6, driver: { parts: ['U1'] }, notes: 'say "hi"; twice' });
  assert.deepEqual(warnings, [
    'line 1: column "Colour" is not known and is ignored',
    'line 3: kind "wobbly" is not one of clock, data, bus, diff pair, power, ground, analog, control',
    'line 3: speed "fast" is not a frequency (use 400k, 12 MHz or 115200)',
    'line 4: typical_current "lots" is not a current (use 150mA or 0.15)',
    'line 5: row "foo" is not net, load or layer',
  ]);
  assert.deepEqual(splitCsv('a,"b\nc",d\n'), [['a', 'b\nc', 'd']]);
  assert.match(parseBoardInfoCsv('net,kind\nA,clock\n').warnings[0], /first column must be "row"/);
});

test('board info: edge class and drive type round-trip, and a bad cell is reported', () => {
  const { info, warnings } = parseBoardInfoCsv('row,net,edge,drive\nnet,CS,normal,push-pull\nnet,SDA,slow,open-drain\nnet,X,quick,both\n');
  assert.equal(netInfo(info, 'CS')!.edge, 'normal');
  assert.equal(netInfo(info, 'CS')!.drive, 'push-pull');
  assert.equal(netInfo(info, 'SDA')!.drive, 'open-drain');
  assert.deepEqual(warnings, [
    'line 4: edge "quick" is not fast, normal or slow',
    'line 4: drive "both" is not push-pull or open-drain',
  ]);
  const back = parseBoardInfoCsv(formatBoardInfoCsv(info));
  assert.equal(netInfo(back.info, 'SDA')!.edge, 'slow');
  assert.equal(netInfo(back.info, 'SDA')!.drive, 'open-drain');
});

test('board info: currents, voltages and protocols', () => {
  assert.equal(parseAmps('150mA'), 0.15);
  assert.equal(parseAmps('0,2'), 0.2);
  assert.equal(parseAmps('1.5 A'), 1.5);
  assert.equal(parseAmps('500uA'), 0.0005);
  assert.equal(parseAmps('a lot'), undefined);
  assert.equal(parseVolts('3V3'), 3.3);
  assert.equal(parseVolts('1.8V'), 1.8);
  assert.equal(parseVolts('5'), 5);
  assert.equal(signalKindForProtocol('I²C')?.type, 'i2c');
  assert.equal(signalKindForProtocol('QSPI')?.type, 'spi');
  assert.equal(signalKindForProtocol('RS-485')?.type, 'uart');
  assert.equal(signalKindForProtocol('USB 2.0 FS')?.label, 'USB 2.0 FS');
  assert.equal(signalKindForProtocol('custom'), undefined);
});

test('board info: an import adds to what is there, a manual change overrides one field, a rail change keeps pins and peak currents', () => {
  const { info } = parseBoardInfoCsv(sample);
  const edited = withNet(info, 'I2C_SCL', { speedHz: 1e6 });
  assert.equal(netInfo(edited, 'I2C_SCL')!.speedHz, 1e6);
  assert.equal(netInfo(edited, 'I2C_SCL')!.protocol, 'I2C', 'other fields kept');
  const more = parseBoardInfoCsv('row,net,notes\nnet,I2C_SCL,new note\nnet,NEW,\n').info;
  const merged = mergeBoardInfo(edited, more);
  assert.equal(netInfo(merged, 'I2C_SCL')!.notes, 'new note');
  assert.equal(netInfo(merged, 'I2C_SCL')!.speedHz, 1e6, 'blank cells leave the field as it was');
  assert.ok(netInfo(merged, 'NEW'));

  const rail = withRail(info, '3V3', { source: 'U2', loads: [{ part: 'U1', typicalA: 0.06 }, { part: 'U9', typicalA: 0.01 }] });
  const rows = rail.loads.filter(l => l.net === '3V3');
  assert.deepEqual(rows.map(r => r.load?.part), ['U1', 'U9'], 'U4, U5 and U6 are no longer loads');
  assert.deepEqual(rows[0], { net: '3V3', voltage: 3.3, source: { part: 'U2', pin: '5' }, load: { part: 'U1', pin: '1' }, typicalA: 0.06, peakA: 0.12, notes: 'MCU at full speed' });
  assert.deepEqual(rows[1], { net: '3V3', voltage: 3.3, source: { part: 'U2', pin: '5' }, load: { part: 'U9' }, typicalA: 0.01 });
  assert.equal(rail.loads.filter(l => l.net === 'VBUS').length, 1, 'other rails untouched');
});

test('board info: a net or rail row matches the board net in any letter case', () => {
  const { info } = parseBoardInfoCsv('row,net,kind,voltage,source_part,load_part,typical_current\nnet,i2c_scl,clock\nload,3v3,,3.3,U2,U1,40mA\nnet,I2C_SCL,data\nload,3V3,,,,U4,2mA\n');
  assert.deepEqual(info.nets, [{ net: 'I2C_SCL', kind: 'data' }], 'the later row for the net wins, as for a repeated row');
  assert.deepEqual(railInfo(info, '3V3'), { voltage: 3.3, source: 'U2', loads: [{ part: 'U1', typicalA: 0.04, peakA: undefined }, { part: 'U4', typicalA: 0.002, peakA: undefined }] });
  assert.deepEqual(infoRails(info), ['3v3']);
  const merged = mergeBoardInfo(info, { nets: [{ net: 'I2c_Scl', speedHz: 1e5 }], loads: [{ net: '3V3', load: { part: 'U1' }, typicalA: 0.05 }], layers: [] });
  assert.equal(merged.nets.length, 1);
  assert.equal(netInfo(merged, 'i2c_scl')?.speedHz, 1e5);
  assert.equal(merged.loads.filter(l => l.load?.part === 'U1').length, 1);
  const rail = withRail(info, '3V3', { source: 'U2', loads: [{ part: 'U4' }] });
  assert.deepEqual(rail.loads.map(l => [l.net, l.load?.part]), [['3V3', 'U4']], 'the wizard\'s rail replaces the rows of 3v3');
});

test('board info: parseReferenceNets extracts ground/reference nets from free-text cells', () => {
  assert.deepEqual(parseReferenceNets('GND on In1', ['GND', '48V_PGND']), ['GND']);
  assert.deepEqual(parseReferenceNets('48V_PGND', ['GND', '48V_PGND']), ['48V_PGND']);
  assert.deepEqual(parseReferenceNets('gnd, agnd', ['GND', 'AGND']), ['GND', 'AGND']);
  assert.deepEqual(parseReferenceNets('48V_PGND on Inner2'), ['48V_PGND']);
  assert.deepEqual(parseReferenceNets(''), []);
});

test('supply_pin and decap columns round-trip, one value or a list', async () => {
  const { parseBoardInfoCsv, formatBoardInfoCsv } = await import('../src/index.js');
  const csv = 'row,net,driver_part,supply_pin,decap,receivers\nnet,SCK,U1;U2,U1.6;U2.30,C12;C40,U3.4\n';
  const { info, warnings } = parseBoardInfoCsv(csv);
  assert.deepEqual(warnings, []);
  assert.deepEqual([info.nets[0].supplyPins, info.nets[0].decaps, info.nets[0].receivers], [['U1.6', 'U2.30'], ['C12', 'C40'], ['U3.4']]);
  assert.deepEqual(parseBoardInfoCsv(formatBoardInfoCsv(info)).info, info);
  // Header spellings.
  assert.deepEqual(parseBoardInfoCsv('Row,Net,Supply Pin,Decoupling\nnet,SCK,6,C12\n').info.nets[0], { net: 'SCK', supplyPins: ['6'], decaps: ['C12'] });
});
