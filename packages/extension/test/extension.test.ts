import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { analyzeNet } from '@returnpath/core';
import { parseEasyEdaPcb } from '@returnpath/cli/parse';
import { buildEpro } from '@returnpath/cli/synth';
import { strFromU8, unzipSync } from 'fflate';
import { BACK_ANSWER, createMockEda } from './mock-eda.ts';

function demoBoard() {
	const files = unzipSync(buildEpro('demo', 'object'));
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

const board = demoBoard();
const solverFindings = analyzeNet(board, 'CLK', { drivers: ['U1'] }).findings;
/** The finding lines of a run: one per solver finding, in order, each graded and carrying its points. */
function checkFindingLines(message: string): string[] {
	const lines = message.split('\n').filter(l => l.startsWith('['));
	assert.equal(lines.length, solverFindings.length, 'one line per solver finding');
	lines.forEach((line, i) => {
		const m = /^\[(error|warning|info)(?: -(\d+))?\] (.*)$/.exec(line);
		assert.ok(m, `graded line: ${line}`);
		assert.ok(m[3].startsWith(solverFindings[i].message), `same finding, in the solver's order: ${line}`);
		if (m[1] !== 'info') assert.ok(m[2] !== undefined || /same copper as an earlier finding/.test(line), `an error or warning costs points, or names the finding that does: ${line}`);
		else assert.equal(m[2], undefined, `info costs nothing: ${line}`);
		if (m[1] === 'error') assert.equal(solverFindings[i].severity, 'error', 'the grader does not raise a solver warning to an error here');
	});
	return lines;
}
const ext = await import('../src/index.ts');
const { PALETTE } = await import('../src/style.ts');
const COLORS = { band: PALETTE.white, gap: PALETTE.red, hop: PALETTE.white, signal: PALETTE.yellow, signalOther: PALETTE.green };
const RETURN_COLORS = { top: PALETTE.magenta, bottom: PALETTE.cyan, inner: PALETTE.blue };

async function run(planeLayers: number[]) {
	const mock = createMockEda(board, 'CLK', planeLayers);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	return mock;
}

test('menu action reads the board through the API and draws temporary markers', async () => {
	const mock = await run([]);
	assert.equal(mock.messages.length, 1);
	checkFindingLines(mock.messages[0]);
	assert.match(mock.messages[0], /^Return paths: \d+\/100 — (Good|Fair|Needs work)\./);
	// Ten findings, and a 0.25 mm² walk round a signal via's antipad now the return runs under the
	// Bottom stretch instead of cutting the corner to the stitching via.
	assert.match(mock.messages[0], /^CLK: 11 finding\(s\)/m);
	assert.match(mock.messages[0], /Current drawn where it flows, in the colour of the copper layer it flows in\. Forward \(the signal trace\): Top Layer yellow, Bottom Layer green, with a circle on each via it passes through\. Return: Inner1 blue, Inner2 blue; on the trace where it runs in the copper of another layer, beside it in a pour on the trace's own layer\. White lines ±h from the trace bound half the return current in the plane under it\. Dashed white: hop between layers or into a part .*red over the trace: it crosses a gap, or has less than half the reference copper it needs/);
	assert.match(mock.messages[0], /^CLK: clock at 16 MHz\. Edges ≈ 2\.0 ns .* it acts as a transmission line/m);
	const pick = mock.wizardPages.find(p => /^Nets to check and each one/.test(p.prompt))!;
	assert.equal(pick.kind, 'nets', 'net and speed on one page');
	assert.deepEqual(pick.options.map(o => o.label), ['CLK · clock · 65 mm'], 'the selected net is offered with its kind and length');
	assert.deepEqual(pick.value, ['CLK']);
	const clk = pick.options[0] as unknown as { speed: string; speeds: { value: string; label: string }[] };
	assert.equal(clk.speed, String(16e6), 'prefilled with the usual speed of a clock');
	assert.ok(clk.speeds.every(s => /^\S.* \(edges ≈ [\d.]+ ns\)$/.test(s.label) && !s.label.includes('${')), 'speed labels are filled in');
	assert.equal(pick.back, false, 'nothing to go back to on the first page');
	assert.equal(mock.wizardPages.find(p => /Which part drives CLK/.test(p.prompt))?.back, true, 'Back on the driver page');
	const q = mock.dialogs.find(d => /Which part drives CLK/.test(d.prompt))!;
	assert.deepEqual(q.options, ['U1', 'U2', '*', '-'], 'no pin names on this board: both ICs offered, plus both and none');
	assert.match(mock.messages[0], /Driver: U1\./);
	const colors = new Set(mock.markers.map(m => JSON.stringify(m.color)));
	const expectedColors = [COLORS.gap, COLORS.hop, COLORS.signal, COLORS.signalOther, RETURN_COLORS.inner].map(c => JSON.stringify(c));
	assert.deepEqual(colors, new Set(expectedColors), 'gap, hop, the signal and its return in one colour per copper layer each, all opaque; band edges are hidden by default');
	assert.ok(mock.markers.every(m => (m.color as { alpha: number }).alpha === 1), 'alpha 1 on the 0–1 scale');
	assert.ok(mock.markers.every(m => ['r', 'g', 'b'].every(k => [0, 255].includes((m.color as Record<string, number>)[k]))), 'documented RGB 0–255 channels (0 or 255)');
	const of = (c: object) => mock.markers.filter(m => JSON.stringify(m.color) === JSON.stringify(c));
	assert.ok(of(RETURN_COLORS.inner).length && of(RETURN_COLORS.inner).every(m => m.width === 5), 'return path thick');
	const signal = of(COLORS.signal);
	assert.ok(of(COLORS.signalOther).some(m => m.shape.type === 'line') && of(COLORS.signalOther).every(m => m.width === 2), 'the signal on other layers stays thin');
	assert.ok(signal.some(m => m.shape.type === 'line' && m.width === 2) && signal.every(m => m.width === 1 || m.width === 2), 'the signal trace drawn thin over its return; a noted loop uses the same colour, thinner');
	assert.equal(signal.filter(m => m.shape.type === 'circle').length, 2, 'a circle on each of the two vias CLK passes through');
	assert.ok(of(COLORS.hop).filter(m => m.shape.type === 'circle').length >= 4, 'a circle on each ground pin and on the driver loop, plus check marks in the same colour');

	const count = mock.markers.length;
	await ext.showReturnPath();
	assert.equal(mock.markers.length, count, 'redraw replaces the previous markers');
	await ext.clearReturnPath();
	assert.equal(mock.markers.length, 0);
});

test('net and speed on one page: a listed speed or a typed one sets the edge time', async () => {
	for (const [speed, shown] of [['400000', '400 kHz'], ['2.5 MHz', '2.5 MHz']]) {
		const mock = createMockEda(board, 'CLK', [], d => (d.kind === 'nets' ? ['CLK', speed] : d.dflt));
		(globalThis as Record<string, unknown>).eda = mock.eda;
		await ext.showReturnPath();
		assert.ok(!mock.dialogs.some(d => /^Speed of/.test(d.prompt)), 'no separate speed page');
		assert.match(mock.messages[0], new RegExp(`^CLK: clock at ${shown.replace('.', '\\.')}\\.`, 'm'));
	}
});

test('Back on the driver page returns to the net page with the earlier net and speed kept', async () => {
	let driverPages = 0;
	const mock = createMockEda(board, 'CLK', [], (d) => {
		if (d.kind === 'nets')
			return mock.wizardPages.filter(p => p.kind === 'nets').length === 1 ? ['CLK', '4000000'] : d.dflt;
		if (/Which part drives/.test(d.prompt))
			return ++driverPages === 1 ? BACK_ANSWER : 'U2';
		return d.dflt;
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	const nets = mock.wizardPages.filter(p => p.kind === 'nets');
	assert.equal(nets.length, 2, 'the net page is shown again');
	assert.deepEqual(nets[1].value, ['CLK']);
	assert.equal(nets[1].options[0].speed, '4000000', 'with the speed given before');
	assert.equal(mock.wizard.opens, 1, 'in the same window');
	assert.match(mock.messages[0], /^CLK: clock at 4 MHz\./m);
	assert.match(mock.messages[0], /Driver: U2\./);
	assert.ok(mock.logs.some(l => /wizard: back/.test(l.message)));
});

test('HF check nets page is multi-select with Select all; two nets score without a driver question each', async () => {
	const b = demoBoard();
	// A second signal net so two can be ticked: copy CLK's copper and pads as DATA.
	for (const t of [...b.tracks]) {
		if (t.net !== 'CLK')
			continue;
		b.tracks.push({ ...t, id: `data-${t.id}`, net: 'DATA' });
	}
	for (const p of [...b.pads]) {
		if (p.net !== 'CLK')
			continue;
		b.pads.push({ ...p, id: `data-${p.id}`, net: 'DATA', number: `D${p.number}` });
	}
	if (!b.nets.includes('DATA'))
		b.nets.push('DATA');
	const mock = createMockEda(b, 'CLK', [], (d) => {
		if (d.kind === 'nets') {
			const page = mock.wizardPages.find(p => p.kind === 'nets');
			const speed = (net: string) => page?.options.find(o => o.value === net)?.speed ?? String(16e6);
			assert.ok(d.options.some(o => o.value === 'CLK') && d.options.some(o => o.value === 'DATA'), 'both nets are listed');
			return ['CLK', speed('CLK'), 'DATA', speed('DATA')];
		}
		return d.dflt;
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	const pick = mock.wizardPages.find(p => p.kind === 'nets')!;
	assert.equal(pick.labels.all, 'Select all');
	assert.match(pick.prompt, /Tick several, or Select all/);
	assert.ok(!mock.dialogs.some(d => /Which part drives/.test(d.prompt)), 'no per-net driver question for a multi-select run');
	assert.match(mock.messages[0], /^Return paths: \d+\/100 — (Good|Fair|Needs work)\./);
	const score = JSON.parse(String(mock.storage.get('hfReturnChecks') ?? '[]')) as { net: string; score: number }[];
	assert.deepEqual(score.map(c => c.net).sort(), ['CLK', 'DATA']);
});

test('more than ten nets: scores only, worst to best, no findings text', async () => {
	const b = demoBoard();
	const names: string[] = [];
	for (let i = 0; i < 11; i++) {
		const net = `S${i}`;
		names.push(net);
		b.nets.push(net);
		const y = 5 + i * 0.5;
		b.tracks.push({ id: `t-${net}`, net, layer: b.stackup.copper[0].id, a: { x: 2, y }, b: { x: 20, y }, width: 0.2 });
		b.pads.push(
			{ id: `a-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 2, y }, shape: [], holeDiameter: 0, componentId: 'u1', pinName: 'OUT' },
			{ id: `b-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 20, y }, shape: [], holeDiameter: 0, componentId: 'u2', pinName: 'IN' },
		);
	}
	const mock = createMockEda(b, 'S0', [], (d) => {
		if (d.kind === 'nets')
			return names.flatMap(n => [n, String(16e6)]);
		return d.dflt;
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	const how = mock.wizardPages.find(p => /Scores only ranks them/.test(p.prompt));
	assert.ok(how, 'ask scores-only vs full after the net list');
	assert.equal(how!.kind, 'select');
	assert.equal(how!.value, 'scores', 'scores only is the default');
	const askLog = mock.logs.findIndex(l => /Scores only ranks them/.test(l.message));
	const startLog = mock.logs.findIndex(l => /11 nets \(scores only/.test(l.message));
	assert.ok(askLog >= 0 && startLog > askLog, 'the scores-only question is answered before the solver starts');
	assert.ok(mock.logs.some(l => /11 nets \(scores only, 12 mil grid\)/.test(l.message)));
	const lines = mock.messages[0].split('\n');
	assert.match(lines[0], /^Return paths: \d+\/100/);
	const scored = lines.slice(1).filter(l => /^S\d+: \d+\/100 /.test(l));
	assert.equal(scored.length, 11, 'one score line per net');
	const scores = scored.map(l => Number(/^S\d+: (\d+)/.exec(l)![1]));
	assert.deepEqual(scores, [...scores].sort((a, b) => a - b), 'worst to best');
	assert.ok(!lines.some(l => /finding\(s\)/.test(l)), 'no detailed findings in a scores-only result');
	assert.equal(mock.markers.length, 0, 'no overlay when scores only');
});

function withDataNet(b: ReturnType<typeof demoBoard>) {
	for (const t of [...b.tracks]) {
		if (t.net !== 'CLK')
			continue;
		b.tracks.push({ ...t, id: `data-${t.id}`, net: 'DATA' });
	}
	for (const p of [...b.pads]) {
		if (p.net !== 'CLK')
			continue;
		b.pads.push({ ...p, id: `data-${p.id}`, net: 'DATA', number: `D${p.number}` });
	}
	if (!b.nets.includes('DATA'))
		b.nets.push('DATA');
	return b;
}

test('Selected trace with several nets selected checks them all, no net or speed question', async () => {
	const b = withDataNet(demoBoard());
	const mock = createMockEda(b, ['CLK', 'DATA']);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showForSelectedTrace();
	assert.ok(!mock.wizardPages.some(p => p.kind === 'nets'), 'no net table');
	assert.ok(!mock.dialogs.some(d => /Which part drives|Nets to check|Speed of/.test(d.prompt)), 'no driver, net or speed question');
	assert.ok(mock.logs.some(l => /selected nets CLK, DATA/.test(l.message)));
	const score = JSON.parse(String(mock.storage.get('hfReturnChecks') ?? '[]')) as { net: string; score: number }[];
	assert.deepEqual(score.map(c => c.net).sort(), ['CLK', 'DATA']);
	assert.match(mock.messages[0], /^Return paths: \d+\/100/);
});

test('Selected trace with more than ten nets: scores only, worst to best', async () => {
	const b = demoBoard();
	const names: string[] = [];
	for (let i = 0; i < 11; i++) {
		const net = `S${i}`;
		names.push(net);
		b.nets.push(net);
		const y = 5 + i * 0.5;
		b.tracks.push({ id: `t-${net}`, net, layer: b.stackup.copper[0].id, a: { x: 2, y }, b: { x: 20, y }, width: 0.2 });
		b.pads.push(
			{ id: `a-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 2, y }, shape: [], holeDiameter: 0, componentId: 'u1', pinName: 'OUT' },
			{ id: `b-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 20, y }, shape: [], holeDiameter: 0, componentId: 'u2', pinName: 'IN' },
		);
	}
	const mock = createMockEda(b, names);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showForSelectedTrace();
	assert.ok(mock.logs.some(l => /11 nets \(scores only, 12 mil grid\)/.test(l.message)));
	const lines = mock.messages[0].split('\n');
	assert.match(lines[0], /^Return paths: \d+\/100/);
	const scored = lines.slice(1).filter(l => /^S\d+: \d+\/100 /.test(l));
	assert.equal(scored.length, 11);
	const scores = scored.map(l => Number(/^S\d+: (\d+)/.exec(l)![1]));
	assert.deepEqual(scores, [...scores].sort((a, b) => a - b), 'worst to best');
	assert.ok(!lines.some(l => /finding\(s\)/.test(l)));
	assert.equal(mock.markers.length, 0);
});

test('Trace on a scores-only result draws that net at the usual grid', async () => {
	const b = demoBoard();
	const names: string[] = [];
	for (let i = 0; i < 11; i++) {
		const net = `S${i}`;
		names.push(net);
		b.nets.push(net);
		const y = 5 + i * 0.5;
		b.tracks.push({ id: `t-${net}`, net, layer: b.stackup.copper[0].id, a: { x: 2, y }, b: { x: 20, y }, width: 0.2 });
		b.pads.push(
			{ id: `a-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 2, y }, shape: [], holeDiameter: 0, componentId: 'u1', pinName: 'OUT' },
			{ id: `b-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 20, y }, shape: [], holeDiameter: 0, componentId: 'u2', pinName: 'IN' },
		);
	}
	const mock = createMockEda(b, 'S0', [], (d) => {
		if (d.kind === 'nets')
			return names.flatMap(n => [n, String(16e6)]);
		return d.dflt;
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	assert.equal(mock.markers.length, 0, 'ranking pass draws no overlay');
	const html = readFileSync(new URL('../iframe/index.html', import.meta.url), 'utf8');
	assert.match(html, /cmd: 'showTrace'/);
	mock.panelSend({ cmd: 'hello' });
	mock.panelSend({ cmd: 'showTrace', net: 'S0' });
	for (let i = 0; i < 400 && mock.markers.length === 0; i++)
		await new Promise(r => setTimeout(r, 25));
	assert.ok(mock.markers.length > 0, 'Trace draws the chosen net');
	assert.ok(mock.logs.some(l => /Show trace: S0/.test(l.message)));
});

test('HF check more than ten nets: choosing full check skips scores-only', async () => {
	const b = demoBoard();
	const names: string[] = [];
	for (let i = 0; i < 11; i++) {
		const net = `S${i}`;
		names.push(net);
		b.nets.push(net);
		const y = 5 + i * 0.5;
		b.tracks.push({ id: `t-${net}`, net, layer: b.stackup.copper[0].id, a: { x: 2, y }, b: { x: 20, y }, width: 0.2 });
		b.pads.push(
			{ id: `a-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 2, y }, shape: [], holeDiameter: 0, componentId: 'u1', pinName: 'OUT' },
			{ id: `b-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 20, y }, shape: [], holeDiameter: 0, componentId: 'u2', pinName: 'IN' },
		);
	}
	const mock = createMockEda(b, 'S0', [], (d) => {
		if (d.kind === 'nets')
			return names.flatMap(n => [n, String(16e6)]);
		if (d.kind === 'select' && /Scores only ranks them/.test(d.prompt))
			return 'full';
		return d.dflt;
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	assert.ok(mock.logs.some(l => /HF check: 11 nets$/.test(l.message)));
	assert.ok(!mock.logs.some(l => /HF check: 11 nets \(scores only/.test(l.message)));
	assert.ok(mock.markers.length > 0, 'full check draws the last net');
});

test('HF multi-net batch continues after a per-net time budget and reports timed-out nets', async () => {
	const b = demoBoard();
	const names: string[] = [];
	for (let i = 0; i < 14; i++) {
		const net = `S${i}`;
		names.push(net);
		b.nets.push(net);
		const y = 5 + i * 0.5;
		b.tracks.push({ id: `t-${net}`, net, layer: b.stackup.copper[0].id, a: { x: 2, y }, b: { x: 20, y }, width: 0.2 });
		b.pads.push(
			{ id: `a-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 2, y }, shape: [], holeDiameter: 0, componentId: 'u1', pinName: 'OUT' },
			{ id: `b-${net}`, net, layer: b.stackup.copper[0].id, number: '1', at: { x: 20, y }, shape: [], holeDiameter: 0, componentId: 'u2', pinName: 'IN' },
		);
	}
	const saved = ext.hfTimeouts.budgetMs;
	ext.hfTimeouts.budgetMs = -1;
	try {
		const mock = createMockEda(b, names, [], (d) => {
			if (d.kind === 'nets')
				return names.flatMap(n => [n, String(16e6)]);
			return d.dflt;
		});
		(globalThis as Record<string, unknown>).eda = mock.eda;
		await ext.showReturnPath();
		assert.ok(mock.logs.some(l => /14 nets \(scores only, 12 mil grid\)/.test(l.message)));
		assert.ok(mock.messages.length >= 1, 'batch still reports a result after timeouts');
		const text = mock.messages[0];
		assert.match(text, /Checked 14 net\(s\): 0 completed, 14 timed out or failed/);
		assert.equal((text.match(/^S\d+: timed out$/gm) ?? []).length, 14);
		assert.ok(!mock.infoDialogs.some(m => /Analysis stopped after/i.test(m)), 'time budget must not abort the whole batch via a dialog');
	}
	finally {
		ext.hfTimeouts.budgetMs = saved;
	}
});

test('HF check ticks every net already selected on the canvas', async () => {
	const b = withDataNet(demoBoard());
	const mock = createMockEda(b, ['CLK', 'DATA'], [], d => d.dflt);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	const pick = mock.wizardPages.find(p => p.kind === 'nets')!;
	assert.deepEqual([...pick.value].sort(), ['CLK', 'DATA'], 'both selected nets are pre-ticked');
});

test('without the wizard window the net and its speed are asked in two system dialogs, with a typed speed', async () => {
	const { wizardTimeouts } = await import('../src/wizard-window.ts');
	const saved = wizardTimeouts.helloMs;
	wizardTimeouts.helloMs = 20;
	try {
		const mock = createMockEda(board, 'CLK', [], d => (/^Speed of CLK:/.test(d.prompt) ? 'other' : d.kind === 'input' ? '25 MHz' : d.dflt), { wizardWindow: 'refused' });
		(globalThis as Record<string, unknown>).eda = mock.eda;
		await ext.showReturnPath();
		const speed = mock.dialogs.find(d => /^Speed of CLK:/.test(d.prompt))!;
		assert.equal(speed.dflt, String(16e6), 'the usual speed of a clock is preselected');
		assert.match(mock.messages[0], /^CLK: clock at 25 MHz\./m);
	}
	finally {
		wizardTimeouts.helloMs = saved;
	}
});

test('plane-layer copper takes its net from the mode-2 fill around it', async () => {
	const inner2 = board.stackup.copper.find(l => l.name === 'Inner2')!.id;
	const mock = await run([inner2]);
	checkFindingLines(mock.messages[0]);
	assert.ok(!mock.messages[0].includes('warning:'), mock.messages[0]);
});

test('net names in another letter case are the same net, as in EasyEDA: the selection, the copper and the result', async () => {
	const mixed = demoBoard();
	let k = 0;
	for (const p of [...mixed.tracks, ...mixed.vias, ...mixed.pads]) {
		if (p.net === 'GND' && k++ % 3 === 0)
			p.net = 'gnd';
		if (p.net === 'CLK' && k++ % 4 === 0)
			p.net = 'clk';
	}
	assert.ok(mixed.tracks.some(t => t.net === 'clk') && mixed.pads.some(p => p.net === 'gnd'));
	const mock = createMockEda(mixed, 'clk', [], d => (/Which part drives/.test(d.prompt) ? 'U1' : d.dflt));
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	assert.deepEqual(mock.wizardPages.find(p => p.kind === 'nets')?.value, ['CLK'], 'the selected clk is the board net CLK');
	assert.match(mock.messages[0], /^Return paths: \d+\/100 — (Good|Fair|Needs work)\./);
	assert.match(mock.messages[0], /^CLK: 11 finding\(s\)/m);
	checkFindingLines(mock.messages[0]);
	assert.match(mock.messages[0], /warning: Net hygiene: nets CLK and clk differ only in case; probably merged by EasyEDA, rename for clarity\./);
	assert.match(mock.messages[0], /warning: Net hygiene: nets GND and gnd differ only in case; probably merged by EasyEDA, rename for clarity\./);
});

test('the driver picked in the dialog is kept for Rerun Last Analysis', async () => {
	const mock = createMockEda(board, 'CLK', [], d => (/Which part drives/.test(d.prompt) ? 'U2' : d.dflt));
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showReturnPath();
	assert.match(mock.messages[0], /Driver: U2\./);
	const asked = mock.dialogs.length;
	await ext.rerunAnalysis();
	assert.equal(mock.dialogs.length, asked, 'no second question');
	assert.match(mock.messages[1], /U2 \(driver\): the falling edge returns into U2 pad 2 \(GND\)/);
});

test('panel: an HF run shows its result and driver there, and the driver legs follow the hop style', async () => {
	let driver = '-';
	const mock = createMockEda(board, 'CLK', [], d => (/Which part drives/.test(d.prompt) ? driver : d.dflt), { storage: new Map() });
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.clearReturnPath();
	await ext.showPanel();
	mock.panelSend({ cmd: 'hello' });
	const states = () => mock.published.filter(p => p.topic === 'returnpath.panel.state').map(p => p.message);
	const hf = async () => {
		const before = states().length;
		mock.panelSend({ cmd: 'hf' });
		for (let i = 0; i < 400 && !(states().length > before && states().at(-1)?.result && !states().at(-1).busy); i++)
			await new Promise(r => setTimeout(r, 25));
		return states().at(-1);
	};
	const hopColour = JSON.stringify(COLORS.hop);
	const without = await hf();
	assert.match(without.result.lines.join('\n'), /Driver: not chosen/);
	const hopMarks = (ms: typeof mock.markers) => ms.filter(m => JSON.stringify(m.color) === hopColour && m.width === 2);
	const hopsWithout = hopMarks(mock.markers).length;
	assert.deepEqual(JSON.parse(mock.storage.get('boardInfo:demo-project') as string).nets, [{ net: 'CLK', driver: { parts: [] } }], 'the answer None is saved to the board info');
	mock.storage.delete('boardInfo:demo-project');

	driver = 'U1';
	const done = await hf();
	assert.equal(mock.infoDialogs.length, 0, 'no modal result dialog');
	assert.match(done.result.lines[0], /^Return paths: \d+\/100 — (Good|Fair|Needs work)\./, 'the score leads the result');
	assert.ok(done.result.score && done.result.score.header === done.result.lines[0], 'the score card uses that same first line');
	assert.ok(done.result.lines.includes('Driver: U1. Its other edge is drawn dashed white from its ground pin through the decap to its supply pin.'), done.result.lines.join('\n'));
	assert.ok(done.result.lines.some((l: string) => /^\[info\] U1 \(driver\): .* decap C1 into U1 pad 3 \(3V3\)/.test(l)));
	assert.equal(done.lastRun, 'HF check: CLK at 16 MHz, driver U1');
	assert.deepEqual(done.roles.map((r: { role: string }) => r.role), ['forwardTop', 'forwardOther', 'returnTop', 'returnOther', 'returnInner', 'hop', 'gap', 'half', 'band', 'checkNote', 'checkFlag', 'checkError', 'checkMark'], 'every HF role in the panel');
	assert.equal(done.roles.find((r: { role: string }) => r.role === 'half').visible, true, 'the 50% band is shown');
	assert.equal(done.roles.find((r: { role: string }) => r.role === 'band').visible, false, 'band edges start hidden');
	const asked = mock.wizardPages.filter(p => /Which part drives CLK/.test(p.prompt));
	assert.equal(asked.length, 2, 'the HF check button asks for the driver in the wizard window');
	assert.ok(asked.every(p => p.kind === 'select' && p.options.some(o => o.value === 'U1')));
	assert.ok(!mock.iframes.has('returnPathWizard'), 'the wizard window is closed while the analysis runs');
	const html = readFileSync(new URL('../iframe/index.html', import.meta.url), 'utf8');
	assert.ok(html.indexOf('id="score"') < html.indexOf('id="hf"'), 'the score sits above the buttons');
	assert.match(html, /<button id="hf"[^>]*>HF check<\/button>/);
	const hops = hopMarks(mock.markers).length;
	assert.ok(hops > hopsWithout, 'the two driver legs are drawn as hops');

	mock.panelSend({ cmd: 'style', style: { hop: { colour: 'cyan', width: 3 } } });
	for (let i = 0; i < 40 && hopMarks(mock.markers).length >= hops; i++)
		await new Promise(r => setTimeout(r, 25));
	const keptWhite = hopMarks(mock.markers).length;
	assert.ok(keptWhite < hops, 'driver legs restyled with the other hops');
	assert.ok(mock.markers.some(m => JSON.stringify(m.color) === hopColour && m.width === 1), 'the 50% band stays white');
	const restyled = mock.markers.filter(m => JSON.stringify(m.color) === JSON.stringify(PALETTE.cyan));
	assert.equal(restyled.length, hops - keptWhite, 'no return runs in Bottom copper on this board, so cyan is the hops alone');
	assert.ok(restyled.every(m => m.width === 3));
	mock.panelSend({ cmd: 'resetStyle' });
	await new Promise(r => setTimeout(r, 50));
});

test('each result can be deleted, and Clear removes every result and the trace', async () => {
	const mock = createMockEda(board, 'CLK', [], d => d.dflt, { storage: new Map() });
	(globalThis as Record<string, unknown>).eda = mock.eda;
	await ext.showPanel();
	mock.panelSend({ cmd: 'hello' });
	const states = () => mock.published.filter(p => p.topic === 'returnpath.panel.state').map(p => p.message);
	const checks = () => JSON.parse(String(mock.storage.get('hfReturnChecks') ?? '[]')) as { net: string; chokes: { nets: string[] }[]; terms: { kind: string; text?: string }[] }[];
	const wait = async (done: () => boolean) => {
		for (let i = 0; i < 400 && !done(); i++)
			await new Promise(r => setTimeout(r, 25));
	};
	mock.panelSend({ cmd: 'hf' });
	await wait(() => checks().some(c => c.net === 'CLK') && mock.markers.length > 0 && !states().at(-1)?.busy);
	assert.equal(checks().length, 1);
	const clk = checks()[0];
	const at = { x: 1, y: 1 };
	const choke = { at, nets: ['CLK', 'OTHER'], severity: 2, width: 0.2 };
	const term = { kind: 'choke', coef: 0.2, text: 'Shares a narrow spot with OTHER', fix: 'widen the copper', at, grade: 'note' };
	mock.storage.set('hfReturnChecks', JSON.stringify([
		{ ...clk, chokes: [choke], terms: [...clk.terms, term] },
		{ ...clk, net: 'OTHER', chokes: [choke], terms: [...clk.terms, { ...term, text: 'Shares a narrow spot with CLK' }] },
	]));
	const drawn = mock.markers.length;
	mock.panelSend({ cmd: 'deleteCheck', net: 'OTHER' });
	await wait(() => checks().length === 1 && states().at(-1)?.result?.score?.rows?.length === 1);
	assert.deepEqual(checks().map(c => c.net), ['CLK']);
	assert.equal(checks()[0].chokes.length, 0, 'the choke that only joined the deleted net is gone');
	assert.equal(mock.markers.length, drawn, 'the trace of the net still listed stays');
	assert.deepEqual(states().at(-1).result.score.rows.map((r: { net: string }) => r.net), ['CLK']);

	mock.panelSend({ cmd: 'deleteCheck', net: 'CLK' });
	await wait(() => checks().length === 0 && mock.markers.length === 0);
	assert.equal(states().at(-1).result, undefined, 'no results left, so the panel text goes too');
	assert.equal(mock.markers.length, 0, 'deleting the net on the canvas removes its trace');

	mock.panelSend({ cmd: 'hf' });
	await wait(() => checks().length === 1 && mock.markers.length > 0 && !states().at(-1)?.busy);
	mock.panelSend({ cmd: 'clear' });
	await wait(() => checks().length === 0 && mock.markers.length === 0 && !states().at(-1)?.busy);
	assert.equal(checks().length, 0);
	assert.equal(mock.markers.length, 0, 'Clear removes the trace');
	assert.equal(states().at(-1).result, undefined, 'Clear removes every result');
});

test('every text the extension translates has an entry in each locale, so EasyEDA fills its ${n} placeholders', async () => {
	const { readFileSync, readdirSync } = await import('node:fs');
	const dir = new URL('../src/', import.meta.url);
	const keys = new Set<string>();
	for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
		for (const m of readFileSync(new URL(f, dir), 'utf8').matchAll(/\bt\((['`])((?:\\.|(?!\1).)*)\1/g))
			keys.add(m[2].replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c)));
	}
	assert.ok(keys.size > 50);
	for (const locale of ['en', 'zh-Hans']) {
		const entries = JSON.parse(readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;
		assert.deepEqual([...keys].filter(k => !(k in entries)), [], `missing in ${locale}.json`);
	}
});
