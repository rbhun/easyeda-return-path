import {
  classifySignal,
  CLOCK_KIND,
  GENERIC,
  netInfo,
  netKey,
  signalKindForProtocol,
  SCORING_RULES,
  type SignalKind,
} from '@returnpath/core';
import extensionConfig from '../../extension.json' with { type: 'json' };
import { checkNetGeometry, summarizeFindings } from './checker.js';
import { getEffectiveCheckRules, getRcpConfig, parseSpeedHzInput, readCurrentProjectConfig, setRcpConfig } from './config.js';
import {
  clearBoardCache,
  probeCopper,
  readBoardForCheck,
  readNetSummaries,
  readStackup,
  requireFocusedPcb,
  snapshotToCheckInput,
} from './eda-reader.js';
import {
  cancelAnalysisJob,
  getActiveJobSummary,
  getAnalysisJob,
  resetJobState,
  startAnalysisJob,
} from './jobs.js';
import { clearFindingMarkers, showFindingMarkers } from './markers.js';
import {
  DEFAULT_CHECK_RULES,
  type AnalysisJobReplyData,
  type CancelAnalysisReplyData,
  type CheckNetReplyData,
  type CheckNetRequest,
  type ProbeCopperReply,
  type ProbeCopperRequest,
  type ClearMarkersReplyData,
  type InfoReplyData,
  type ListAnalysisJobsReplyData,
  type ListNetsReplyData,
  type ListNetsRequest,
  type RcpConfigData,
  type RcpHost,
  type ServiceEnvelope,
  type SetConfigReplyData,
  type ShowFindingsReplyData,
  type ShowFindingsRequest,
} from './types.js';

export const SERVICE_NAME = extensionConfig.name;
export const SERVICE_VERSION = extensionConfig.version;

export const RCP_TOPICS = [
  'mcp.rcp.info',
  'mcp.rcp.listNets',
  'mcp.rcp.checkNet',
  'mcp.rcp.probeCopper',
  'mcp.rcp.showFindings',
  'mcp.rcp.clearMarkers',
  'mcp.rcp.getConfig',
  'mcp.rcp.setConfig',
  'mcp.rcp.startAnalysis',
  'mcp.rcp.getAnalysis',
  'mcp.rcp.cancelAnalysis',
] as const;

export type RcpTopic = (typeof RCP_TOPICS)[number];

/** Safe UTF-8 byte ceiling below the bridge's 256 KiB transport limit (leaving room for bridge envelope). */
export const MAX_REPLY_BYTES = 240 * 1024;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

type CancellableTask = { cancel?: () => void };

let registeredTopics: string[] = [];
let registeredTasks: CancellableTask[] = [];
let registeredAt: string | null = null;
let registeredBus: unknown = null;
let currentHost: RcpHost | undefined;
let staleBusWarning: string | null = null;
let staleBusCheckedForBus: unknown = null;

function utf8ByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

/** Converts any value into strictly plain JSON (no undefined, NaN, Infinity, class instances, or deep cycles). */
export function toPlainJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v)),
  ) as T;
}

/** Trims an array field on an envelope payload if the serialized JSON would exceed MAX_REPLY_BYTES. */
function enforceReplyBudget<T extends Record<string, unknown>>(
  data: T,
  arrayKey?: 'nets' | 'findings',
): T {
  const plain = toPlainJson(data);
  if (utf8ByteLength({ ok: true, data: plain }) <= MAX_REPLY_BYTES) {
    return plain;
  }

  if (arrayKey && Array.isArray(plain[arrayKey])) {
    const arr = plain[arrayKey] as unknown[];
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = { ...plain, [arrayKey]: arr.slice(0, mid), truncated: true };
      if (utf8ByteLength({ ok: true, data: candidate }) <= MAX_REPLY_BYTES) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const trimmed = { ...plain, [arrayKey]: arr.slice(0, lo), truncated: true } as T;
    if (arrayKey === 'nets') {
      (trimmed as unknown as ListNetsReplyData).hasMore = true;
    }
    if (arrayKey === 'findings') {
      (trimmed as unknown as CheckNetReplyData).summary = summarizeFindings(
        (trimmed as unknown as CheckNetReplyData).findings,
      );
    }
    return trimmed;
  }

  throw new Error(`Reply exceeded the ${Math.floor(MAX_REPLY_BYTES / 1024)} KiB payload budget.`);
}

