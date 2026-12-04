// pickDrivers: the one driver rule the extension, the CLI audit and the tests share.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverPad, guessDrivers, loopHintsOf, parsePinRef, pickDrivers, rect, solveSets, type Board, type Component, type Pad } from '../src/index.js';

/** Parts on net SIG: each [designator, pad count, signal pin name?]. */
function board(parts: [string, number, string?][]): Board {
  const components: Component[] = [];
  const pads: Pad[] = [];
  parts.forEach(([designator, n, pinName], i) => {
    const id = `c${i}`;
    const own: Pad[] = Array.from({ length: n }, (_, k) => ({
      id: `${id}p${k}`, net: k ? 'GND' : 'SIG', layer: 1, number: String(k + 1), at: { x: i * 5, y: k }, shape: [rect(i * 5, k, i * 5 + 1, k + 1)], holeDiameter: 0, componentId: id,
      ...(k === 0 && pinName ? { pinName } : {}),
    }));
    pads.push(...own);
    components.push({ id, designator, at: { x: i * 5, y: 0 }, rotation: 0, layer: 1, padIds: own.map((p) => p.id) });
  });
  return {
    outline: [rect(0, 0, 50, 50)],
    stackup: { copper: [{ id: 1, name: 'Top', index: 0, z: 0, thicknessMm: 0.035 }], dielectrics: [] },
    nets: ['SIG', 'GND'], tracks: [], vias: [], pads, components, pours: [], keepouts: [], warnings: [],
  };
}

test('pickDrivers: a confident pin-name guess is used as is', () => {
  const p = pickDrivers(board([['U1', 8, 'RXD'], ['U2', 8, 'USART1_TX']]), 'SIG');
  assert.deepEqual([p.drivers, p.source], [['U2'], 'guessed']);
});

test('pickDrivers: when the pins do not settle it, the likeliest part is scored, whatever the pad order', () => {
  // No pin names: the IC (most pads) before a connector or a crystal.
  const parts: [string, number][] = [['J1', 10], ['U12', 64], ['X1', 2]];
  const p = pickDrivers(board(parts), 'SIG');
  assert.deepEqual([p.drivers, p.source], [['U12'], 'fallback']);
  assert.equal(p.guess.confident, false);
  // The same parts listed in another order (a board read live) pick the same driver.
  assert.deepEqual(pickDrivers(board([...parts].reverse()), 'SIG').drivers, ['U12']);
  // A named receiver is not the fallback even when it has the most pads.
  assert.deepEqual(pickDrivers(board([['U1', 64, 'RXD'], ['U2', 8], ['U3', 8]]), 'SIG').drivers, ['U2']);
  // A tie on pads goes by designator, numbers compared as numbers.
  assert.deepEqual(pickDrivers(board([['U12', 8], ['U2', 8]]), 'SIG').drivers, ['U2']);
  // A bus driven from either end (SDA) is not confident: the fallback is scored.
  const sda = board([['U2', 8, 'SDA'], ['U1', 32, 'SDA']]);
  for (const x of sda.pads) if (x.net === 'SIG') x.net = 'I2C_SDA';
  sda.nets[0] = 'I2C_SDA';
  assert.deepEqual([pickDrivers(sda, 'I2C_SDA').drivers, pickDrivers(sda, 'I2C_SDA').source], [['U1'], 'fallback']);
});

test('pickDrivers: given parts win when all are on the net; otherwise they are reported and the rule applies', () => {
  const b = board([['U1', 8], ['U2', 16]]);
  assert.deepEqual(pickDrivers(b, 'SIG', ['U1']), { drivers: ['U1'], source: 'given', guess: pickDrivers(b, 'SIG').guess });
  assert.deepEqual(pickDrivers(b, 'SIG', ['U1', 'U2']).drivers, ['U1', 'U2']);
  const bad = pickDrivers(b, 'SIG', ['U9']);
  assert.deepEqual([bad.drivers, bad.source, bad.rejected], [['U2'], 'fallback', ['U9']]);
  assert.deepEqual(pickDrivers(b, 'SIG', []).source, 'fallback', 'an empty list is no choice');
});

