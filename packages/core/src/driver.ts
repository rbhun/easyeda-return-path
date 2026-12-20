// Which part drives a signal net (D3), guessed from schematic pin names with the pin-hint rules,
// and the driver-side close of the return loop (brief: "rising edge → VDD, falling edge → VSS").
import { isGroundNet, looksLikePowerNet, returnPads } from './dc/rails.js';
import { netKey, resolveNet, sameNet, uniqueNets } from './nets.js';
import { dist } from './geom.js';
import type { Board, Component, Pad, Pt } from './types.js';
import type { NetInfo } from './boardinfo.js';

/** `U2.6` → { part: 'U2', pin: '6' }; `U2` → { part: 'U2' }. */
export function parsePinRef(ref: string): { part: string; pin?: string } {
  const i = ref.indexOf('.');
  return i > 0 && i < ref.length - 1 ? { part: ref.slice(0, i).trim(), pin: ref.slice(i + 1).trim() } : { part: ref.trim() };
}

/**
 * What the board info says about how a net's loop closes, instead of what the board alone would
 * suggest. Pins are pad numbers, keyed by the part's designator.
 */
export interface LoopHints {
  /** The driver's pin on the net, per part (a part with several pins on the net). */
  driverPins?: Record<string, string>;
  /** The driver's supply pin that closes the other edge, per part. */
  supplyPins?: Record<string, string>;
  /** Decaps (designators) allowed to close it; the first that fits a driver's pair is used. */
  decaps?: string[];
  /** Named receivers, with the pin when given. */
  receivers?: { part: string; pin?: string }[];
}

/**
 * The hints in a net's board info. A bare pin number (`6`, not `U2.6`) belongs to the driver when
 * the net names exactly one; with several it is ignored.
 */
