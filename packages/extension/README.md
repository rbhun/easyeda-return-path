# Return Path Visualizer

See where the return current of a signal actually flows on your PCB, and what is making its loop bigger than it needs to be.

Every signal needs a way back to its source. At high frequency the return current follows the path of least loop area: in the ground plane right under the trace, if the copper lets it. Where the plane is cut, a trace changes layer far from a ground via, or the reference copper runs out, the return has to detour. The loop grows, and with it radiated emission and crosstalk. This extension finds that path on your board, draws it, and scores each net.

It works on the open PCB in EasyEDA Pro and never changes your design: everything it draws is a temporary overlay.

## Demo

**HF check of a signal.** An I²C clock on a 12-display rack board: pick the trace, confirm the driver, and read the score with the cause of every lost point.

![HF check of an I²C clock on a dense two-layer board, with the score, the findings and the return current drawn on the board](images/demo-hf.gif)

**DC check of a power rail.** The 3V3 rail of the same board: confirm the rail, the regulator and the 17 loads, enter their currents, and read the rail score, the voltage drop to every load and the tracks too narrow for their current.

![DC check of the 3V3 rail: the wizard steps, the rail score with the voltage drop to every load, the narrow-track warnings and the current drawn on the board](images/demo-dc.gif)

The recordings were made in EasyEDA Pro 4.1.128, which draws the overlay in white whatever colours are set in the panel.

## Features

- **HF check** for signal nets: draws the return current path through the ground copper, scores the net out of 100, and lists what enlarges its loop (detours round cuts and gaps, layer changes far from a ground via, missing reference copper, no ground path at all, how the loop closes at each end).
- **Try fixes**: for a net below Good, tries a ground via or a ground fill on a copy of the board and shows the score each fix would give.
- **DC check** for power rails: voltage drop to each load, current paths, the choke, and tracks, pour necks and vias too narrow for their current (IPC-2221), with a rail score against each load's tolerance and a score for how the rail's current returns.
- **Temporary overlay** on the board, coloured by layer, with each part shown or hidden from the panel. Your design is never changed.
- **Board info**: remembers or imports (CSV) what each net is, its speed, driver and receivers, the supply pin and decap that close its loop, and each rail's loads and their tolerance.
- **Commands for AI agents and other extensions** over EasyEDA's extension message bus.

## Requirements

- EasyEDA Pro 4.1.93 or later (desktop client or browser).
- A board with its pours filled. Rebuild the copper pours before a check, because unfilled pours are read as their outline.

## Usage

1. Open a PCB and choose **Return Path → Open Panel...** in the top menu. The panel stays open beside the editor while you work.
2. Select a track, via or pad of the net you want to check and press **Selected trace**. Or press **HF check** to pick nets from a list.
3. Read the score and findings in the panel. The return path is drawn on the board.
4. Change the layout (add a ground via, close a cut in the plane, move a track), then press **Rerun last** to see the effect.

## The checks

### HF check (signal nets)

For signal nets such as I²C, SPI, UART, USB, SWD, clocks and GPIO lines. The list shows the routed signal nets, recognised data lines first, each with its kind, length and a speed. The speed is prefilled with the usual speed of that kind of line; change it if yours is different (`400k`, `12 MHz`, `115200`). The speed sets how fast the edges are and so how much each problem matters.

When you check more than ten nets at once you can choose **Scores only** (fast, ranks the nets, no drawing; press **Trace** on a score to draw that net) or a **Full check**.

The result shows:

