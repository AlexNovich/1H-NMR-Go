# 1H-NMR-Go — Browser Edition

Single-file offline browser workbench for Bruker 1D ¹H NMR spectra.

- **Try online:** https://pi-home-laboratory.ngrok.app/nmr/?lng=en
- **Offline download:** Download `1H-NMR-Go.html` (and verify with `1H-NMR-Go.html.sha256`) from [GitHub Releases](https://github.com/AlexNovich/1H-NMR-Go/releases), then double-click the file to open it in a desktop browser. No installation or internet connection is required after download.

## Workflow

1. **Open a spectrum:** Click **Open ZIP** (or drag and drop a Bruker `.zip` archive onto the window), or click **Open folder** to select an experiment folder containing `acqus`. When multiple experiments or processing numbers exist, choose one from the table. Existing Bruker integrals and peaks are imported automatically.
2. **Inspect and process:** Navigate with **Zoom** (`Z`), **Pan** (`P` or `Ctrl+Drag`), mouse wheel (`Y` scale), `Ctrl+Wheel` (`ppm` zoom), and `Shift+Wheel` (horizontal pan). Use the right-hand inspector for **Integrals** (`I`), **Peaks** (`K` and `0 ppm` referencing), **Process** (`FID`, `Phase` with live sliders and draggable pivot line, and `Baseline`), **View**, and **Details**.
3. **Print or save vector PDF:** Click **Print / PDF** to inspect the exact A4 landscape sheet (`Fit` / `100%` / `150%`), edit the header caption, and click **Print or save as PDF**. Choose **A4 landscape**, **100% scale**, and turn off browser headers and footers.

All spectrum processing runs locally inside the browser tab with zero uploads (`Content-Security-Policy: default-src 'none'; connect-src 'none'`). Source files are read-only and edits stay in the current tab; browser edition focuses on inspection, processing, and vector A4 print/PDF without writing back to Bruker folders. Use **Help** to view shortcuts, licenses, and the exact build ID.

## Build from source

From the `browser/` directory, install the locked dependencies with Node 24:

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

Prepare the repository's Python environment from the platform lock under `requirements/`, point `NMR_FONT_PYTHON` to that Python executable (used to embed the reviewed DejaVu Sans print font and metrics), and run:

```sh
npm run typecheck
npm test
npm run build
npm run verify:artifact
```

The built single-file application is written to `browser/dist/1H-NMR-Go.html`.