function enforceConfigBudget(data: RcpConfigData): RcpConfigData {
  const plain = toPlainJson(data);
  if (utf8ByteLength({ ok: true, data: plain }) <= MAX_REPLY_BYTES) {
    return plain;
  }
  const nets = plain.boardInfo.nets;
  let lo = 0;
  let hi = nets.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate: RcpConfigData = {
      ...plain,
      boardInfo: { ...plain.boardInfo, nets: nets.slice(0, mid) },
      truncated: true,
    };
    if (utf8ByteLength({ ok: true, data: candidate }) <= MAX_REPLY_BYTES) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return {
    ...plain,
    boardInfo: { ...plain.boardInfo, nets: nets.slice(0, lo) },
    truncated: true,
  };
}

async function handleInfo(): Promise<InfoReplyData> {
  const pcb = await requireFocusedPcb();
  const { stackup, entries } = await readStackup();
  return {
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    pcbUuid: pcb.uuid,
    copperLayers: stackup.copper.length,
    stackup: entries,
    unit: 'mm',
    defaultRules: { ...DEFAULT_CHECK_RULES, skipNets: [...DEFAULT_CHECK_RULES.skipNets] },
    topics: [...RCP_TOPICS],
    scoring: SCORING_RULES,
  };
}

async function handleListNets(message: unknown): Promise<ListNetsReplyData> {
  const req = (message && typeof message === 'object' ? message : {}) as ListNetsRequest;
  const includePower = Boolean(req.includePower);
  const offset =
    typeof req.offset === 'number' && Number.isFinite(req.offset) && req.offset >= 0
      ? Math.floor(req.offset)
      : 0;
  const limit =
    typeof req.limit === 'number' && Number.isFinite(req.limit) && req.limit > 0
      ? Math.min(MAX_LIST_LIMIT, Math.floor(req.limit))
      : DEFAULT_LIST_LIMIT;

  const { nets: all } = await readNetSummaries();
  const filtered = includePower ? all : all.filter((n) => !n.isPower && !n.isGround);
  const page = filtered.slice(offset, offset + limit);

  const payload: ListNetsReplyData = {
    unit: 'mm',
    total: filtered.length,
    totalAll: all.length,
    offset,
    limit,
    includePower,
    hasMore: offset + page.length < filtered.length,
    nets: page,
  };

  return enforceReplyBudget(payload as unknown as Record<string, unknown>, 'nets') as unknown as ListNetsReplyData;
}

async function handleCheckNet(message: unknown): Promise<CheckNetReplyData> {
  const req = (message && typeof message === 'object' ? message : {}) as Partial<CheckNetRequest>;
  const net = typeof req.net === 'string' ? req.net.trim() : '';
  if (!net) {
    throw new Error('Request must include a non-empty "net" string (e.g. { "net": "USB_DP" }).');
  }

  const snap = await readBoardForCheck(Boolean(req.refresh));
  const resolved = snap.knownNets.get(netKey(net));
  if (!resolved) {
    throw new Error(`Net "${net}" not found on the focused PCB.`);
  }

  const rules = await getEffectiveCheckRules(req.rules ?? null);
  const { boardInfo, stored } = await readCurrentProjectConfig();
  const res = checkNetGeometry({ ...snapshotToCheckInput(snap), boardInfo }, resolved, rules);

  const known = netInfo(boardInfo, resolved);
  const pinNames = snap.pads.filter((p) => p.net && netKey(p.net) === netKey(resolved)).map((p) => p.pinName);
  const recognised = classifySignal(resolved, pinNames);
  const kind: SignalKind =
    (known?.protocol ? signalKindForProtocol(known.protocol) : undefined) ??
    (known?.kind === 'clock' && !recognised ? CLOCK_KIND : recognised) ??
    GENERIC;
  const configSpeedHz = stored.hf.speedHz;
  const inputSpeedHz =
    req.speedHz !== undefined ? parseSpeedHzInput(req.speedHz, 'speedHz') : req.speed !== undefined ? parseSpeedHzInput(req.speed, 'speed') : undefined;
  const speedHz = inputSpeedHz ?? known?.speedHz ?? configSpeedHz ?? kind.speeds[kind.dflt].hz;
  const speedSource: 'input' | 'boardInfo' | 'config' | 'assumed' =
    inputSpeedHz !== undefined ? 'input' : known?.speedHz !== undefined ? 'boardInfo' : configSpeedHz !== undefined ? 'config' : 'assumed';

  const payload: CheckNetReplyData = {
    net: res.net,
    unit: 'mm',
    ...(res.skipped ? { skipped: true, reason: res.reason } : {}),
    ...(res.assessed === false ? { assessed: false, notAssessedReason: res.notAssessedReason } : {}),
    speedHz,
    speedSource,
    segmentsChecked: res.segmentsChecked,
    viasChecked: res.viasChecked,
    referenceNetsUsed: res.referenceNetsUsed,
    rulesApplied: res.rulesApplied,
    summary: res.summary,
    findings: res.findings,
    ...(res.warnings.length ? { warnings: res.warnings } : {}),
  };

  return enforceReplyBudget(
    payload as unknown as Record<string, unknown>,
    'findings',
  ) as unknown as CheckNetReplyData;
}

