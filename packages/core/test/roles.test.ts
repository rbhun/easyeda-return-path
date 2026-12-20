// Role guesses the review corrects on the R-Com dongle, on a synthetic board (0.1.124): a clock
// source behind a damping resistor, a supply pin fed through a ferrite, an MCU with both VDD and
// VDDA, and a pulled-up SPI output.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverEntry, driverLoop, guessDrive, guessDrivers, rect, type Board, type Component, type Pad } from '../src/index.js';
import { fourLayer, IN1, SHEET, TOP } from './four-layer.js';

let n = 0;
function part(designator: string, at: { x: number; y: number }, pins: [string, string, string][]): { comp: Component; pads: Pad[] } {
  const id = `c${designator}`;
  const pads = pins.map(([number, net, pinName], i) => ({ id: `${designator}.${number}`, net, layer: TOP, number, at: { x: at.x + i * 1.27, y: at.y }, shape: [rect(at.x + i * 1.27, at.y, 0.6, 0.6)], holeDiameter: 0, componentId: id, pinName }));
  n++;
  return { comp: { id, designator, at, rotation: 0, layer: TOP, padIds: pads.map((p) => p.id) }, pads };
}

function board(parts: { comp: Component; pads: Pad[] }[], nets: string[]): Board {
  return fourLayer({ tracks: [], pads: parts.flatMap((p) => p.pads), vias: [], components: parts.map((p) => p.comp), nets, pours: [{ layer: IN1, poured: SHEET }] });
}

test('a clock source behind its damping resistor is the driver, and drives the net at the resistor', () => {
  // MCLK: U2 (codec) receives on pin MCLK; U13 (VCXO) drives OUT into $N1, R44 joins $N1 to MCLK.
  const b = board([
    part('U2', { x: 30, y: 10 }, [['1', 'MCLK', 'MCLK'], ['2', 'GND', 'GND'], ['3', '3V3', 'VDD']]),
    part('R44', { x: 10, y: 10 }, [['1', '$N1', '1'], ['2', 'MCLK', '2']]),
    part('U13', { x: 4, y: 10 }, [['3', '$N1', 'OUT'], ['2', 'GND', 'GND'], ['4', '$2N161', '4']]),
    part('FB3', { x: 4, y: 14 }, [['1', '3V3', '1'], ['2', '$2N161', '2']]),
    part('C40', { x: 4, y: 6 }, [['1', '$2N161', '1'], ['2', 'GND', '2']]),
  ], ['MCLK', '$N1', '3V3', '$2N161']);
  const guess = guessDrivers(b, 'MCLK');
  assert.deepEqual(guess.drivers, ['U13'], JSON.stringify(guess.candidates.map((c) => [c.designator, c.role, c.why])));
  const entry = driverEntry(b, 'U13', 'MCLK');
  assert.equal(entry?.through?.designator, 'R44');
  assert.equal(entry?.pad.id, 'R44.2');
  // U13's VDD is on $2N161, which reaches 3V3 through FB3: that is its supply pin, and C40 its decap.
  const loop = driverLoop(b, 'U13', 'MCLK', 'GND');
  assert.equal(loop?.supplyPin?.id, 'U13.4', JSON.stringify(loop?.supplyPin));
  assert.equal(loop?.decap?.component.designator, 'C40');
});

test('an MCU output is powered from VDD, not the nearer VDDA', () => {
  const b = board([
    part('U1', { x: 4, y: 10 }, [['1', 'MOSI', 'PA7/SPI1_MOSI'], ['2', '3V3A', 'VDDA'], ['3', 'GND', 'VSS'], ['9', '3V3', 'VDD']]),
    part('U5', { x: 30, y: 10 }, [['1', 'MOSI', 'SDI'], ['2', 'GND', 'GND']]),
    part('C1', { x: 6, y: 12 }, [['1', '3V3A', '1'], ['2', 'GND', '2']]),
    part('C2', { x: 14, y: 12 }, [['1', '3V3', '1'], ['2', 'GND', '2']]),
  ], ['MOSI', '3V3', '3V3A']);
  const loop = driverLoop(b, 'U1', 'MOSI', 'GND');
  assert.equal(loop?.supplyPin?.net, '3V3', JSON.stringify(loop?.supplyPin));
  // A supply pin given as input wins over the guess.
  assert.equal(driverLoop(b, 'U1', 'MOSI', 'GND', { supplyPins: { U1: 'U1.2' } })?.supplyPin?.net, '3V3A');
  assert.equal(driverLoop(b, 'U1', 'MOSI', 'GND', { supplyPins: { U1: 'VDDA' } })?.supplyPin?.net, '3V3A');
});

test('a pull-up on an SPI output does not make it open-drain; on an IRQ line it does', () => {
  const parts = (net: string, pin: string) => [
    part('U7', { x: 4, y: 10 }, [['1', net, pin], ['2', 'GND', 'GND']]),
    part('U1', { x: 30, y: 10 }, [['1', net, 'PA6'], ['2', 'GND', 'VSS']]),
    part('R9', { x: 10, y: 14 }, [['1', net, '1'], ['2', '3V3', '2']]),
  ];
  assert.equal(guessDrive(board(parts('MISO', 'SDO'), ['MISO', '3V3']), 'MISO'), 'push-pull');
  assert.equal(guessDrive(board(parts('ETH_SDO', 'SDO'), ['ETH_SDO', '3V3']), 'ETH_SDO'), 'push-pull');
  assert.equal(guessDrive(board(parts('ETH_IRQ', 'INT_N'), ['ETH_IRQ', '3V3']), 'ETH_IRQ'), 'open-drain');
  assert.equal(guessDrive(board(parts('WAKE', 'IO7'), ['WAKE', '3V3']), 'WAKE'), 'open-drain');
});

test('a pulled-up signal beside the output is not its supply pin', () => {
  // RESET has a pull-up to 3V3 and sits next to MOSI; VDD is further along the package.
  const b = board([
    part('U1', { x: 4, y: 10 }, [['1', 'MOSI', 'PA7'], ['2', 'RESET', 'PC4'], ['3', 'GND', 'VSS'], ['9', '3V3', 'VDD']]),
    part('U5', { x: 30, y: 10 }, [['1', 'MOSI', 'SDI'], ['2', 'GND', 'GND']]),
    part('R9', { x: 10, y: 14 }, [['1', 'RESET', '1'], ['2', '3V3', '2']]),
    part('C2', { x: 8, y: 12 }, [['1', '3V3', '1'], ['2', 'GND', '2']]),
  ], ['MOSI', 'RESET', '3V3']);
  const loop = driverLoop(b, 'U1', 'MOSI', 'GND');
  assert.equal(loop?.supplyPin?.net, '3V3', JSON.stringify(loop?.supplyPin));
  assert.equal(loop?.decap?.component.designator, 'C2');
});
