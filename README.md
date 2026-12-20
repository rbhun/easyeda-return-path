# easyeda-return-path

An EasyEDA Pro extension that visualizes high-frequency return current paths for
selected nets and flags return-path problems. EasyEDA has no built-in equivalent.

## What it does

- **HF check** of signal nets: finds where each net's return current flows through the ground copper (a least-loop-area search on a 3 mil raster of the ground on every layer, changing layer only at ground vias), draws it as a temporary overlay, and scores the net out of 100 from the loop area its detours, layer changes, missing reference copper and loop closure add, weighted by the net's edge speed. For a net below Good it can try a ground via or ground fill on a copy of the board and show what each fix is worth.
- **DC check** of power rails: solves the rail and its ground as a resistor network on the rasterised copper, with vias joining the layers. It reports the voltage drop to each load, each load's current path, the choke, and tracks, pour necks and vias too narrow for their current (IPC-2221), and scores the rail against each load's tolerance and on how its current returns.
- **Commands for AI agents** (`mcp.rcp.*`) over EasyEDA's extension message bus, and an **offline CLI** that runs the same core on `.epro` files.

The user guide, [packages/extension/README.md](packages/extension/README.md), explains each check, the scores and how the solver works.

Analyses run as time-sliced steps with a time budget, progress, cancel and complexity limits, so the editor never blocks.

## Repository layout

npm workspaces, TypeScript, Node ≥ 20.17.

| Package | What it is |
|---|---|
| [`packages/core`](packages/core) | Pure geometry core: board model, reference copper, coverage, detours, via returns (pipeline steps 1–4), and the DC rail guess and resistive solve. No I/O, no Node or DOM APIs. |
| [`packages/cli`](packages/cli) | Offline tool: EasyEDA Pro file parser, SVG/PNG overlay renderer, JSON report, synthetic test boards. See its [README](packages/cli/README.md). |
| [`packages/extension`](packages/extension) | EasyEDA Pro extension (official pro-api-sdk template; user guide in its [README](packages/extension/README.md), developer guide in [DEVELOPER.md](packages/extension/DEVELOPER.md)): reads the board through the API, runs the core and draws a temporary overlay. It also serves `mcp.rcp.*` topics over the `easyeda-mcp-pro` bridge so AI agents can inspect nets, configure analysis options, and start/poll HF and DC analyses without editing the PCB: upgrade Return Path and add `mcp.rcp.*` to `BRIDGE_EXTENSION_RPC_TOPICS`, no second extension. See its [README](packages/extension/README.md). |

```bash
npm ci
npm run typecheck
npm test
npm run build:extension   # → packages/extension/build/dist/*.eext
npm run demo              # CLI demo boards → packages/cli/out/
```

Versioning: every change raises the patch number above main's version and adds an entry to [CHANGELOG.md](CHANGELOG.md); `npm run check:version -- origin/main` checks it, and CI runs the same comparison on every pull request.

## Pull requests and releases

- **Every pull request:** CI runs the `check` job (version, typecheck, tests, build) and uploads the `.eext` as an artifact named `easyeda-return-path_v<version><letter>`. The letter counts the builds of that version: `a` for the first, then `b`, `c` and so on, so each push gets its own file. `extension.json` keeps the plain version, so EasyEDA shows `0.1.30` for both `0.1.30a` and `0.1.30b`.
- **Merging:** once `check` passes, the `automerge` job merges the pull request with a merge commit (`gh pr merge --auto --merge`, or a direct merge where auto-merge is not available). Draft pull requests and pull requests that change `.github/workflows` are left for a person to merge.
- **Getting a build:** `npm run fetch:build -- <pr-number>` saves that pull request's newest CI build to `~/Downloads`; `npm run fetch:build -- main` saves the newest release (`--out <dir>` picks another folder). It needs the GitHub CLI, logged in, and never overwrites a file.
- **On main:** the Release workflow builds the `.eext` and publishes the GitHub Release `v<version>` with the file attached and the CHANGELOG entry as notes. A version that already has a release is skipped.

