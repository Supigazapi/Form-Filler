// node src/build.js  ->  "PDF Form Filler.html" (to download) and index.html (the same page, for the website)
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/<\/script/gi, '<\\/script').replace(/\/\/# sourceMappingURL.*/g, '');
let html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
for (const [k, f] of Object.entries({ WORKER: 'lib/pdf.worker.min.js', PDFJS: 'lib/pdf.min.js', PDFLIB: 'lib/pdf-lib.min.js', DETECT: 'detect.js', APP: 'app.js' }))
  html = html.replace(`/*${k}*/`, () => read(f));
for (const out of ['PDF Form Filler.html', 'index.html']) fs.writeFileSync(path.join(__dirname, '..', out), html);
console.log('built', (html.length / 1e6).toFixed(2), 'MB');
