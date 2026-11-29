# Release Notes

## Browser Edition (0.13.0)

Standalone single-file offline browser workbench (`1H-NMR-Go.html`) for Bruker 1D ¹H NMR spectra — no installation required.

- **Try online:** https://pi-home-laboratory.ngrok.app/nmr/?lng=en
- **Run offline:** Download `1H-NMR-Go.html` and `1H-NMR-Go.html.sha256` from GitHub Releases and double-click the HTML file in any modern desktop browser.
- **Zero uploads:** Enforced by strict offline CSP (`default-src 'none'; connect-src 'none'`) with an embedded DejaVu Sans print font and third-party license notices.
- **Features:** Bruker ZIP (including drag-and-drop) and experiment folder import, read-only import of existing Bruker integrals/peaks and desktop markup, Web Worker FID FFT, live PH0/PH1 sliders and draggable pivot phasing, quiet-range baseline correction, signed full-resolution integrals with H normalization, peak picking with live ghost snapping and `0 ppm` calibration, HiDPI pixel-snapped plot rendering, and a single-page vector A4 landscape **Print / PDF** studio (`Fit` / `100%` / `150%`).
- **Scope:** Source files are read-only; edits stay local to the browser tab with Print / PDF output (no write-back to Bruker folders).
- **Desktop continuity:** The verified Windows 11 x64 desktop build (`NMR-go-0.12.0-windows-x64.zip`) is unchanged and remains available on the [v0.12.0 release](https://github.com/AlexNovich/1H-NMR-Go/releases/tag/v0.12.0).

Build ID: `ec7b308427b52e99` · SHA-256: `f0eabcc16a3ebcaa4b9ef83852b92cd65dce7193be9e64e6156e70f4ea83c36a`.

---

## NMR-go 0.12.0

First public release for Windows 11 x64. NMR-go opens Bruker 1D proton experiments
from ZIP archives or folders and runs offline.

Open processed data or process a raw FID, preview phase and baseline changes,
integrate signals, pick peaks with clicks or a rectangle, and export a vector PDF.
Use Save annotations to store integrals and peaks in the selected processed spectrum.

To start, download the complete Windows x64 ZIP from GitHub Releases, extract it,
and run `NMR-go.exe`. Try the anonymized Bruker example linked from the README.