- **Score** out of 100: **Good** at 90 and above, **Fair** from 70, **Needs work** below that. Each finding costs points in proportion to how much it enlarges the loop at the net's speed, and the deductions are listed largest first.
- **Findings**, for example:
  - the return leaves the trace to detour round a cut or gap in the plane, with the extra loop area;
  - the trace changes layer and the nearest ground via is far away, so the return has to walk to it;
  - stretches where there is less reference copper under the trace than it needs;
  - no ground path at all under part of the trace (separate ground islands, or ground that stops short);
  - how the loop closes at each end (the driver's ground pin, and for push-pull outputs its supply pin and decoupling capacitor);
  - a narrow spot in the ground that the return shares with another net you checked before. It depends on which nets were checked, so the net's score without it is shown too.
- What the speed means for that trace: how high its spectrum reaches and whether the trace is long enough to behave as a transmission line.

**Try fixes (slower)**: tick this box in the panel and, for a net below Good, the extension tries a fix for each of its largest deductions on a copy of the board (a ground via beside a signal via, or ground copper filled in under the trace, naming up to four tracks to move) and scores the net again. Each fix is listed with the score it would give, for example `Fix: add a GND via at (12.1, -38.4), 1.4 mm from the signal via → 70/100 (+35)`, along with the score with all of them. Your board is not changed. Each fix tried is another full solve, so a check takes two to five times longer.

### DC check (power rails)

For power rails. A short wizard asks which rail and ground to solve, confirms the source and the loads, and takes the load currents (a total current shared between the loads, or a value per load). It then solves the rail and its ground and reports:

- **Voltage drop.** The voltage lost in the copper from the source to each load, on the supply side and the ground side, with the largest first. Compare it with what your loads can tolerate; the extension reports the drop but does not judge it.
- **Current paths.** One streamline per load showing where that load's current flows, supply and return, coloured by layer, with a circle where it changes layer.
- **Choke (bottleneck).** The point where the current is most crowded, away from the pads and vias where crowding is expected. It is marked with a red circle. When it is in a pour, the extension measures the width of the neck across the flow and the current through it.
- **Current against copper width.** Every track, pour neck and via that carries more than 20 mA is checked against IPC-2221 for a 10 °C temperature rise. A track or neck is reported when it is narrower than about 85% of the width IPC-2221 needs for its current. A via is reported when its current is more than 1.25 times what its barrel allows. Each warning gives the width, the current, and the width or current IPC-2221 allows, worst first.
- **Rail score.** Each load's voltage drop, supply plus ground side, against the tolerance you give it in the board info: up to half is fine, up to all of it a warning, beyond it an error. Every track, neck or via too narrow for its current is a warning. Without a tolerance the drop is reported but not scored.
- **Return score.** Ground offset between parts that exchange signals, how well each load's switching current can return under its supply route, and how much the rail's ground current disturbs the returns of nets you checked before.

Without load currents, drops and currents are given per amp of total load.

If you pick a ground net or power rail for an HF check, it explains why that does not fit and offers the DC check for that rail instead.

## Reading the drawing

- **Return current**: magenta on the top layer, cyan on the bottom layer, blue on inner layers.
- **Signal (forward current)**: yellow on the top layer, green on the other layers, with a circle at each via.
- **White lines** either side of the trace bound the band in the plane that carries half the return current. A wider band that holds about 80% can be shown from the panel.
- **Red marks**: detours round cuts and gaps, stretches short of reference copper, and the DC bottleneck.
- **Dashed white**: the return hopping through a part (a decoupling cap, a bridging cap).

In the panel you can show or hide each of these and set its colour and line width. **Hide**/**Show** toggles the whole drawing, and **Clear** removes every result and every marker.

## Panel buttons

| Button | What it does |
| --- | --- |
| **HF check** | Check one or more signal nets, picked from a list. |
| **DC check** | Solve a power rail and its ground. |
| **Selected trace** | Check whatever is selected: signal nets get the HF check at their usual speed, a power rail gets the DC check. While a check runs this button reads **Cancel**. |
| **Rerun last** | Read the board again and repeat the last check with the same settings. Works after a restart too. |
| **Hide** / **Show** | Hide the drawing or show it again. |
| **Clear** | Remove every result and every marker on the board. |
| **Try fixes (slower)** | Also try fixes for nets below Good and score them (see above). |

## Board info (optional)

Some things the board cannot tell: what a net is for, its exact speed, which part and pin drive it, which parts receive it, whether the driver is push-pull or open-drain and how fast its edges are, which supply pin and decoupling capacitor close its loop, and for a rail its voltage, its loads, their currents and how much drop each tolerates. Anything left empty is guessed from the board, and the result says which values were given and which were guessed. The extension remembers what you enter in the checks for each project. You can also keep this in a CSV file: **Return Path → Save Board Info...** exports it, and **Return Path → Load Board Info...** imports it (it shows the format and offers a template first). The checks then use it without asking.

## Limits

- Results are kept per board. When the board changes (nets, tracks, vias, pads or pours), stored results of the old version are dropped, and so are results of nets that are no longer on the board.

- Very large nets (more than 4000 track segments) and very large copper areas are refused instead of freezing the editor. A check can be cancelled at any time, and each net has a 60 second budget (120 seconds for a DC solve).
- Every via is treated as a through-hole via.
- Pour fills must be up to date (rebuild the pours first). Keepout regions are not read.
- Pin names (used to find ground and supply pins and to recognise protocols) come from the netlist or the project file. Without them the extension relies on part names, designators and net names, and may ask you to pick the driver.
- The analysis is a geometric model of where the return current flows, not a field solver. Use it to find and compare layout problems, not to predict emission levels.

## Tested on real boards

Besides its own test boards, the checks are run on public EasyEDA Pro projects found on GitHub, to catch what the test boards do not: 13 routed boards with 478 signal nets, then 82 more with about 2,100 nets checked. Each run looks for checks that crash, freeze or do not finish, and for results that contradict the board, such as a trace that ends on a pad of another net or a net scored Good whose return detours round a cut. What they found is fixed: returns that scored 100 while going tens of millimetres round a cut in the ground (0.1.142), and a way of storing a plane's outline that froze the analysis (0.1.144). Very large boards, such as PC mainboards with about 1,000 signal nets, are refused by the size limits instead of freezing.

## Problems

If the editor freezes or a check fails, reopen EasyEDA Pro and choose **Return Path → Show Saved Log...**. It shows the last steps (the last line names the step that hung) and can save the full log to a file. Please attach it to a report at https://github.com/rbhun/easyeda-return-path/issues.

## How the solver works

**HF check.** The ground copper on every layer (poured fills, ground tracks and ground pads) is turned into a grid of 3 mil (0.076 mm) cells. Cells without ground copper cannot be crossed. The return can change layer only at a ground via or a through-hole ground pad that touches ground on both layers.

The solver then searches this grid for the path of least loop area, from the driving part's ground pin to the far end of the trace. Each step costs a little plus d/h, where d is the distance from the signal trace and h is the dielectric height to that plane (read from the stackup). Following the trace is almost free, and every shortcut or detour pays for the area it encloses. The result is one line: where the bulk of the return current flows.

Where the line leaves the trace, the extra area decides what is reported. Detours under h² are drawn back onto the trace. From h² up to 9h² they are kept, and at 9h² and above they are flagged as a cut with their area. The return current spreads beside the line as (2/π)·atan(d/h), so half of it lies within ±h and about 80% within ±3h. Those are the bands drawn either side of the trace.

The net is then graded on five things:

- **deviation**: loop area added where the return leaves the trace;
- **transitions**: layer changes where the nearest ground via is far from the signal via;
- **closure**: how the loop closes at each end (the driver's ground pin, and for push-pull outputs its supply pin and decoupling capacitor);
- **chokes**: stretches with less reference copper under the trace than the return needs;
- **unreached**: parts of the trace where no ground path exists at all.

Each finding becomes a penalty weighted by the net's edge speed (faster edges reach higher frequencies, so the same loop costs more). The score is 100 / (1 + total penalty).

Every finding counts. A finding on the same copper as one of these terms takes that term's grade; any other error costs 0.5 and any other warning 0.1, before the edge weight (fast 3, normal 1, slow 0.5). A layer change whose walk to the ground via encloses 9h² or more is at least a warning. The result lists each finding with the points it cost, and **Good** means 90 or more, **Fair** 70 to 89, **Needs work** below 70.

Each DC rail is scored the same way: a load whose voltage drop (supply plus ground side) is over half its tolerance is a warning, over all of it an error, and every track, neck or via too narrow for its current is a warning. Give each load's tolerance in the board info (`tolerance` column: `5%`, `0.05` or `150mV`); without it the drop is reported but not scored.

**DC check.** The rail's copper and its ground copper are rasterised, layer by layer, into a resistor network. Each cell is joined to its neighbours by the sheet conductance of its layer's copper (conductivity × thickness, from the stackup; 35 µm outer and 17.5 µm inner by default), and via and plated-hole barrels join the layers. The source pads are held at 0 V and each load pad draws its current (or returns it, on the ground side). The network is solved with a preconditioned conjugate-gradient solver, which gives the voltage at every cell and the current density everywhere.

- The **drop** is the voltage at each load's pads relative to the source.
- The **choke** is the cell with the highest current density, ignoring the crowding next to pads and vias.
- **Streamlines** are traced from each load solved on its own, so one load's current does not bend another's line.
- **Widths** use the IPC-2221 chart formula, I = k · ΔT^0.44 · A^0.725, with A the copper cross-section in mil², ΔT = 10 °C, and k = 0.048 on outer layers or 0.024 on inner layers. A track's current is the median, along its middle, of the current density in the track's direction, times its width. A track narrower than eight grid cells is carried by the cells its centreline passes through, weighted so that its resistance is right at any angle. A via barrel's cross-section uses an assumed plating thickness of 25 µm.

## Commands for AI agents and other extensions

The extension serves eleven commands on EasyEDA's public extension message bus (`eda.sys_MessageBus.rpcCallPublic`). They work from another extension or from an AI agent through an EasyEDA MCP bridge such as [easyeda-mcp-pro](https://github.com/oaslananka/easyeda-mcp-pro) (its `easyeda_extension_call` tool).

None of them edit copper, nets or the undo history. Settings go to the extension's own storage, and drawings are temporary markers. Lengths and coordinates are in millimetres. Every reply is plain JSON, either `{ "ok": true, "data": … }` or `{ "ok": false, "error": "…" }`.

| Command | What it does |
| --- | --- |
| `mcp.rcp.info` | Version, open PCB, copper layers and stackup, default rules, and the list of commands. |
| `mcp.rcp.listNets` | The board's nets, page by page: tracks, vias, layers, length, and whether each is power, ground or poured (power and ground left out unless asked). |
| `mcp.rcp.checkNet` | Quick geometry check of one net: split crossings, voids or missing reference plane under it, running near a plane edge, reference net changes, and layer changes without a nearby return via. |
| `mcp.rcp.probeCopper` | Which nets' copper is at a point on a layer (tracks, pours, fills). |
| `mcp.rcp.showFindings` | Draw given findings on the board as markers, optionally zooming to them. |
| `mcp.rcp.clearMarkers` | Remove every Return Path marker. |
| `mcp.rcp.getConfig` | Read board info, rules, HF and DC defaults, overlay style, last run and any running job. |
| `mcp.rcp.setConfig` | Update those settings (merge or replace). |
| `mcp.rcp.startAnalysis` | Start a full HF check (`kind: "hf"`, net, speed, drivers) or DC check (`kind: "dc"`, rail, ground, source, loads and currents). Returns the result if it finishes within `waitMs`, otherwise a job to poll. A `requestId` makes retries safe. |
| `mcp.rcp.getAnalysis` | Poll a job (with optional long-poll) or list recent jobs. |
| `mcp.rcp.cancelAnalysis` | Stop a running job. |

For example, a full HF check of one net:

```json
{ "topic": "mcp.rcp.startAnalysis", "message": { "kind": "hf", "net": "USB_DP", "requestId": "hf-usb-dp-1", "waitMs": 15000 } }
```

Request and reply fields, bridge setup and the build are in the developer guide: https://github.com/rbhun/easyeda-return-path/blob/main/packages/extension/DEVELOPER.md.

## Contributing

The source is on GitHub: https://github.com/rbhun/easyeda-return-path. Issues, boards where the result looks wrong, and pull requests are welcome. CONTRIBUTING.md in the repository explains how to build the extension, run the tests and the offline analysis, and send a change.

## License

Apache-2.0. Third-party licenses are in `THIRD_PARTY_NOTICES.txt`.