async function handleProbeCopper(message: unknown): Promise<ProbeCopperReply> {
  const req = (message && typeof message === 'object' ? message : {}) as Partial<ProbeCopperRequest>;
  if (typeof req.layer !== 'number' || !Number.isInteger(req.layer)) {
    throw new Error('Request must include an integer "layer" (EasyEDA layer id, for example 16).');
  }
  if (typeof req.x !== 'number' || !Number.isFinite(req.x) || typeof req.y !== 'number' || !Number.isFinite(req.y)) {
    throw new Error('Request must include finite "x" and "y" in mm.');
  }
  let radiusMm = 2;
  if (req.radiusMm !== undefined) {
    if (typeof req.radiusMm !== 'number' || !Number.isFinite(req.radiusMm) || req.radiusMm < 0) {
      throw new Error('Invalid "radiusMm": expected a non-negative finite number in mm.');
    }
    radiusMm = req.radiusMm;
  }
  return probeCopper(req.layer, req.x, req.y, radiusMm);
}

async function handleShowFindings(message: unknown): Promise<ShowFindingsReplyData> {
  const req = (message && typeof message === 'object' ? message : null) as ShowFindingsRequest | null;
  if (!req) {
    throw new Error('Request must be an object containing a "findings" array.');
  }
  return showFindingMarkers(req);
}

async function handleClearMarkers(): Promise<ClearMarkersReplyData> {
  return clearFindingMarkers();
}

async function handleGetConfig(): Promise<RcpConfigData> {
  const cfg = await getRcpConfig(currentHost, getActiveJobSummary());
  return enforceConfigBudget(cfg);
}

async function handleSetConfig(message: unknown): Promise<SetConfigReplyData> {
  const reply = await setRcpConfig(message, currentHost, getActiveJobSummary());
  const plain = toPlainJson(reply);
  if (utf8ByteLength({ ok: true, data: plain }) <= MAX_REPLY_BYTES) {
    return plain;
  }
  return {
    ...plain,
    config: enforceConfigBudget(plain.config),
  };
}

async function handleStartAnalysis(message: unknown): Promise<AnalysisJobReplyData> {
  return startAnalysisJob(message, currentHost, MAX_REPLY_BYTES);
}

async function handleGetAnalysis(
  message: unknown,
): Promise<AnalysisJobReplyData | ListAnalysisJobsReplyData> {
  return getAnalysisJob(message, MAX_REPLY_BYTES);
}

function handleCancelAnalysis(message: unknown): CancelAnalysisReplyData {
  return cancelAnalysisJob(message);
}

