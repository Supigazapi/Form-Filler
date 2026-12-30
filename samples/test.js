// Loaded into the app page from the console, for checking only.
window.get = async n => new Uint8Array(await (await fetch('samples/' + n + '.pdf')).arrayBuffer());
window.T = async n => {
  dirty = false; const t = performance.now();
  await openPdf(n instanceof Uint8Array ? n : await get(n), 'test.pdf');
  return Math.round(performance.now() - t) + 'ms\n' + fields.map(f => [f.type + (f.multi ? '*' : '') + (f.grid ? '#' : ''), f.n || '', Math.round(f.x), Math.round(f.y), Math.round(f.w), Math.round(f.h), f.label, matchDetail(f.label) || ''].join('|')).join('\n');
};
// a slightly crooked, noisy, picture-only copy
window.scan = async (n, deg) => {
  const pdf = await pdfjsLib.getDocument({ data: await get(n) }).promise, pg = await pdf.getPage(1), vp = pg.getViewport({ scale: 2.5 });
  const a = document.createElement('canvas'); a.width = vp.width; a.height = vp.height;
  await pg.render({ canvasContext: a.getContext('2d'), viewport: vp }).promise;
  const b = document.createElement('canvas'); b.width = a.width; b.height = a.height;
  const g = b.getContext('2d'); g.fillStyle = '#f6f5f1'; g.fillRect(0, 0, b.width, b.height);
  g.translate(b.width / 2, b.height / 2); g.rotate(deg * Math.PI / 180); g.globalCompositeOperation = 'multiply'; g.drawImage(a, -b.width / 2, -b.height / 2);
  const im = g.getImageData(0, 0, b.width, b.height); for (let i = 0; i < im.data.length; i += 4) { const r = (Math.random() - .5) * 24; for (let c = 0; c < 3; c++) im.data[i + c] += r; } g.putImageData(im, 0, 0);
  const d = await PDFLib.PDFDocument.create(), j = await d.embedJpg(b.toDataURL('image/jpeg', .75)), p = d.addPage([595, 842]); p.drawImage(j, { x: 0, y: 0, width: 595, height: 842 });
  return d.save();
};
// type into everything, then show the saved PDF as a plain picture
window.fillAll = () => { fields.forEach((f, i) => { if (f.type === 'check') { if (!f.value) f.inp.click(); return; } if (f.type === 'choice') f.value = 'Japan'; else if (f.type === 'comb') f.value = 'AB12345678'.slice(0, f.n); else f.value = f.multi ? 'A longer answer that needs to wrap over more than one line so we can check it. '.repeat(3) : ['Priya Sharma', 'नमस्ते 你好', 'Zoë Müller'][i % 3]; paint(f); }); };
window.show = async () => {
  const bytes = await buildPdf(), pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise, pg = await pdf.getPage(1), vp = pg.getViewport({ scale: 1.6 });
  const c = document.createElement('canvas'); c.id = 'shot'; c.width = vp.width; c.height = vp.height; c.style.cssText = 'position:fixed;left:0;top:0;z-index:99;background:#fff;height:100vh';
  await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; document.getElementById('shot')?.remove(); document.body.append(c);
  return { bytes: bytes.length, widgetsLeft: (await pg.getAnnotations()).length, pages: pdf.numPages };
};
