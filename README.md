# Form Filler

Fill in PDF forms in your browser. Open a PDF and text boxes appear on the blanks, ready to type in.

## Use it

Open <https://form-filler-eight.vercel.app> on a computer or phone.

To use it offline, download `PDF Form Filler.html` and double-click it. There is nothing to install.

## What it does

- Finds underlines, dotted lines, table cells, empty boxes, letter-per-box rows and checkboxes
- Uses the PDF's own fillable fields when it has them
- Lines typed text up with the printed labels
- Matches the form's own font, or lets you pick Arial, Times New Roman, Calibri, Cambria, Georgia or Courier New
- Text size, left/centre/right/justify, and top/middle/bottom, for one box or all of them
- Add, copy, move, resize or delete any box
- Save your details once and fill matching blanks
- Draw a signature and reuse it
- Rename the PDF before you download it
- Keeps your forms in the browser, so you can continue, copy or delete them later
- Light and dark mode
- Downloads a new filled PDF and leaves the original unchanged

## Privacy

PDFs are processed in the browser and are never uploaded. The page's content security policy blocks its internet requests. Forms save themselves in the browser as you fill them in, and stay there with your saved details and signatures until you delete them. Anyone who uses the same browser can open them. Clearing the browser's data removes them, and some phones do this after a while, so download the PDFs you need to keep.

## Limits

- On scanned forms, dotted lines are not detected and saved details cannot be matched to labels
- Unusual layouts may need a box added or removed by hand
- Answers become part of the page, so they cannot be edited in the downloaded copy

## Change the code

Edit the files in `src`, then rebuild `PDF Form Filler.html` and `index.html` (the same page, for the website) with [Node.js](https://nodejs.org):

```
node src/build.js
```

| File | What it is |
|---|---|
| `src/detect.js` | Finds the blanks on a page |
| `src/app.js` | The editor, saved details, signatures and PDF export |
| `src/index.html` | Page layout and styles |
| `src/icon.svg` | The icon |
| `src/fonts/` | The fonts, with their licenses |
| `samples/` | Test forms, made by `node samples/make.js` |

## Libraries

- [PDF.js](https://github.com/mozilla/pdf.js) 3.11.174, Apache License 2.0
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 and [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) 1.1.1, MIT License

## Fonts

The well-known fonts cannot be shared freely, so the app includes free ones with the same letter widths: Arimo (Arial), Tinos (Times New Roman), Carlito (Calibri), Caladea (Cambria), Gelasio (Georgia) and Cousine (Courier New). All are under the SIL Open Font License.
