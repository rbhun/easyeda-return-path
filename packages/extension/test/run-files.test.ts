import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEasyEdaPcb } from '@returnpath/cli/parse';
import { buildEpro } from '@returnpath/cli/synth';
import { buildDcEpro } from '@returnpath/cli/synth-dc';
import { strFromU8, unzipSync } from 'fflate';
import { createMockEda, type DialogCall, type MockHost } from './mock-eda.ts';

function load(epro: Uint8Array) {
	const files = unzipSync(epro);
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

const ext = await import('../src/index.ts');
const runner = await import('../src/runner.ts');
const boardModule = await import('../src/eda-board.ts');
const { version: VERSION } = (await import('../extension.json', { with: { type: 'json' } })).default;
runner.saveTimeouts.ms = 50;
Object.assign(boardModule.apiTimeouts, { callMs: 200, stackupMs: 100, pinsMs: 100 });

const demo = load(buildEpro('demo', 'object'));
const DEFAULT_DIR = 'C:\\Users\\me\\Documents\\EasyEDA-Pro\\ReturnPath\\runs';
const RUN = /^return-path_\d{8}-\d{6}_[0-9a-f]{8}\.(log|results\.json)$/;

function install(host: MockHost, answer: (d: DialogCall) => unknown = d => d.dflt, board = demo, net = 'CLK') {
	const mock = createMockEda(board, net, [], answer, host);
	(globalThis as Record<string, unknown>).eda = mock.eda;
	return mock;
}

/** The run files written to `dir`, as [log text, parsed results] per run. */
function runs(files: Map<string, string>, dir: string) {
	const names = [...files.keys()].filter(k => k.startsWith(dir)).map(k => k.slice(dir.length + 1)).filter(n => n !== 'returnpath-log.txt').sort();
	for (const n of names) assert.match(n, RUN);
	const bases = [...new Set(names.map(n => n.replace(/\.(log|results\.json)$/, '')))];
	return bases.map((b) => {
		const sep = dir.includes('/') ? '/' : '\\';
		return { base: b, log: files.get(`${dir}${sep}${b}.log`)!, results: JSON.parse(files.get(`${dir}${sep}${b}.results.json`)!) };
	});
}

test('an HF run writes its own log and a results file to ReturnPath/runs by default', async () => {
	const mock = install({ fileSystem: 'allowed' });
	await ext.showReturnPath();
	const [run, ...more] = runs(mock.files, DEFAULT_DIR);
	assert.equal(more.length, 0);
	assert.equal(run.results.schema, 'returnpath-run/v1');
	assert.equal(run.results.version, VERSION);
	assert.equal(run.results.command, 'HF check');
	assert.equal(run.results.status, 'ok');
	assert.equal(run.results.net, 'CLK');
	assert.match(run.results.board, /copper layers, \d+ nets, \d+ track segments/);
	assert.ok(run.results.hf.findings.length > 0);
	assert.ok(run.results.hf.markers > 0);
	assert.equal(typeof run.results.hf.stats.segments, 'number');
	assert.ok(run.results.report.some((l: string) => /finding\(s\)/.test(l)));
	assert.match(run.log, /HF check \(v\d+\.\d+\.\d+\), selected net CLK/);
	assert.match(run.log, /Return path: finished in \d+ ms/);
	assert.match(run.log, /run return-path_\S+ ok in \d+ ms/);
});

test('Set Run Folder stores the folder and later runs write there', async () => {
	const dir = '/Users/me/Documents/Cursor/easyeda-return-path/agent-runs';
	const storage = new Map<string, unknown>();
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'input' ? dir : d.dflt));
	await ext.setRunFolder();
	assert.match(mock.messages.at(-1)!, /agent-runs/);
	const restarted = install({ fileSystem: 'allowed', storage });
	await ext.showReturnPath();
	assert.equal(runs(restarted.files, dir).length, 1);
	assert.equal(runs(restarted.files, DEFAULT_DIR).length, 0);
});