test('pickDrivers: no part that could drive the net leaves it empty', () => {
  const p = pickDrivers(board([['R1', 2], ['C1', 2]]), 'SIG');
  assert.deepEqual([p.drivers, p.source], [[], 'none']);
});

test('solveSets: each end alone when driven from either end', () => {
  assert.deepEqual(solveSets([]), [[]]);
  assert.deepEqual(solveSets(['U1']), [['U1']]);
  assert.deepEqual(solveSets(['U1', 'U2']), [['U1'], ['U2']]);
});

test('loopHintsOf: part.pin references, and a bare pin number for the only driver', () => {
  assert.deepEqual(parsePinRef('U2.6'), { part: 'U2', pin: '6' });
  assert.deepEqual(parsePinRef('U2'), { part: 'U2' });
  assert.deepEqual(parsePinRef('J1.A1'), { part: 'J1', pin: 'A1' });
  assert.equal(loopHintsOf(undefined), undefined);
  assert.equal(loopHintsOf({ net: 'SIG' }), undefined);
  assert.deepEqual(
    loopHintsOf({ net: 'SIG', driver: { parts: ['U2'], pin: '5' }, supplyPins: ['6'], decaps: ['C12'], receivers: ['U3.4', 'J1'] }),
    { driverPins: { U2: '5' }, supplyPins: { U2: '6' }, decaps: ['C12'], receivers: [{ part: 'U3', pin: '4' }, { part: 'J1' }] },
  );
  // Two drivers: a bare number names no part and is dropped; part.pin still works.
  assert.deepEqual(loopHintsOf({ net: 'SIG', driver: { parts: ['U1', 'U2'] }, supplyPins: ['6', 'U2.30'] }), { supplyPins: { U2: '30' } });
});

test('receivers named in the board info are never the driver, and settle a bus', () => {
  // No pin names: U1 (64 pads) is the fallback until it is named as a receiver.
  const b = board([['U1', 64], ['U2', 8], ['J1', 4]]);
  assert.deepEqual(pickDrivers(b, 'SIG').drivers, ['U1']);
  const named = pickDrivers(b, 'SIG', undefined, ['U1.1', 'J1']);
  assert.deepEqual([named.drivers, named.source], [['U2'], 'guessed']);
  assert.equal(named.guess.candidates.find((c) => c.designator === 'U1')?.role, 'receiver');
  // An I2C bus is not settled by pin names, but naming the other end as receiver does.
  const sda = board([['U2', 8, 'SDA'], ['U1', 32, 'SDA']]);
  for (const x of sda.pads) if (x.net === 'SIG') x.net = 'I2C_SDA';
  sda.nets[0] = 'I2C_SDA';
  assert.equal(guessDrivers(sda, 'I2C_SDA').confident, false);
  assert.deepEqual(guessDrivers(sda, 'I2C_SDA', ['U1']), { ...guessDrivers(sda, 'I2C_SDA', ['U1']), drivers: ['U2'], confident: true });
  // A given driver still wins over a named receiver list.
  assert.deepEqual(pickDrivers(b, 'SIG', ['U1'], ['U1']).drivers, ['U1']);
});

test('driverPad: the board-info driver pin picks among a part\'s pins on the net', () => {
  const b = board([['U1', 8]]);
  // Pin 3 of U1 also on SIG.
  b.pads.find((p) => p.number === '3')!.net = 'SIG';
  assert.equal(driverPad(b, 'U1', 'SIG')?.number, '1');
  assert.equal(driverPad(b, 'U1', 'SIG', { driverPins: { U1: '3' } })?.number, '3');
  // A pin that is not on the net falls back to the first.
  assert.equal(driverPad(b, 'U1', 'SIG', { driverPins: { U1: '5' } })?.number, '1');
});