## Run files and the sync worker

The extension can write a `.log` and a `.results.json` for every analysis (see the extension README). `npm run sync` (`scripts/agent-sync.mjs`) runs on the machine with EasyEDA and connects these files to a cloud agent. It needs Node ≥ 20 and push access to `origin`.

1. In EasyEDA Pro (desktop), allow **External Interaction** for the extension. Then choose **Return Path → Run Folder...** and pick `agent-runs/` in this clone. Git ignores that folder.
2. Run `npm run sync` in this clone, or `npm run sync -- --branch <pull request branch>` to test an agent's change.

Every 30 s (`--interval`), the worker does three things:

- **Pull:** it fast-forwards the branch. It never pulls over local changes in tracked files. When code arrived, it rebuilds (`npm ci` when a `package.json` changed) and prints the `.eext` to import.
- **Collect:** it copies new run files from `agent-runs/` (or `--inbox <dir>`, repeatable).
- **Push:** it pushes them to the orphan branch `agent-runs`.

`--once`, `--no-pull`, `--no-build` and `--no-push` limit a cycle. Agents read the runs with:

```bash
git fetch origin agent-runs
git show origin/agent-runs:LATEST                       # newest run, e.g. return-path_20261126-101500_ab12cd34
git show "origin/agent-runs:runs/$(git show origin/agent-runs:LATEST).results.json"
git show "origin/agent-runs:runs/$(git show origin/agent-runs:LATEST).log"
```

## Checking on public boards

Besides the synthetic boards in the tests and a 4-layer reference board (not in the repository; see [CONTRIBUTING.md](CONTRIBUTING.md)), the checks are run on public EasyEDA Pro projects from GitHub. These catch what test boards miss: so far 13 routed boards (478 signal nets), then 82 more (about 2,100 nets). The boards are not in the repository, because most of them have no licence; keep them in `sample/`, which git ignores.

Run the audit on each board, offline, from `packages/cli`:

```bash
for f in ../../sample/public/*.epro*; do
  npx tsx src/audit.ts "$f" --all --no-fixes --no-png --json --out "out/public/$(basename "$f")"
done
```

Each board gets an `audit.json` with every HF net's score, terms and findings. Look for:

- **crashes, timeouts and complexity refusals** (an `error` on a net);
- **results that contradict the board:** a trace that ends on a pad of another net (a reading fault), a return drawn where there is no ground copper, a broken return, or a layer change with no ground via;
- **Good scores with errors or unexplained stretches**, and large score changes between two versions on the same board: check those nets by eye with `src/cli.ts <board> --net <net> --png`.

Fix what they show in general, as [CONTRIBUTING.md](CONTRIBUTING.md) describes, with a test on a small synthetic board. The runs so far found returns scored 100 while detouring round a cut (0.1.142), parts on the bottom side read mirrored the wrong way and a plane format that froze the analysis (0.1.144). The DC fix for thin tracks (0.1.145) came from a board checked in the editor..

## Status

In use in EasyEDA Pro 4.1 on real boards, and checked on public boards as above. Prior art: [kistitch](https://github.com/hatlabs/kistitch) (MIT, © 2025 Hat Labs Oy) informed the
via-return thresholds; no code is copied.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers building, testing, changing the solver, and the version and changelog rules.

## License

[Apache License 2.0](LICENSE), © 2026 Balazs Rozgonyi; see also [NOTICE](NOTICE).

Third-party code keeps its own license. If code from kistitch (MIT, © 2025 Hat Labs Oy) is
ever ported, include its copyright and permission notice: add the full MIT text to
`packages/extension/THIRD_PARTY_NOTICES.txt` (it ships in the `.eext`) and credit it in
`NOTICE`. The same applies to any other MIT, BSD or BSL code that gets bundled.