test('a DC run records rail, source, loads, drops and warnings', async () => {
	const mock = install({ fileSystem: 'allowed' }, d => d.dflt, load(buildDcEpro()), '');
	await ext.showDcReturn();
	const [run] = runs(mock.files, DEFAULT_DIR);
	assert.equal(run.results.command, 'DC Return Current');
	assert.equal(run.results.status, 'ok');
	assert.ok(run.results.dc.rail);
	assert.ok(run.results.dc.source);
	assert.ok(run.results.dc.loads.length > 0);
	assert.ok(run.results.dc.nets.every((n: { dropV: number }) => typeof n.dropV === 'number'));
	assert.match(run.log, /DC setup: \{/);
});

test('the DC hand-off from a power net stays one run', async () => {
	const mock = install({ fileSystem: 'allowed' }, d => d.kind === 'confirm' ? true : d.dflt, load(buildDcEpro()), '3V3');
	await ext.showReturnPath();
	const all = runs(mock.files, DEFAULT_DIR);
	assert.equal(all.length, 1);
	assert.equal(all[0].results.command, 'HF check');
	assert.match(all[0].results.outcome, /not a signal net \(power\)/);
	assert.ok(all[0].results.dc);
});

test('an error ends the run with status error, message and stack', async () => {
	const mock = install({ fileSystem: 'allowed' });
	mock.eda.pcb_PrimitiveLine.getAll = async () => {
		throw new Error('lines exploded');
	};
	await ext.showReturnPath();
	const [run] = runs(mock.files, DEFAULT_DIR);
	assert.equal(run.results.status, 'error');
	assert.match(run.results.error.message, /lines exploded/);
	assert.match(run.results.error.stack, /Error: lines exploded/);
	assert.match(run.log, /ERROR .*lines exploded/);
});

test('without file access the run is logged as not written and nothing fails', async () => {
	const mock = install({ fileSystem: 'denied' }, () => false);
	await ext.showReturnPath();
	assert.equal(mock.files.size, 0);
	assert.ok(runner.savedLog().some(l => /run files not written/.test(l)));
	assert.equal(mock.messages.filter(m => /Error/.test(m)).length, 0);
});

const CHOSEN = '/Users/me/ReturnPathRuns';
const never = () => new Promise<never>(() => {});
type Fs = Record<string, unknown>;

test('when the run files cannot be written, the log names the API that is missing or the error, not the permission', async () => {
	const cases: [string, (fs: Fs) => void, RegExp][] = [
		['no getEdaPath', fs => delete fs.getEdaPath, /run files not written: sys_FileSystem\.getEdaPath is not available in this EasyEDA version; choose Return Path > Run Folder/],
		['empty path', fs => (fs.getEdaPath = async () => ''), /run files not written: sys_FileSystem\.getEdaPath returned an empty path; choose Return Path > Run Folder/],
		['throws', fs => (fs.getEdaPath = async () => {
			throw new Error('getEdaPath is not supported on this platform');
		}), /run files not written: sys_FileSystem\.getEdaPath failed: getEdaPath is not supported on this platform; choose Return Path > Run Folder/],
		['never answers', fs => (fs.getEdaPath = never), /run files not written: sys_FileSystem\.getEdaPath did not answer within \d+ s; choose Return Path > Run Folder/],
		['no saveFileToFileSystem', fs => delete fs.saveFileToFileSystem, /run files not written: sys_FileSystem\.saveFileToFileSystem is not available \(allow "External Interaction"/],
	];
	for (const [name, change, expected] of cases) {
		const mock = install({ fileSystem: 'allowed' }, () => false);
		change(mock.eda.sys_FileSystem as Fs);
		await ext.showReturnPath();
		const lines = runner.savedLog();
		assert.ok(lines.some(l => expected.test(l)), `${name}:\n${lines.filter(l => /not written/.test(l)).join('\n')}`);
		if (name !== 'no saveFileToFileSystem')
			assert.ok(!lines.some(l => /run files not written: allow/.test(l)), name);
		assert.equal(mock.files.size, 0, name);
		assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, name === 'no saveFileToFileSystem' ? 0 : 1, name);
	}
});

test('a save slower than the storage limit still writes the log, the run files and returnpath-log.txt on a rerun', async () => {
	const storage = new Map<string, unknown>([['runFolder', CHOSEN]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	const save = fs.saveFileToFileSystem as (uri: string, data: Blob) => Promise<boolean>;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async (uri: string, data: Blob) => {
		await new Promise(r => setTimeout(r, 80));
		return save(uri, data);
	};
	const prev = { ms: runner.saveTimeouts.ms, fileMs: runner.saveTimeouts.fileMs };
	// Longer than the storage/getEdaPath limit, well under the file-save limit: the old 2 s give-up.
	runner.saveTimeouts.ms = 30;
	runner.saveTimeouts.fileMs = 2000;
	try {
		await ext.showReturnPath();
		await ext.rerunAnalysis();
	}
	finally {
		runner.saveTimeouts.ms = prev.ms;
		runner.saveTimeouts.fileMs = prev.fileMs;
	}
	assert.equal(runs(mock.files, CHOSEN).length, 2);
	const log = mock.files.get(`${CHOSEN}/returnpath-log.txt`) ?? '';
	assert.match(log, /run files written: /);
	assert.match(log, /Rerun Last Analysis/);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 0);
	assert.equal(mock.logs.filter(l => /file writes are off for this session/.test(l.message)).length, 0);
});

test('a save that outlives its wait still writes the run files once it finishes', async () => {
	const storage = new Map<string, unknown>([['runFolder', CHOSEN]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	const save = fs.saveFileToFileSystem as (uri: string, data: Blob) => Promise<boolean>;
	fs.getEdaPath = async () => '';
	let held = false;
	fs.saveFileToFileSystem = async (uri: string, data: Blob) => {
		if (!held) {
			held = true;
			await new Promise(r => setTimeout(r, 90));
		}
		return save(uri, data);
	};
	const prev = { ms: runner.saveTimeouts.ms, fileMs: runner.saveTimeouts.fileMs };
	runner.saveTimeouts.ms = 20;
	runner.saveTimeouts.fileMs = 40;
	try {
		runner.beginRun('HF check');
		runner.recordResult('net', 'MOSI');
		const path = await runner.endRun();
		if (!path)
			await new Promise(r => setTimeout(r, 250));
	}
	finally {
		runner.saveTimeouts.ms = prev.ms;
		runner.saveTimeouts.fileMs = prev.fileMs;
	}
	const written = runs(mock.files, CHOSEN);
	assert.equal(written.length, 1);
	assert.equal(written[0].results.net, 'MOSI');
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 0);
});

test('when getEdaPath fails, the run files and the log file go to the chosen Run folder', async () => {
	const storage = new Map<string, unknown>([['runFolder', CHOSEN]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	delete (mock.eda.sys_FileSystem as Fs).getEdaPath;
	await ext.showReturnPath();
	assert.equal(runs(mock.files, CHOSEN).length, 1);
	assert.match(mock.files.get(`${CHOSEN}/returnpath-log.txt`) ?? '', /Return path: finished.*\n(.*\n)*.*run files written: /);
	assert.ok(runner.savedLog().some(l => /log file goes to the Run folder: sys_FileSystem\.getEdaPath is not available/.test(l)));
	assert.equal(await runner.logFilePath(), `${CHOSEN}/returnpath-log.txt`);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 0, 'not asked when a folder is chosen');
});

test('when getEdaPath fails and no Run folder is chosen, one question per session; the chosen folder gets that run and the log', async () => {
	const mock = install({ fileSystem: 'allowed' }, (d) => {
		if (d.kind === 'confirm')
			return /could not be written/.test(d.prompt);
		return d.kind === 'input' ? CHOSEN : d.dflt;
	});
	(mock.eda.sys_FileSystem as Fs).getEdaPath = async () => {
		throw new Error('boom');
	};
	await ext.showReturnPath();
	const asked = mock.dialogs.filter(d => /could not be written/.test(d.prompt));
	assert.equal(asked.length, 1);
	assert.match(asked[0].prompt, /sys_FileSystem\.getEdaPath failed: boom/);
	const [run] = runs(mock.files, CHOSEN);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.messages.at(-1)!, /last run's files were written there too/);
	assert.match(mock.files.get(`${CHOSEN}/returnpath-log.txt`) ?? '', /run files written: /);

	await ext.showReturnPath();
	assert.equal(runs(mock.files, CHOSEN).length, 2);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 1);
});

test('a save that comes back false is written again with overwrite, into the same folder', async () => {
	const dir = '/Users/rbhun/Documents/Cursor/easyeda-return-path/easyeda-return-path/results';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	const save = fs.saveFileToFileSystem as (uri: string, data: Blob) => Promise<boolean>;
	fs.getEdaPath = async () => '';
	const calls: Array<{ uri: string; name?: string; force?: boolean }> = [];
	fs.saveFileToFileSystem = async (uri: string, data: Blob, name?: string, force?: boolean) => {
		calls.push({ uri, name, force });
		// What Balazs's client did: the full path, with no overwrite flag, comes back false.
		if (force !== true)
			return false;
		return save(name ? `${uri}${name}` : uri, data);
	};
	await ext.showReturnPath();
	assert.equal(runs(mock.files, dir).length, 1);
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.ok(calls.some(c => c.force === true));
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 0);
});

test('a full path the file system refuses is written as the folder plus the file name', async () => {
	const dir = '/Users/rbhun/Documents/Cursor/easyeda-return-path/easyeda-return-path/results';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async (uri: string, data: Blob, name?: string, force?: boolean) => {
		if (!name || !/[\\/]$/.test(uri) || force !== true)
			return false;
		mock.files.set(`${uri}${name}`, await data.text());
		return true;
	};
	await ext.showReturnPath();
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
});

test('a save that reads extensionUuid on the file-system object writes into the chosen folder', async () => {
	const dir = '/Users/rbhun/Downloads';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async function (this: unknown, uri: string, data: Blob, name?: string, force?: boolean) {
		if (this !== fs)
			throw new TypeError("Cannot read properties of undefined (reading 'extensionUuid')");
		mock.files.set(name ? `${uri}${name}` : uri, await data.text());
		return true;
	};
	await ext.showReturnPath();
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 0);
});

test('a new file is written without the overwrite flag, into the chosen folder', async () => {
	const dir = '/Users/rbhun/Downloads';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	const calls: Array<{ uri: string; name?: string; force?: boolean }> = [];
	fs.saveFileToFileSystem = async (uri: string, data: Blob, name?: string, force?: boolean) => {
		calls.push({ uri, name, force });
		// What the client did for a file that is not there yet: overwrite comes back false.
		if (force === true)
			return false;
		mock.files.set(name ? `${uri}${name}` : uri, await data.text());
		return true;
	};
	await ext.showReturnPath();
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.ok(calls.some(c => c.force === undefined && c.uri.endsWith('.log')));
	assert.equal(mock.downloads.length, 0, 'the file system wrote it, so the download save is not used');
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
});

/** The desktop client's own filesystem, writing into `files` instead of the disk. */
function useDesktopFs(files: Map<string, string>) {
	const g = globalThis as { process: { versions: { electron?: string } }; require?: (id: string) => unknown };
	const prev = g.process.versions.electron;
	const prevRequire = g.require;
	g.process.versions.electron = 'test';
	g.require = (id: string) => {
		if (id === 'fs' || id === 'node:fs') {
			return {
				promises: {
					mkdir: async () => {},
					writeFile: async (p: string, data: Uint8Array) => {
						files.set(p, new TextDecoder().decode(data));
					},
				},
			};
		}
		if (id === 'path' || id === 'node:path') {
			return {
				join: (dir: string, name: string) => `${dir.replace(/[/\\]+$/, '')}/${name}`,
				dirname: (p: string) => p.replace(/[/\\][^/\\]+$/, ''),
			};
		}
		throw new Error(`unexpected module ${id}`);
	};
	return () => {
		g.process.versions.electron = prev;
		g.require = prevRequire;
	};
}

test('a file the client will not overwrite is removed and written again, with no download save', async () => {
	const dir = '/Users/rbhun/Downloads';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	const present = new Set<string>();
	fs.saveFileToFileSystem = async (uri: string, data: Blob, name?: string, force?: boolean) => {
		const key = name ? `${uri}${name}` : uri;
		// Overwrite is refused, including when the flag is set. A missing file is written.
		if (present.has(key) || force === true)
			return false;
		present.add(key);
		mock.files.set(key, await data.text());
		return true;
	};
	fs.deleteFileInFileSystem = async (uri: string) => present.delete(uri);
	await ext.showReturnPath();
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.equal(mock.downloads.length, 0, 'replacing the log does not go through the download save');
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
});

test('a folder the file system refuses is written on disk at that path, and saveFile is not asked', async () => {
	const dir = '/Users/rbhun/Downloads';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async () => false;
	fs.deleteFileInFileSystem = async () => false;
	const stop = useDesktopFs(mock.files);
	try {
		await ext.showReturnPath();
	}
	finally {
		stop();
	}
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.equal(mock.downloads.length, 0, 'the download save is what asks to replace the log');
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
	assert.equal(mock.dialogs.filter(d => /already exists/.test(d.prompt)).length, 0);
});

test('a folder the extension frame cannot see is written through the editor window', async () => {
	const dir = '/Users/rbhun/Downloads';
	const storage = new Map<string, unknown>([['runFolder', dir]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async () => false;
	fs.deleteFileInFileSystem = async () => false;
	const g = globalThis as { window?: unknown; process: { versions: { electron?: string } }; require?: unknown };
	const prevWindow = g.window;
	const prevElectron = g.process.versions.electron;
	const prevRequire = g.require;
	delete g.process.versions.electron;
	delete g.require;
	g.window = {
		parent: {
			require(id: string) {
				if (id === 'fs' || id === 'node:fs') {
					return {
						promises: {
							mkdir: async () => {},
							writeFile: async (p: string, data: Uint8Array) => {
								mock.files.set(p, new TextDecoder().decode(data));
							},
						},
					};
				}
				if (id === 'path' || id === 'node:path') {
					return {
						join: (folder: string, name: string) => `${folder.replace(/[/\\]+$/, '')}/${name}`,
						dirname: (p: string) => p.replace(/[/\\][^/\\]+$/, ''),
					};
				}
				throw new Error(`unexpected module ${id}`);
			},
		},
	};
	try {
		await ext.showReturnPath();
	}
	finally {
		g.window = prevWindow;
		g.process.versions.electron = prevElectron;
		g.require = prevRequire;
	}
	const [run] = runs(mock.files, dir);
	assert.equal(run.results.command, 'HF check');
	assert.match(mock.files.get(`${dir}/returnpath-log.txt`) ?? '', /run files written: /);
	assert.match([...mock.files.keys()].find(k => k.endsWith('.log') && k.includes('return-path_')) ?? '', /return-path_/);
	assert.ok([...mock.files.keys()].some(k => k.endsWith('.results.json')));
	assert.equal(mock.downloads.length, 0, 'the download save is what asks to replace the log');
	assert.equal(mock.toasts.filter(t => /were not written/.test(t)).length, 0);
	assert.equal(mock.dialogs.filter(d => /already exists/.test(d.prompt)).length, 0);
});

test('a refused save is reported again on the next run, naming the file', async () => {
	const storage = new Map<string, unknown>([['runFolder', CHOSEN]]);
	const mock = install({ fileSystem: 'allowed', storage }, d => (d.kind === 'confirm' ? false : d.dflt));
	const fs = mock.eda.sys_FileSystem as Fs;
	fs.getEdaPath = async () => '';
	fs.saveFileToFileSystem = async () => false;
	delete fs.saveFile;
	await ext.showReturnPath();
	await ext.showReturnPath();
	const failed = mock.toasts.filter(t => /were not written/.test(t));
	assert.equal(failed.length, 2);
	assert.match(failed[0], /saveFileToFileSystem returned false for return-path_\d{8}-\d{6}_[0-9a-f]{8}\.log/);
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 1, 'the folder is asked for once');
	assert.equal(runs(mock.files, CHOSEN).length, 0);
});

test('declining the question leaves the reason in Show Saved Log and does not ask again', async () => {
	const mock = install({ fileSystem: 'allowed' }, d => (d.kind === 'confirm' ? false : d.dflt));
	(mock.eda.sys_FileSystem as Fs).getEdaPath = async () => '';
	await ext.showReturnPath();
	await ext.showReturnPath();
	assert.equal(mock.dialogs.filter(d => /could not be written/.test(d.prompt)).length, 1);
	await ext.showSavedLog();
	assert.match(mock.dialogs.at(-1)!.prompt, /returnpath-log\.txt is not written: sys_FileSystem\.getEdaPath returned an empty path; choose Return Path > Run Folder/);
});
