# 1H-NMR-Go

NMR-go is an offline desktop and browser app for working with Bruker ¹H NMR spectra. Open a ZIP or
experiment folder, check the spectrum, process a raw FID, integrate signals, pick peaks, and print or
export a vector A4 PDF. Created by Alexander Novichkov for everyday work at the chemistry bench.

![NMR-go showing an enlarged spectrum with integrals, peak labels and the Peaks table](docs/example-workbench.png)

## Get started

- **Browser Edition (no install).** Try it directly at [pi-home-laboratory.ngrok.app/nmr/?lng=en](https://pi-home-laboratory.ngrok.app/nmr/?lng=en), or download the standalone single-file `1H-NMR-Go.html` from [Releases](https://github.com/AlexNovich/1H-NMR-Go/releases) and double-click it to run completely offline in any modern desktop browser. See [browser/README.md](browser/README.md) for usage and building from source.
- **Windows 11 x64.** Download the Windows ZIP from [Releases](https://github.com/AlexNovich/1H-NMR-Go/releases), extract the whole archive, and open `NMR-go.exe`. Keep the `_internal` folder beside it.
- **Linux.** Follow the [installation guide](docs/LINUX.md) to run the desktop app from source.

Spectrum processing takes place locally on your device — spectrum files are never uploaded. Both desktop and browser editions work offline.

## Try it with a spectrum

Download [this Bruker 1H-NMR example](examples/bruker-1h-example.zip), then open it in the browser edition (**Open ZIP** or drag and drop the archive onto the window) or choose **File → Open ZIP** in the desktop app. The screenshots on this page use that same real measurement. Try zooming into a crowded region and dragging a rectangle in **Pick Peaks** to label the maxima.

![Full proton spectrum from the example ZIP](docs/example-spectrum.png)

NMR-go can display Bruker-processed data or process a raw FID. You can preview phase and baseline corrections, integrate signals, pick peaks, and print or save the current view as a vector A4 PDF.

In the desktop app, **Save annotations** writes peaks and integrals back to processed Bruker data (if the input is a ZIP, NMR-go asks where to save an extracted copy; see [annotation saving and recovery](docs/ANNOTATION_SAVE.md)). The Browser Edition treats source files as read-only and focuses on inspection, local processing, and vector A4 print/PDF without saving back to Bruker folders.

## License and support

The application source (desktop and browser edition) and its documentation are under the [MIT License](LICENSE).
The example and screenshots are provided for trying the app. You may share the
complete official Windows ZIP under the [binary distribution terms](TERMS.md).
Third-party notices accompany both the Windows package and the single-file browser HTML.

If something goes wrong, include the NMR-go version (or Browser Edition build ID from **Help**), what you did, and the
exact error. Use the downloadable example where possible.

## Acknowledgments

Thanks to ChatGPT 6.1 Sol, ChatGPT 6.2 Sol, Gemini Argon, Gemini Neon, and Claude Opus 5.5
for help with development, UI design, and review.
