# Return Path Visualizer

See where the return current of a signal actually flows on your PCB, and what is making its loop bigger than it needs to be.

Every signal needs a way back to its source. At high frequency the return current follows the path of least loop area: in the ground plane right under the trace, if the copper lets it. Where the plane is cut, a trace changes layer far from a ground via, or the reference copper runs out, the return has to detour. The loop grows, and with it radiated emission and crosstalk. This extension finds that path on your board, draws it, and scores each net.

It works on the open PCB in EasyEDA Pro and never changes your design: everything it draws is a temporary overlay.

## Requirements

- EasyEDA Pro 4.1.93 or later (desktop client or browser).
- A board with its pours filled. Rebuild the copper pours before a check, because unfilled pours are read as their outline.

## Getting started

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
  - how the loop closes at each end (the driver's ground pin, and for push-pull outputs its supply pin and decoupling capacitor).
- What the speed means for that trace: how high its spectrum reaches and whether the trace is long enough to behave as a transmission line.

**Try fixes (slower)**: tick this box in the panel and, for a net below Good, the extension tries a fix for each of its largest deductions on a copy of the board (a ground via beside a signal via, or ground copper filled in under the trace, naming up to four tracks to move) and scores the net again. Each fix is listed with the score it would give, for example `Fix: add a GND via at (12.1, -38.4), 1.4 mm from the signal via → 70/100 (+35)`, along with the score with all of them. Your board is not changed. Each fix tried is another full solve, so a check takes two to five times longer.

### DC check (power rails)

For power rails. A short wizard asks which rail and ground to solve, confirms the source and the loads, and takes the load currents (a total current shared between the loads, or a value per load). It then solves the rail and its ground and shows:

- the voltage drop from the source to each load;
- one current streamline per load, supply and return;
- the bottleneck, and any track, pour neck or via narrower than IPC-2221 allows for its current at a 10 °C rise;
- a **return score**: ground offset between parts that exchange signals, how well each load's switching current can return under its supply route, and how much the rail's ground current disturbs the returns of nets you checked before.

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

Some things the board cannot tell: what a net is for, its exact speed, which part drives it, a rail's voltage and load currents. The extension remembers what you enter in the checks for each project. You can also keep this in a CSV file: **Return Path → Save Board Info...** exports it, and **Return Path → Load Board Info...** imports it (it shows the format and offers a template first). The checks then use it without asking.

## Limits

- Very large nets (more than 4000 track segments) and very large copper areas are refused instead of freezing the editor. A check can be cancelled at any time, and each net has a 60 second budget (120 seconds for a DC solve).
- Every via is treated as a through-hole via.
- Pour fills must be up to date (rebuild the pours first). Keepout regions are not read.
- Pin names (used to find ground and supply pins and to recognise protocols) come from the netlist or the project file. Without them the extension relies on part names, designators and net names, and may ask you to pick the driver.
- The analysis is a geometric model of where the return current flows, not a field solver. Use it to find and compare layout problems, not to predict emission levels.

## Problems

If the editor freezes or a check fails, reopen EasyEDA Pro and choose **Return Path → Show Saved Log...**. It shows the last steps (the last line names the step that hung) and can save the full log to a file. Please attach it to a report at https://github.com/rbhun/easyeda-return-path/issues.

## For developers and AI agents

The extension also answers commands from other extensions and AI agents over EasyEDA's extension message bus (list nets, run checks, read results), without editing the PCB. The developer guide, with the command reference and build instructions, is at https://github.com/rbhun/easyeda-return-path/blob/main/packages/extension/DEVELOPER.md.

## License

Apache-2.0. Third-party licenses are in `THIRD_PARTY_NOTICES.txt`.
