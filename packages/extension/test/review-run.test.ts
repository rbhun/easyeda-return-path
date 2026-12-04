// A review run as an outside tool makes it: roles and speeds passed in, every finding scored,
// no results from an earlier design, and a score per DC rail.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { designFingerprint, SCORING_RULES } from '@returnpath/core';
import { parseEasyEdaPcb } from '@returnpath/cli/parse';
import { buildEpro } from '@returnpath/cli/synth';
import { buildDcEpro } from '@returnpath/cli/synth-dc';
import { strFromU8, unzipSync } from 'fflate';
import { createMockEda, type MockHost } from './mock-eda.ts';

function boardFromZip(zip: Uint8Array) {
	const files = unzipSync(zip);
	const footprints = new Map<string, string>();
	let pcb = '';
	for (const [name, data] of Object.entries(files)) {
		if (name.endsWith('.epcb'))
			pcb = strFromU8(data);
		if (name.endsWith('.efoo'))
			footprints.set(name.split('/').pop()!.split('.')[0], strFromU8(data));
	}
	return parseEasyEdaPcb({ pcb, footprints });
}

type Board = ReturnType<typeof boardFromZip>;
const demoBoard = boardFromZip(buildEpro('demo', 'object'));
const dcBoard = boardFromZip(buildDcEpro());
const ext = await import('../src/index.ts');

function activateWith(board: Board, net: string, host: MockHost = {}) {
	const mock = createMockEda(board, net, [], () => {
		throw new Error('no dialog may be opened during a review run');
	}, host);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	ext.activate();
	return mock;
}

const call = (mock: ReturnType<typeof createMockEda>, topic: string, args: unknown) =>
	mock.eda.sys_MessageBus.rpcCallPublic(topic, args) as Promise<any>;

function storedNets(storage: Map<string, unknown>): string[] {
	const raw = storage.get('hfReturnChecks');
	const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
	return Array.isArray(v) ? v.map((c: { net: string }) => c.net) : [];
}

test('review run: roles and speed passed per net come back as input, and every finding is scored', async () => {
	const mock = activateWith(demoBoard, 'CLK');
	const run = await call(mock, 'mcp.rcp.startAnalysis', {
		kind: 'hf',
		requestId: 'review-roles',
		waitMs: 30_000,
		draw: false,
		nets: [{ net: 'CLK', speedHz: 25e6, driver: 'U1', receivers: ['U2'], supplyPin: 'U1.3', drive: 'push-pull', edge: 'fast' }],
	});
	assert.equal(run.ok, true, run.error);
	assert.equal(run.data.status, 'completed');
	const item = run.data.result.batch ? run.data.result.nets[0] : run.data.result;
	const hf = item.hf;
	assert.equal(hf.net, 'CLK');

	// Roles and speed equal the input, each tagged source "input".
	assert.deepEqual(hf.roles.driver, { ...hf.roles.driver, value: ['U1'], source: 'input' });
	assert.deepEqual(hf.roles.receivers.value, ['U2']);
	assert.equal(hf.roles.receivers.source, 'input');
	assert.equal(hf.roles.drive.value, 'push-pull');
	assert.equal(hf.roles.drive.source, 'input');
	assert.equal(hf.roles.edge.value, 'fast');
	assert.equal(hf.roles.edge.source, 'input');
	assert.match(hf.roles.supplyPin.value, /^U1\.3\b/);
	assert.equal(hf.roles.supplyPin.source, 'input');
	assert.equal(hf.roles.speedHz.value, 25e6);
	assert.equal(hf.roles.speedHz.source, 'input');
	assert.equal(hf.signal.speedSource, 'input');
	assert.equal(hf.signal.hz, 25e6);

	// The breakdown states the speed and roles it scored with, and adds up to the score.
	const s = hf.scoring;
	assert.equal(s.speedHz, 25e6);
	assert.equal(s.speedSource, 'input');
	const b = s.breakdown;
	assert.equal(b.start, 100);
	assert.equal(b.edge, 'fast');
	assert.equal(b.drive, 'push-pull');
	assert.equal(b.weight, SCORING_RULES.edgeWeight.fast);
	assert.equal(b.score, hf.score);
	assert.equal(b.score, Math.round(100 / (1 + b.penalty)));
	assert.ok(hf.score < 100, 'the demo board has errors and warnings, so it cannot score 100');

	// Every error or warning costs points, or names the finding on the same copper that does.
	assert.equal(item.findings.length, b.findings.length);
	for (const f of item.findings) {
		assert.ok(['error', 'warning', 'info'].includes(f.severity), f.message);
		if (f.severity === 'info')
			assert.ok(!f.points, `info costs nothing: ${f.message}`);
		else
			assert.ok(f.points > 0 || /same copper as an earlier finding/.test(f.why ?? ''), `${f.severity} must deduct: ${f.message}`);
	}
	const errs = item.findings.filter((f: { severity: string; points?: number }) => f.severity === 'error' && f.points);
	const warns = item.findings.filter((f: { severity: string; points?: number }) => f.severity === 'warning' && f.points);
	assert.ok(errs.length && warns.length);
	assert.ok(Math.min(...errs.map((f: { points: number }) => f.points)) > Math.max(...warns.map((f: { points: number }) => f.points)), 'an error costs more than a warning');

	// The run carries its time and the design it was solved on.
	assert.ok(!Number.isNaN(Date.parse(hf.run.at)));
	const fp = designFingerprint(demoBoard);
	assert.equal(hf.run.design.nets, fp.nets);
	assert.equal(hf.run.design.tracks, fp.tracks);
	assert.equal(hf.run.design.vias, fp.vias);
	assert.equal(mock.dialogs.length, 0);
});

