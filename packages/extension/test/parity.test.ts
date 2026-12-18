// Live and offline score the same copper the same way: a run over the public bus (the extension
// as it runs in EasyEDA, against the mock) gives the score and deductions core's pipeline gives
// offline (pickDrivers, scoreNet), as the CLI audit and the real-board test use it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assignChokes, chokeBreakdown, guessDrive, guessEdge, pickDrivers, pointsOf, scoreNet, type Board } from '@returnpath/core';
import { parseEasyEdaPcb } from '@returnpath/cli/parse';
import { buildEpro } from '@returnpath/cli/synth';
import { strFromU8, unzipSync } from 'fflate';
import { createMockEda } from './mock-eda.ts';

function boardFromZip(zip: Uint8Array): Board {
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

const demoBoard = boardFromZip(buildEpro('demo', 'object'));
const ext = await import('../src/index.ts');
const { TOPIC_PUBLIC_RESULT, TOPIC_PUBLIC_RUN } = await import('../src/bus.ts');

function activate() {
	const mock = createMockEda(demoBoard, 'CLK', [], () => {
		throw new Error('no dialog may be opened during public bus runs');
	});
	(globalThis as Record<string, unknown>).eda = mock.eda;
	ext.activate();
	return mock;
}

async function runLive(mock: ReturnType<typeof activate>, req: Record<string, unknown>): Promise<any> {
	const reply = new Promise<any>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('timed out waiting for the HF result')), 60_000);
		mock.eda.sys_MessageBus.subscribeOncePublic(TOPIC_PUBLIC_RESULT, (msg: unknown) => {
			clearTimeout(timer);
			resolve(msg);
		});
	});
	mock.eda.sys_MessageBus.publishPublic(TOPIC_PUBLIC_RUN, { kind: 'hf', draw: false, ...req });
	const r = await reply;
	assert.equal(r.ok, true, r.error);
	return r.hf;
}

function offline(net: string, drivers: string[]) {
	return scoreNet(demoBoard, net, { drivers, edge: guessEdge(net), drive: guessDrive(demoBoard, net) }).check;
}

test('live and offline: the same driver gives the same score and deductions', async () => {
	const mock = activate();
	for (const drivers of [['U1'], ['U1', 'U2']]) {
		const hf = await runLive(mock, { net: 'CLK', drivers, requestId: `parity-${drivers.join('-')}` });
		const check = offline('CLK', drivers);
		assert.deepEqual(hf.drivers, drivers);
		assert.equal(hf.score, check.score, `${drivers}: live ${hf.score}, offline ${check.score}`);
		assert.equal(hf.scoring.driver, check.driver);
		assert.deepEqual(hf.scoring.deductions, pointsOf(check));
		assert.equal(hf.scoring.scoreWithoutChokes, check.score);
		assert.deepEqual(hf.scoring.chokePoints, []);
	}
});

test('live and offline: with no driver given, both pick it by the same rule and score the same', async () => {
	const mock = activate();
	const pick = pickDrivers(demoBoard, 'CLK');
	assert.equal(pick.guess.confident, false, 'the demo board has no pin names: the guess is not sure');
	assert.equal(pick.source, 'fallback');
	const hf = await runLive(mock, { net: 'CLK', requestId: 'parity-fallback' });
	assert.deepEqual(hf.drivers, pick.drivers);
	const check = offline('CLK', pick.drivers);
	assert.equal(hf.score, check.score);
	assert.deepEqual(hf.scoring.deductions, pointsOf(check));
	assert.equal(mock.dialogs.length, 0);
});

test('live: choke points from nets checked before match the offline choke pass, and the score without them is the offline one', async () => {
	const mock = activate();
	const check = offline('CLK', ['U1']);
	// A net checked before (a saved check from an earlier run) whose return runs through CLK's copper.
	const twin = { ...check, net: 'CLK_TWIN' };
	mock.storage.set('hfReturnChecks', JSON.stringify([twin]));
	const hf = await runLive(mock, { net: 'CLK', drivers: 'U1', requestId: 'after-twin' });
	// Offline, the audit's --chokes pass over the same two checks.
	const choked = assignChokes(demoBoard, [twin, check])[1];
	const k = chokeBreakdown(choked);
	assert.equal(hf.score, choked.score);
	assert.deepEqual(hf.scoring.deductions, pointsOf(choked));
	assert.deepEqual(hf.scoring.chokePoints, k.chokePoints);
	assert.deepEqual(hf.scoring.chokeDeductions, k.chokeDeductions);
	assert.equal(hf.scoring.scoreWithoutChokes, check.score, 'without chokes: the score of CLK checked alone');
	assert.ok(hf.scoring.chokePoints.every((c: { nets: string[] }) => !c.nets.includes('CLK')), 'only the other nets are named');
});