export function loopHintsOf(info: NetInfo | undefined): LoopHints | undefined {
  if (!info) return undefined;
  const parts = info.driver?.parts ?? [];
  const only = parts.length === 1 ? parts[0] : undefined;
  const byPart = (refs: readonly string[] | undefined): Record<string, string> | undefined => {
    const out: Record<string, string> = {};
    for (const r of refs ?? []) {
      const ref = parsePinRef(r);
      if (ref.pin) out[ref.part] = ref.pin;
      else if (only && ref.part) out[only] = ref.part;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const hints: LoopHints = {};
  const driverPins = byPart(info.driver?.pin ? [info.driver.pin] : undefined);
  const supplyPins = byPart(info.supplyPins);
  if (driverPins) hints.driverPins = driverPins;
  if (supplyPins) hints.supplyPins = supplyPins;
  if (info.decaps?.length) hints.decaps = [...info.decaps];
  if (info.receivers?.length) hints.receivers = info.receivers.map(parsePinRef).filter((r) => r.part);
  return Object.keys(hints).length ? hints : undefined;
}

/** A part's pad on the net: the hinted pin when it is on the net, else its first pad there. */
export function driverPad(board: Board, designator: string, net: string, hints?: LoopHints): Pad | undefined {
  const comp = board.components.find((c) => c.designator === designator);
  if (!comp) return undefined;
  const on = board.pads.filter((p) => p.componentId === comp.id && sameNet(p.net, net));
  const pin = hints?.driverPins?.[designator];
  return (pin !== undefined ? on.find((p) => p.number === pin) : undefined) ?? on[0];
}

export type PinRole = 'driver' | 'receiver' | 'bidirectional' | 'unknown';

export interface DriverCandidate {
  designator: string;
  pad: Pad;
  /** How many pads the part has. */
  pads: number;
  role: PinRole;
  /** Why the role was guessed, for the dialog and the log. */
  why: string;
}

export interface DriverGuess {
  candidates: DriverCandidate[];
  /** Designators guessed to drive the net. */
  drivers: string[];
  /** True when the guess needs no confirmation. */
  confident: boolean;
}

// Pin-hint database (docs/pin-hint-database.md): the part whose pin carries one of these names drives the net.
const DRIVE_RE = /^(?:TXD?\d*|MOSI|COPI|SDO|DOUT|DO|SO|OUT\d*|CLK_?OUT|MCO\d*|XO|XOUT|X(?:TAL)?_?OUT|OSC_?OUT|PWM\w*)$/i;
const RECEIVE_RE = /^(?:RXD?\d*|MISO|CIPO|SDI|DIN|DI|SI|IN\d*|CLK_?IN|XI|XIN|X(?:TAL)?_?IN|OSC_?IN)$/i;
const BIDIR_RE = /^(?:SDA|SCL|SWDIO|MDIO|D[PM+-]|USB_?D[PMN+-]|DATA|IO\d*)$/i;

/** Pin names such as "PA9/USART1_TX" are split into tokens, and peripheral prefixes dropped. */
function tokens(name: string): string[] {
  return name
    .split(/[\s/(),;|]+|-(?=[A-Z])/i)
    .filter(Boolean)
    .map((t) => t.replace(/^(?:U?S?ART|LPUART|UART|SPI|I2C|I2S|QSPI)\d*_/i, ''));
}

export function pinRole(name: string | undefined): { role: PinRole; why: string } {
  if (!name) return { role: 'unknown', why: 'no pin name' };
  const tok = tokens(name);
  const hit = (re: RegExp) => tok.find((t) => re.test(t));
  // A shared pin such as "SDA/MOSI" can do either; the bidirectional name wins.
  const b = hit(BIDIR_RE);
  if (b) return { role: 'bidirectional', why: `pin ${name} (${b} is driven from either end)` };
  const d = hit(DRIVE_RE);
  if (d) return { role: 'driver', why: `pin ${name} (${d} drives)` };
  const r = hit(RECEIVE_RE);
  if (r) return { role: 'receiver', why: `pin ${name} (${r} receives)` };
  return { role: 'unknown', why: `pin ${name}` };
}

/** A two-pad part in series with a signal: resistor, ferrite or inductor (a capacitor blocks DC, a diode is not a link). */
const SERIES_DES_RE = /^(?:R|FB|L)\d/i;

export interface SeriesLink {
  part: Component;
  /** Its pad on the net, and its pad on the other side. */
  onNet: Pad;
  other: Pad;
}

/** Two-pad series parts joining `net` to another net that is neither ground nor a power rail. */
export function seriesLinks(board: Pick<Board, 'components' | 'pads'>, net: string): SeriesLink[] {
  const pads = new Map(board.pads.map((p) => [p.id, p]));
  const out: SeriesLink[] = [];
  for (const c of board.components) {
    if (!SERIES_DES_RE.test(c.designator) || c.padIds.length !== 2) continue;
    const [a, b] = c.padIds.map((id) => pads.get(id));
    if (!a || !b) continue;
    const onNet = a.net && sameNet(a.net, net) ? a : b.net && sameNet(b.net, net) ? b : undefined;
    const other = onNet === a ? b : a;
    if (!onNet || !other.net || sameNet(other.net, net) || isGroundNet(other.net) || looksLikePowerNet(other.net)) continue;
    out.push({ part: c, onNet, other });
  }
  return out;
}

export interface DriverEntry {
  comp: Component;
  /** Where the driver drives the net: its own pad on the net, or the series part's pad on the net. */
  pad: Pad;
  /** The driver's own signal pad (on the net, or on the far side of the series part). */
  own: Pad;
  /** The series part between them, when there is one. */
  through?: Component;
}

/** Where part `designator` drives `net`: directly, or through one series resistor, ferrite or inductor. */
export function driverEntry(board: Pick<Board, 'components' | 'pads'>, designator: string, net: string): DriverEntry | undefined {
  const comp = board.components.find((c) => c.designator === designator);
  if (!comp) return undefined;
  const own = board.pads.filter((p) => p.componentId === comp.id);
  const direct = own.find((p) => p.net && sameNet(p.net, net));
  if (direct) return { comp, pad: direct, own: direct };
  for (const link of seriesLinks(board, net)) {
    const far = own.find((p) => p.net && sameNet(p.net, link.other.net));
    if (far) return { comp, pad: link.onNet, own: far, through: link.part };
  }
  return undefined;
}

export const isPassive = (c: Component) =>
  /^(?:R|RN|C|L|FB|D|LED|TP|F)\d/i.test(c.designator) || (c.padIds.length <= 2 && !/^(?:U|IC|J|P|CN|X|Y|Q)\d/i.test(c.designator));

/**
 * Parts on the net that could drive it (two-pad passives and test points cannot), with a role
 * guessed from the signal pin's name. Confident when exactly the named drivers are found, or when
 * a single part is left once the named receivers are taken out.
 */
export function guessDrivers(board: Board, net: string, receivers?: readonly string[]): DriverGuess {
  net = resolveNet(board, net);
  const named = new Set((receivers ?? []).map((r) => parsePinRef(r).part));
  const comps = new Map(board.components.map((c) => [c.id, c]));
  const candidates: DriverCandidate[] = [];
  const seen = new Set<string>();
  for (const p of board.pads) {
    if (p.net !== net || !p.componentId || seen.has(p.componentId)) continue;
    const c = comps.get(p.componentId);
    if (!c || isPassive(c)) continue;
    seen.add(c.id);
    const role = named.has(c.designator) ? { role: 'receiver' as const, why: 'named as a receiver in the board info' } : pinRole(p.pinName);
    candidates.push({ designator: c.designator, pad: p, pads: c.padIds.length, ...role });
  }
  // A part behind a series resistor or ferrite (a clock source through its damping resistor)
  // drives the net too: its pin on the far side is named.
  for (const link of seriesLinks(board, net)) {
    for (const p of board.pads) {
      if (!p.net || !link.other.net || !sameNet(p.net, link.other.net) || !p.componentId || seen.has(p.componentId) || p.componentId === link.part.id) continue;
      const c = comps.get(p.componentId);
      if (!c || isPassive(c)) continue;
      seen.add(c.id);
      const r = named.has(c.designator) ? { role: 'receiver' as const, why: 'named as a receiver in the board info' } : pinRole(p.pinName);
      candidates.push({ designator: c.designator, pad: p, pads: c.padIds.length, role: r.role, why: `${r.why}, through ${link.part.designator}` });
    }
  }
  // Receivers named in the board info settle it when they leave a single part, on a bus too.
  if (named.size) {
    const rest = candidates.filter((c) => !named.has(c.designator));
    if (rest.length === 1) return { candidates, drivers: [rest[0].designator], confident: true };
  }
  // On a bus driven from either end (I2C, SWDIO) the pin names cannot settle it.
  if (pinRole(net).role === 'bidirectional') return { candidates, drivers: [], confident: false };
  const drivers = candidates.filter((c) => c.role === 'driver').map((c) => c.designator);
  if (drivers.length) return { candidates, drivers, confident: true };
  const rest = candidates.filter((c) => c.role !== 'receiver');
  if (rest.length === 1 && rest[0].role !== 'bidirectional') return { candidates, drivers: [rest[0].designator], confident: true };
  return { candidates, drivers: [], confident: false };
}

/** Where a picked driver list came from. */
export type DriverSource = 'given' | 'guessed' | 'fallback' | 'none';

export interface DriverPick {
  drivers: string[];
  source: DriverSource;
  guess: DriverGuess;
  /** Given parts that have no pad on the net (they were ignored). */
  rejected?: string[];
}

/**
 * The candidate scored when the pin names do not settle the driver: not a named receiver, then the
 * part with the most pads (an IC before a connector or crystal), then by designator. It does not
 * depend on the order the board lists its pads in, so a board read live and from a file agree.
 */
export function fallbackDriver(guess: DriverGuess): DriverCandidate | undefined {
  return [...guess.candidates].sort(
    (a, b) =>
      Number(a.role === 'receiver') - Number(b.role === 'receiver') ||
      b.pads - a.pads ||
      a.designator.localeCompare(b.designator, 'en', { numeric: true }),
  )[0];
}

/**
 * The drivers a net is scored for, one rule for the extension, the CLI and the tests: `given`
 * parts (board info, a caller, `--driver`) when every one has a pad on the net; else a confident
 * pin-name guess; else `fallbackDriver`. Empty only when no part on the net could drive it.
 */
export function pickDrivers(board: Board, net: string, given?: readonly string[], receivers?: readonly string[]): DriverPick {
  const guess = guessDrivers(board, net, receivers);
  if (given?.length) {
    const onNet = partsOnNet(board, net);
    // A driver behind a series resistor, ferrite or inductor counts as on the net (U13 via R44).
    const rejected = given.filter((d) => !onNet.has(d) && !driverEntry(board, d, net));
    if (!rejected.length) return { drivers: [...given], source: 'given', guess };
    const pick = pickDrivers(board, net, undefined, receivers);
    return { ...pick, rejected };
  }
  if (guess.confident) return { drivers: guess.drivers, source: 'guessed', guess };
  const fb = fallbackDriver(guess);
  return fb ? { drivers: [fb.designator], source: 'fallback', guess } : { drivers: [], source: 'none', guess };
}

/** Designators of the parts with a pad on the net. */
export function partsOnNet(board: Board, net: string): Set<string> {
  net = resolveNet(board, net);
  const ids = new Set(board.pads.filter((p) => p.net === net && p.componentId).map((p) => p.componentId));
  return new Set(board.components.filter((c) => ids.has(c.id)).map((c) => c.designator));
}

export interface DriverLoop {
  designator: string;
  signalPad: Pad;
  /** The net the return arrives on (reference copper at the driver), and the driver's pin on it. */
  refNet: string;
  refPin?: Pad;
  /** The driver's pin on the other net of its supply pair (VDD for a GND-referenced trace). */
  supplyPin?: Pad;
  decap?: { component: Component; refPad: Pad; supplyPad: Pad; length: number };
  /** Which of these the board info named (`given`) and which were picked from the copper. */
  source: { supplyPin: 'given' | 'picked'; decap: 'given' | 'picked' };
  /** Hinted supply pin or decaps that do not fit this driver (wrong part, pin or nets), so were ignored. */
  rejected?: string[];
}

/**
 * The driver's supply pair at the end of the net. One edge returns straight into refPin. The other
 * leaves through the supply pin nearest the signal pin, and the decap is the shortest pin → cap →
 * pin path on that pin's net.
 */
export function driverLoop(board: Board, designator: string, net: string, refNet: string, hints?: LoopHints): DriverLoop | null {
  // The driver drives the net directly, or through a series resistor, ferrite or inductor (U13 via R44).
  const entry = driverEntry(board, designator, net);
  if (!entry) return null;
  const comp = entry.comp;
  const own = board.pads.filter((p) => p.componentId === comp.id);
  const signalPad = entry.through ? entry.own : driverPad(board, designator, net, hints) ?? entry.own;
  const rejected: string[] = [];
  const nearest = (ps: Pad[], to: Pt) => [...ps].sort((a, b) => dist(a.at, to) - dist(b.at, to))[0];
  const onRef = own.filter((p) => p.net === refNet);
  // GND, EP, −Vo, or VSS. An enable pin tied to the same net does not take this edge.
  const refPin = nearest(isGroundNet(refNet) ? returnPads(onRef, refNet).pads : onRef, signalPad.at);
  const toGround = isGroundNet(refNet);
  const others = own.filter((p) => p.net && p.net !== net && p.net !== signalPad.net && p.net !== refNet);
  const onRail = others.filter((p) => (toGround ? supplyNet(p) : isGroundNet(p.net)));
  // Only a part with no pin plainly on a rail is looked at through a ferrite or inductor.
  const supplyPins = onRail.length || !toGround ? onRail : others.filter((p) => !isGroundNet(p.net) && reachesRail(board, p.net!));
  // The other edge leaves through the supply pin nearest the signal pin, not the one with the
  // shortest cap somewhere else on the package. Its rail can have several pins (U2 has 3V3 on
  // pins 6 and 30): they are bonded together inside, so the decap counts at whichever of them it
  // sits next to. A digital output is powered from the digital supply, so an analog supply pin
  // (VDDA, AVDD, a rail named …A) is used only when the part has no other.
  // A supply pin named in the board info or the request (`U13.4`, `U13:VDD`, `4`, `VDD`) is used as
  // it is: the decap is measured to that pin.
  const wantPin = hints?.supplyPins?.[designator];
  const found = wantPin !== undefined ? findPin(own, designator, wantPin) : undefined;
  const givenPin = found && found.net && found.net !== net && found.net !== signalPad.net && found.net !== refNet ? found : undefined;
  if (wantPin !== undefined && !givenPin) rejected.push(wantPin.includes('.') || wantPin.includes(':') ? wantPin : `${designator}.${wantPin}`);
  const digital = supplyPins.filter((p) => !analogSupply(p));
  const supplyPin = givenPin ?? nearest(digital.length ? digital : supplyPins, signalPad.at);
  const loop: DriverLoop = { designator, signalPad, refNet, refPin, supplyPin, source: { supplyPin: givenPin ? 'given' : 'picked', decap: 'picked' } };
  const done = () => (rejected.length ? { ...loop, rejected } : loop);
  if (!refPin || !supplyPin) return done();
  // The rail's pins are the part's own pads on it (the named pin's rail too).
  const railPins = givenPin ? [givenPin] : own.filter((p) => p.net === supplyPin.net);
  const refPins = isGroundNet(refNet) ? returnPads(onRef, refNet).pads : onRef;
  const pads = new Map(board.pads.map((p) => [p.id, p]));
  const fits = (c: Component) => {
    if (c.id === comp.id) return undefined;
    const cp = c.padIds.map((id) => pads.get(id)).filter((p): p is Pad => !!p);
    if (cp.length !== 2) return undefined;
    const refPad = cp.find((p) => p.net === refNet);
    const supplyPad = cp.find((p) => p.net === supplyPin.net);
    return refPad && supplyPad ? { refPad, supplyPad } : undefined;
  };
  // Named decaps: the first that sits across this driver's pair. One that does not (another rail,
  // a resistor) is reported and the copper picks instead.
  for (const d of hints?.decaps ?? []) {
    const c = board.components.find((x) => x.designator === d);
    const f = c && fits(c);
    if (!c || !f) continue;
    const sp = nearest(railPins, f.supplyPad.at);
    const rp = nearest(refPins.length ? refPins : [refPin], f.refPad.at);
    loop.decap = { component: c, ...f, length: dist(rp.at, f.refPad.at) + dist(f.supplyPad.at, sp.at) };
    loop.supplyPin = sp;
    loop.source.decap = 'given';
    return done();
  }
  if (hints?.decaps?.length) rejected.push(...hints.decaps);
  let best = Infinity;
  for (const c of board.components) {
    const f = fits(c);
    if (!f) continue;
    const sp = nearest(railPins, f.supplyPad.at);
    const rp = nearest(refPins.length ? refPins : [refPin], f.refPad.at);
    const length = dist(rp.at, f.refPad.at) + dist(f.supplyPad.at, sp.at);
    if (length < best) {
      best = length;
      loop.decap = { component: c, ...f, length };
      loop.supplyPin = sp;
    }
  }
  return done();
}

const SUPPLY_PIN_RE = /^(?:[AD]?V(?:DD|CC)\w*|V(?:DD|CC)[AD]?\w*|VIO|VDDIO\w*|IOVDD|VBAT|VIN|V\+|PVDD|DVDD|AVDD|AVCC)$/i;
const ANALOG_RE = /^(?:AVDD|AVCC|VDDA|VCCA|VREF\w*|VA)$|(?:^|_)(?:A|ANA|ANALOG)$|\dV\d*A$/i;

const analogSupply = (p: Pad) => ANALOG_RE.test(p.pinName ?? '') || (!!p.net && ANALOG_RE.test(p.net.replace(/^[/\\]+/, '')));

/** A pin on a supply rail: the net is named like one, or the pin is named like a supply pin. */
function supplyNet(p: Pad): boolean {
  if (!p.net || isGroundNet(p.net)) return false;
  return looksLikePowerNet(p.net) || SUPPLY_PIN_RE.test((p.pinName ?? '').trim());
}

/** A ferrite or inductor feeds a supply pin. A resistor to a rail is a pull-up far more often: following it called every pulled-up signal a supply. */
const FEED_DES_RE = /^(?:FB|L)\d/i;

/** The net reaches a rail through a ferrite or inductor ($2N161 = 3V3 through FB3). */
function reachesRail(board: Board, net: string, depth = 2): boolean {
  const pads = new Map(board.pads.map((q) => [q.id, q]));
  let frontier = [net];
  const seen = new Set(frontier.map(netKey));
  for (let d = 0; d < depth && frontier.length; d++) {
    const next: string[] = [];
    for (const c of board.components) {
      if (!FEED_DES_RE.test(c.designator) || c.padIds.length !== 2) continue;
      const [a, b] = c.padIds.map((id) => pads.get(id));
      if (!a?.net || !b?.net) continue;
      for (const [x, y] of [[a, b], [b, a]] as const) {
        if (!frontier.some((n) => sameNet(n, x.net))) continue;
        if (looksLikePowerNet(y.net)) return true;
        if (isGroundNet(y.net) || seen.has(netKey(y.net))) continue;
        seen.add(netKey(y.net));
        next.push(y.net);
      }
    }
    frontier = next;
  }
  return false;
}

/** A pin by `U13.4`, `U13:VDD`, `4` or `VDD` (number or schematic name, any case). */
export function findPin(own: Pad[], designator: string, ref: string): Pad | undefined {
  let r = ref.trim();
  const m = /^([A-Za-z]+\d+)[.:](.+)$/.exec(r);
  if (m) {
    if (m[1].toUpperCase() !== designator.toUpperCase()) return undefined;
    r = m[2];
  }
  const key = r.toUpperCase();
  return own.find((p) => p.number.toUpperCase() === key) ?? own.find((p) => (p.pinName ?? '').toUpperCase() === key) ?? own.find((p) => !!p.net && sameNet(p.net, r));
}

export interface DriverGroundBoard {
  nets?: string[];
  components: Pick<Component, 'id' | 'designator' | 'padIds'>[];
  pads: (Pick<Pad, 'componentId' | 'net' | 'pinName' | 'at'> & { id?: string })[];
}

export interface DriverGroundResult {
  /** Ground net(s) connected to the driver's ground pin(s). */
  nets: string[];
  /** Driver component designator(s) used to determine the ground domain. */
  drivers: string[];
}

/**
 * Finds the default reference ground domain for `net`: the ground net of the driver's ground pin.
 * Uses `explicitDrivers` when given, otherwise `guessDrivers` drivers, falling back to active
 * (non-passive) components connected to `net`. When a driver straddles multiple ground domains
 * (e.g. an isolated transceiver), selects the ground pin nearest the signal pin.
 */
export function driverGroundNets(
  board: DriverGroundBoard,
  net: string,
  explicitDrivers?: string[],
): DriverGroundResult {
  const targetKey = netKey(net);
  const compsById = new Map(board.components.map((c) => [c.id, c]));
  const padsByComp = new Map<string, (Pick<Pad, 'componentId' | 'net' | 'pinName' | 'at'> & { id?: string })[]>();
  for (const p of board.pads) {
    if (!p.componentId) continue;
    let arr = padsByComp.get(p.componentId);
    if (!arr) {
      arr = [];
      padsByComp.set(p.componentId, arr);
    }
    arr.push(p);
  }

  // Collect active components connected to `net` along with their signal pad and pin role.
  const active: { comp: Pick<Component, 'id' | 'designator' | 'padIds'>; signalPad: Pick<Pad, 'componentId' | 'net' | 'pinName' | 'at'>; role: PinRole }[] = [];
  const seenComp = new Set<string>();
  for (const p of board.pads) {
    if (!p.net || netKey(p.net) !== targetKey || !p.componentId || seenComp.has(p.componentId)) continue;
    const comp = compsById.get(p.componentId);
    if (!comp || isPassive(comp as Component)) continue;
    seenComp.add(comp.id);
    active.push({ comp, signalPad: p, role: pinRole(p.pinName).role });
  }
  if (!active.length) return { nets: [], drivers: [] };

  let chosen = active;
  if (explicitDrivers?.length) {
    const wanted = new Set(explicitDrivers.map((d) => d.trim().toLowerCase()).filter(Boolean));
    const matched = active.filter((a) => wanted.has(a.comp.designator.toLowerCase()));
    if (matched.length) chosen = matched;
  } else if (pinRole(net).role !== 'bidirectional') {
    const named = active.filter((a) => a.role === 'driver');
    if (named.length) {
      chosen = named;
    } else {
      const rest = active.filter((a) => a.role !== 'receiver');
      if (rest.length === 1 && rest[0].role !== 'bidirectional') {
        chosen = rest;
      }
    }
  }

  const foundNets: string[] = [];
  const usedDrivers: string[] = [];

  for (const { comp, signalPad } of chosen) {
    const own = padsByComp.get(comp.id) ?? [];
    const gndPads = own.filter((p) => p.net && !sameNet(p.net, net) && isGroundNet(p.net));
    if (!gndPads.length) continue;

    // Prefer dedicated ground/return pins (GND, VSS, EP, etc.) over tied-low control pins when named.
    const distinctGroundNets = uniqueNets(gndPads.map((p) => p.net));
    if (distinctGroundNets.length === 1) {
      foundNets.push(distinctGroundNets[0]);
      usedDrivers.push(comp.designator);
      continue;
    }

    // Multi-domain part: pick the ground pin nearest the signal pin (preferring return-named pins).
    const candidates = gndPads.filter((p) => returnPads([p as Pad], p.net).pads.length > 0);
    const pool = candidates.length ? candidates : gndPads;
    const nearest = [...pool].sort((a, b) => dist(a.at, signalPad.at) - dist(b.at, signalPad.at))[0];
    if (nearest) {
      foundNets.push(nearest.net);
      usedDrivers.push(comp.designator);
    }
  }

  return { nets: uniqueNets(foundNets), drivers: [...new Set(usedDrivers)] };
}
