# EasyEDA Pro: `generateIndicatorMarkers` ignores the colour, every marker draws white

**Product:** EasyEDA Pro 4.1.105 (desktop, macOS), PCB editor, extension API
**API:** `eda.dmt_EditorControl.generateIndicatorMarkers(markers, color, lineWidth, zoom, tabId)`

## What happens

Indicator markers that an extension creates on a PCB tab always draw **white**, whatever colour is passed. The `lineWidth` argument works: changing it visibly changes the line thickness. So the call itself succeeds and is read; only the colour is lost. The markers go on the indicator layer (layer 1002).

## Steps to reproduce

1. Open any PCB in EasyEDA Pro 4.1.105.
2. From an extension, run:

   ```js
   const tabId = /* the focused PCB tab id */;
   const red = { r: 255, g: 0, b: 0, alpha: 1 };   // the format in the API example
   await eda.dmt_EditorControl.generateIndicatorMarkers(
     [/* any line or polyline marker */], red, 5, false, tabId);
   ```

3. The marker is drawn 5 units wide, as asked, but it is white, not red.

## Colour encodings tried (all draw white)

Over several releases of our extension, we sent the colour as a fresh plain object each time, never a reused or proxied one:

| Encoding | Example (red) | Result |
| --- | --- | --- |
| RGB 0–255, alpha 1 (as in the API example) | `{ r: 255, g: 0, b: 0, alpha: 1 }` | white |
| RGB 0–255, alpha 255 | `{ r: 255, g: 0, b: 0, alpha: 255 }` | white |
| RGB 0–1, alpha 1 | `{ r: 1, g: 0, b: 0, alpha: 1 }` | white |
| Mixed channels (e.g. amber, grey) on either scale | `{ r: 255, g: 191, b: 0, alpha: 1 }` | white |

Every colour (red, green, blue, yellow, cyan, magenta) comes out white. Line width changes still apply in every case.

## Expected

The marker is drawn in the colour passed, as in the API example.

## Questions

- Which colour format does `generateIndicatorMarkers` expect in 4.1.x?
- Is the colour on indicator layer 1002 overridden by a theme or layer setting? If so, can an extension set it?

## Context

We use these markers in a PCB analysis extension to draw return-current paths per layer. Without colour, every role looks the same, and for now we tell them apart by line width and dashes.