test('review run: guessed roles say so, and the score uses the roles shown', async () => {
	const mock = activateWith(demoBoard, 'CLK');
	const reply = await call(mock, 'returnpath.run', { kind: 'hf', net: 'CLK', driver: 'U1', draw: false, requestId: 'guessed' });
	assert.equal(reply.ok, true, reply.error);
	const { roles, scoring } = reply.hf;
	assert.equal(roles.driver.source, 'input');
	assert.equal(roles.edge.source, 'guessed');
	assert.equal(roles.drive.source, 'guessed');
	assert.notEqual(reply.hf.signal.speedSource, 'input');
	assert.equal(roles.speedHz.source, reply.hf.signal.speedSource === 'assumed' ? 'guessed' : 'input');
	assert.equal(scoring.breakdown.edge, roles.edge.value);
	assert.equal(scoring.breakdown.drive, roles.drive.value);
	assert.equal(scoring.speedHz, roles.speedHz.value);
});

test('review run: a net that is no longer on the board is not in the stored results or the board score', async () => {
	const storage = new Map<string, unknown>();
	const first = activateWith(demoBoard, 'CLK', { storage });
	const a = await call(first, 'mcp.rcp.startAnalysis', { kind: 'hf', nets: [{ net: 'CLK', driver: 'U1' }], draw: false, waitMs: 30_000, requestId: 'stale-1' });
	assert.equal(a.ok, true, a.error);
	assert.deepEqual(storedNets(storage), ['CLK']);

	// The same board after CLK was renamed: CLK is gone from listNets, CLK2 takes its place.
	const renamed = JSON.parse(JSON.stringify(demoBoard).replaceAll('"CLK"', '"CLK2"')) as Board;
	const second = activateWith(renamed, 'CLK2', { storage });
	const nets = await call(second, 'mcp.rcp.listNets', {});
	assert.ok(nets.data.nets.some((n: { name: string }) => n.name === 'CLK2'));
	assert.ok(!nets.data.nets.some((n: { name: string }) => n.name === 'CLK'));
	const b = await call(second, 'mcp.rcp.startAnalysis', { kind: 'hf', nets: [{ net: 'CLK2', driver: 'U1' }], draw: false, waitMs: 30_000, requestId: 'stale-2' });
	assert.equal(b.ok, true, b.error);
	assert.deepEqual(storedNets(storage), ['CLK2'], 'the stale CLK check is dropped');
	const score = b.data.result.boardScore;
	assert.ok(score, 'board score of this run');
	assert.deepEqual(score.rows.map((r: { net: string }) => r.net), ['CLK2']);
	assert.equal(score.run.design.hash, designFingerprint(renamed).hash);
});

test('review run: every DC rail gets a score with a breakdown, graded against the load tolerance', async () => {
	const mock = activateWith(dcBoard, 'CLK');
	const reply = await call(mock, 'returnpath.run', {
		kind: 'dc', rail: '3V3', ground: 'GND', source: 'U1', loads: ['U2', 'U3'],
		currents: { U2: '150mA', U3: 0.05 }, tolerances: { U2: '5%' }, draw: false, requestId: 'rail',
	});
	assert.equal(reply.ok, true, reply.error);
	const r = reply.dc.railScore;
	assert.ok(r, 'rail score');
	assert.equal(r.rail, '3V3');
	assert.equal(r.start, 100);
	assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100);
	assert.equal(r.score, Math.round(100 / (1 + r.penalty)));
	assert.ok(['Good', 'Fair', 'Needs work'].includes(r.status));
	const u2 = r.loads.find((l: { designator: string }) => l.designator === 'U2');
	const u3 = r.loads.find((l: { designator: string }) => l.designator === 'U3');
	assert.equal(u2.toleranceSource, 'input');
	assert.ok(u2.allowedV > 0);
	assert.notEqual(u2.severity, 'unknown');
	assert.equal(u3.toleranceSource, 'unknown', 'no tolerance given for U3');
	assert.equal(u3.severity, 'unknown');
	for (const d of r.deductions)
		assert.ok(d.points > 0 && d.text);
	assert.ok(reply.dc.run && !Number.isNaN(Date.parse(reply.dc.run.at)));
	assert.equal(reply.dc.run.design.hash, designFingerprint(dcBoard).hash);
	assert.ok(reply.lines.some((l: string) => /^3V3: \d+\/100 (Good|Fair|Needs work)\./.test(l)), 'the rail score is in the report');
});

test('mcp.rcp.info documents the score formula and the label cut-offs', async () => {
	const mock = activateWith(demoBoard, 'CLK');
	const info = await call(mock, 'mcp.rcp.info', {});
	assert.equal(info.ok, true);
	assert.deepEqual(info.data.scoring.cutoffs, { good: 90, fair: 70 });
	assert.match(info.data.scoring.formula, /100 \/ \(1 \+ P\)/);
	assert.deepEqual(info.data.scoring.edgeWeight, { fast: 3, normal: 1, slow: 0.5 });
	assert.equal(info.data.scoring.coef.error, 0.5);
	assert.equal(info.data.scoring.coef.warning, 0.1);
	assert.equal(info.data.scoring.coef.info, 0);
});
