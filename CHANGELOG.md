# Changelog

Every change raises the patch number (`0.1.x`) and adds an entry here, newest first. The major and minor numbers change only when the owner declares a milestone; that entry's heading then ends with `- Milestone: <name>`. One version covers the whole repository: `packages/extension/extension.json` and every workspace `package.json` carry it, and the `.eext` file name includes it. `npm run check:version` checks this, and CI checks on pull requests that only the patch number went up (unless a milestone is declared).

## [0.2.0] - 2026-12-20 - Milestone: marketplace release

The version for the EasyEDA extension marketplace (jlcext.com). Its review turned down 0.1.136 with "Please update the README to include a demonstration image or GIF of the features"; the README now has two (added in 0.1.146).

- **Demo recordings:** `demo-hf.gif` and `demo-dc.gif` ship in the `.eext` under `images/` and the README links them by that path, as the marketplace's own extensions do; the marketplace copies them to its image server for the store page.
- No change to results.

## [0.1.148] - 2026-12-20

A trace over a ground plane cut by other traces could lose points for "crosses between unconnected GND islands; no in-plane return path, and no GND vias nearby join them through another layer" where ground vias did join them and the return was drawn through them. The gap check looked for a way across through one layer only, the trace's own, and judged each cut on its own: where the trace crosses two cuts with a narrow strip of ground between them that leads nowhere nearby, each cut looked isolated and was reported, and charged, twice.

- **Every layer:** before calling a cut isolated, the way through ground vias is tried on every layer that has ground copper.
- **Cuts in a row:** when a cut cannot be crossed on its own, it is tried together with the next cuts on the same net, as one crossing.
- **Scores on the 4-layer reference board:** five nets rise and none fall: RAD_CTS 26 to 36, RESET 63 to 74, RAD_PCM_OUT 28 to 39, LED 35 to 55, RAD_SYNC 31 to 57. The mean goes from 81.5 to 82.5. What these nets still lose is their real detours.
- **Reference-board floors:** the owner kept 0.1.139's scoring of every finding, so the floors in `real-board.test.ts` are now each net's score at this version less 2. Three were below their old floors since 0.1.139, hidden because the test stops at its first failure: SWCLK 67 (was ≥ 85; a 3.8 mm² detour and two walks to return vias enclosing 9h² or more), INT 83 (≥ 85; two such walks), RAD_IRQ 19 (≥ 22). The check that RAD_PCM_OUT and RAD_SYNC score within 15 points of each other is dropped: it rested on their shared false island findings, and their own detours differ.
- Tests: `packages/core/test/island-other-layer.test.ts` (islands joined through a third layer, still isolated without vias or without ground there, a strip between two cuts).

## [0.1.147] - 2026-12-20

The guides were brought up to date with the features of 0.1.124 to 0.1.145 and the public-board check:

- **User guide:** the DC rail score against each load's tolerance; the board-info fields for driver pin, receivers, edge, drive, the supply pin and decap that close a loop, and a load's tolerance; narrow spots shared with nets checked before; stored results dropped when the board changes; how a track's current and a thin track are modelled in the DC check; and a *Tested on real boards* section.
- **Repository README:** it still described the planned model and said the geometry was checked on synthetic boards only. It now says what the checks do, points to the user guide for how the solver works, and explains how to run the checks on public boards (the boards themselves are not in the repository: most have no licence).

## [0.1.146] - 2026-12-20

The marketplace turned the extension down because its README had no picture of what it does. The README now opens with a Demo section: two recordings on a real 12-display board, an HF check of an I²C clock and a DC check of its 3V3 rail (made with 0.1.145, so the track currents are the corrected ones). No change to results.

## [0.1.145] - 2026-12-20

The DC check got voltage drop and track current wrong on tracks thin compared with its grid. Such a track was drawn on the grid as a staircase of partly filled cells, with the cells beside it as side paths, so its resistance depended on its angle and the cell size: a 0.25 mm track at 45° showed up to 3.4 times its true drop, and its current came out between 0.55 and 1.18 times the real one. The current was then read from the cell's fill rather than the track's width, and where the flow turned a corner in a cell its full magnitude counted, so a track could be reported carrying more than the whole rail (2.05 A per amp of load on one public board; 3.05 A on a 1.7 A rail in the editor).

- **Thin tracks:** a track narrower than 8 cells is carried by the cells its centreline passes through, with the weight that gives it its true resistance at any angle and offset. Drop and current are within 4 % of the ideal for 0.25 to 1 mm tracks at 0°, 30° and 45° and cells from 0.1 to 0.6 mm. A filled band was still 4 % high at 45° when 8 cells wide, so wider tracks keep the filled band.
- **Track current:** only the density along the track counts.
- **Results:** drops fall where thin diagonal tracks carry a rail, by up to 44 % on the public boards checked (PHY_1V0 on one board, 399 to 225 mV per amp). On the 4-layer reference board −6V goes from 17.2 to 14.0 mV per amp, and its one 0.38 mm track warning, at 1.44 A per amp, is gone. Narrow-track warnings appear or go where the current was misread.

## [0.1.144] - 2026-12-20

A run over 82 routed public boards found two faults in reading EasyEDA files:

- **Parts on the bottom side** were mirrored left to right instead of top to bottom before turning, so on about 45 of 99 boards their pads sat in each other's places and traces ended on pads of other nets. The solver then started and ended returns at the wrong pads. Only the command-line reader; the extension takes pad positions from the editor.
- **Plane zones** stored with arc angles in tenths of a degree (1800 = 180°) were read as five turns per arc: one board's ground plane became 313 045 rings and the analysis froze in a single polygon operation that the time budget cannot interrupt. The unit now holds for the whole record, as it already did for a plane's stored copper, where it was decided arc by arc and a 22.5° corner beside a 180° one was read as 225°. The extension reads planes with the same code.

## [0.1.143] - 2026-12-20

Since 0.1.139 a signal with a pull-up resistor could be taken for the driver's supply pin, and the net then lost up to 60 points for "No decap from U12 RAD_RTS to GND". The search for a supply pin behind a ferrite also went through resistors, so any pulled-up signal reached the rail.

- **Supply pin:** only a ferrite or inductor is followed to a rail, and only on a part with no pin plainly on one (by net or pin name).
- **Scores:** the 4-layer reference board's mean goes from 70.1 to 81.5. It was 87.1 before 0.1.139; the rest of the drop is that version's scoring of every solver finding.

## [0.1.142] - 2026-12-20

The checks were run on 13 routed public EasyEDA boards (478 high-frequency nets). Nothing crashed, but some nets scored 100 while their return went tens of millimetres round a cut in the ground. The detour was lost in four places:

- **Drawing**: a return that started away from the trace was snapped onto it wherever the trace had ground under it, however far off it really ran, and the rest was dropped. It is now snapped only when the trace is on that ground all the way; otherwise the return is drawn where it runs.
- **Driver lead**: the way from the driver's ground via to its pin is graded as the closure, not as a detour. On a net that forks at the driver the last branch was taken for that lead, so the whole first branch was skipped; and the lead had no limit, so a return that never joined the trace near the driver was excused all the way. Only the first branch has a lead, and only within reach of its via.
- **Far end**: a return that left the trace and came back only beside the last pin was taken for the lead into that pin and cost nothing. Beyond 3 mm (or 10 h) of the end it is now charged where it runs beside the trace. A return directly under the trace on a farther plane all the way to the end is left as before.
- **Branches**: a branch starting on a side walk dropped from the line as a dead end was drawn with a gap before it. It now starts on the line.

The end of a return beside a large through-hole pin is measured to the pad's copper, not its centre, so it is no longer reported as unexplained.

Scores drop where the ground is cut: the means of the public boards fall by 0 to 33 points, most on 2-layer boards and one 4-layer board whose ground plane carries signal traces. Nets over unbroken ground do not change. The 4-layer reference board goes from 87.1 to 87.0 (NRST 95 to 84, SDA and RAD_SDA one point each).

## [0.1.141] - 2026-12-18

On a large net the analysis held the host for over a second without yielding: `large net: the analysis yields to the host in short slices and finishes` failed on a loaded machine (1241 ms against its 800 ms limit), and in EasyEDA the window would stall for as long. Two stretches had no tick: the return solver's clean-up of its route (609 ms on the 600-segment test net, with nothing else running) and the drawn detour after each slot detour (up to about 300 ms).

- **Hairpin collapse in linear time.** `collapseTightHairpins` rescanned the route from its first point after every fold it removed. It now resumes one hairpin span (25 mil) before the fold, which nothing earlier can reach, so the route it returns is the same (a test checks this against the old scan on a long route with many folds). 213 ms to a few ms on the test net.
- **The route's projection onto the trace ticks.** `post`, which snaps the return back onto the centreline and measures each detour, is now steps and ticks as it walks the route.
- **The drawn detour ticks.** After a slot's detour, the line drawn for it (up to four geodesics at different insets) ran in one go; it now runs as steps inside the gap analysis.
- Results are unchanged. On the test net the longest stretch without a tick dropped from 609 ms to about 200 ms.

## [0.1.140] - 2026-12-18

The return solver charged a short spur out to a ground via and back about twice its real area. Each step was costed by its whole length times its distance from the trace, both ways: walking out to a via 2 mm off the trace and back on the other plane paid about 2² mm² on top of the via's own area between the planes (2 × 1.065 mm² on PCB1's stackup), though the two legs lie over each other and enclose nothing between them. The return then rode the farther plane for millimetres to reach a ground via close to the trace.

- **A spur is paid once.** Each step now costs the area rate times hypot(along, ½ × across): its part along the trace and, at half weight, its change of distance from the trace. A step along the trace costs as before. A spur straight out and back now pays d²/2 once, not twice. Movement across the trace still counts, so a long thin walk round a slot is still priced as a long loop, the search does not fan out across the board, and a diagonal still beats a staircase. Two other forms were tried first. Charging only the area swept sent returns round long thin cuts instead of through stitching vias, and slowed the search enough for the extension tests to time out. Charging the way out in full and the way back by swept area drew staircases and a pointless walk out and back near the driver on the extension's demo CLK.
- **Tests:** a synthetic 4-layer board where a Top trace drops through a signal via to a Bottom one, with a ground via 2 mm beside the signal via and another 0.6 mm off the trace 4 mm further on. The return now changes plane at the near one and stays on Inner2 under the Bottom stretch; before, it rode Inner1 under the Bottom trace to the far via. Also unit tests of the swept share. The extension's demo CLK is unchanged (11 findings, same route, 75.9 mm against 75.8). Round the small hole in `a gap the projection crosses is routed around and marked` the return now passes 0.28 mm off the centreline instead of 0.36 mm, for a smaller loop (0.035 against 0.061 mm²). The test asked for more than 0.3 mm and now asks for more than 0.2 mm, still well over a raster cell; both routes clip the hole's corners on the raster.
- **Speed:** the search expands about 5% more cells on the large synthetic net. Each cell's distances from the trace are now worked out once per expansion, not once per neighbour, so the run takes about as long as before (the large-net test: 49 s in the full suite here, 45 s before).
- **Not checked on PCB1:** the real board is not in the repository, so the real-board tests were skipped in this cloud session. Run them locally (`sample/PCB1.epro` or `RP_BOARD`) to see which scores moved. Nets with a layer change near a signal via are the likeliest to move. On the synthetic board the scorer gives the via 2 mm off the trace 91 and the via further on 100, though the loop through the near via is smaller.

## [0.1.139] - 2026-12-18

From an automated review run of 0.1.122 over the bridge: a net scored 100 with two `Detour over 9h²` errors, another's error cost nothing, a net no longer on the board stayed in the board score, DC rails had no score, and roles and speeds passed in were reported as guesses (or not used).

- **Every finding is scored.** Each solver finding is graded onto the score term on the same copper (a loop on its excursion, a via on the hop of its signal via, a driver finding on its closure) and takes that term's grade; a finding with no such term gets its own (error 0.5, warning 0.1, info 0, before the edge weight). Findings report `severity` (`error | warning | info`), `solverSeverity`, `term`, `points`, and `why` when they cost nothing; one counted with an earlier finding on the same copper says so and keeps its own severity when lower. A solver error the scorer cannot place is listed as not scored.
- **Via leads:** a layer change whose walk to the ground via encloses 9h² or more is at least a warning, so the solver's `Detour over 9h²` there now costs points (it scored 100 before). Two signal vias sharing one ground via are two hop terms, each keyed by its signal via.
- **Breakdown:** `hf.scoring.breakdown` lists start (100), edge, drive, weight, penalty, every deduction with its points and findings, what is not scored and why, and the score; `hf.scoring.speedHz` / `speedSource` state the speed used.
- **Documented:** the formula, coefficients, edge weights and Good (≥ 90) / Fair (≥ 70) / Needs work cut-offs are in `mcp.rcp.info` as `scoring`, in the developer guide (*Scores*, *Roles*) and, briefly, in the user guide.
- **No stale results:** each HF and DC result has `run = { at, design }`, `design` being the board fingerprint (net, track, via, pad and pour counts and a hash). Stored checks from another design, or of nets no longer on the board, are dropped; a batch's `boardScore` covers only that run's nets.
- **DC rail score:** `dc.railScore`, beside the return score of 0.1.126. Per load, the supply plus ground drop against its tolerance (`tolerances` in the request, or the new `tolerance` column of board-info load rows: `5%`, `0.05`, `150mV`): up to half is ok, up to all a warning, beyond an error; no tolerance or no currents is unknown and costs nothing. Unconnected loads are errors; each track, neck or via over its IPC-2221 current a warning.
- **Roles:** `hf.roles` gives `driver`, `receivers`, `drive`, `edge`, `supplyPin` and `speedHz`, each with `source: "input" | "guessed"`; the score uses them. They can be passed per call or per net (`driver`, `receivers`, `supplyPin`, `edge`, `drive`), and a supply pin passed in wins over the board info's. A supply pin can be `U13.4`, `U13:VDD`, a pin number or a pin name. Guesses: a driver behind a series R, FB or L (U13 through R44), also accepted when named; a supply pin through a ferrite to the rail; a digital supply pin before an analog one (VDD before VDDA); SPI, UART, I²S and clock nets, and pins named SDO/MISO/MOSI/SCK/TXD, push-pull even with a pull-up.
- **Batch per-net objects:** `mcp.rcp.startAnalysis` `nets` takes `{ net, speedHz, driver, receivers, supplyPin, edge, drive }` entries.
- **Speed input:** a speed passed in reports `speedSource: "input"` (also in `mcp.rcp.checkNet`, which now takes `speed` / `speedHz`); guessed speeds stay `assumed`.
- **Scores:** the demo board's CLK is unchanged (8 fast, 22 normal); its findings now each carry points. On the current solver the synthetic CS case (ground via 2 mm off each axis) already scores 91, through the hop the solver warns about; the lead rule adds a deduction only where the hop distance alone grades ok but the walk to the ground via is 9h² or more, such as the nearer ground via of the fork test. The real board was not available in this session, so PCB1's scores were not re-run.
- Tests: `packages/core/test/scoring.test.ts`, `roles.test.ts`, `railscore.test.ts`, and `packages/extension/test/review-run.test.ts` (roles and speed echoed as input, every error and warning deducting, a renamed net dropped from stored results and the board score, a rail score with a breakdown, `mcp.rcp.info` scoring). In `regressions-planes.test.ts` the farther of two forked ground vias may now score the same as the nearer one, since both hops are warnings.

## [0.1.138] - 2026-12-18

A Claude Code session started in the cloud, to take jobs while the owner's computer is off, had none of the project's working rules.

- **`CLAUDE.md`** at the root, read by every Claude Code session: fix general causes and never tune a named net; extension and CLI agree through the core; a test with every solver change; the version and changelog rule; never change the uuid; typecheck and the full tests before a push, and ask before pushing to main; commit only the job's files; nothing private in the package. It also says what the repository lacks (the real board, so the real-board tests skip; EasyEDA itself), where builds are published, and the open spur-cost issue.

## [0.1.137] - 2026-12-06

Someone who found the extension in the marketplace and wanted to improve it had no invitation and no guide.

- **`CONTRIBUTING.md`**: how to report a problem (version, net, saved log, the board), the package layout, building and testing (including the real-board tests that need `sample/PCB1.epro` or `RP_BOARD`), the offline CLI and audit, how to change the solver (general causes, a test first, report the scores that moved), the version and changelog rules, and pull requests.
- **A Contributing section** in the user guide (pointing to the GitHub repository) and in the root README.

## [0.1.136] - 2026-12-06

The extension marketplace refused the upload, listing its requirements: among them a `repository`, a valid category, and features and usage in README.md.

- **`repository`** in `extension.json` was `extension-store` with an empty URL; it is now `github` with the repository's URL.
- **`categories`** was `"Other"`; it is now `["PCB"]`.
- **The user guide has a `Features` section** (a short list of what the extension does) and `Getting started` is now `Usage`, the headings the marketplace asks for.

## [0.1.135] - 2026-12-06

The return search at each trace vertex now runs on through up to three more vertices before it keeps the leg to this one (one in 0.1.129). On PCB1 the one-leg look-ahead had cost SWCLK 16 points: its Bottom stretch ends at a signal via into a Top stretch, the only GND vias are on either side, and the return stayed on the Bottom pour under the Top stretch.

- **Three legs of look-ahead.** A wrong plane chosen at a vertex can cost most two stretches later. While looking ahead, a vertex is passed on any layer with copper within 0.6 mm where a plane lies under the signal layer. On a 2-layer board the pick stays by separation, so the coplanar return beside the trace is kept.
- **Look-ahead goals follow the vertex's own rules.** The return may stay on the plane it arrives on where the nearer plane is a scrap along that stretch, the same rule the vertex's own search uses.
- **No whole-board floods.** Goal cells on copper the search cannot reach (labelled once per grid, joined through the vias) are dropped. When no path gets through every leg, the answer at a shallower depth is read from the same search instead of running it again. RAD_IRQ dropped from 180 s to 8 s; the whole of PCB1 takes about 2.5 minutes.
- PCB1: SWCLK 56 -> 91; mean 85.7 -> 87.1; "Needs work" 20 -> 18; spurs 108 -> 101; RAD_IRQ 27, RAD_SDA 39, RAD_SCL 35, INT 91 kept. BOOT 64 -> 63: its loop shrinks from 7.4 to 6.2 mm², and the GND via it now uses is 1.7 mm from the signal via (-6).
- Tests: SWCLK floor 85 and a synthetic 4-layer look-ahead test. On the fixed demo board the CLK return stays on Inner1 under the Bottom run: dropping to the split Inner2 needs two hops, one 3.4 mm off the trace, for about the same loop. The test now requires only Inner1. The extension's demo CLK has 11 findings, with one antipad walk instead of two.

## [0.1.134] - 2026-12-05

