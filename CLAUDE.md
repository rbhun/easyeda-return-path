# Working on this repository

EasyEDA Pro extension that draws the high-frequency return-current path of a net and scores it, plus a DC rail solver. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, build and tests, and the top of [CHANGELOG.md](CHANGELOG.md) for what changed recently.

## Rules

- **Fix general causes.** When a net scores or draws wrongly, find how the search, raster or scoring treats that kind of geometry and fix that, so any trace on any board works. Never tune constants or special-case code to make a named net score well.
- **The extension and the CLI must agree.** Both run `packages/core`; analysis fixes go there. Only board reading (`packages/extension/src/eda-board.ts`, `packages/cli/src/easyeda`) and drawing are package-specific.
- **A test with every solver change**, on a small synthetic board where possible (`packages/core/test`, `packages/cli/src/synth`). Report which scores moved and why.
- **Every change bumps the patch number** (`0.1.x`) in `packages/extension/extension.json`, every workspace `package.json` (including the `@returnpath/*` dependency pins) and `package-lock.json`, and adds an entry at the top of `CHANGELOG.md`: what was wrong, then what changed and what it does to results. `npm run check:version` checks this. Major and minor numbers change only when the owner declares a milestone.
- **Never change the `uuid`** in `packages/extension/extension.json`.
- **Before committing:** `npm run typecheck` and `npm test` (the full suite before any push). Before a release-worthy change, also `npm run build:extension`.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit only what the job changed (`git add <paths>`, not `git add -A`), so other work in progress is not swept in.
- **Pushing:** the owner pushes directly to `main` and approves each push; ask first unless the job says to push. GitHub reports a bypassed required status check on these pushes; that is expected.
- **Nothing private in the package.** Files that ship in the `.eext` (`packages/extension`, minus what `.edaignore` excludes) must not contain the owner's name, email, or home-folder paths. The build writes a short, scrubbed `CHANGELOG.md` into the package (`packages/extension/build/changelog.ts`); keep `packages/extension/README.md` a user guide (the marketplace shows and reviews it) and put developer detail in `packages/extension/DEVELOPER.md`.

## What is not in the repository

- **The real board.** `packages/cli/test/real-board.test.ts` runs on `sample/PCB1.epro` (gitignored) or the file `RP_BOARD` names, and skips without it. In a cloud session it is not there: say so whenever a solver change could not be checked on it, so the owner can run those tests locally.
- **EasyEDA.** Live checks need the desktop app. The extension tests (`packages/extension/test`) run the extension against a mock of the API.

## Builds

`npm run build:extension` writes `packages/extension/build/dist/easyeda-return-path_v<version>.eext`. CI uploads each pull request's build as an artifact, and every version pushed to `main` gets a GitHub Release `v<version>` with the `.eext` attached. When the owner is away from the computer, point them to that Release or artifact rather than a local path.

## Open issues

- The spur-cost fix (0.1.140: movement across the trace counts at half weight, so a spur to a via is paid once) has not been run on PCB1. Run the real-board tests locally and record which scores moved.
- The scorer can rate a return that rides the farther plane to a ground via close to the trace above a smaller loop through a via 2 mm off the trace (synthetic board in `packages/core/test/spur-cost.test.ts`: 100 against 91).
