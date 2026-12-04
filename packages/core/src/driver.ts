// Which part drives a signal net (D3), guessed from schematic pin names with the pin-hint rules,
// and the driver-side close of the return loop (brief: "rising edge → VDD, falling edge → VSS").
import { isGroundNet, looksLikePowerNet, returnPads } from './dc/rails.js';
import { netKey, resolveNet, sameNet, uniqueNets } from './nets.js';
import { dist } from './geom.js';
import type { Board, Component, Pad, Pt } from './types.js';

export type PinRole = 'driver' | 'receiver' | 'bidirectional' | 'unknown';

export interface DriverCandidate {
  designator: string;
  pad: Pad;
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
export function guessDrivers(board: Board, net: string): DriverGuess {
  net = resolveNet(board, net);
  const comps = new Map(board.components.map((c) => [c.id, c]));
  const candidates: DriverCandidate[] = [];
  const seen = new Set<string>();
  for (const p of board.pads) {
    if (p.net !== net || !p.componentId || seen.has(p.componentId)) continue;
    const c = comps.get(p.componentId);
    if (!c || isPassive(c)) continue;
    seen.add(c.id);
    candidates.push({ designator: c.designator, pad: p, ...pinRole(p.pinName) });
  }
  // A part behind a series resistor or ferrite (a clock source through its damping resistor)
  // drives the net too: its pin on the far side is named.
  for (const link of seriesLinks(board, net)) {
    for (const p of board.pads) {
      if (!p.net || !link.other.net || !sameNet(p.net, link.other.net) || !p.componentId || seen.has(p.componentId) || p.componentId === link.part.id) continue;
      const c = comps.get(p.componentId);
      if (!c || isPassive(c)) continue;
      seen.add(c.id);
      const r = pinRole(p.pinName);
      candidates.push({ designator: c.designator, pad: p, role: r.role, why: `${r.why}, through ${link.part.designator}` });
    }
  }
  // On a bus driven from either end (I2C, SWDIO) the pin names cannot settle it.
  if (pinRole(net).role === 'bidirectional') return { candidates, drivers: [], confident: false };
  const named = candidates.filter((c) => c.role === 'driver').map((c) => c.designator);
  if (named.length) return { candidates, drivers: named, confident: true };
  const rest = candidates.filter((c) => c.role !== 'receiver');
  if (rest.length === 1 && rest[0].role !== 'bidirectional') return { candidates, drivers: [rest[0].designator], confident: true };
  return { candidates, drivers: [], confident: false };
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
}

/**
 * The driver's supply pair at the end of the net. One edge returns straight into refPin. The other
 * leaves through the supply pin nearest the signal pin, and the decap is the shortest pin → cap →
 * pin path on that pin's net.
 */
export function driverLoop(board: Board, designator: string, net: string, refNet: string, supplyPinRef?: string): DriverLoop | null {
  const entry = driverEntry(board, designator, net);
  if (!entry) return null;
  const comp = entry.comp;
  const own = board.pads.filter((p) => p.componentId === comp.id);
  const signalPad = entry.own;
  const nearest = (ps: Pad[], to: Pt) => [...ps].sort((a, b) => dist(a.at, to) - dist(b.at, to))[0];
  const onRef = own.filter((p) => p.net === refNet);
  // GND, EP, −Vo, or VSS. An enable pin tied to the same net does not take this edge.
  const refPin = nearest(isGroundNet(refNet) ? returnPads(onRef, refNet).pads : onRef, signalPad.at);
  const toGround = isGroundNet(refNet);
  const partner = (p: Pad) => !!p.net && (toGround ? supplyNet(board, p) : isGroundNet(p.net));
  const named = supplyPinRef ? findPin(own, designator, supplyPinRef) : undefined;
  const supplyPins = named ? [named] : own.filter((p) => p.net && p.net !== net && p.net !== signalPad.net && p.net !== refNet && partner(p));
  // The other edge leaves through the supply pin nearest the signal pin, not the one with the
  // shortest cap somewhere else on the package. Its rail can have several pins (U2 has 3V3 on
  // pins 6 and 30): they are bonded together inside, so the decap counts at whichever of them it
  // sits next to. A digital output is powered from the digital supply, so an analog supply pin
  // (VDDA, AVDD, a rail named …A) is used only when the part has no other.
  const digital = supplyPins.filter((p) => !analogSupply(p));
  const supplyPin = nearest(digital.length ? digital : supplyPins, signalPad.at);
  const loop: DriverLoop = { designator, signalPad, refNet, refPin, supplyPin };
  if (!refPin || !supplyPin) return loop;
  const railPins = own.filter((p) => p.net === supplyPin.net);
  const refPins = isGroundNet(refNet) ? returnPads(onRef, refNet).pads : onRef;
  const pads = new Map(board.pads.map((p) => [p.id, p]));
  let best = Infinity;
  for (const c of board.components) {
    if (c.id === comp.id) continue;
    const cp = c.padIds.map((id) => pads.get(id)).filter((p): p is Pad => !!p);
    if (cp.length !== 2) continue;
    const refPad = cp.find((p) => p.net === refNet);
    const supplyPad = cp.find((p) => p.net === supplyPin.net);
    if (!refPad || !supplyPad) continue;
    const sp = nearest(railPins, supplyPad.at);
    const rp = nearest(refPins.length ? refPins : [refPin], refPad.at);
    const length = dist(rp.at, refPad.at) + dist(supplyPad.at, sp.at);
    if (length < best) {
      best = length;
      loop.decap = { component: c, refPad, supplyPad, length };
      loop.supplyPin = sp;
    }
  }
  return loop;
}

const SUPPLY_PIN_RE = /^(?:[AD]?V(?:DD|CC)\w*|V(?:DD|CC)[AD]?\w*|VIO|VDDIO\w*|IOVDD|VBAT|VIN|V\+|PVDD|DVDD|AVDD|AVCC)$/i;
const ANALOG_RE = /^(?:AVDD|AVCC|VDDA|VCCA|VREF\w*|VA)$|(?:^|_)(?:A|ANA|ANALOG)$|\dV\d*A$/i;

const analogSupply = (p: Pad) => ANALOG_RE.test(p.pinName ?? '') || (!!p.net && ANALOG_RE.test(p.net.replace(/^[/\\]+/, '')));

/**
 * A pin on a supply rail: the net is named like one, or the pin is named like a supply pin, or
 * the net reaches a rail through a ferrite, inductor or resistor ($2N161 = 3V3 through FB3).
 */
function supplyNet(board: Board, p: Pad): boolean {
  if (!p.net || isGroundNet(p.net)) return false;
  if (looksLikePowerNet(p.net)) return true;
  if (SUPPLY_PIN_RE.test((p.pinName ?? '').trim())) return true;
  return reachesRail(board, p.net);
}

function reachesRail(board: Board, net: string, depth = 2): boolean {
  const pads = new Map(board.pads.map((q) => [q.id, q]));
  let frontier = [net];
  const seen = new Set(frontier.map(netKey));
  for (let d = 0; d < depth && frontier.length; d++) {
    const next: string[] = [];
    for (const c of board.components) {
      if (!SERIES_DES_RE.test(c.designator) || c.padIds.length !== 2) continue;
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