- **The user guide describes the DC check in full:** the voltage drop to each load (supply and ground side, reported, not judged), the choke (densest current away from pads and vias, with the neck width and its current in a pour), and the current-against-width check (IPC-2221 at a 10 °C rise for tracks, pour necks and vias over 20 mA; a track or neck under about 85% of the width it needs, or a via over 1.25 times its barrel's current). "How the solver works" now explains the resistor network (sheet conductance from the stackup, via barrels, sources at 0 V, conjugate gradients), how drop, choke and streamlines come from it, and the IPC-2221 formula with its constants and the 25 µm plating assumed for vias.

## [0.1.133] - 2026-12-05

- **The user guide (the extension's README.md) explains how the solver works:** the 3 mil ground-copper grid, the least-loop-area search and its d/h step cost, layer changes only at ground vias, the h² and 9h² detour limits, the ±h and ±3h bands, the five graded terms and the 100 / (1 + P) score, and the DC resistor-network solve.
- **It lists the 11 `mcp.rcp.*` bridge commands** with what each does, the JSON reply envelope, an example call, and a link to the developer guide for the request and reply fields.

## [0.1.132] - 2026-12-05

The README in the `.eext`, the one the marketplace shows and reviews, was the developer guide: it began with an npm build and was two thirds agent-bridge reference.

- **A user guide is now the extension's README.md:** what the extension shows and why it matters, requirements, getting started, the HF and DC checks, how to read the score, findings and drawing, the panel buttons, board info, limits, and where to report problems. It points to GitHub for the agent bridge and the build.
- **The developer guide moved to `packages/extension/DEVELOPER.md`**, unchanged apart from its title, and is left out of the `.eext`. The root README links both.

## [0.1.131] - 2026-12-05

The marketplace upload warned about private email information in the extension files. There was no address in the package, but its CHANGELOG.md was this whole file: names of the people who reported a problem and their home folders, and npm scopes like `@returnpath/core`, which an address check can mistake for one.

- **The `.eext` gets a short CHANGELOG.md** (`build/changelog.ts`, run by the prebuild): the newest 10 versions with a link to the full history, home folders shown as `~`, reporters' names taken out, and npm scopes written without the `@`. This file is unchanged.
- **The extension README** no longer names npm scopes.

## [0.1.130] - 2026-12-05

The EasyEDA extension marketplace refused the `.eext`: "Please describe update details in CHANGELOG.md".

- **The `.eext` now carries `CHANGELOG.md`**, copied from the repository root at build time like `LICENSE` and `NOTICE`; packaging stops if it or `README.md` is missing.

## [0.1.129] - 2026-12-05

The return to each corner of a trace was chosen for that stretch alone, so where the next stretch ran over another plane it reached the corner on the wrong one and zig-zagged to a via and back.

- **One-leg look-ahead in the solver.** At each middle corner the search plans the leg to the corner and the leg after it together, the second costed against the next stretch, and keeps only the first; if no second leg is found the plain search runs. The corner's goal is chosen by separation: every plane no farther from the trace than a coplanar return beside it counts, and the trace's own layer only where that coplanar return is about the nearest, so on 2-layer boards the coplanar return is kept. Signal vias stay hard stops. On PCB1: INT 59 → 91, RAD_IRQ 8 → 27, RAD_SDA 21 → 39, RAD_SCL 17 → 35, SWO 35 → 46; spurs 122 → 108, mean 85.1 → 85.7. SWCLK 72 → 56: at the JTAG end the return now drops to the Bottom pour about 1.5 mm before the signal via, under a Top stretch.
- **Tests:** real-board floors for INT (85, was 55), RAD_IRQ, RAD_SDA and RAD_SCL; TIMER's floor 35 → 30 (coplanar round two vias near C76 and a walk round R34's via on Inner2); the copper-fix example is MOD_GPIO, since INT no longer needs a fix; the demo board's CLK has two 0.24 mm² walks round signal-via antipads (12 findings), which the slot-detour check ignores.

## [0.1.128] - 2026-12-04

Trying fixes made every HF check of a net below Good two to five times slower.

- **"Try fixes (slower)" box in the panel**, under the Analyse buttons, off by default and kept with the extension's settings. Ticked, an HF check tries the fixes as in 0.1.127 and lists them with their scores; unticked, it scores the net only. Over the bridge, `fixes: true` or `false` on an HF request overrides the box (anything else is rejected), and `hf.fixes` is empty when fixes were not tried. The CLI audit still tries them unless given `--no-fixes`.
- **Tests:** the bridge test checks fixes are off by default, tried with `fixes: true`, tried with the box ticked unless the request says `fixes: false`, and off again when it is unticked; and that the panel page has the box, sends it and shows the saved state. A bad `fixes` value is rejected.

## [0.1.127] - 2026-12-04

A return that could not reach the far end cost nothing, and a lower score did not say what would raise it.

- **No return is now a deduction.** Where the ground copper under the trace does not join the driver's end (separate islands, or ground that stops short), the solver skipped the stretch it could not reach and the score lost nothing: two islands scored 67, like a solid plane, while the same islands joined by a narrow bridge scored 6. The stretch is now recorded (`unreached` on the return path and the check, a `no return` finding, an error note) and costs points in proportion to its share of the trace (2 islands: 5). When the part at either end has no ground pin (a connector), the loop closes off the board: the stretch is reported as unknown and costs nothing.
- **Fixes with their worth.** For a net below Good, each of its three largest deductions gets a fix tried on a copy of the board, and the net is solved and scored again (core `fixGains`; the extension's HF run, `hf.fixes` over the bridge, and the CLI audit, `--no-fixes` to skip). The report then lists, for example, `Fix: add a GND via at (12.1, -38.4), 1.4 mm from the signal via at (12.1, -39.8) → 70/100 (+35)`, and the score with all of them. Two kinds of fix:
  - a ground via beside a signal via whose return walks to a far one, placed clear of every other net's tracks, vias and pads and in ground copper on at least two layers;
  - the ground copper under (or beside) the trace closed where the return detours round a cut, naming the tracks on that layer to move (four at most; more is a re-route, not a fix).
  The fix is made in the ground net whose copper is there, not the first ground-like net on the layer (a 48V_PGND pour beside GND).
- **Detours next to a via hop were excused.** The walk from a signal via to its ground via is free for its first few millimetres (the hop is graded on its own), but a detour that only shared the hop's stretch of return went free with it however far away it was: a 7.5 mm² detour round SWO 9 mm from BOOT's hop, and a drop to the Bottom pour at a cut in INT's plane. Past the hop's reach every extra loop is now charged, not only a run under the trace.
- **Solver fixes:**
  - A track whose end lands part-way along another, or misses the other's end by 20–130 µm, was not joined to it, so that branch of the trace was left out of the return solve. Tracks are now split where another track's end lands on them (on the same layer).
  - Two pours of one ground net that overlapped left a hole where they overlapped: the solver filled the pours' stored fills together even-odd. They are merged first.
- **On the 4-layer board:** SWO 70 → 35 (a 22 mm² detour round a 3V3 cut at BOOT's via; a GND via beside it takes it to 70), INT 91 → 59 (Inner2 under it is cut by four traces; moved, 91), BOOT 56 → 63, NRST 91 → 95, SDA 72 → 63, SCL 76 → 70, RAD_CTS 47 → 41, RAD_SPARE 38 → 33, RAD_SYNC 39 → 37. LNK_P2 has an unreached stretch to D5, unknown because its driver XLR1 has no ground pin, and stays 100. The real-board floors for SWO and INT are lowered to what the copper gives, with the reason.
- **Tests:** new `unreached.test.ts` (islands, ground short of the far end, a groundless connector at either end, a branch over a separate island) and `fixgain.test.ts` (overlapping pours of one net, the island fix and its score, no fixes for a Good net, a ground via placed clear of other copper on a 4-layer board), and a real-board test that SWO's via fix and INT's copper fix are worth what they say. The unreached, T-junction and overlap fixes were each checked to fail with the fix undone.

## [0.1.126] - 2026-12-04

The DC check is scored on the return, not on the drop: this is a return-path tool, and the drop is a pass/fail against the rail's tolerance.

- **DC return score** (`dc.returnScore` over the bridge, a `Return score` line in the report, `returnScore` in the CLI's DC report), 100 / (1 + P) as for HF, from three terms:
  - **Ground offset:** the voltage between the ground pins of two parts that exchange a signal, directly or through a two-pad series part. Read from the solved ground field at each part's ground pads; the worst pair over half the budget (10 mV) costs points. Pairs whose signals all have an HF return are graded along that return instead, so a signal is not counted twice.
  - **Supply loop:** the HF return solver run on the rail's routed tracks from the source, keeping its deviation and via-hop terms at the slow-edge weight. The DC field cannot show this: at DC the return spreads across the plane by resistance, so a slot under the route barely changes it (tried first, and dropped). On a test board the HF solve gives r 0 over a solid plane, 2.8 across a slot, and 35 with ground only along the far edge.
  - **Shared return:** the voltage the rail's ground current drops along the drawn return of each net checked for HF (common-impedance coupling), peak to peak, against the same budget and weighted by the net's edge class. A return across the current's equipotentials picks up next to nothing.
  - With no load current nothing is listed for offsets or shared drops. A focus run is not scored.
- **Copper too narrow for its current as structured results** (`dc.narrow`, `narrow` in the CLI report): net, supply or return, track/neck/via, place, layer, width, current, the width or current IPC-2221 allows, and how far over, worst first. The warning texts are unchanged.
- **On the 4-layer board** (per amp, 1 A split between the loads): 3V3 scores 67, from ten rail via hops 1.5 to 9 mm from a ground via (each costs as on a signal, so a rail with many branches adds up; to be calibrated). +5VF scores 87: its route leaves the plane near C44 (8 mm² extra loop) with a ground via 10.5 mm away. The largest ground offset between parts sharing signals is 2.2 mV (JTAG to U12 on 3V3).
- **Tests:** new `packages/core/test/dc-return.test.ts` (signal pairs through series parts, the offset growing with a narrow ground and with the current, the supply loop over a solid plane, a slot and a far strip, a pour rail not assessed, the shared drop along and across the ground current, no load current, the score adding up, structured narrow copper), and the DC bridge test checks `returnScore` and `narrow`. The offset and loop tests were checked to fail with their measurement disabled.

## [0.1.125] - 2026-12-04

From an automated review run over the bridge: you could not name the receiver pins, or the supply pin and decap that close a push-pull driver's loop.

- **Supply pin and decap from the board info.** New per-net fields `supply_pin` and `decap` (CSV columns; `supplyPin`/`supplyPins` and `decap`/`decaps` over `mcp.rcp.setConfig`). A supply pin is `part.pin`, or the pin number alone when the net has one driver. When set, the push-pull edge is graded through them instead of the supply pin nearest the signal pin and the shortest pin → cap → pin path. A value that does not fit the driver (another part's pin, a part not across the driver's supply and ground) is ignored and reported, and the copper picks. Over the bridge, `null` or `[]` clears a saved value.
- **`hf.scoring.loop`** says which supply pin (`U1.3`) and decap were graded, whether each was `given` by the board info or `picked` from the copper, and any `rejected` board-info values, so a review can confirm or override the pick.
- **Receivers are used.** They were stored and shown, but never read. A named receiver is now never picked as the driver, and naming them settles a bus (I2C, SWDIO) whose pin names cannot. They take `part` or `part.pin`; `hf.scoring.receivers` lists each with whether that part and pin is on the net.
- **The driver pin is used.** `driver_pin` was saved, also by the driver dialog, but the first pad of the part on the net was graded. With several pins on the net, the named one is now the driver pin.
- **Tests:** `driver.test.ts` (pin references, receivers in the pick, the driver pin), `returncheck.test.ts` (each override, its report, a rejected value, and a far named decap scoring lower), `boardinfo.test.ts` (the CSV columns round-trip) and `bus.test.ts` (set, graded, reported and cleared over the bridge). The grading and receiver tests were checked to fail with the hints ignored.

## [0.1.124] - 2026-12-04

Live and offline results now agree on the same board, and the extension has its own icon.

- **One scoring pipeline.** The extension, the CLI audit and the tests pick drivers and score nets through the same core code (`pickDrivers`, `scoreNet`). When the pin names don't settle the driver, every side now scores the same fallback: not a named receiver, then the part with the most pads, then by designator. Before, the extension scored no driver and the CLI took whichever candidate the file listed first (RAD_SYNC had driver "" live and U12 offline). The driver dialog suggests the same part.
- **Pin names from `.epro` projects.** The CLI read pin names only from `.epro2` files, so on an older `.epro` every pad was unnamed and no driver guess was confident. It now follows each device to its symbol and reads the pin `NAME`/`NUMBER` there (305 of 728 pads on the 4-layer board). Offline driver guesses now match the extension's.
- **Choke points shown apart.** A live result's `hf.scoring` adds `chokePoints`, `chokeDeductions` and `scoreWithoutChokes`. A choke point ("Shares a narrow spot with …") depends on which other nets were checked before, so `scoreWithoutChokes` is the score of the net's own copper, as a single offline run gives it. `audit.ts --all` applies choke points across the nets it checks (`--no-chokes` turns this off) and prints both scores.
- **Extension icon.** The SDK's default logo is replaced with an original one (the EasyEDA marketplace requires a custom icon).
- **Tests:** `packages/core/test/driver.test.ts`, `packages/cli/test/epro-pins.test.ts` and `packages/extension/test/parity.test.ts` (the live and offline scores and deductions match for the same board and driver).

## [0.1.123] - 2026-11-30

Tests only; the extension's behaviour is unchanged from 0.1.122.

- **New `packages/core/test/regressions-planes.test.ts`**: seven synthetic 4-layer boards for the bug classes from the real board that had no synthetic test yet. Each asserts on where the return runs (layers, layer changes, ground vias, lateral distance) and on which way the score moves:
  - a nearer plane cut across the trace by another net: the return goes round the end of the cut and is charged; the mirrored cut scores the same;
  - a nearer plane cut along the trace by other nets: the return runs at the edge of the cut, and a wider cut costs more;
  - an Inner2 cut crossed on Inner1 through the nearest pair of ground vias;
  - a Bottom bus: a whole Bottom strip between the traces bridges an Inner2 cut, a broken one does not;
  - a slot in Inner1 stitched by ground vias: the return crosses on Inner2 and comes straight back;
  - a fork at a signal via beside a ground via: one hop, and every branch has its return;
  - a driver whose only ground pin is a through-hole pad closes its loop at that pad.

  All seven pass on 0.1.122; none found a solver or checker bug.
- `fourLayer()` and its part helpers moved from `regressions.test.ts` to `packages/core/test/four-layer.ts`, shared by both test files.

## [0.1.122] - 2026-11-30

Tests for each bug class found on the 4-layer board, so they run in CI without the board file.

- **0.1.121's duplicate-hop fix was too broad.** It let one return via serve only one signal via, so a ground via shared by two real layer changes lost the second hop. The duplicate came from a via dropped on a through-hole pad being counted as two layer changes. Now a through-hole pad with a via on it counts once, and a shared return via is charged for each real layer change.
- **New `packages/core/test/regressions.test.ts`**, one small synthetic 4-layer board (the real stackup) per bug:
  - a far-plane run after a signal via whose ground via is 25 mm away is charged;
  - the same copper gets the same score when shifted by a non-grid amount;
  - a bounce through two other layers at one via is dropped;
  - each branch of a forked trace has a return;
  - a via on a through-hole pad is one layer change;
  - a crystal with no ground pin still needs a ground via, while a connector with none closes off the board.

  Each test except the branch test was checked to fail with its fix undone. The branch-start join is still covered only by the real-board test.
- **Ceilings on the real-board test.** RAD_PCM_OUT, RAD_SYNC and TIMER must stay at or under 60, and RAD_SDA at or under 50. RAD_PCM_OUT and RAD_SYNC must be within 15 points of each other. With the old hop rule, RAD_SYNC scores 91 and the test fails.
- **Demo and 2-layer tests check physics, not finding lists.** Findings read off the copper (gaps, via returns, loop closures) are still compared exactly. The drawn return is checked instead of its findings: it must be unbroken, change layer only at a ground via, and (2-layer DATA) run in the Bottom pour beside the Bottom trace. The look-ahead that put DATA's return on Top fails this check.

## [0.1.121] - 2026-11-30

Found in the first live run of 0.1.120's scoring output, on the 4-layer board.

- **A return via is charged once.** When two of the trace's own layer changes (a via and a through-hole pad) had the same return via as their nearest, the "Return via … from the signal via" deduction was listed and counted twice (RAD_SCL, RAD_SDA). The return via now counts as the hop of the nearer one only.

## [0.1.120] - 2026-11-30

From Balazs: live results over the bridge need the scoring, not just the score.

- **Live HF results carry their scoring.** `mcp.rcp.startAnalysis` / `getAnalysis` (and the public bus reply) now include `hf.scoring`: the driver, edge, drive and trace length the net was scored for, each deduction with its points, text, fix and location, and every graded item (closures, hops, excursions). These are the same lines the text report prints, so a live run can be compared with the offline audit deduction by deduction.

## [0.1.119] - 2026-11-30

Swept every net of the 4-layer board and the example boards for bug classes, not single nets. 0.1.118 was not released; its board numbers below are superseded.

- **Forked traces get a return on every branch.** The return followed one path from the driver, so a trace with a fork, or one ending at a passive part, had no return on most of its length (RAD_BCLK, RAD_FS, OUT1, TXN, TXP, XTAL, LNK…). Each leaf of the trace is now a branch, solved from where it leaves the return already drawn, and drawn starting on that line.
- **Through-hole ground pins close the loop.** A driver whose ground pin is a through-hole pad had no closure ($2N383, $2N385: 67 → 100).
- **No ground pin means off-board, not missing.** A connector or module with no ground pin on the board (XLR1, U15) closes its loop through the cable or the module: the closure is now unknown instead of flagged. Crystals and passives still need a ground via.
- **A layer change is a hop only at its own signal via.** Every return layer change used to be excused as some via's hop, which hid 5 mm dives to far vias (RAD_IRQ). Each signal via now takes only its nearest transition. The far-plane walk to that hop's ground via is excused for 3 mm at most: a ground via 12 mm on no longer made 12 mm on a plane 1 mm farther free. That is why RAD_SYNC and RAD_PCM_OUT, which have the same copper, now score the same (about 37). The Bottom pour under their Inner2 stretch is half cut away.
- **A bounce through several layers at one via is dropped,** not only a bounce through one.
- **On the board file:** mean over 79 HF nets 86.2. Lower scores, all checked on the copper: RAD_PCM_OUT 37, RAD_SYNC 39, TIMER 39 (planes cut under Inner2/Bottom stretches by other signal traces), RAD_SDA 21 (a Bottom bus where the Bottom pour is broken and Inner2 is cut). Still a known solver weakness: where the nearest plane is cut along a leg, the leg can dive to a far via instead of staying on the next plane (RAD_IRQ, RAD_SCL). A one-leg look-ahead fixed some of these but lost the coplanar return on 2-layer boards, so it is not in this release.
- **Tests.** The real-board test accepts a branch starting on the return already drawn. The floors for SWO, RAD_PCM_OUT and TIMER and the mean (≥ 80) now match what the copper earns, with the reason beside each.

## [0.1.118] - 2026-11-30

From Balazs, on the 4-layer board (Inner1 solid GND, pours on the other layers): SWDIO deviated and broke, SWO broke, MCLK lost 60 points for C53 though it sits by the chip, DIN and RAD_PCM_OUT scored 100 with a broken line. Checked net by net offline on the board file, and over all 79 HF nets.

- **The return stays on the plane nearest the trace.** The search charged every plane the same, so it hopped through any via on the trace (SWDIO's Inner2 stretch returned on Top). Each layer now costs the extra separation over the nearest plane, per millimetre. A leg ends on the nearest plane under that stretch, and the plane already in use only where the nearer one is a scrap there. The projection shortcut only writes onto the plane the return is already on, so it no longer changes layer without a via.
- **Signal vias are stops.** The via antipad left no copper within 0.3 mm, so the waypoint was skipped and the next leg cut across the corner to whichever stretch was nearest.
- **Unbroken lines.** Pieces now meet: a new piece starts where the last one ended, and at a layer change both end at the centre of the ground via between them. Detour points stay in path order: sorting them along the trace lost the way back. A step through a via and straight back is dropped. The closure lead on top is drawn to the via the return really starts from, and a farther closure via starts behind by its longer lead.
- **Decap distance through the rail.** A decap counts from the nearest pin of the same supply rail, so MCLK's C53 is no longer 'too far' (40 → 100). The closure grade is ok within 3 mm and flagged only past 6 mm.
- **Scoring follows the loop.** Separation is measured in 3D (the return under the trace on a farther plane is a deviation, a cell of raster offset is not). The driver's closure lead ends where the return is laterally under the trace. A via hop's walk to its ground via is graded with the hop, and a farther-plane run beyond the hop's reach is a deviation of its own. Up to three merged antipads under the trace are minor. A tail into the receiver pin is the receiver lead, not a solver error.
- **On the board file:** mean over 79 HF nets 86.8 → 90.7. SWDIO and SWO 83 (each loses only for return vias 3–7 mm from the signal via), MCLK 100, RAD_PCM_OUT 100, DIN 83 (U12's closure via is 6.7 mm from the pin). Still flagged: RAD_SCL 38 runs over Inner2 signal traces, including a +5VF crossing, and its drawn route through a via near U21 is a known solver weakness.
- **Tests.** `packages/cli/test/real-board.test.ts` runs every HF net of a real board (`RP_BOARD`, default `sample/PCB1.epro`; skipped when absent). Each return must be unbroken, change layer only at a ground via, and leave no stretch unexplained. The mean must stay ≥ 90, and floors hold for the nets above. `npx tsx packages/cli/src/audit.ts <board> --all` prints the same scores with a per-layer picture per net. The demo and 2-layer expectations now name the layer changes the return really makes. The mock fills pours case-insensitively, as EasyEDA does.

## [0.1.117] - 2026-11-30

From Balazs, on 0.1.113: overlay colours still did not work with 0/1 RGB.

- **Restore documented marker colour encoding (RGB 0–255 with alpha 1).** Reverts 0.1.113's 0/1 RGB palette and `mcp.rcp.showFindings` channel scaling back to the documented `{ r, g, b, alpha }` format (`0` or `255` for RGB, `alpha: 1`). No other changes.

## [0.1.115] - 2026-11-30

From Balazs, on the 4-layer board. A full return plane should leave the scores high, apart from a long via detour.

- **One gap was scored as the whole track.** Where the centreline leaves the return plane for a short gap, the search treated the rest of that run as off the plane too, and walked beside the trace. On the 28 Nov save that was SWO 41 (20 mm² around BOOT), SWCLK 32 (27 mm²), SWDIO 31 (30 mm²) and RAD_TX 62 (6 mm² around RESET). The centreline of those stretches is on the plane. Each sample now goes back to the centreline when that centreline is on the same sheet, and only the sample that really leaves the copper stays a detour. A path that is arriving at the trace, rather than travelling along it, is kept.
- **What those nets score now.** SWO, SWCLK and SWDIO are 91. The plane walk is gone. Each still loses 9 points because the return via is 13–18 mm from the signal via. RAD_TX is 95, for a via 1.5 mm away. SCK, BCLK, OSC_IN, TXP and RAD_RX stay at 100.
- **Two scores that stay where they are, and are not the plane.** OSC_OUT stays 77: U12’s supply decap is 4.2 mm from the pin, and the edge is fast. MCLK on this save stays 40: U2’s decap is 5.3 mm from the pin, and that edge is fast too. The live panel’s SCK 36, WCLK 63 and RAD_RTS 60 are not this save (here they are 100, 99 and 91).

## [0.1.114] - 2026-11-30

From Balazs, on 0.1.112, Run folder `/Users/rbhun/Downloads`. A new log still failed: `Run files were not written to /Users/rbhun/Downloads: saveFileToFileSystem returned false for return-path_20261130-005652_6553625b.log`.

- **The desktop client refuses that folder, and the 0.1.110 disk write never started.** `saveFileToFileSystem` returns false for any path outside the project directories. A brand-new `.log` gets the same false as a file that is already there. 0.1.110 then looked for Node's filesystem only on the extension frame, and only when that frame had `process.versions.electron`. The extension frame has neither, so the fallback returned false and the message stayed the one above. Nothing was written.
- **The editor window writes the chosen folder.** The same bytes go through `require` on this frame or on the editor window above it. `saveFile` is not called, so there is no replace dialog. The `.log`, the `.results.json`, and `returnpath-log.txt` land in the Run folder.

## [0.1.113] - 2026-11-30

From Balazs on 0.1.109: every Return Path line is still white, though the panel colours are set and thickness still changes.

- **Marker RGB is 0 or 1.** Alpha was already 1 in 0.1.108/0.1.109. The client still drew white when any RGB channel was 255: a value above 1 makes the whole marker white, not a clipped red or blue. The palette now uses 0 and 1 for red, green and blue. Changing a colour in the panel redraws that colour.

## [0.1.112] - 2026-11-30

From Balazs, on 0.1.109. The short list still looked wrong. RAD_PCM_IN was 15, with “Return detours around RAD_BCLK near R33 (22.5 mm²)”. The return along the trace is the small 0.6 mm² jog. The 22.5 mm² is the lead from U12’s ground via across the package to the pin.

- **That lead is the closure when no driver was named.** The pin names do not say who drives the net, so the check did not treat the via as U12’s. A via farther than 4 mm from the signal pad was left as a detour. A via that sits on this part’s ground pad is the closure however far the pin is across the package. On the 28 Nov save RAD_PCM_IN goes from 15 to 91. The same lead comes off SWO, SWCLK and SWDIO. A via that is not on the part, and farther than 4 mm from the pin, is still scored.

## [0.1.110] - 2026-11-30

From Balazs, on 0.1.109, Run folder `/Users/rbhun/Downloads`. Before every result the client asked about four times: `"_Users_rbhun_Downloads_returnpath-log.txt" already exists. Do you want to replace it?`

- **The running log is not sent through the download save.** `saveFile` is the Electron download. Its second argument is a file name, so `/Users/rbhun/Downloads/returnpath-log.txt` was saved as `_Users_rbhun_Downloads_returnpath-log.txt`. That name was already in the download folder, and the log is written again several times before the result, so each write asked to replace it. The bytes never landed on `returnpath-log.txt` in the chosen folder.
- **A file the client will not overwrite is removed and written again.** When `saveFileToFileSystem` returns false because the file is already there, that file is deleted and written as a new file. No question is asked.
- **A folder outside the project directories is written by the desktop filesystem.** Downloads is outside the directories `saveFileToFileSystem` will write, so that call returns false. The same bytes then go to the chosen path through the desktop client's own filesystem, which does not ask. The `.log`, the `.results.json`, and `returnpath-log.txt` land in that folder.

## [0.1.109] - 2026-11-30

From Balazs, 00:02 CET, Run folder `/Users/rbhun/Downloads`. The `extensionUuid` error is gone. EasyEDA returned false for a new file: `saveFileToFileSystem returned false for return-path_20261129-235610_af684e9b.log`, and the same for `returnpath-log.txt`. `getEdaPath` was empty.

- **A new file is written without the overwrite flag.** `force` means overwrite a file that is already there. Passing it when the file is not there makes this client return false, so the new `.log` and `.results.json` were never created, and `returnpath-log.txt` was never created either. A new file is written with the flag omitted. A file that is already there is still written again with overwrite.
- **A folder the client will not write is saved through the download save.** The desktop client only writes `saveFileToFileSystem` under its project directories. Downloads is outside that list, so a new file there returns false either way. The same bytes then go through `saveFile`, aimed at the chosen path. That save is not limited to the project directories.

## [0.1.108] - 2026-11-29

From Balazs, on 0.1.106: OSC_IN still says X1 has no ground via (−60). BCLK says the return leaves the trace near U2 (−44, 1.4 mm²), though the line follows the trace into the pin. OSC_OUT is 100 and still says U12 supply loop unknown. With only the inner return drawn, the line is white, and it stays white when the colour is changed.

- **A crystal’s ground via is the one beside the pad.** X1 has no ground pin. A ground via within 100 mil of the signal-pad copper is the closure, and it is not scored and does not ask for another via. A via farther out still does.
- **The lead from the closure via up to the pin is the loop closing.** BCLK has no named driver, so that lead was measured as leaving the trace. It is the same lead a named driver already skips. A real offset along the trace is still scored.
- **A supply loop is measured from the driver’s ground pin** when the trace does not land on that pad. That was reported as “supply loop unknown” and then dropped. The decap distance is what is shown instead.
- **Marker alpha is 1.** The client reads alpha on a 0–1 scale, and 255 drew every line white, so changing the inner-return colour did nothing. RGB stays 0 or 255, and the inner return is blue unless another colour is chosen.
- **The 28 Nov saves check the same three nets.** Both the `.epro` and the `.epro2` from that evening keep X1’s OSC_IN pad (about 2 × 5.5 mm). OSC_IN is 100 with the via beside that pad, OSC_OUT is 77 with decap C75 at 4.2 mm and no “supply loop unknown”, and BCLK is 100 with no extra loop.

## [0.1.107] - 2026-11-29

From Balazs: 0.1.103, Run folder `/Users/rbhun/Downloads`. The EasyEDA log at 23:26 said the run files were not written, and the log file was disabled, both with `Cannot read properties of undefined (reading 'extensionUuid')`. `getEdaPath` was empty, so the log was aimed at that same folder.

- **The save runs on the file-system object.** The write was called as a bare function, so inside EasyEDA `this` was unset and reading `extensionUuid` threw before any byte was written. The `.log`, the `.results.json`, and `returnpath-log.txt` now go into the chosen folder. An empty `getEdaPath` still sends the log file there.

## [0.1.106] - 2026-11-29

From Balazs: OSC_IN still says X1 has no ground via, though the crystal is surrounded by them and the closest is 100 mil off the large pad. OSC_OUT says U12’s ground via is 5.9 mm from the pin and to add one within 1 mm. BCLK says the return detours around WCLK, though the return follows BCLK’s own jog.

- **A ground via within 100 mil of the pad copper is the closure.** The distance is measured from the copper edge, so a via that cannot sit on a large pad still counts. X1 no longer loses 60 points for a via that is already as close as the pad allows.
- **A via already on the ground pad is not a missing via.** The millimetres from the signal pin to that via are the two pins. The check does not ask for another via there, and it does not take points for the package spacing. A via that is actually far from the ground pad is still flagged.
- **A return that stays with the trace is not an extra loop.** An offset under 1 mm that encloses less than 2.5 mm² follows the trace, including a jog the trace itself makes. It is not scored, and a neighbour that only runs beside the pair is not named as the thing being detoured around. A real offset of a few millimetres is still a note.

## [0.1.105] - 2026-11-29

From Balazs: with the panel open, Escape did nothing. He could start a wire or select a part, but could not leave the wire or clear the selection until he closed the panel and pressed Escape twice.

- **Escape reaches the editor while the panel is open.** The panel window no longer keeps the key. One Escape does what it does with the panel closed (leave the current command, or clear the selection). The panel stays open. Closing it puts the keyboard back on the board so the next Escape is not lost.

## [0.1.103] - 2026-11-29

From Balazs: the Run folder he has used for days stayed empty. The check said the files could not be written, and the message was `could not write .../results/return-path_20261129-222643_9f5b1b7f.log`. The next check said nothing and wrote nothing. Choosing that folder again showed the same line.

- **A save that comes back false is written again.** EasyEDA returns false when the file is already there and overwrite was not requested: the log is rewritten every run, and a run file whose first save was slow is saved again under the same name. That false was reported as “could not write” and the `.log` and `.results.json` were dropped. The save is now asked to overwrite, and a full path that is still refused is written as the folder plus the file name.
- **Choosing the folder waits for the save already running.** A second save started on top of that one comes back false, so the files never appear.
- **The next check says so too.** The folder question is once per session. A later check whose save is refused names the file instead of staying silent.

## [0.1.102] - 2026-11-29

From Balazs: MOSI scores 67 because U12 “has no ground via”, while MISO beside it, using that same via, scores 100.

- **One pin’s nearby top ground no longer hides the via.** The reference for the closure is a plane on another layer when one is within 4 mm of the pin. A scrap of ground on the pin’s own layer, closer in height, is not the reference. A via the ground pad already reaches, sitting on that plane, stays the closure even when the pin’s copper island does not connect to it. MOSI and MISO then close through the same via, and the “no ground via” flag is not raised.

## [0.1.101] - 2026-11-29

From Balazs: MOSI scores 67 with the return drawn on the trace, and the chosen Run folder stays empty.

- **A few covered via centers keep the computed fill.** One other-net center inside the copper (1 of 203), or eight of 1141, is a missing antipad hole. The fill is discarded only when it is also shifted by more than 0.5 mm and at least 5% of those centers sit in the copper. The solid outline is no longer used in place of a fill that is in the right place.
- **A slow save no longer drops the run files.** The next save waits for the one still running, and a run whose write timed out is written when that save finishes. A toast names the `.results.json` path. The 67 on MOSI is unchanged: it is the one flag that U12 has no ground via on a ground pad (`round(100 / 1.5)`), not the copper under the trace.

## [0.1.100] - 2026-11-29

From Balazs: a 14-net HF check should rank scores first, then he picks the bad nets and draws each trace. Scores-only was not saving time (it still ran the 3 mil solver) and there was no way to open one net's overlay afterwards.

- **Ask scores-only vs full before the solver.** Ticking more than ten nets in HF check opens a wizard page *before* any return path is solved: Scores only (default, 12 mil grid, no overlay) or Full check (usual 3 mil, overlay on the last net). Selected trace with more than ten nets still does not ask.
- **Scores only is the ranking pass.** It actually uses the coarser grid so the batch is cheaper. Each score card has **Trace**: that net is then solved at 3 mil and drawn, one at a time.

## [0.1.99] - 2026-11-29

From Balazs: running 14 HF nets on check timed out and stopped the batch.

- **Multi-net HF check continues after a per-net timeout.** Each net still has its own 60 s solver budget, but a net that hits that budget (or fails) no longer aborts the rest of the run. The result lists completed scores and marks timed-out nets; Cancel still stops the remaining ones. Same behaviour for Selected-trace multi-select and for scores-only batches above ten nets.

## [0.1.98] - 2026-11-29

From Balazs on 0.1.97 after a full EasyEDA restart (`mcp.rcp.info` = 0.1.97). Ground domain and the not-assessed guard worked; every net was still not assessed because protrusion was wrong.

- **Pour protrusion frame fix.** `checkNet`'s board-outline reader now rejects footprint polylines that do not cover copper (same `outlineCovers` rule as `readBoard`), prefers the document `BOARD_OUTLINE`, and logs board/effective outline bboxes beside the pour/fill bboxes. When clipping to a bad board outline invents a huge protrusion while the pour outline itself fits the fill, that clip is ignored. This clears the false identical `protrudes 92.225 mm` / `centre shift −41/−30 mm` on every GND pour.
- **Raw `PCB_PrimitivePoured.get` dump for POUR2.** On board read, the raw API payload for pour `3f9f54f8a192530b` is written to the run folder as `pcb-primitive-poured-3f9f54f8a192530b.json` so the live EasyEDA 4.1 fill units/frame are visible. Aligned fills (after `pouredScale` when the API still returns 10-mil units) are used directly; known-misplaced fills fall back to the pour outline.
- **`speedHz` and `speedSource` on `mcp.rcp.checkNet`.** Reply includes the resolved speed (`boardInfo` → config → assumed from net name) so assumed-speed labelling can be checked over the bridge. Disable/enable-only update from 0.1.97 → 0.1.98 is the stale-bus cleanup test.

## [0.1.97] - 2026-11-29

From Balazs's testing on EasyEDA 4.1 (live R-Com dongle via the bridge, `.epro2` backup from editor 4.1.105, and `.epro3` File → Save As with `DOCTYPE PCB 1.8`, `editorVersion 2.2.C`).

- **Stale public-bus handlers detected and cleaned up on deactivate.** `deactivate()` cancels tracked `rpcServicePublic` / `subscribePublic` task handles when the host API provides them. On startup (and first panel connect), the extension calls `mcp.rcp.info` and shows a restart banner in the panel (and in `About`) if an older version is still answering on the public bus.
- **Live pour fill alignment guard.** Aligned `PCB_PrimitivePoured.get` fills (including oversized pour outlines cleanly clipped to the board outline) are used directly without emitting false-alarm `pouredScale k=10` warnings on every pour. When a computed pour fill is genuinely misplaced above the 0.5 mm offset threshold (protruding outside its effective pour/board outline, zero overlap, or shifted onto other-net via/pad antipads), `mcp.rcp.checkNet` reports `assessed: false` with `notAssessedReason` instead of returning 0 findings over misplaced copper, `mcp.rcp.probeCopper` exposes `protrusionMm`/`shortedObstacles`/`misplaced`, and `readBoard` warns and drops the misplaced fill.
- **Reference ground domain defaults to driver's ground pin and flags domain crossings.** `checkNetGeometry` resolves reference ground nets in priority order: explicit `rules.referenceNets` → `BoardInfo` `reference` → the ground net of the driver's ground pin → fallback all ground pours. Traces routed over a different ground domain (such as `48V_PGND` for a `GND`-referenced logic net) emit a `domain_crossing` error instead of being treated as a valid return.
- **BoardInfo speeds preferred; name-based speeds marked as assumed.** Added `MBd`/`baud` parsing and `10BASE-T1L` (7.5 MBd) to Ethernet presets. Per-net `BoardInfo` speeds override both name-based defaults and fallback `stored.hf.speedHz`. When a speed falls back to net-name heuristics (e.g. `TXP`/`TXN`), outputs mark `signal.assumed = true` / `speedSource: 'assumed'` and label the speed as `(assumed from net name)`.
- **Net-hygiene wording for case-only net variants.** Warnings for nets differing only in letter case (e.g. `GND` and `gnd`) are worded as net hygiene (`Net hygiene: nets ... differ only in case; probably merged by EasyEDA, rename for clarity.`) rather than an analysis assumption.
- **Restored `zIndex` stackup ordering for `.epro2`, kept record order for `.epro3`, and added `.epro3` loader support.** Object-form `.epro2` `LAYER_PHYS` records with distinct `zIndex` values order the stack by `zIndex`; array-form `.epro3` `LAYER_PHYS` records (no `zIndex`, `isKeepIsland` after `lossTangent`) keep `LAYER_PHYS` record order (`3,7,5,1,361,15,362,16,363,2,6,8,4`), then numeric ID order. Added regressions for both formats confirming mil copper thickness (`1.378` mil = 0.035 mm, `0.598` mil = 0.015 mm).

## [0.1.96] - 2026-11-28

From Balazs: on a real EasyEDA export (R-Com dongle, editor 2.2.C) the seventh `LAYER_PHYS` field is 1 on every record, so it is not a `zIndex`. The 0.1.95 `zIndex` branch never ran, and the stack only came out right through the ID-order fallback.

- **Stackup order follows `LAYER_PHYS` record order.** File stackups are ordered by the sequence of `LAYER_PHYS` records (top to bottom in real files, for example `3,7,5,1,361,15,362,16,363,2,6,8,4` on the dongle). Numeric layer ID order is kept only as the last fallback. The synthetic `zIndex` test is replaced with that real sequence.
- **Copper `LAYER_PHYS` thickness is read as mil.** `1.378` is 1 oz and `0.598` is ½ oz. The live `pcb_Layer.getStackup()` also reports `unit: "mil"`. The earlier oz guess is removed.
- **Stackup source for the live extension is unchanged.** `getStackup()` is still preferred when it returns copper order and dielectrics, and document `LAYER_PHYS` is used when it is short.

## [0.1.95] - 2026-11-28

From Balazs: on the 4-layer dongle, inner layers were parsed in file order instead of stackup order, putting every reference-plane finding against the wrong plane, and dielectrics in `LAYER_PHYS` (IDs 361–363) were ignored because there were no active `SUBSTRATE` `LAYER` records.

- **Stackup order follows `LAYER_PHYS` `zIndex`.** The PCB parser orders copper layers and inter-layer dielectrics by `LAYER_PHYS.zIndex` (falling back to layer ID order when `zIndex` is absent) instead of `LAYER` file order, so a 4-layer board stays `Top → Inner1 → Inner2 → Bottom` and Top pairs with Inner1 while Bottom pairs with Inner2 in both the solver and `checkNet`.
- **Dielectrics read directly from `LAYER_PHYS` without requiring `SUBSTRATE` `LAYER` records.** Any dielectric `LAYER_PHYS` record (such as IDs 361–363) between Top and Bottom in `zIndex` provides `h` and `er`, excluding outer mask/paste/silk records outside copper and avoiding the `"no layer stack"` fallback.
- **Live extension prefers `pcb_Layer.getStackup()` and falls back to document `LAYER_PHYS` records.** Both `readBoard` and RCP `readStackup` use `pcb_Layer.getStackup()` first when it returns both copper order and dielectrics, and read `LAYER_PHYS` from `sys_FileManager.getDocumentSource()` when `getStackup()` is short or omits dielectrics before falling back to assumed 1.6 mm defaults.

## [0.1.94] - 2026-11-28

From Balazs: on a 4-layer DIN board the Bottom hop returned on Inner1 even though Inner2 is the adjacent plane; any GND is valid, but the closer plane should cost less. Inner return was hard to tell from forward green.

- **Bottom hops prefer the nearest covering GND plane.** Cover snaps to the closest plane in z (Bottom → Inner2 over Inner1). Via-to-via hops still snap when only the antipads break a strict copper check; a single via end does not open cover. After a cover snap the next search starts on that plane, not the previous layer.
- **Inner return defaults to blue.** Stored styles that still had returnInner equal to forwardOther (green) migrate to the blue default so inner return stays distinct on the canvas.

## [0.1.93] - 2026-11-28

From Balazs: every rerun, with the Run folder already set, said `sys_FileSystem.saveFileToFileSystem did not answer within 2 s` and that file writes were off for the session. The `.log` and `.results.json` were missing. `returnpath-log.txt` sometimes appeared only after the message.

- **A rerun still writes its files.** Saves into the Run folder run one at a time and wait up to 20 s. A slow rewrite of `returnpath-log.txt` no longer skips the `.log` and `.results.json`, and it no longer asks for the folder again. A call that never returns does not start another over it. Choosing **Run Folder...** tries the writes again.

## [0.1.92] - 2026-11-28

From Balazs: Selected trace with several nets selected on the canvas should check them all; more than ten stays scores only.

- **Selected trace takes every selected net.** Several signal tracks, vias or pads on the canvas are checked together at each net's usual speed (or board-info speed), with no net or speed question. More than ten use the same scores-only result as the HF multi-select. A lone power rail still goes straight to the DC check.
- **HF check ticks every selected net.** When the canvas already has several signal nets selected, the net table opens with those nets ticked.

## [0.1.91] - 2026-11-28

From Balazs: the HF check's first table should take several nets, with Select all; more than ten only need the scores.

- **Multi-select on the net table.** Tick several nets (or Select all); each keeps its own speed. One net still asks for the driver as before. Several nets use the board-info or guessed drivers and are not asked one by one.
- **More than ten nets: scores only.** The result is the board score and each net's score, worst to best, with no findings text and no overlay. Ten or fewer keep the usual score cards and findings.

## [0.1.90] - 2026-11-28

From Balazs: on 0.1.88, `checkNet` still reports a multi-millimetre Inner2 void across a GND strip the canvas shows. The saved export is not the open board.

- **`mcp.rcp.probeCopper` reads the live pour fill at a point.** `{ layer, x, y, radiusMm }` returns the nets whose decoded copper covers that point, the same copper `checkNet` uses, plus the raw rings and the rings after `pouredScale`. It does not rebuild copper and it does not edit the board. An even depth after the scale means `getState_PourFills()` has a hole there. Copper before the scale and none after means the scale moved the fill.
- **Each pour logs `pouredScale`.** `checkNet` warnings include `k` (1 or 10), the outline bbox, the fill bbox before and after the scale, and how far the fill's centre sits from the outline's.

## [0.1.89] - 2026-11-28

From Balazs: the panel listed every net checked so far, and he had run only one. Each saved result now has its own delete, and Clear removes them all together with the drawing.

- **Each result has a ×.** It removes that net from the saved board score. When that net is the one drawn, its trace goes too; another net's trace stays. A choke that only joined the deleted net is dropped from the nets that remain.
- **Clear removes every saved result and the trace**, including markers an earlier version left. The result text goes with them. Rerun last still repeats the last analysis.

## [0.1.88] - 2026-11-28

From Balazs: `mcp.rcp.checkNet` reported multi-millimetre plane voids on Bottom traces over Inner2 where the pour has copper fingers inside a hole. The fingers were in the fill, and the check still reported the hole.

- **A pour fill is decoded by how its rings nest.** A point inside an odd number of rings is copper, so an island inside a hole stays. EasyEDA rings wind either way (a dongle pour's outline is clockwise and its holes go both ways), so the rings are combined even-odd. One ring, and an outline with disjoint holes, is the same region as before.

## [0.1.87] - 2026-11-28

From Balazs: the inner-plane pour clearance around the RESET via reaches under the edge of the SCK trace, but the trace centreline stays on copper. That must not be a detour.

- **The return snaps to the trace centreline wherever that centreline is on copper.** A detour is recorded only when the centreline itself crosses a void. A void that reaches into the trace width, or into the ±h band, is a band-coverage info line and it does not score. When the void is a pour clearance around a via or pad the trace passes closer than the pour does, the line says "pour clearance > track clearance" and suggests setting the inner-layer pour-to-via clearance no wider than the track-to-via clearance.
- **A stored pour fill is checked before the analysis.** An other-net via, pad or track sitting in the copper means the fill is stale. By default that fill is rebuilt from the outline. With the option off, the report says "pour X on layer Y is stale — rebuild copper" and the result is provisional. Holes already in the fill, including slots, are left as drawn, and a zero-length track is not a track.
- **A negative plane's copper is read from LAYER_FILL.** EasyEDA stores that fill's arc angles in tenths of a degree. On the 4-layer dongle this is the Inner1 ground sheet under SCK.

## [0.1.86] - 2026-11-28

From Balazs: SCK scored 18. The return left the copper under the trace to go around a via beside it, and the driver loop closed on a far ground via.

- **The return stays on the trace where the plane is copper.** A cell with reference copper is passable however close it is to a hole. Where the forward trace's projection lies on that copper, the return is the projection. The pathfinder runs only on a stretch the projection cannot cross, and a detour is reported only then. A hole that merely sits beside the trace is not one.
- **The closure via is the cheapest ground via of the driver.** Every ground via that reaches the reference and overlaps any of the driver's ground pads is a candidate, including a via placed inside the exposed pad. Cost is the reference-layer path from under the signal pin plus the top-copper path from the via to its pad. The cheapest is used, and the next as well when it costs no more than one and a half times as much.
- **The score follows the solver.** A layer change the solver calls ok is not flagged again. A via on the closure path is not a layer transition. A distance threshold is never tighter than 3h and never under 1 mm.
- **An unmatched driver does not cost points.** When the supply loop was not traced the report says "unknown". The loop that is traced is measured from the supply pin nearest the signal pin, and the finding uses that same fraction of the trace. A track end within 0.4 mm of a pad is that pad.
- **A thin band beside one via is info.** It is not a second warning at the via's antipad.
- **Reference copper is reused.** A second run on the same board does not rebuild it.

## [0.1.85] - 2026-11-28

From Balazs: on the 4-layer board h = 0.2 mm is correct, and SCK should still score about 90. The check was grading the driver loop in units of that height, so a via a couple of millimetres away looked like a failure.

- **A layer change is graded only at a via of the signal.** A via the return uses to reach the driver's ground is the closure, and is not counted again as a missing return via.
- **The closure ends at a ground via.** The one nearest the signal pin that ties the driver's ground to the reference layer. Vias in the exposed pad are preferred over other fanout.
- **Closure and the decap are a fraction of the trace.** The loop area is the path length times h, divided by the trace length times h. Above half the trace is a flag, above a quarter is a note.
- **A distance the check suggests is never under 1 mm, and never under 3h.**
- **The decap is taken from the supply pin nearest the signal pin.**
- **One via's antipad under the trace is a minor tick.** Its area stays out of the score, however large it is beside a thin dielectric.

## [0.1.84] - 2026-11-27

From Balazs: Inner1 is a PLANE layer, EasyEDA's negative plane, not a signal layer with a copper pour. The check saw nothing on L2.

- **A plane layer is one sheet.** There is no POUR object for it, and the editor API has no plane-zone primitive, so the zone net and its outline are read from the board document. Copper is that zone (or the rebuilt fill, when the file has one) with keepouts, split lines and the clearance around other nets cut out. A line drawn on the plane removes copper. A plane with no zone net is left out, with a warning. The same sheet is used by the return-path overlay and by `mcp.rcp.checkNet`.

## [0.1.83] - 2026-11-27

From Balazs: let an AI agent configure and start HF/DC analyses over the `mcp.rcp.*` bridge inside the existing Return Path extension, without modifying PCB copper or design primitives.

- **Read and set analysis configuration (`mcp.rcp.getConfig`, `mcp.rcp.setConfig`).** Exposes the extension's per-project `boardInfo` (signal net kinds, protocols, speeds, drivers, edge/drive classes, DC rail sources, loads, currents, layer notes), default `mcp.rcp.checkNet` rules, HF/DC run defaults (including target net lists), and overlay role styles as plain JSON in extension storage (`sys_Storage`). Supports `merge`, `replace`, and `reset`, rescores stored HF checks immediately when `edge` or `drive` changes, and applies stored rules in `mcp.rcp.checkNet`.
- **Start, poll, and cancel HF/DC analyses (`mcp.rcp.startAnalysis`, `mcp.rcp.getAnalysis`, `mcp.rcp.cancelAnalysis`).** Reuses the extension's existing `returnpath.run` / HF & DC solver pipeline (same scoring, overlay drawing, `lastRun`, and panel updates as the UI, with zero dialogs). Supports single HF nets, small HF batches (up to 10 nets per call), and DC rails. Waits up to `waitMs` (default 5 s) and returns either the finished result immediately or a pollable `running` handle (`jobId`, `pollTopic: "mcp.rcp.getAnalysis"`). Retrying with the same `requestId` is idempotent, and all replies stay strictly plain JSON `{ ok, data | error }` below 240 KiB.

## [0.1.82] - 2026-11-27

From Balazs: one extension only. The `mcp.rcp.*` bridge commands now live in the existing Return Path extension, and the separate `mcp-rcp` extension is gone.

- **`mcp.rcp.*` on the Return Path extension.** `mcp.rcp.info`, `mcp.rcp.listNets`, `mcp.rcp.checkNet`, `mcp.rcp.showFindings` and `mcp.rcp.clearMarkers` are registered on the public message bus by the extension people already install (same name and uuid). Upgrade Return Path and they are available to `easyeda-mcp-pro`'s `easyeda_extension_call`; nothing else needs installing. They are read-only apart from temporary markers, reply in millimetres, and stay under the 256 KiB bridge limit. The extension now also starts at `onStartupFinished`, so the commands are there as soon as EasyEDA is open, before the Return Path menu is used. A failure to register them is logged and never stops the Return Path extension.
- **About lists the bridge services.** Return Path > About shows the version and the registered `mcp.rcp.*` topics.
- **The separate extension is retired.** `packages/mcp-rcp` (the `easyeda-mcp-rcp` extension, its `.eext`, packaging and docs) is removed; the check code moved into `packages/extension/src/rcp`. Anyone who installed the 0.1.81 `MCP Return Path` extension should delete it in EasyEDA's extension manager after upgrading Return Path.

## [0.1.81] - 2026-11-27

Added a new sibling EasyEDA Pro extension package (`packages/mcp-rcp`, `@returnpath/mcp-rcp` / `easyeda-mcp-rcp`) that exposes read-only, per-net return-current-path checks on EasyEDA's public message bus (`mcp.rcp.*`) for AI agents via `easyeda-mcp-pro`'s `easyeda_extension_call` bridge.

- **Public message-bus topics (`mcp.rcp.*`).** Registers `mcp.rcp.info`, `mcp.rcp.listNets`, `mcp.rcp.checkNet`, `mcp.rcp.showFindings`, and `mcp.rcp.clearMarkers` via `eda.sys_MessageBus.rpcServicePublic` on startup (`activationEvents.onStartupFinished: true`), returning plain JSON `{ ok: true, data }` / `{ ok: false, error }` envelopes in millimetres (`mm`) bounded safely under the 256 KiB bridge reply limit.
- **Per-net return-path geometry checks.** Detects `no_reference_plane`, `plane_split_crossing`, `plane_void`, `near_plane_edge`, `layer_change_no_return`, and `reference_net_change` with mm locations and primitive IDs, merges adjacent findings along traces, supports custom rules (`referenceNets`, `returnViaRadiusMm`, `planeEdgeClearanceFactor`, `minSegmentLengthMm`, `skipNets`), and handles EasyEDA Pro stackup fallbacks and 10-mil poured copper scaling.
- **Temporary canvas markers & Status menu.** `showFindings` and `clearMarkers` draw and clear temporary indicator markers without mutating the board, and the Home/PCB `MCP Return Path → Status...` menu reports the installed version and registered topics.

## [0.1.80] - 2026-11-27

From Balazs: put the scores at the top of the results window.

- **The score leads the result.** The board score and each net's score are the first thing in the panel, above the analysis text and the buttons. The written result starts with the same score, then the findings.

## [0.1.79] - 2026-11-27

From Balazs: grade the return the solver already drew, and score it.

- **A check on the drawn return.** It does not search for a path. For each net it measures how far the drawn return sits from the signal, the via hops, and the driver closure, then turns that into a score from 0 to 100. An excursion is a stretch that leaves the trace and comes back: under h² it is a small tick on the trace, from h² to 9h² a yellow hatch, and at 9h² a red one. A via more than 3h from the signal is a missing return via. The path from the driver pin to that part's ground is graded the same way, and a push-pull driver is also graded through its decap. A stretch outside ±h that never rejoins the trace is drawn magenta. Where two or more nets detour through copper narrower than h, that spot is a choke point.
- **The score.** Each net starts at 100 and loses points for its weighted loop area, noted and flagged vias and closures, and each choke it shares. 90 and above is Good, 70 to 89 Fair, below 70 Needs work. The board score is the average weighted by edge class (fast 3, normal 1, slow 0.5), with the three worst nets named beside it. Each deduction says where the points went and one line on what to change. Clicking a line zooms to it.
- **Edge class and drive are per net.** They are guessed from the name (a clock is fast, a reset or UART or I2C is slow, I2C and IRQ are open-drain) and can be changed in the panel or in the board-info CSV (`edge`, `drive`). Changing them rescores the stored check; the path is not solved again. A net driven from either end is solved once from each end and keeps the worse score.

## [0.1.78] - 2026-11-27

From Balazs: on MISO the return drew a tight 180° hairpin with no via there. Current does not reverse like that.

- **No tight 180° hairpins.** After dropping same-cell pocket loops, any fold that reverses heading inside a span of 25 mil is collapsed. A 90° corner and a large U of the signal are kept; a dead-end spur the search entered and left through different cells is not.

## [0.1.77] - 2026-11-27

Added a non-interactive public message-bus API so other EasyEDA Pro extensions (such as an MCP bridge) can run HF and DC return-path checks without panel or wizard dialogs.

- **Public message-bus runner (`returnpath.run` → `returnpath.result`).** Listens on `eda.sys_MessageBus` via `subscribePublic`, `pullPublic`, and `rpcServicePublic` on topic `returnpath.run`. Accepts a JSON object (or JSON string) `{ kind: "hf" | "dc", requestId?, replyTopic?, draw?, timeoutMs? }` with HF fields (`net`, optional `speed`/`speedHz`, `drivers`/`source`) or DC fields (`rail` or `net`, optional `railNets`, `ground`, `source`, `loads`, `currents`, `focus`). Replies on `replyTopic` (default `returnpath.result`, via both `publishPublic` and `pushPublic`, or directly as the `rpcCallPublic` return value) with `{ requestId?, ok, version, kind?, durationMs, summary?, lines?, findings?, hf?, dc?, logPath?, resultsPath?, error? }`. Runs the same HF/DC analysis and logging pipeline as the panel, skips wizard/modal dialogs, deduplicates broadcasts across multiple extension instances, and returns clear errors when no PCB is focused, another analysis is busy, arguments are missing/invalid, or the solve fails.

## [0.1.76] - 2026-11-27

From Balazs: on CS, the drawn return crossed a via. Current cannot travel through the hole.

- **The return goes around a via.** A via pad is drawn solid, so the pour covered the drill and the line was taken straight across the hole. The pad is left out of the copper the return may walk, and a short cut is not drawn back onto the trace when that line would cross the pad. A ground via is still only a change of layer, from the copper just outside the pad.

## [0.1.75] - 2026-11-27

From Balazs: on CS, EasyEDA said the ground copper does not join the two ends, so no return was drawn, and every stretch was reported as carrying 0% of the return current.

- **An outline that misses the trace is not the board.** The return grid and the coverage bands use the board outline only when the outline actually contains the trace. A shape that does not (a footprint polyline on the outline layer, which the polyline API can return instead of the board outline) put the grid off the copper and clipped the bands away, so the check reported 0% and drew no return. When the polylines do not cover the copper and the document source does, the board read uses the document source.

## [0.1.74] - 2026-11-27

From Balazs: show where half the return current flows, around the trace.

- **The 50% band.** In the plane under a trace the return current spreads as 1/(1 + (x/h)²), so half of it is within ±h of the trace and about 80% within the ±3h band already computed. The check draws that ±h outline in white around the trace. It is on by default; the wider ±3h edges stay hidden until they are shown in the panel.

## [0.1.73] - 2026-11-27

From Balazs: the return took the shortest path, so it jumped through ground vias that are not connected, turned back on itself, and on the rack display SD0 ran around the board outline instead of the 10 mm under the pin.

- **Least loop area, not shortest distance.** The poured ground copper, ground tracks and ground pads are rasterised at 3 mil. A step costs 0.02 + d/h, where d is the distance to the signal and h the dielectric height read from the stackup (else 1.6 mm). Following the trace, including its corners, is nearly free, and a shortcut pays the area it encloses. The line changes layer only at a ground via or through-hole pad that touches ground copper on both layers. It is one line, from the driving part's ground pad to the signal pin at the other end.
- **A cut is judged by the area it encloses.** Under h² the excursion is drawn back on the trace, with a small red mark where that crosses other copper. From h² up to 9h² the detour is kept. At 9h² and over it is kept and flagged, and the result gives the extra area in mm² and mil². A pocket the search enters and leaves through the same cell is not drawn, so the line does not turn 180° there. The line is the straight segments of that path.
- **The result names the path.** The total length, each detour with its extra area, and each layer change with how far that via is from the trace.

## [0.1.72] - 2026-11-27

From Balazs: after the return reaches the ground pin it loops under the SD0 pin, and at C12 it turns sharp corners. High-speed current does not do that. The same pins count as ground as in the DC check.

- **No loop under the pin, no hook past a via.** The line meets a ground pad or via where the trace passes nearest it. It no longer runs on to the far end of the stretch and back, which was the loop under the SD0 pin and the sharp hook at C12. A return that starts and ends on the same via still runs under the whole stretch.
- **Smoothed, and joined, the way the DC lines are.** Each line is smoothed over 0.35 mm. The ends stay on the pad or via, and a point that would leave the copper does not move. Where two returns on the same layer run together they are drawn once, and the one that leaves curves onto the other (a shallow join, not a corner). Lines that only meet at a pad or via stay separate.
- **The same pins are ground.** The return enters GND, EP, −Vo, or a pin with VSS in its name (VSS, IOVSS, DVSS, AVSS). An enable or address pin tied to that net (SD, EN, A0, NRST) does not take it, and the result says so. With no such name, every pad on the net counts, including a header pin whose name is only its number.

## [0.1.71] - 2026-11-27

From Balazs: the extension treats net names case-sensitively, while EasyEDA treats 3v3 and 3V3 as the same net. So the extension split nets EasyEDA shows as one.

- **Net names that differ only in letter case are one net.** The board read joins them, as EasyEDA does, and keeps the spelling most of the net's copper uses. The result lists the joined spellings as a warning. On the R-Com dongle, two track segments spelt gnd now belong to GND.
- **A name in any case finds the net.** This covers the selected net, a rerun's stored rail and ground, the DC wizard's choices, series-part neighbours and rail groups, ground detection, the CLI's --net, --dc and --ground flags, and the board-info rows (CSV import, the per-project store and its prefills). Labels and results show the board's spelling.

## [0.1.70] - 2026-11-27

From Balazs: the 3V3 check on 0.1.68 drew only the forward current. The ground solve did no work, and the loads were reported as not reached from the source.

- **A via hole between two cell centres no longer splits the pour.** 0.1.67 refused the join whenever the line of centres crossed a hole. On a ground pour that is one hole per via, that cut nearly every cell off from its neighbours, so the return had nowhere to flow and no return line was drawn. The join is kept when copper still crosses the boundary between the two cells. A trace that covers that whole boundary still cuts the pour.

## [0.1.68] - 2026-11-26

From Balazs: sink pins are also named IOVSS, DVSS and AVSS.

- **Any pin with VSS in its name is a return sink.** IOVSS, DVSS and AVSS sink the return, the same as VSS. A pin tied to ground without VSS in the name, such as NRST, still does not.

## [0.1.67] - 2026-11-26

From Balazs: on the 3V3A capacitors the top return drew one purple line through every capacitor, across a top trace between C80–C83 and C82–C94.

- **A trace still cuts the pour when it is narrower than a cell.** The grid joined two cells whenever both centres lay in the copper. A trace can pass between those centres, and the join shorted across it, so the drawn line ran straight over the trace. Full cells are joined only when the copper between their centres is unbroken. A line is not drawn across that cut, nor across a cell the trace has cleared.

## [0.1.66] - 2026-11-26

From Balazs: U8 pin 7 is called SD. It is an enable pin tied to ground and draws almost no current. The return sink can also be named EP, −Vo or VSS, and on a header it may be only a pin number.

- **SD is not where the return starts.** Pin 7 stays tied to GND in the result, and the line leaves the pin named GND. The same goes for EN. The sink is a pin named GND, EP, −Vo or VSS. A header whose ground pins have no such name, only their numbers, still returns through each of them.

## [0.1.65] - 2026-11-26

From Balazs: U8's return on the +6V rail drew a loop that changed from run to run, and it started on pad 7.

- **An NC pin tied to ground does not start the return.** U8 pin 7 is NC, and pin 11 is GND. The return used every pad on GND whenever any one of them had no name, so the drawn line left from pad 7 and followed that pin's copper: a small loop, a hairpin, or the long way round the board, depending on the run. A named ground pin is now the only start. Pad 7 is listed as tied to GND and carrying no supply current. With no named ground pin, every pad on the ground still counts.

## [0.1.64] - 2026-11-26

From Balazs: on the R-Com dongle the forward current of 48V + VBUS + VBUS_R + VBUS_RAW, sourced at L1, drew no yellow line on the 48V traces. C6 and U1 were reported as not reached.

- **An eFuse or ideal diode joins the nets it passes the rail through.** E1 has IN on VBUS and OUT on 48V, plus its control pins. Only a part whose every pin was on the rail was taken as the short, so E1 was not, and the 48V copper carried no current. Its input and output pins are now the link. A part that only senses across the nets (VIN+ and VIN-) is still not a short. On this run the forward line reaches C6 and U1 on the 48V tracks.

## [0.1.63] - 2026-11-26

From Balazs: show the voltage drop, and check whether a trace or a choke is too narrow.

- **Voltage drop was already calculated.** The result line still gives the largest drop on the rail and on the ground. With more than one load it now also lists the drop to each load, in the same units (mV, or mV/A when no currents were given).
- **A trace, a pour neck or a via that is too narrow is named.** The current in a track is its width times the sheet density along it. A pour neck is the copper across the bottleneck. A via is the plating of its drill. Each is compared with IPC-2221 for a 10°C rise (outer copper k = 0.048, inner k = 0.024). A 0.15 mm track carrying 1 A is named; a 2 mm pour carrying 1 A is not. A via only a little over the chart is left, because the plating thickness is assumed.

## [0.1.62] - 2026-11-26

HF check: the return enters a part only through its ground pad, and stays in copper the whole way.

- **Into the pad.** Where a trace ends on a part, the return is drawn through the copper into that part's pad on the reference net. A pad on another layer is reached along that layer's own copper (its ground trace, where the layer has no pour) to the nearest ground via, and the line on the reference layer runs into that via.
- **Around, not across.** When the copper beside the trace does not reach the pad or via, the rest of the line is the path through the copper, around the trace or the gap that is in the way. Where the copper does not connect, the line stops. Nothing is drawn across the air.
- A ground pad or via the line reaches is marked with a circle. Dashed hops remain only where the current goes through a part: a bridging cap, a decap, or the driver's other edge.

## [0.1.61] - 2026-11-26

From Balazs: on the R-Com dongle the +12V ground return from U4 swept down across the board in a big arc, though the bottom layer is one solid pour and the current should go straight back to the source.

- **Each line is that part's own current.** The line used to follow the sum of every ticked load at once. On a solid pour that sum bends: current spreading from the other parts (the 12V capacitors, each given a current when ticked) pulls the line off the straight path and it only meets the source after a loop down the pour. Nothing is in the way. The drop and the bottleneck are still for every ticked part together; only the lines changed. A part with no other loads draws the same line as before.
- Core test: two loads on one solid rectangle, the far load's line stays within 3 mm of the straight line to the source.
- A load's own line is solved far enough to go round a slot. Stopping that solve early left the line short of the source.

## [0.1.60] - 2026-11-26

Overlay: colour shows where the current flows, as in the DC view.

- **By copper layer**: an HF return is coloured by the copper layer it flows in (magenta in Top copper, cyan in Bottom, blue in inner layers), not by the layer of its signal trace. A Bottom trace's return in the Top plane is now magenta.
- **Forward current by layer too**: the signal trace (HF) and the supply streamlines (DC) are yellow on the top layer and green on the others. The panel's "DC supply" and "Signal trace" roles become "Forward current, top layer" and "Forward current, other layers", used by both checks. Colours saved for the old roles are not carried over.
- Inner-layer returns are all blue (no longer green and blue in turn), as green now marks forward current on the other layers.
- Tests: the saved-log tests give storage writes 1 s (50 ms only where storage never answers), so a busy CI runner no longer drops a write and fails them.
## [0.1.59] - 2026-11-26

From Balazs: make DC wizard step 2 a tick list, so several parts of the same rail can be picked.

- **Step 2 ("rail to solve") is a tick list.** Tick several nets of one rail, for example both sides of a fuse, shunt or jumper, to solve them as one rail. The parts between them are taken as shorts, as on the neighbours page. One net is ticked to start with: the selected rail, else the last run's rail together with the nets it was solved with. Nets already ticked here are not offered again on the neighbours page. Step 2 is still skipped when only one rail is confirmed or a rail is selected on the canvas.

## [0.1.58] - 2026-11-26

From Balazs (0.1.54, EasyEDA Pro 2.2.32.4 on a Mac): the panel's check buttons stayed greyed out. His log showed `log file disabled: writing <Run folder>/returnpath-log.txt failed: sys_FileSystem.saveFileToFileSystem did not answer within 2 s`.

The panel greys its buttons while an analysis runs and enables them when the run ends. Three things could keep a run from ending, or keep its busy state after it ended:

- **File writes that never answer.** On his Mac the file-system calls into the chosen Run folder do not return; macOS folder access for EasyEDA is the likely cause. Each one was given up after 2 s, but every log checkpoint and every run's files called the API again. **Now the first call that times out stops file writes for the session**: the log stays in the extension's settings (Show Saved Log), the run files are not written, and the analyses do not call the file system again. Choosing **Return Path → Run Folder...** again tries the files again. The log says once: `file writes stopped: … The analyses are not affected.`
- **A wizard question whose window went away** without EasyEDA telling the extension. The run waited for the answer forever, and **Cancel** in the panel only stopped an analysis that was already computing. **Now Cancel also ends a question waiting in the wizard window**, so the run ends and the buttons come back.
- **A busy state left by an instance that is gone.** Cancel was handed to that instance, which never answered. **Now, if the busy state is still there 5 s after Cancel, the panel clears it** and logs an error naming the run.

Panel failures are no longer silent:

- A panel command that fails outside an analysis is logged as an error and shown in a toast.
- If the panel fails to start, it logs `panel: init failed`.
- If the state cannot be sent, the page shows `Panel error: …` with its buttons enabled.
- If the page cannot show a state, it says so instead of leaving the last one up.

## [0.1.57] - 2026-11-26

From Balazs: a DC check stopped with "Cannot read properties of null (reading 'x')" thrown inside `convertDataOriginToCanvasOrigin` (pro-api 0.3.59). The solve had finished; only the drawing failed.

- **The overlay no longer depends on the editor converting the canvas origin at drawing time.** The conversion throws inside EasyEDA when it has no PCB canvas to work on, for example when another tab or window has the focus after the solve. The origin is now also read while the board is read, when the PCB is surely open. If the conversion fails later, the overlay tries the inverse conversion, then that earlier origin, and as a last resort no offset. It no longer stops the run. The log records which conversion failed and which document was active (one warning line), and the same applies to the HF overlay.

## [0.1.56] - 2026-11-26

From Balazs: on the R-Com dongle, the +12V return looped through the ground vias of U19 and C115 instead of going straight back from U5 and C23.

- **The rail is followed back to the converter that makes it.** The +12V rail starts at J3, a jumper with no ground pin. In front of J3 are the shunt R7 and U1's +Vo pin. The DC wizard now lists the nets along that chain ($1N260 and $1N261), even though they have no names. This happens when the chain ends at a converter output (pins named +Vo, VOUT, VO and the like) or at a power-like net. The nets are ticked by default, and U1 is offered as the source, so the return closes at U1's −Vo. The chain stops at a switching node (SW or LX), so a buck's output inductor never joins its input to its output.
- **A sense chip across a shunt is neither a load nor a short.** U19 has pins on both sides of R7, but it also has pins elsewhere. It is left out of the loads with the reason "sits across", and R7 alone is taken as the 1 mΩ link.
- **A source with no ground pin borrows the supply behind it.** If you keep J3 alone as the source, the return ends at U1's ground, reached through the series parts, and no longer at the nearest part, which was U19. A warning suggests ticking the chain and picking U1, so the copper in between is solved too.

## [0.1.55] - 2026-11-26

HF check: return lines run into the GND pins and vias the current leaves through, instead of hopping to them through the air.

- **Into the ground pin**: where a trace ends on (or passes through) a part's pad, its return is drawn through the copper into that part's GND pin, which is marked with a circle only. A pin on the other layer is reached through the nearest GND via and that layer's copper (on SD0: OLED1 pin 7 and U7 pin 11).
- **Into the GND via**: where the return changes layer at a GND via (stitching, or between a pour beside the trace and the plane below), the lines on both sides run into the via. The dashed line from the forward trace to the via is gone. A trace that ends on another trace of the net next to a signal via (a T) takes that via's GND via too.
- **Under the whole trace**: a return that starts and ends at a via beside the trace still runs under the trace from one end to the other (the meander case).
- A hop stays dashed only where a return line cannot reach its pin or via through the copper near the trace.
- Every-net run time in Node: rack display 72 → 96 s, dongle 85 → 99 s. The strict audit on both test boards is still clean: no return outside its reference copper, on another net's copper or crossing it.

## [0.1.54] - 2026-11-26

From Balazs: check several DC nets together. On the R-Com dongle, VBUS_R and VBUS_RAW are the same power rail, on either side of the fuse F1.

- **A rail can span several nets.** When the rail you check continues through a two-pad series part (fuse, ferrite bead, inductor, diode or resistor) to another power-like net, the DC wizard lists those nets. Nets further along are listed too, for example VBUS_R → F1 → VBUS_RAW → D1 → VBUS. They are ticked by default, and the next run on the same rail remembers your choice. Ticked nets are solved as one rail named "VBUS_R + VBUS_RAW", and the page does not appear for rails without such neighbours.
- **The parts between the nets are taken as shorts (1 mΩ)**, so the drop shown is the copper's alone. The result says so ("F1 joins VBUS_R + VBUS_RAW, taken as a short: its own drop is not included"). They are not loads. The source and loads are offered from every net of the rail.
- **The streamline runs through the part**, drawn straight from one of its pads to the other, so a load beyond the fuse gets a line back to the source.
- CLI: `--dc VBUS_R,VBUS_RAW` checks the nets together; the report lists `railNets` and `bridges`.

## [0.1.53] - 2026-11-26

HF check: each return is one unbroken line, where the current actually flows.

- **Least loop inductance**: the drawn return is the path of least loop inductance through the reference copper, found on a 0.05 mm grid round the trace (each step costs (μ0/2π)·ln(1 + (s² + h²)/r²) nH per mm at distance s beside the trace and h below it). Over a plane it runs under the trace and round holes; beside a coplanar trace it takes the nearest pour edge that carries on.
- **One line, no dead ends**: a coplanar return is drawn on one side only, not on both. A strip of pour that ends (such as the outside of the bend at OLED1 on SD0) gets no line, and the line no longer stops or breaks where the copper beside the trace thins out. It breaks only where the current leaves the copper: at a split, where the trace has no reference copper, and at the pins and vias at the ends.
- **Follows the trace**: the line keeps to the course of the stretch it mirrors and does not cut across to another (such as the next leg of a meander). Under a meander far finer than its height above the plane it follows the meander's course, within 0.25 mm.
- **Round a gap or through vias, by inductance**: where a gap leaves the return both ways, round it in the copper or through GND vias and the other layer, the one with less loop inductance is taken (each via ≈ 1.3 nH through a 1.6 mm board), not the shorter one. The finding gives both in nH.
- The return path is built in time slices like the rest of the analysis (new phase "return path").
- Every-net run time in Node: rack display 53 → 72 s, dongle 73 → 85 s. Audit on both test boards, every signal net: no drawn return outside its reference copper, on another net's copper or crossing it.

## [0.1.52] - 2026-11-26

HF check: no drawn return line leaves its reference copper.

- **Returns keep inside the copper**: detours and via-route legs are drawn 0.1 mm inside the reference copper (0.05 or 0.02 mm where it is narrower), not along its edge, so the drawn line no longer straddles the edge of a hole. Ends that sit at a gap edge step straight in.
- **Hairline fill slivers are not copper**: pour fill narrower than 0.1 mm (EasyEDA's stored fill can hold 0.015 mm strips between a pour edge and a clearance) is dropped. A return no longer detours along such a strip; where one used to bridge a gap, the gap is now reported (a small detour, a via route, or unconnected islands).
- Audit on both test boards, every signal net: no return line on or across another net's copper, and none outside its reference copper beyond single samples on the edge.

## [0.1.51] - 2026-11-26

From Balazs: show the board info CSV format at the import.

- **Return Path → Load Board Info... shows the CSV format before the file is picked**, in the wizard window: the `row` column (net, load or layer), the columns of each row type, the allowed kinds, units (speed in Hz such as `400k` or `8 MHz`, voltage such as `3.3` or `3V3`, currents such as `150mA` or `0.15`), that blank cells mean not applicable, and what Replace and Add do when the project already has board info. In English and Chinese.
- **Save the sample CSV as a template** there saves the sample (`examples/board-info-sample.csv`, now shipped inside the extension) as `board-info-template.csv`, then shows the format again; **Choose the CSV file…** opens the file dialog.
- The wizard window's question text scrolls when it is longer than the window, and starts at the top for each question.

## [0.1.50] - 2026-11-26

From Balazs, on 0.1.48: DC lines still had corners, one of them nearly 90°, where a line left a via and joined another line. "It's unlikely current has a 90 degrees joint by itself." The join beside C11, a long shallow merge, is how it should look.

- **Smoothing that shows**: the drawn lines are smoothed with a Gaussian over 0.35 mm (at least one cell) along their length. The 0.1.48 smoothing worked on steps a fraction of a cell long, and thinning the points afterwards put the corners back. The ends (pads, vias, joins) stay where they are, and the smoothing never moves a point off its layer's copper, so a line still turns tightly around a copper corner.
- **Shallow joins**: a line joining another meets it at least 2.5 times as far ahead as the other line lies to the side (and at least 1 mm or three cells). In 0.1.48 the target could lie only 0.6 mm ahead of a line 0.8 mm to the side, so the curve onto it was almost vertical, as beside R21.
- Every line still reaches its load, and the layer changes are the same on the rack display (3V3, 9V, 12V) and the R-Com dongle (+12V). The drawn lines have about twice as many short pieces as before.

## [0.1.49] - 2026-11-26

HF check: return lines that follow the real copper (SD0 on the rack display board).

- **The return beyond a neighbouring trace counts again**: a pour on the trace's own layer is the coplanar reference when it is the nearest return copper, even with another trace in between (SD0 beside SC0). The return runs in it as one continuous line; before, the trace was taken as referenced to the far plane, and its return was a broken line along the trace with a detour around C84.
- **Short plane stretches between coplanar ones are merged**: a stretch shorter than one via reach no longer sends the return down through a via and back up.
- **The loop closes at a connector or module pin in the middle of the trace**: when the trace passes through a pin of a part that is not a passive (such as the OLED module), the return starts from that part's nearest ground pin, not from the end of the trace.
- **Via routes**: where a gap splits the reference into islands that GND vias join through the other layer, the return is drawn down one via, along that layer's copper and up the next, and the finding names the vias.
- **Detours are drawn around every hole**, small ones too, and small detours (under 1 mm extra) are drawn as well. A coplanar return is drawn only within the trace's footprint or at the pour edge, never further out.
- **Colours**: the signal trace is now yellow (matching the DC view), and hops are dashed white.

## [0.1.48] - 2026-11-26

From Balazs, on the DC lines: a nicer join where one line meets another, a little smoothing, and a focus mode for one pad.

- **Lines join along each other**: where a load's line reaches an earlier one, it now bends onto it and meets it about 1 mm further along, heading the same way. Before, it ended in a corner, a sharp V or a sideways jog. Lines are smoothed a little more (three rounds instead of two), and a line counts as meeting another within 0.6 mm (at least one cell; before, two).
- **Focus on one pad or part**: with one pad or part selected on the canvas, the panel's **Rerun last** reads **Rerun for single pad** (or **Rerun for single part**). It solves and draws only that part's current, on the rail of the last DC run when the part is on it, with the current given for it then (per amp when none was given), and a few lines from its pads so parallel paths show. The result starts with "Focus on U3: …". **Rerun last** still means every load once the selection is cleared.
- **Selected trace with a pad or part selected** does the same: a pad on a signal net gets the HF check of its net. A pad on a supply net picks that rail, while a ground pad or a whole part picks the rail the part draws from. The DC wizard is asked first when no DC run covers that rail.

## [0.1.47] - 2026-11-26

From Balazs: a per-project board info database, so each net and rail is set up once.

- **Board info, stored per project** with the extension's settings: for each net its kind, protocol and speed, driver part and pin, receivers, diff-pair partner, intended reference, impedance or length target and notes; for each power rail its voltage, source and each load's typical and peak current; for each layer its pours and intentional splits.
- **Return Path → Load Board Info...** imports it from a CSV file (first column `row`: `net`, `load` or `layer`; comma or semicolon separated; blank cells are not applicable), replacing the project's board info or adding to it. **Return Path → Save Board Info...** saves it in the same format. A sample is in `packages/extension/examples/board-info-sample.csv`, and the format is in the extension README.
- **HF check prefills from it**: nets with board info are listed first with their protocol, power and ground nets are left out, the speed starts at the stored speed, and a stored driver is used without asking. The result has a `Board info:` line (kind, diff partner, intended reference, target, receivers, notes).
- **DC check prefills from it**: the rail's source and loads are preselected and the currents start at the typical currents.
- **Changes in the wizard are written back**: a changed speed, the driver you pick (also None), and a DC source, load set or currents that differ from the prefilled ones. Board info wins over what is recognised from names and pins, and a later edit in the wizard overrides the imported value.
- The MCO protocol (a microcontroller's clock output) is recognised as a clock.

## [0.1.46] - 2026-11-26

From Balazs: HF check on SD0 in 0.1.44 stopped after 60 s (time budget) "during gaps", on a net of 23 segments.

Since 0.1.44, SD0's bottom stretch, which runs 0.35 mm beside SC0, returns in the Top GND (the Bottom pour lies behind SC0). That pour is in 193 pieces, so SD0 crosses about ten slots, and for most of them the copper on the two sides is not connected. For each, the detour search doubled its window until it covered the whole pour, clipping and preparing the pour again every time. That took 3.5 s in Node and 52 s inside EasyEDA.

- **The detour search first checks that both ends lie on the same piece of copper**; if not, there is no detour, and it says so at once. The pour's pieces are prepared once per analysis. Detours for SD0 take 0.13 s instead of 3.5 s, with the same results; all signal nets of both boards give the same findings, and the rack display's whole run takes 27 s instead of 46 s.
- **The time-budget message names the phase that used the time**, rather than the one about to start (it said "gaps" for time spent tracing detours).

## [0.1.45] - 2026-11-26

Numbered above 0.1.44, main's version.

From Balazs, on DC return lines: one jumped from the bottom to the top layer at a via and back down at the next, where the bottom ground pour runs on unbroken; another curved wide through a top pour between two vias instead of taking the straight path.

The solve was right; the drawn line was not. Each load gets one line traced back along the solved current field. At a via it switched layers whenever the barrel carried any current in the walking direction. On a 2-layer board, where every stitching via hands a little current between the pours, that was nearly every via it crossed. Leaving a via, it started in the direction of the field at the barrel's centre. There the barrel's own radial flow dominates, so that direction was noise.

- **Layer changes follow the bulk of the current.** The line changes layer at a via only where the barrel takes more current than flows on past the via on the same layer, measured through a 1 mm ring around it. On the rack display's 3V3 rail, the return lines change layer 26 times instead of 34; on 9V, 23 times instead of 32. Vias at the end of a track and the loads' own ground vias are still taken. OLED2's line, which went up to the top layer at a stitching via and back down 20 mm later, now stays on the bottom pour; there, the bottom copper around the via carried about 113 mA/mm and the top 14 mA/mm.
- **Leaving a via along the densest path.** The line leaves a via where the most current crosses that ring, so between a via feeding a plane and a via draining it, it takes the straight path. In a test plane the bow dropped from 0.48 mm to 0.11 mm.
- The 9V return line of OLED8, which used to stop short, now reaches the source. Supply lines on both boards are unchanged.

## [0.1.44] - 2026-11-26

From Balazs: the point is a visually accurate picture of where the return current flows, so the designer can see where it takes big turns or passes through choke points; lines that pass through other traces, or are otherwise unreal, are unacceptable.

An audit of every drawn return line on the two real boards against the reference copper found that, on the rack display, 1201 of 2895 mm of coplanar return lay outside copper and 439 mm on other nets' traces (the SCL/SDA bus runs side by side), and 184 of 650 mm of plane return lay over no copper. Now all of it lies in copper (detours around slots run along the copper edge).

- **A coplanar return is drawn at the pour edge, just inside the pour**, on each side where the pour comes before any other conductor, instead of at a fixed distance from the trace whenever pour was anywhere within 6 mm. Each drawn point and the line to the next one are checked to lie in reference copper; the line breaks where they do not.
- **A pour behind a neighbouring trace is no coplanar reference.** The analysis used to find pour beyond the neighbour and take it; now any track, pad or via of a net without a pour on that layer stops the search, so such stretches return in the plane under them.
- **The plane return keeps to the copper.** It is drawn under the trace where there is copper there; across a hole (an antipad, another trace's clearance) it moves aside to the nearest copper, within the trace half-width plus h, keeping to one side, and breaks where there is none. It no longer folds back at the inside of a bend.

## [0.1.43] - 2026-11-26

Numbered above 0.1.42, main's version.

From Balazs, after 0.1.40 on SC0: only cyan was left, also on the top trace; there was no forward trace and nothing on the vias. The colours of 0.1.39 were right, the places were wrong. Asked what he expects, he chose: the colour of a return follows the layer of its signal trace; it is drawn where the current physically flows; the meander's return runs in the Top GND under it; the signal trace is highlighted, and so are the vias it actually passes through.

- **Return colour follows the signal trace's layer.** A Top trace's return is magenta and a Bottom trace's cyan (inner traces green and blue), wherever it flows. It used to take the colour of the copper it flows in, so on a 2-layer board almost everything returning in the Bottom GND was cyan, the Top trace's too. It is still drawn where it flows: on the trace when it runs in the other layer's copper, beside it in a pour on the trace's own layer.
- **The meander returns in the plane under it again.** 0.1.40's rule that kept a meander on the pour beside it is gone. A stretch of pour beside the trace shorter than two via reaches no longer pulls the return back up either, so SC0's whole meander returns in the Top GND under it: in through the GND via beside the meander, and out at the signal via to the Top trace's return in the Bottom GND, each drawn as a dashed hop.
- **The signal trace is drawn**, thin and white over its return, with a circle on each via it passes through from one layer to another (not on vias it only touches). It has its own line in the panel, "Signal trace and its vias", for colour, width and visibility.
- **Recognised data lines longest first** in the HF check's net list (SCL 376 mm, SDA 375 mm, SD0 152 mm, SC0 151 mm… on that board); the other signal nets follow by name.

## [0.1.42] - 2026-11-26

From Balazs, with a screenshot of the panel: the buttons are uneven.

- The panel's buttons in a row now share its width equally, so both columns line up from row to row. Before, each button was sized by its label, so "Rerun last" was narrower than "HF check" above it.

## [0.1.41] - 2026-11-26

Numbered above 0.1.40, which #20 took.

From Balazs: after an update, an overlay already on the board is not picked up and cannot be cleared.

Markers stay on the canvas when the extension is updated or reloaded, but the new instance starts with no overlay, and the EasyEDA API cannot list markers. So the panel said "Overlay: none" and disabled Clear and Hide.

- **Clear is always available** (except while a run is going). It removes every Return Path marker on the board, including ones an earlier version drew.
- **Leftover overlays are recognised:** while markers are on the canvas, the version that drew them is kept in the extension's settings. After an update or reload, the panel shows "Overlay: left by v0.1.x", and **Hide** or **Clear** removes those markers. **Rerun last** draws the overlay again. Versions before 0.1.41 did not record this, so markers they left are removed with Clear only.
- **Clear no longer depends on the instance that drew the overlay.** The instance owning the panel removes the markers itself. Before, Clear was handed to the drawing instance, and nothing happened when that instance was gone.

## [0.1.40] - 2026-11-26

Numbered above 0.1.39, main's version. First pushed as 0.1.39; renumbered after #19 took 0.1.39 and merged.

From Balazs, with a screenshot of the HF check of SC0 on a 2-layer board: the meander (on Bottom) was drawn in magenta (return on Top) with red under it, the next bump of the meander had no return at all, and dashed yellow lines ran from the meander to a GND via.

- **A meander keeps its coplanar return.** The bottom pour keeps further from a meander than from the rest of the trace, so that stretch was given the Top pour as its reference. The return then dropped through a GND via to Top and came back up through the same via, which drew the yellow hops and the magenta. A stretch on the opposite layer's pour, between two stretches with a pour beside them and shorter than twice the via reach, now keeps the pour beside it. On that board's SC0, the trace is one stretch with no hops.
- **Vias use the reference the trace actually found.** A via was judged against the opposite layer's pour on each side. Where the trace on one side returns in a pour beside it on the same layer the other side returns in (as SC0 does at its via to Top), the return does not change layer there, and the via is no longer reported. Across the two real test boards, via hops fall from 272 to 156 and warnings from 660 to 572.
- **The coplanar return is drawn along every stretch with pour beside it.** It used to be drawn only when the middle of the stretch had pour beside it, and as an offset line that folded back inside tight bends. It is now drawn along the pour edge on each side that has pour within the band, stopping where another leg of the same trace is in the way.
- **Red only where at least half the reference copper is missing.** A stretch at 62–90% coverage was drawn red like a broken return. Red now marks coverage below 50%; smaller shortfalls stay in the result list. Short bends of a coplanar trace, shorter than its keepout, are no longer judged on their own.

## [0.1.39] - 2026-11-26

From Balazs: the run folder is a basic setting, so it belongs in the menu, not the panel; the panel's Log button duplicates the menu's Show Saved Log.

- **Return Path → Run Folder...** in the menu, between Open Panel and Show Saved Log. It does what the panel's **Run folder…** button did.
- The panel's **Log…** and **Run folder…** buttons are removed. The saved log stays at **Return Path → Show Saved Log...**.
- When the run files or the log file cannot be written, the log line now points at Return Path > Run Folder.

## [0.1.38] - 2026-11-26

From Balazs, with a screenshot of the HF check speed page showing `${1} (edges ≈ ${2} ns)`: put the speed selector on the "Net to check" page after each net's length, prefilled with the usual speed for that kind of line, and give the wizard a Back button.

- **Net and speed on one page:** the HF check lists each net as `net · kind · length` followed by a speed selector. It is prefilled with the usual speed of that kind (a clock 16 MHz, I²C 400 kHz, …) and offers the kind's other usual speeds with their edge times, plus **Other speed…** with a field for a typed speed (`400k`, `12 MHz`, `115200`); OK stays disabled until the typed speed reads as one. The separate speed page is gone. Without the wizard window, the net and its speed are still asked in two system dialogs.
- **Back** in the wizard window, beside OK and Cancel, from the second question on: it returns to the previous question with the earlier answer preselected (HF check: from the driver question back to the net page; DC check: from the loads back to the source, from the currents back to the loads).
- **Placeholders filled in:** texts with `${1}`, `${2}` that had no entry in the locale files were shown with the placeholders left in. Every translated text now goes through one helper that fills them in either way, every missing text was added to `en.json` and `zh-Hans.json`, and a test checks that each text the extension translates has an entry in both.
- Pin names are read once per board read, not again for each question.

## [0.1.37] - 2026-11-26

Numbered above 0.1.36, main's version.

From Balazs, on EasyEDA Pro desktop 2.2.32.4 for macOS with 0.1.33: the log said "run files not written: allow External Interaction" although External Interaction was allowed, and no `returnpath-log.txt` existed. The run folder and the log file both came from `sys_FileSystem.getEdaPath` (marked @beta in the API types). Any failure there, and a missing write API, ended in the same message about the permission, and the error itself was dropped.

- **The real reason is logged and shown.** The log names which call is missing (`sys_FileSystem.saveFileToFileSystem` or `sys_FileSystem.getEdaPath`), says when `getEdaPath` returned an empty path or did not answer, or quotes its error. The permission is named only when the write API itself is missing. A failed write of the log file is logged with its error too. Show Saved Log and Run folder… show the same reason.
- **Run folder as the fallback.** When `getEdaPath` fails, the run files and `returnpath-log.txt` go to the Run folder chosen in the panel. With no Run folder chosen, the first run of the session asks for one; the files of that run and the log are then written there. `getEdaPath` is asked once per session, so a call that hangs costs its 2 s limit once.

## [0.1.36] - 2026-11-26

Numbered above 0.1.35, main's version. First pushed as 0.1.35; renumbered after #15 took 0.1.35 and merged.

From Balazs, after 0.1.34: the prefilled currents are fine, but he wants to enter the rail's full current and set roughly how much each component gets with small sliders.

- **Total current and share sliders** on the currents page of the wizard window:
  - a **Total current** field at the top. Typing a new total scales every load and keeps their ratios.
  - each load has a slider for its share of the total, with the share in percent and the current beside it. Moving one slider keeps the total; the other loads keep their ratios and share what is left.
  - a load's current can still be typed exactly, and the total follows.
  - **Equal** shares the total equally.
  - the values are prefilled as in 0.1.33: 100 mA per load, or the last run's currents on the same rail. Clearing the total still gives the per-amp view.
- The reply to the extension is unchanged (`U2=240mA, U3=…`), so the system-dialog fallback and saved runs work as before.

## [0.1.35] - 2026-11-26

Numbered above 0.1.34, main's version.

From Balazs, after an HF check of SC0 on a real board: he wanted to pick the net from a list with data lines first and set their speed; the red gap lines looked broken, the white band edges just traced the tracks, and the DC supply role was listed after an HF run.

- **Net picker with data types and speed.** HF check now lists the routed signal nets in the wizard window: recognised data lines first (I²C, SPI, UART, USB, I²S, SWD, SDIO, CAN, Ethernet, clocks, PWM, from the net name and the pin names), each with its kind and length, then the other signal nets. A selected track, via or pad preselects its net. The next page asks for the speed (for I²C: 100 kHz, 400 kHz, 1 MHz, 3.4 MHz, or another value), with the usual one preselected.
- **Signal line in the result.** The result names the kind and speed, the edge time, the knee frequency and the critical length, and says whether the trace is long enough to act as a transmission line. **Selected trace** asks no net or speed question and uses the usual speed of that kind of line, and says so.
- **Red only where the return is in trouble.** The red gap role used to outline every piece of uncovered band, so it wrapped the tracks in broken red lines. It now draws only along the stretches of trace whose band has too little reference copper, and the gap lines themselves. The band is also clipped to the board outline, so the edge of the board no longer counts as missing copper.
- **Band edges start hidden**, and the panel lists only the roles the last check draws (no DC supply after an HF check).
- **The legend** says that the return is drawn on the reference copper right under the trace, so it follows the trace, and that dashed hops go into vias, decaps, bridging caps and IC pins.
- **Negative rails** such as -5VF and -6V count as power nets.
- **CLI:** `--list-nets` lists the recognised data lines first with their kind and usual speed, and `--speed 400k` sets the speed for the signal line.

## [0.1.34] - 2026-11-26

Numbered above 0.1.33, main's version.

From Balazs, after 0.1.33: the HF driver question listed "OLED1 pad 10" with no pin name.

- **Pin names from the project file.** Pin names came only from the board's netlist. On boards where the netlist fails ("Export failed") or gives none, the driver question showed bare pad numbers. The extension now reads them from the project file instead (`sys_FileManager.getProjectFile`, `.epro2`): each part's device, its symbol, and the symbol's pin names. This is the same route the CLI uses. The driver question then reads "OLED1 pad 10 (SCL)", and the DC load and source checks get the names too.
  - On a real 2-layer test board, 27 parts are named this way, in about 0.1 s.
  - If the project file can't be read (EasyEDA asks for the "Download project" permission) or names no pins, later runs skip it, as they already do for the netlist.
- The CLI reads `.epro2` pin names through the same module (`@returnpath/cli/project`), so both paths share one parser.
- Tests:
  - pads named from a project file when the netlist fails;
  - no second try after the project file failed;
  - names by designator from an `.epro2`.

## [0.1.33] - 2026-11-26

Numbered above 0.1.32, main's version.

From Balazs, after 0.1.32: put a Selected trace button back where Cancel is, prefill the currents of all loads, and drop the result window now that results are in the panel.

- **Selected trace** button in the panel, where Cancel was. It runs the check that fits the selected track, via or pad: the HF check for a signal net, and for a power rail the DC check straight away (no "Open DC view?" question, rail taken from the selection). While an analysis runs, the same button reads **Cancel** and stops it.
- **Load currents, prefilled.** The currents question is now a page of its own in the wizard window, with one field per ticked load:
  - each field is prefilled with 100 mA, or with the current the last run on the same rail gave that load;
  - an **All loads** field sets every one at once;
  - a value that cannot be read is outlined in red and OK stays disabled until it is fixed;
  - clearing every field still splits 1 A equally and shows the result per amp.

  With the defaults, a DC run now reports absolute drops (mV) instead of per-amp values (mV/A). The system-dialog fallback gets the same prefilled text (`U2=100mA, U3=100mA`).
- **No result window.** A finished analysis shows its result only in the panel. The panel opens for it unless the user closed it; then a notice says the result is there.
- Tests: Selected trace on a rail and on a signal net, the prefilled currents from the last run, and clearing every field. The mock reads results from the panel instead of from the result dialog.

## [0.1.32] - 2026-11-26

Numbered above 0.1.31 on main. First opened as 0.1.29; renumbered after #12 (0.1.30) and #10 (0.1.31) merged.

From the owner, after 0.1.26: everything should work from the panel, not the menu, with an HF check button there; the wizard pages should look the same; the overlay lines should not be see-through.

- **The menu has only Open Panel..., Show Saved Log... and About....** The analyses, Rerun last, Cancel, Hide/Show, Clear and the log were already panel buttons. Set Run Folder... (0.1.27) is now the panel's **Run folder…** button. Messages that pointed at menu items now point at the panel, and About says where things are.
- **HF check button:** the panel's high-frequency button, "Selected net" until now, is labelled **HF check**, and "DC current…" became **DC check…**. HF check runs Show for Selected Net on the selected track, via or pad. When the pin names do not settle the driver, it asks for it in the wizard window. The panel's busy line and last-run label say "HF check: CLK, driver U1". The log lines and the run files keep the command name "Show for Selected Net", which the sync worker reads.
- **One wizard window for every question.** The 0.1.26 load picker became the wizard window (`iframe/wizard.html`, `src/wizard-window.ts`). It asks every question of an analysis: the DC wizard's rails, ground, source, loads and currents; Show for Selected Net's driver; and the "open the DC view instead?" question for a power net. They share one page layout: a "Step n of 5" badge, the question, then radio buttons, check boxes with select-all, a text field or nothing (a confirmation), and OK/Cancel below. The window opens with the first question, stays open between steps, and closes before the analysis runs, on Cancel or when it is closed. The system-dialog fallback (page not connected within 4 s) is unchanged, and now covers every question kind.
- **Opaque markers:** marker colours are sent with alpha 255 instead of 1. EasyEDA Pro 3.2 reads the colour channels on a 0–1 scale and clips above 1. If it reads alpha on a 0–255 scale, alpha 1 is nearly transparent. Alpha 255 is fully opaque on either scale.

## [0.1.31] - 2026-11-26

Numbered above 0.1.30, main's version.

High-frequency view, milestone 2 of `docs/hf-plan.md`: what Show for Selected Net says on two real boards, the R-Com dongle and the rack display (both 2-layer). Before this change, the non-supply nets of the two boards gave 325 slot-crossing errors, 115 isolated-copper errors and 1022 band-coverage warnings, mostly noise. Now they give 34 slot-crossing errors (35 warnings), 9 isolated-copper errors (62 warnings) and 382 band-coverage warnings, and 58 bias nets are turned away.

- **Coplanar or plane, per stretch.** A trace on a 2-layer board often runs beside its own layer's pour for part of its length and over the far-side pour for the rest. The reference is now decided every 0.25 mm along the trace: coplanar where copper of another net lies within half the core thickness beside it, plane elsewhere. A stretch changes reference only where a via of the pour's net lets the return change layers (within 2 mm, or 2× the core thickness); the drop through that via is drawn as a hop. Without such a via, the whole run keeps the reference of its longer part. This also removes the 125.62 mm "gap" on the rack display's SCL: it was a coplanar run whose bottom stretch had no pour beside it at all, and that stretch now references the pour on the other side.
- **Slot detours graded by length.** A return that detours less than 1 mm round a gap is not reported; up to 5 mm is a warning; longer stays an error. The dongle's BCLK keeps its errors (+58.0 mm and +33.9 mm, with a +3.1 mm warning). These detours are real: a bundle of bottom-layer tracks cuts the bottom GND under the top trace near U12, and there is no top pour there.
- **Band coverage weighted towards the trace.** The share of the band covered by copper is now weighted the way return current spreads (most of it within one dielectric height of the trace) instead of counting every point of ±3h the same. A coplanar trace is judged on its better side. Consecutive low segments become one finding with their extent and length, for example "Top Layer (12.3, 4.0)→(30.1, 4.0), 5 segments, 17.8 mm".
- **Islands joined to the other layer.** A break in the reference pour is a warning instead of an error when the same net's copper on the other layer bridges it: under a coplanar trace ("the return has to go down to GND on Bottom Layer through the vias that join them"), or beside the trace on its own layer for a trace over a plane.
- **Nets with no tracks** (unrouted, or joined only by pours or touching copper, such as the dongle's USB_D+) give a finding saying so instead of an uncaught "net has no tracks" error.
- **Bias nets are turned away.** A net that joins one active part only to resistors or capacitors tied to a rail (a current-reference, VCOM, reset or feedback pin) is not a signal travelling between parts. Show for Selected Net says so, as it does for supply nets ("IREF1 joins only U3 to R12, tied to GND: a bias or reference pin…").
- **Vias by position.** Via findings name the via by its position ("nearest GND via at (12.4, -3.1)") instead of its internal id. A through-hole pad is named by part and pin.
- **CLI overview of long boards.** A board much longer than it is wide (the rack display is about 350 × 12 mm) is drawn in rows stacked top to bottom, each labelled with its x range, instead of as an unreadable strip. The findings panel now sets the picture's height when it is taller than the board. The return centreline is drawn with `stroke-opacity`; with plain `opacity`, the PNG renderer crashed on copper drawn outside the picture.

## [0.1.30] - 2026-11-26

Pull request workflow: every pull request gets a numbered build, merges itself when CI passes, and main publishes a release. Numbered above 0.1.29, the highest version on the open pull requests (#10 has 0.1.28, #11 has 0.1.29).

- **Build per pull request:** the `check` job uploads the `.eext` as the artifact `easyeda-return-path_v<version><letter>`. The letter counts the builds of that version in the repository's artifacts: `a` for the first, then `b`, `c` and so on. `extension.json` keeps the plain `x.y.z` version that EasyEDA expects.
- **Merge when green:** a new `automerge` job runs after `check` passes. It calls `gh pr merge --auto --merge` with `GITHUB_TOKEN` and, where auto-merge is not available (a private repository on GitHub Free has no branch protection), merges directly with a merge commit. Drafts, pull requests from forks and pull requests that change `.github/workflows` (which `GITHUB_TOKEN` may not merge) are left for a person. A merge by `GITHUB_TOKEN` starts no push workflows, so the job then starts the Release workflow itself.
- **Release on main:** the new Release workflow (`.github/workflows/release.yml`) runs on every push to main and on request. It builds the `.eext` and publishes the GitHub Release `v<version>` with the file attached and this changelog's entry as notes. A version that already has a release is skipped.
- **Version rule:** CI now compares every pull request's version against `origin/main`, whatever branch it targets: the patch number must be above main's.
- **`npm run fetch:build -- <pr-number|main>`** (`scripts/fetch-build.mjs`): saves a pull request's newest successful CI build, or main's newest release, to `~/Downloads` under its own file name (`--out <dir>` for another folder). Builds from before this version, uploaded as `extension-eext`, are found too.

## [0.1.27] - 2026-11-26

Run files for the agent, so a cloud agent can read what a run on your machine did without screenshots or pasted logs.

- **Run files:** every Show for Selected Net, DC Return Current and Rerun Last Analysis writes two files named `return-path_<YYYYMMDD-HHMMSS>_<id>`:
  - **`.log`:** the log lines of that run alone.
  - **`.results.json`:** what the run found. It has the schema `returnpath-run/v1` and holds the version, command, status (`ok`, `cancelled`, `stopped` or `error`, with message and stack), net, board sizes, and the final report lines.
    - High-frequency runs add the driver, the analysis stats and every finding with its position, plus the marker count and the return layers.
    - DC runs add the rail, ground, source, loads, the grid, and per net the drop, bottleneck, unreached loads and solver figures.
  - A DC hand-off from Show for Selected Net stays one run.
  - Like the log file, the run files need **Allow External Interaction**. Without it, the run logs "run files not written" and nothing else changes.
- **Return Path → Set Run Folder...:** picks the folder for the run files. The default is `ReturnPath/runs` in the EasyEDA documents folder. Point it at `agent-runs/` in your clone of this repository so the sync worker picks the files up.
- **Sync worker, `npm run sync`** (`scripts/agent-sync.mjs`): runs on the machine with EasyEDA. Every 30 s it does three things:
  - **Pull:** it fast-forwards the branch it follows (`--branch <name>` to test a pull request). It skips the pull while tracked files have local changes. When code arrives, it runs `npm ci` if a `package.json` changed and `npm run build:extension`, then prints the `.eext` to import.
  - **Collect:** it copies new run files from `agent-runs/`.
  - **Push:** it pushes them to the orphan branch `agent-runs`, through a separate worktree in `.agent-runs-branch/`. `LATEST` on that branch names the newest run.

## [0.1.26] - 2026-11-26

Numbered above 0.1.25, which the HF fix takes (#8 takes 0.1.24).

From the owner's look at the DC wizard's load step: the list needs a select-all box, the parts show `={Value}` and `={Manufacturer Part}` instead of their values, and the open dropdown covers the OK button.

- **Picker window for multi-choice questions** (the loads, and the power rails when they are asked). It has a select-all box (ticked, cleared, or partly ticked to match the list) with an "n of m selected" count, a list that scrolls on its own, and OK and Cancel below it that the list cannot cover. Enter accepts and Esc cancels. Closing the window cancels the wizard, as the system dialog did. It talks to the extension over the message bus like the panel; if its page has not connected after 4 s, the question goes to the system dialog, and later questions in that editor session go there directly. The system dialog then gets a "Select all" entry at the top of its list.
- **Part names show their attribute values.** EasyEDA gives part names such as `={Value}` or `={Manufacturer Part}` that point at the part's attributes; they are now filled in from the part's attributes (and its manufacturer and supplier part numbers), so the load list reads "C1 (100nF)" and "U3 (AMS1117-3.3)". A name whose attributes are all empty is left out, so the line shows just the designator. The filled-in names also reach the rail and source guesses, which look at part names.

## [0.1.23] - 2026-11-26

High-frequency view, milestone 3 of `docs/hf-plan.md`: the loop at the driver. Until now each end of the net closed the return into the nearest pin of the same part on the reference net (usually GND). That is only half of it: when a CMOS output drives high, the current comes from its supply pin, so on a ground reference the rising edge returns through a decap into the driver's supply pin.

- **Driver question:** Show for Selected Net reads the pin names from the netlist (as DC Return Current does) and guesses the driver from them (`TX`, `MOSI`, `DOUT`, `MCO`, `OSC_OUT`… drive; `RX`, `MISO`, `DIN`… receive). When the names do not settle it, or the net is a bus driven from either end (`SDA`, `SCL`, `SWDIO`, USB data), it asks which part drives the net, with "All of them" and "None" as choices. Closing the question skips the driver loop. Rerun Last Analysis keeps the answer.
- **Driver loop:** for the driver, one finding names both edges, for example "U1 (driver): the falling edge returns into U1 pad 2 (GND); the rising edge through decap C1 into U1 pad 3 (3V3), 8.55 mm pin to cap to pin". The decap is the two-pad part between the reference net and one of the driver's supply nets that gives the shortest ground pin → cap → supply pin loop. Up to 4 mm is ok, up to 10 mm a warning, longer an error; no decap at all is an error. On a supply-net reference the roles swap. The two legs are drawn as hops, in the hop colour of the panel (yellow by default).
- **Panel:** the HF result in the Return Path panel has the driver line and the driver finding; its last-run label names the driver ("Show for Selected Net: CLK, driver U1"), and Rerun from the panel keeps it. The driver legs are hops, so the panel's hop colour and width restyle them with the others.
- **Series parts:** a net end at a resistor, ferrite or crystal with no pin on the reference net is now reported as ok ("the signal continues through R5 onto another net…") instead of a warning that the loop cannot close.
- **CLI:** `--driver U1[,U2]`. Without it the CLI prints the candidates and its guess, and uses the guess only when it is sure. `.epro2` projects now give pins their names (from the symbol of each part's device), and a project without a layer stack is read as a 1.6 mm board (1.5 mm core on two layers; 0.21 / 1.065 / 0.21 mm on four), as the extension already did, instead of 0.2 mm between all layers.
- **Fixes:** a coplanar detour no longer reports a negative extra length, and segments shorter than 0.1 mm get no band-coverage warning.

## [0.1.22] - 2026-11-26

Numbered above 0.1.21, the highest version on the open pull requests (the HF line took 0.1.19 to 0.1.21).

From the owner's run of 0.1.18: the panel opened from the menu knew nothing of the analysis just run from the menu, though analyses run from the panel worked; some lines were hard to see; lines need a show/hide control.

- **The panel shows menu runs.** EasyEDA appears to run menu actions in separate instances of the extension, which share neither memory nor a fresh view of the stored settings. The instances now keep the result, the last run, the overlay, busy state and style in step over the extension's message bus, and exactly one acts on each panel command: the panel's owner, which hands Hide/Show, Clear and redraws to the instance that drew the overlay. Each result and overlay change is also pushed to a mailbox topic, which the bus keeps until it is pulled; the panel's page pulls it and hands the newest to its owner, which takes over the result, Rerun and the drawing even when the instance that ran the analysis is gone. Hide/Show and Clear from the menu reach whichever instance holds the overlay.
- **Show/hide per line kind.** Each role in the panel (DC supply, return on top, other and inner layers, hops, gaps and bottleneck, band edges) has a checkbox; hidden roles are not drawn, and the choice is kept with the colours and widths.


## [0.1.18] - 2026-11-26

From the owner's run of 0.1.17 on the rack display: a 9V track selected, Show for Selected Net, then the DC view.

- **The selected rail is not asked for again.** With a guessed rail selected, or a rail handed over from Show for Selected Net, the wizard skips "confirm the power rails" and "rail to solve" and starts at the ground (when there is a choice) or the source.
- **"Export failed" once, not once per version.** That message most likely comes from `pcb_Net.getNetlist`. The flag that skips the netlist after it gave no pin names was tied to the extension version, so every upgrade showed the message again. It is now kept until the netlist reader itself changes.
- **Board outline.** The rack display's outline is a single rectangle polyline of type `BOARD_OUTLINE`, which the polyline API apparently does not return. The outline is now also looked for on all layers and then in the PCB's document source (`sys_FileManager.getDocumentSource`). The log says how many polylines each step found.
- **Panel.** Every analysis opens the Return Path panel unless you closed it. Results go to the panel only once its page has connected (said hello); otherwise they stay in the dialog, so a panel that cannot reach the extension never swallows a result. Open Panel reports when EasyEDA refuses to open the window, and the log records what `openIFrame` returned.


## [0.1.17] - 2026-11-26

From the first run on the rack display backup (`rack display_2026-11-23-17-52.epro2`).

- **Parts with no ground pad are no longer default loads.** On the rack display's 3V3 rail, 44 of the 55 default loads were I2C pull-ups, an LED and parts with no GND pin. With no load currents entered, the 1 A total was split equally across all of them, so the TCA9548s and OLEDs that really return current to ground got about a fifth of it. These parts are now listed under "left out: no ground pad", and the wizard still lets you tick them.
- **CLI: projects with several PCBs.** The CLI analysed the first PCB in the project; on the rack display that is an unrouted copy with 0 tracks, which gave "no copper path" for every OLED and "net has no tracks" for `$1N58`. It now picks the PCB with the most tracks and lists the others in the warning. `--pcb` still overrides. The extension is unaffected (it analyses the open PCB).


## [0.1.16] - 2026-11-26

A window that stays open, as asked: results, actions and overlay styling without going through the menu each time.

- **Return Path → Open Panel...:** a floating window (`iframe/index.html`) that does not grey out or block the editor and can be minimised. Buttons: Selected net, DC current..., Rerun last, Cancel, Hide/Show, Clear, Log.... It shows what is running, whether the overlay is shown, the last analysis, and the last result. While the panel is open, results go there instead of the modal dialog, with a short toast.
- **Colours and widths per role:** DC supply, return on the top layer, on other layers, on inner layers, hops, gaps and bottleneck, and band edges; a colour from red, yellow, green, cyan, blue, magenta and white, and a width from 1 to 10. Changes redraw the current overlay without a new analysis, are kept with the extension's settings, and the result legends name the chosen colours. Reset to defaults restores 0.1.15's scheme.
- The panel talks to the extension over its private message bus (`sys_MessageBus`); the menu items work as before.

## [0.1.15] - 2026-11-26

From 0.1.14 on the rack display: every marker was still white, and the lines looked thin and all alike. Show for Selected Net on `$1N58` (the switching node between U4 and L1) ran the high-frequency check without offering the DC view, and DC Return Current showed an "export failed" error before its first dialog.

- **Colours, the real cause:** in 0.1.10's colour check, red given on the 0–255 scale and red given on the 0–1 scale both came out red. EasyEDA Pro 3.2 reads marker colours on a 0–1 scale and clips anything above 1, so every mixed colour (amber, the grey band, orange) came out white. The alpha explanation in 0.1.11 was wrong. All markers now use colours whose channels are only 0 or 255, which read the same on either scale. DC: supply yellow, return magenta on the top layer and cyan on the others, bottleneck red. High-frequency view: return magenta on the top layer, cyan on the bottom one, green and blue on inner layers; hops dashed yellow; gaps red; ±3h band edges thin white.
- **Thicker lines:** DC supply 2 (was 1), DC return and the high-frequency return path 5 (was 3).
- **Supply and switching nodes are not signals:** Show for Selected Net now also refuses a net that connects to an inductor or ferrite bead (`L*`, `FB*`), or whose tracks are 0.8 mm or wider (median), and offers the DC view as it does for power rails. The DC wizard then ticks and preselects that net even though its name is not a rail name.
- **Netlist only once:** if the netlist gives no pin names (or the call fails, which may be the "export failed" message), later runs of the same version skip it instead of showing the error every time. Every ground pad of a load then starts a return, as before 0.1.12.

## [0.1.14] - 2026-11-26

High-frequency view (Show for Selected Net), first step: draw the return path itself. Until now the overlay showed the ±3h band, the gaps, the detours and the via links, but not where the return current runs.

- **Return path drawn:** a thick line on the reference layer under the trace, coloured by that layer (magenta on the top layer, cyan on the bottom one, green, yellow and blue on inner layers in turn). It follows the detour round a slot. For a coplanar return (2-layer boards) it runs along both pour edges beside the trace, where there is pour.
- **Hops off the plane** are dashed orange lines with a circle at the end: across a split through the bridging cap, at a signal via to the return via or decap, and at each end of the net from the signal pad to the part's pin on the reference net (ground, or the supply for a trace over a supply plane).
- **Loop closure:** one finding per net end names that pin and its distance from the signal pad, or warns that the part has no pad on the reference net.
- The ±3h band edges are thin grey (were green); gaps and band without copper stay red. The result dialog says which colour is which layer.
- CLI renders draw the return path and its hops too.

## [0.1.13] - 2026-11-26

The overlay stays temporary markers (not custom layers, for now), but can be hidden and redrawn without going through the wizard again.

- **Return Path → Hide/Show Overlay:** hides the last overlay and shows it again exactly as drawn, without a new analysis. **Clear Overlay** still removes it for good.
- **Return Path → Rerun Last Analysis:** reads the board again and repeats the last analysis: Show for Selected Net with the same net, or DC Return Current with the same rail, ground, source, loads and load currents, with no wizard. For checking a fix such as a moved or added via. The last analysis is stored with the extension's settings, so it also works after a restart. A part that no longer exists ends the rerun with a message naming it.

## [0.1.12] - 2026-11-26

From a DC run on SDA on the rack display, made with 0.1.10. The white dashed and dotted lines and the thin angled outlines in those screenshots are 0.1.10's supply dashes, other-layer return dots and density contours, which 0.1.11 already removed. Each TCA9548 started several returns.

- **Only ground pins start a return:** a load used to return its current through every pad on the ground, so a TCA9548 with A0, A1 and A2 tied to GND started four returns. Pin names are now read from the board's netlist (`pcb_Net.getNetlist`), and a part whose ground pads are all named returns only through its ground pins (GND, VSS, AGND, PGND, EP, PAD and similar). The summary lists the pins left out ("U1: A0, A1, A2 are tied to GND but carry no supply current; the return starts at GND."). Without names, or when no name matches, every ground pad still counts. The same applies at the source.
- **Signal nets in the DC view:** solving a net that is not a power rail (SDA) now warns that the view treats the source as a supply whose current the loads draw at their pins, and points to Show for Selected Net for a signal's return path.

## [0.1.11] - 2026-11-26

From 0.1.10 on the rack display: both test circles of Check Marker Colours came out red, the return still had a bundle of short lines between the OLED pin and the first via, and with many loads the thin lines criss-crossed.

- **Colours:** markers with an alpha below 1 come out white in EasyEDA Pro 3.2, and only the check circles were opaque. Every marker is now opaque, so colours show in the DC and the high-frequency overlay. Check Marker Colours is removed.
- **DC overlay colours:** supply thin amber; return thick, magenta on the top copper layer and cyan on the others, with a circle where it changes layer. No dashes or dots any more.
- **Fewer, cleaner streamlines** (extension and CLI renders): one streamline per load instead of three. They used to run side by side from the pad to the same via, which made the bundle of short lines. A streamline now ends where it comes within 0.6 mm of an earlier one on the same layer, so shared paths are drawn once and the lines form a tree. The cell staircase through narrow copper is smoothed. On the R-Com dongle's 3V3 rail this cuts the drawn segments from 849 to 132 (supply) and from 472 to 152 (GND return).
- **No density contours in the extension:** with many loads they were most of the criss-crossing thin lines. The bottleneck circle stays; the CLI renders keep the contours.

## [0.1.10] - 2026-11-26

From 0.1.8 runs on the rack display board (9V from J1 to the OLEDs). The return now reaches GND there, but the overlay was hard to read: streamlines seemed to jump around and cross traces, and outlines sat around the bends.

- **Return path by line style:** the return is thick, solid on the top copper layer and dotted on the other layers, with a circle wherever it changes layer through a via. On that board the GND return hops between the Top and Bottom pours at GND vias, because the long SC/SD traces cut the Bottom pour into strips. Drawn in one style, a Top-layer stretch looked as if it crossed Bottom traces. The supply is thin and dashed (1 mm dashes).
- **Density contours only with colour:** the thin outlines were the current-density contours (5, 15, 35 and 70 % of the peak), which mean nothing when every marker is white. They are drawn only after **Return Path → Check Marker Colours...** confirms that this client shows colours. That check draws two red circles at the board origin, one on the 0–255 RGB scale and one on the 0–1 scale, and asks which one is red. The answer is stored, and markers then use that scale (the high-frequency overlay too).
- **Source without a ground pin:** when the source has no ground pad (J1 there is a jumper between 9V and another net), the return ends at the ground pads of the nearest part on the source's other net, as before. The summary now names that part ("the return ends at the GND pads of C7, the nearest part on $1N235").
- Groups of more than 4000 markers are drawn in several calls instead of cut off at 4000.

## [0.1.9] - 2026-11-26

From a test on a second 2-layer board (rack display, 12V and 9V), where GND came out with no copper path from any load and every streamline was the supply.

- **Supply and return told apart without colour:** EasyEDA Pro 3.2 draws every indicator marker white whatever colour is passed, so the supply was indistinguishable from the return. Supply streamlines are now dashed (0.8 mm dashes, 0.6 mm gaps) and return streamlines solid. The summary says which is which.
- **A net with no connected load is reported in words:** "GND: no load has a copper path to CN1; nothing is drawn for it." replaces "drop 0.00 mV/A, bottleneck 0.000 A/mm per A on -", and no contours are drawn for it. On that board every white line was the 9V or 12V supply; no return was drawn.
- **Empty computed fills:** a pour whose computed fill decodes to nothing now falls back to its outline, with a warning. Before, it silently contributed no copper.
- **Diagnostics:** each pour is logged with its net, layer, priority, outline area and computed-fill area. When loads are not reached, the log names the source and load pads on that net (layer and position) and the pours on it.
- The cause of the missing GND copper on that board is not found yet: the R-Com dongle, with its file's pour fills served region by region as stored, still solves (+12V 48.8 mV/A, GND 1.4 mV/A). The board file and the saved log of a 0.1.9 run are needed.

## [0.1.8] - 2026-11-26

The R-Com dongle project file (`.epro2`) reproduced the freeze offline. Its causes were in the extension, not in EasyEDA.

- **Freeze:** `union()` called Clipper's two-argument overload, which rounds to 0.01 mm. EasyEDA Pro 3.2 stores and returns pour fills in units of 10 mil, so decoded as mil they were 10 times too small. One fill region of the Top GND pour, at that size and rounding, sent Clipper into an endless loop that used up all memory (the white window). `union()` now keeps 0.1 µm like the other operations.
- **Pour-fill scale:** each pour's fill is compared with its outline, and fills in 10 mil units are scaled up (logged). Before, the fills sat in a 12 × 7 mm corner of the board, which on its own explains "U4/U5 has no copper path to J3 on GND".
- **Thermal spokes:** unfilled fill entries (thermal spokes) are now stroked with their line width instead of dropped. The CLI read `fill: false` as filled.
- **DC wizard:** the rail is picked first (step 2) and its ground asked once (step 3), only when there is more than one ground. Before, a ground dialog came for every rail: 12 on this board.
- **Grounds:** nets with a prefix before GND (`48V_PGND`, `ISO_GND`) are grounds, not rails, and a rail pairs with the ground named after it (48V → 48V_PGND).
- **CLI:** reads `.epro2` projects (one `.epru` with all documents) and the object form of editor 3.2: compound ids, `use` layer flags, component `x`/`y`, prohibit types as words, nested pour fills, and object pad shapes and holes.
- What earlier versions stored about pour fills that froze is now ignored, because every one of those freezes was this bug. Otherwise both GND pours of the R-Com dongle would stay on the skip list and be computed from their outlines. Markers and the skip list now record the version that wrote them. Saved logs from older builds are no longer read for hung fetches.
- On this board, offline through the mocked API: DC +12V / GND (J3 to U4, U5, F2) takes 2.3 s; Show for Selected Net takes 1.4 s for `$1N261` and 0.4 s for `BNC1+`.

## [0.1.7] - 2026-11-26

With 0.1.5 on the R-Com dongle, EasyEDA returned every pour fill within 3 ms, but DC Return Current still froze: first while the regions of fill `0ca4da6a31655d4b` were read, then, with that fill skipped, after the fetch. Only one step of that later stretch was saved to the log, and it covered decoding and merging every fill.

- Decoding and merging each pour fill are now logged and saved before they start, with region, ring and point counts and times when they finish. The fill being decoded or merged is stored the same way as during the fetch, so a run that freezes there makes the next one skip just that fill and compute its pour from its outline.
- Decoding yields to the editor between fill regions, gives up on a fill after 10 s (its pour is then computed from its outline), and drops points that are not finite numbers.

## [0.1.6] - 2026-11-26

- A freeze while fetching a pour fill under 0.1.4 leaves that version's marker set. 0.1.5 read that marker as "skip every fill" for one run before learning which fill hung. The fill is now taken from the saved log at once, so the first run after updating skips only that fill (on the R-Com dongle, `0ca4da6a31655d4b`, which froze both DC Return Current and Show for Selected Net).

## [0.1.5] - 2026-11-26

On the R-Com dongle, fetching one computed pour fill (`0ca4da6a31655d4b`) froze EasyEDA on every run without a selection. 0.1.4 then computed all pours from their outlines for one run only, so the run after that froze again. A run that recovered this way also ended without a log line after the board read.

- A pour fill whose fetch froze the editor is now remembered (stored as `pouredIdsThatHang`) and never fetched again; only that pour is computed from its outline, and the others still come from EasyEDA. The fill being fetched is stored before each fetch. For logs from older builds, the last fetch line with no result after it names the fill. A log line now separates EasyEDA returning the fill from reading its regions, to show which one hangs.
- Keepout regions with only the "no inner plane" rule no longer cut Top and Bottom pours; they only clear inner plane layers. On a 2-layer board they used to cut holes into outline-computed pours, which can split a ground pour into islands. Each region's rules, layer and area are logged.
- DC Return Current: the selection is read before the board (selecting a trace is optional; it only preselects its net). The end of the board read, the rail guess, every wizard question and answer, and the chosen setup are now saved to the log as they happen, so a freeze between the board read and the solve shows where it happened.

## [0.1.4] - 2026-11-26

First complete runs on a real board (R-Com dongle, 2 layers): DC Return Current (+12V from J3 to U4 and U5) and Show for Selected Net (BNC1+) both finished. But the DC overlay crossed the board outline and keepouts, and the high-frequency check assumed 0.2 mm between the layers.

- Pour fills: in EasyEDA Pro (API 0.3.59) the pour-fill primitive has no `getState_Layer`, which 0.1.3 required, so every pour was computed from its outline. It is now used as is; the layer comes from its pour. Plane copper without a layer is skipped with a warning, and its plane outline is used.
- The board outline (polylines on the outline layer, else the bounding box of outline lines) and keepout regions (rules "no pours" and "no inner plane") are now read. Copper computed from pour outlines is clipped to them; until now it could spill past the board edge and through keepouts.
- Without the stackup API, a 1.6 mm board is assumed: one 1.5 mm core for 2 layers, JLCPCB's default 7628 stack for 4 layers (0.21 / 1.065 / 0.21 mm), and 0.2 mm outer prepregs with the rest split evenly for more. Until now it was 0.2 mm between every pair of layers, which made the ±3h band and via loop estimates far too small on a 2-layer board. The warning now says the stack is assumed, instead of naming an EasyEDA version.

## [0.1.3] - 2026-11-26

The 0.1.2 test got through the board read in about 0.1 s up to the pour fills. It ended with a dialog, "Error: p.getState_Layer is not a function": in this client, `pcb_PrimitivePoured.get(id)` does not return the documented primitive object.

- The result of `pcb_PrimitivePoured.get` is now accepted as the primitive, as an array holding it, or as plain state (`layer`, `pourFills`, …). A fill region's `path` may be a complex-polygon object or already its source.
- The first result's shape (type and keys) is logged, so an unexpected form can be supported from the log alone.
- Any failure while fetching pour fills now falls back to fills computed from pour outlines, with a warning; it no longer ends the run. A pour fill that cannot be decoded is skipped the same way.

## [0.1.2] - 2026-11-26

The saved log of the first 0.1.1 test (DC Return Current on the R-Com dongle board) ended at `read board: pcb_PrimitivePoured.getAll…`. EasyEDA froze inside that call, which returns the pour fills EasyEDA has computed. The 60 s limit never fired, so the editor itself was blocked, not just slow to answer. The same log showed 34 copper layers on that board.

- Computed pour fills are fetched one at a time (`getAllPrimitiveId`, then `get` per fill). Each fetch is logged before it is made, along with its size and time.
- If one fetch takes over 3 s, or all of them over 20 s, the remaining pours are computed from their outlines instead (clearances approximated), with a warning.
- A marker is stored while fetching. If the next run finds it still set, the editor hung there, so that run skips the fetch and computes every pour from its outline. A saved log from 0.1.1 that ends in `pcb_PrimitivePoured.getAll…` counts the same, so the next run after that freeze does not try again.
- Stackup: `pcb_Layer.getStackup` is not in this EasyEDA version, and the fallback `getAllLayers` lists all 32 possible inner layers. Only layers in use are kept now: `layerStatus` not "not used", and within `getTheNumberOfCopperLayers()`.

## [0.1.1] - 2026-11-26

Everything since 0.1.0. The test builds handed out as `_v0.3.0`, `_v0.4.0` and `_v0.5.0` were numbered wrongly (the minor number went up instead of the patch number); they are earlier states of this version.

### API call logging and time limits (test build 0.5.0)

In the third test the log stopped at `read board…` on a signal net (BNC1+), with nothing after it. The log does not say whether that was 0.3.0, whose board read froze right there, or 0.4.0, where only waiting API calls come next (saving the log, then `pcb_Layer.getStackup`). A call that never answers stalls a run silently.

- Every API call of the board read is logged, and the log saved, before it is made (`read board: pcb_PrimitivePoured.getAll…`), so the last line names the call the editor hung in.
- Every API call has a time limit: 60 s per board-read call, 20 s per component's pins (that component's pads are then left out, with a warning), 15 s for the stackup (then the layer list is used, as on older EasyEDA versions). Running out ends the run with a dialog naming the call.
- Saving the log is limited to 2 s per write; a write that does not answer switches that destination off with a warning instead of holding up the run. The stored log is now one string instead of a list.
- Each run starts with the version in its first log line (`Show for Selected Net: BNC1+ (v0.1.1)`).
- Progress is logged every 2 s while component pins are read.

### Saved log and non-blocking board read (test build 0.4.0)

The editor still froze and went white in a second test, which also took the log panel with it.

- The log now survives a freeze or crash. Every line is also kept in the extension's stored settings (last 1000 lines, timestamped); after reopening EasyEDA Pro, **Return Path → Show Saved Log...** shows the end of it and can save it as a file. With **Allow External Interaction** enabled for the extension (Advanced → Extension Manager → Installed), the log is also written to `ReturnPath/returnpath-log.txt` in the EasyEDA documents folder. The log is saved before every step that could block, so the last line names the step that hung.
- Power and ground nets are turned away by name before the board is read, so Show for Selected Net on such a net no longer reads the whole board first.
- Reading the board no longer blocks the editor for long: it yields between primitive groups and logs counts and times for each. Pour and plane copper is merged once per pour or plane instead of piece by piece (which grew quadratically on large planes), plane islands are matched to plane partitions by bounding box and a point test before falling back to polygon intersection, and holes are assigned to islands with a bounding-box prefilter.

### Freeze fix, 2-layer boards and diagnostics (test build 0.3.0)

Fixes the UI freeze from the first test in EasyEDA Pro (selecting a power net, then Return Path → Show for Selected Net).

- Analyses no longer block the editor: they run in ~30 ms slices with a progress bar. Closing the bar, the new **Cancel Running Analysis** menu item, or **Clear Overlay** stops a run. Runs stop with a message after 60 s (high-frequency) or 120 s (DC).
- The high-frequency check is much faster on large nets (a 600-segment net over a slotted plane: 108 s → 3.75 s). Nets over 4000 segments, or reference copper over 500 000 vertices, are refused up front; a detour too complex to trace becomes a warning.
- Ground nets, power rails and plane nets are no longer run through **Show for Selected Net**: a dialog explains why and offers the DC view with the rail preselected. The CLI refuses them unless `--force` is given.
- 2-layer boards: the reference is the opposite layer's pour, or a pour on the trace's own layer (coplanar return) when it is closer than half the board thickness or the opposite layer has none.
- Diagnostics: every phase is logged to the EasyEDA log panel (bottom panel, shortcut S, Log tab) with timings and sizes, prefixed `[ReturnPath]`. Errors are logged with their stack and shown in a dialog. The extension README explains how to open developer tools in the desktop client.
- CLI: `--verbose` prints time per phase; dielectric thickness units are guessed from the total board thickness (a single 1.5 mm core was read as mil); new synthetic 2-layer boards (`npm run demo:2layer`).

### DC return current

- **DC Return Current...**: a wizard guesses the power rails, their grounds, the source and the loads, then solves the rail and its ground on the rasterised copper and draws streamlines and colour-binned current-density contours. Also in the CLI (`--list-rails`, `--dc`).
- The build Balazs first tested in EasyEDA Pro had this, still labelled 0.1.0.

## [0.1.0] - 2026-11-25

- First version: high-frequency return-path overlay for the selected net (reference copper, ±3h coverage, slot and split crossings with geodesic detours, return vias and decaps at layer changes), the EasyEDA Pro extension and the offline CLI.
