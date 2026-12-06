# Contributing

Thanks for wanting to improve the Return Path Visualizer. Bug reports, board examples where the result looks wrong, and pull requests are all welcome.

## Reporting a problem

Open an issue at https://github.com/rbhun/easyeda-return-path/issues with:

- the extension version (**Return Path → About...**) and your EasyEDA Pro version;
- the net, what the extension showed, and what you expected;
- the saved log (**Return Path → Show Saved Log...**, then save it as a file) if the editor froze or a check failed;
- if you can share it, the board (`.epro`) or a cut-down copy that shows the problem. A wrong return path is far easier to fix with the board than without it.

## Project layout

npm workspaces in TypeScript. The core's only dependency is Clipper2 (polygon operations); the CLI adds fflate (reading `.epro` archives) and resvg (PNG rendering):

| Package | What it is |
| --- | --- |
| `packages/core` | The geometry and the solvers: board model, ground-copper raster, HF return-path search (`returncost.ts`), scoring (`returncheck.ts`), fixes (`fixgain.ts`), DC solve (`dc/`). Pure TypeScript, runs in Node and in the EasyEDA sandbox. |
| `packages/cli` | Reads `.epro` files offline, runs the same analyses, renders PNGs, and holds the synthetic test boards (`src/synth`) and the audit (`src/audit.ts`). |
| `packages/extension` | The EasyEDA Pro extension: reads the open board through the API, runs the core, draws the overlay, serves the panel and the `mcp.rcp.*` bridge commands. Its [DEVELOPER.md](packages/extension/DEVELOPER.md) covers the bridge, the logs and the internals. |

The extension and the CLI share the core, so a board analysed offline gives the same result as in EasyEDA. Keep it that way: a fix belongs in `packages/core` unless it is about reading the board or drawing.

## Building and testing

Node 20.17 or later (CI uses Node 22).

```bash
npm ci
npm run typecheck
npm test
npm run build:extension   # → packages/extension/build/dist/easyeda-return-path_v<version>.eext
```

Import the `.eext` in EasyEDA Pro under **Advanced → Extension Manager → Import**. EasyEDA caches extension code, so remove the old version and restart EasyEDA before importing a new build (DEVELOPER.md has the steps).

Offline, on any `.epro` board:

```bash
npm run demo                                                         # synthetic boards, writes PNGs to packages/cli/out
cd packages/cli && npx tsx src/cli.ts <board.epro> --net CLK --png    # one net
cd packages/cli && npx tsx src/audit.ts <board.epro> --all            # every HF net, scores and findings
```

Some tests run on a real board that is not in the repository. Put one at `sample/PCB1.epro` (the `sample/` folder is ignored by git) or point `RP_BOARD` at it; without it those tests are skipped.

## Changing the solver

The aim is a solver that is right for any trace on any board, not one tuned to make a particular net score well. When a result looks wrong:

1. Find the general cause (how the search, the raster or the scoring treats that kind of geometry), not the net.
2. Add a test that shows it, ideally on a small synthetic board (see `packages/core/test` and `packages/cli/src/synth`).
3. Fix it in `packages/core`, then check that the other tests, and the real board if you have one, did not get worse. Say in the pull request which scores moved and why.

## Versions and the changelog

Every change raises the patch number (`0.1.x`) and adds an entry at the top of [CHANGELOG.md](CHANGELOG.md). One version covers the whole repository: `packages/extension/extension.json`, every workspace `package.json` and `package-lock.json` carry it. `npm run check:version` checks this, and CI checks that a pull request raised the patch number above main's.

A changelog entry says what was wrong, in the user's terms, then what changed and what it does to the results.

Do not change the `uuid` in `extension.json`; CI fails if the build regenerates it.

## Pull requests

- Branch from `main` and keep each pull request to one change.
- CI (`check`: version, typecheck, tests, build) must pass; it uploads the built `.eext` as an artifact you can try.
- Pull requests that pass are merged automatically, except drafts and ones that touch `.github/workflows`.

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), the project's license.
