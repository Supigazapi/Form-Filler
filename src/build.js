// node src/build.js  ->  "PDF Form Filler.html" (to download) and index.html (the same page, for the website)
const fs = require('fs'), path = require('path');
const at = f => path.join(__dirname, f);
const read = f => fs.readFileSync(at(f), 'utf8').replace(/<\/script/gi, '<\\/script').replace(/\/\/# sourceMappingURL.*/g, '');
let html = fs.readFileSync(at('index.html'), 'utf8');

// the icon first, while its placeholder can only be in our own markup
html = html.replaceAll('/*ICON*/', 'data:image/svg+xml;base64,' + Buffer.from(fs.readFileSync(at('icon.svg'), 'utf8').replace(/\r/g, '')).toString('base64'));
const fonts = { arial: 'Arimo', times: 'Tinos', calibri: 'Carlito', cambria: 'Caladea', georgia: 'Gelasio', courier: 'Cousine' };
html = html.replace('<!--FONTS-->', Object.entries(fonts).map(([k, f]) => `<script type="text/plain" id="font-${k}">${fs.readFileSync(at(`fonts/${f}.ttf`)).toString('base64')}</script>`).join('\n'));
for (const [k, f] of Object.entries({ WORKER: 'lib/pdf.worker.min.js', PDFJS: 'lib/pdf.min.js', PDFLIB: 'lib/pdf-lib.min.js', FONTKIT: 'lib/fontkit.umd.min.js', DETECT: 'detect.js', APP: 'app.js' }))
  html = html.replace(`/*${k}*/`, () => read(f));

for (const out of ['PDF Form Filler.html', 'index.html']) fs.writeFileSync(at('../' + out), html);
console.log('built', (html.length / 1e6).toFixed(2), 'MB');