function serve<T>(topic: RcpTopic, handler: (message: unknown) => Promise<T> | T): void {
  const maybeTask = eda.sys_MessageBus.rpcServicePublic(topic, async (message: unknown): Promise<ServiceEnvelope<T>> => {
    try {
      const data = toPlainJson(await handler(message ?? null));
      const envelope: ServiceEnvelope<T> = { ok: true, data };
      if (utf8ByteLength(envelope) > MAX_REPLY_BYTES) {
        return {
          ok: false,
          error: `Reply for ${topic} exceeded the ${Math.floor(MAX_REPLY_BYTES / 1024)} KiB limit.`,
        };
      }
      return envelope;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }) as unknown as CancellableTask | void;
  if (maybeTask && typeof maybeTask.cancel === 'function') {
    registeredTasks.push(maybeTask);
  }
  registeredTopics.push(topic);
}

/** Registers the mcp.rcp.* services once per editor message-bus object; a new editor session registers again. */
export function registerRcpServices(host?: RcpHost): void {
  if (host !== undefined) {
    currentHost = host;
  }
  const bus = eda.sys_MessageBus;
  if (registeredAt && registeredBus === bus) return;
  if (typeof bus?.rpcServicePublic !== 'function') {
    throw new Error('eda.sys_MessageBus.rpcServicePublic is not available in this EasyEDA Pro version.');
  }
  if (registeredBus !== bus) {
    resetJobState();
    staleBusWarning = null;
    staleBusCheckedForBus = null;
  }
  registeredBus = bus;
  registeredTopics = [];
  registeredTasks = [];
  serve('mcp.rcp.info', handleInfo);
  serve('mcp.rcp.listNets', handleListNets);
  serve('mcp.rcp.checkNet', handleCheckNet);
  serve('mcp.rcp.probeCopper', handleProbeCopper);
  serve('mcp.rcp.showFindings', handleShowFindings);
  serve('mcp.rcp.clearMarkers', handleClearMarkers);
  serve('mcp.rcp.getConfig', handleGetConfig);
  serve('mcp.rcp.setConfig', handleSetConfig);
  serve('mcp.rcp.startAnalysis', handleStartAnalysis);
  serve('mcp.rcp.getAnalysis', handleGetAnalysis);
  serve('mcp.rcp.cancelAnalysis', handleCancelAnalysis);
  registeredAt = new Date().toISOString();
}

/** Unregisters any cancellable rpcServicePublic handles on deactivate. */
export function unregisterRcpServices(): void {
  for (const task of registeredTasks) {
    try {
      task.cancel?.();
    } catch {
      // Best-effort cleanup on deactivate.
    }
  }
  registeredTasks = [];
  registeredTopics = [];
  registeredAt = null;
  registeredBus = null;
}

/**
 * Calls `mcp.rcp.info` over the public bus to detect stale handlers left behind by an older
 * installed version of the extension (EasyEDA's rpcServicePublic registrations outlive disable/enable
 * and updates until EasyEDA is restarted).
 */
export async function checkStalePublicBusHandler(timeoutMs = 3000): Promise<string | null> {
  const bus = eda.sys_MessageBus as {
    rpcCallPublic?: (topic: string, message?: unknown, timeout?: number) => Promise<unknown>;
  } | undefined;
  if (typeof bus?.rpcCallPublic !== 'function') return staleBusWarning;
  try {
    const reply = (await bus.rpcCallPublic('mcp.rcp.info', null, timeoutMs)) as
      | { ok?: boolean; data?: { version?: unknown } }
      | undefined;
    if (reply?.ok && typeof reply.data?.version === 'string') {
      staleBusCheckedForBus = bus;
      if (reply.data.version !== SERVICE_VERSION) {
        staleBusWarning = `Stale public-bus handler: mcp.rcp.info answered v${reply.data.version}, but v${SERVICE_VERSION} is installed. Restart EasyEDA to activate v${SERVICE_VERSION}.`;
        return staleBusWarning;
      }
      staleBusWarning = null;
      return null;
    }
  } catch {
    // Ignore when no PCB is focused yet or rpcCallPublic is unavailable; caller can retry later.
  }
  return staleBusWarning;
}

export function getStaleBusWarning(): string | null {
  return staleBusWarning;
}

export function hasCheckedStaleBus(): boolean {
  return staleBusCheckedForBus === eda.sys_MessageBus;
}

export function getServiceStatus(): {
  service: string;
  version: string;
  registeredAt: string | null;
  topics: string[];
  staleBusWarning: string | null;
} {
  return {
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    registeredAt,
    topics: [...registeredTopics],
    staleBusWarning,
  };
}

/** Test helper to reset module-level registration, job history, and board cache between test cases. */
export function resetRcpServiceState(): void {
  registeredTasks = [];
  registeredTopics = [];
  registeredAt = null;
  registeredBus = null;
  currentHost = undefined;
  staleBusWarning = null;
  staleBusCheckedForBus = null;
  clearBoardCache();
  resetJobState();
}
