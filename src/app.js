const $ = id => document.getElementById(id);
pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([$('pdf-worker').textContent], { type: 'text/javascript' }));

const FONT = 'Helvetica, Arial, sans-serif';
const mctx = document.createElement('canvas').getContext('2d');
const measure = (s, size) => { mctx.font = `100px ${FONT}`; return mctx.measureText(s).width * size / 100; };

let doc = null;       // {name, bytes, pages:[{vp,w,h,k,el}], encrypted}
let fields = [];      // {id,page,type,x,y,w,h,value,...} in page points, y from the top
let nextId = 1, zoom = 1, tool = null, active = null, dirty = false, signature = null;

/* ---------- opening ---------- */
async function openPdf(bytes, name) {
  busy('Opening…');
  try {
    let locked = false;
    const task = pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false });
    task.onPassword = async (give, reason) => {
      locked = true;
      busy(null);
      const pw = await askPassword(reason === 2);
      if (pw === null) { task.destroy(); return; }
      busy('Opening…'); give(pw);
    };
    const pdf = await task.promise;
    if (doc) { doc.pages.forEach(p => { inView.unobserve(p.el); blurPage(p); URL.revokeObjectURL(p.url); }); doc.pdf.destroy(); }
    fields = []; active = null; nextId = 1; dirty = false;
    doc = { name, bytes, pdf, pages: [], locked };
    $('pages').textContent = '';
    document.body.classList.add('has-doc');
    $('filename').textContent = name;
    for (let i = 1; i <= pdf.numPages; i++) {
      busy(pdf.numPages > 1 ? `Finding blanks: page ${i} of ${pdf.numPages}` : 'Finding blanks…');
      await loadPage(await pdf.getPage(i), i - 1);
    }
    fitWidth();
    doc.pages.forEach(p => inView.observe(p.el));
    const n = fields.length;
    status();
    toast(n ? `Found ${n} ${n === 1 ? 'blank' : 'blanks'}. Click one and type.` : 'No blanks found. Double-click the page anywhere to add a text box.', null, n ? 4000 : 8000);
  } catch (e) {
    console.error(e);
    if (!/destroyed/i.test(e.message)) toast('This file could not be opened. Check that it is a PDF and is not damaged.', null, 7000);
  }
  busy(null);
}

async function loadPage(page, index) {
  const vp = page.getViewport({ scale: 1 });
  const k = Math.max(1, Math.max(vp.width, vp.height) > 1300 ? Math.max(vp.width, vp.height) / 842 : 1);
  const S = 2, view = page.getViewport({ scale: S / k });
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(view.width); cv.height = Math.ceil(view.height);
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: cx, viewport: view, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;

  // fields the PDF already declares
  const native = [], annots = await page.getAnnotations();
  for (const a of annots) {
    if (a.subtype !== 'Widget' || a.hidden || a.readOnly) continue;
    const r = vp.convertToViewportRectangle(a.rect);
    const box = { x: Math.min(r[0], r[2]), y: Math.min(r[1], r[3]), w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]), native: true, name: a.fieldName, label: a.alternativeText || a.fieldName || '' };
    if (box.w < 3 || box.h < 3) continue;
    const v = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
    if (a.fieldType === 'Tx') native.push({ ...box, type: a.comb && a.maxLen ? 'comb' : 'text', n: a.maxLen, multi: !!a.multiLine, value: v || '' });
    else if (a.fieldType === 'Ch') native.push({ ...box, type: 'choice', options: (a.options || []).map(o => o.displayValue), value: (a.options || []).find(o => o.exportValue === v)?.displayValue || '' });
    else if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
      const on = a.checkBox ? a.exportValue : a.buttonValue;
      native.push({ ...box, type: 'check', radio: a.radioButton ? a.fieldName : null, value: v != null && v !== 'Off' && v === on });
    }
  }

  const tc = await page.getTextContent();
  const texts = tc.items.filter(t => t.str && t.str.trim() && Math.abs(t.width) > 0).map(t => {
    const m = pdfjsLib.Util.transform(vp.transform, t.transform), h = Math.hypot(m[2], m[3]);
    return { str: t.str, x: m[4] / k, y: (m[5] - h) / k, w: t.width / k, h: h * 1.1 / k, tilted: Math.abs(m[1]) > 0.01 * Math.abs(m[0]) + 0.01 };
  }).filter(t => !t.tilted);

  for (const f of native) alignToLabel(f, k === 1 ? texts : []);
  let found = native;
  {
    const auto = detectFields(cx.getImageData(0, 0, cv.width, cv.height), S, texts)
      .map(f => ({ ...f, x: f.x * k, y: f.y * k, w: f.w * k, h: f.h * k, drop: f.drop && f.drop * k, auto: f.auto && f.auto * k }));
    const clash = f => native.some(n => f.x < n.x + n.w && f.x + f.w > n.x && f.y < n.y + n.h && f.y + f.h > n.y);
    // a form with its own fields can still have tick boxes that are only drawn
    found = native.concat(auto.filter(f => (native.length < 3 || f.type === 'check') && !clash(f)));
  }
  if (native.length >= 3) {
    // printed labels are better for autofill than internal names such as "f1_02"
    for (const f of native) f.label = (labelFor({ ...f, x: f.x / k, y: f.y / k, w: f.w / k, h: f.h / k }, texts, null) + ' ' + f.label).trim();
  }

  const url = URL.createObjectURL(await new Promise(r => cv.toBlob(r, 'image/png')));
  const el = document.createElement('div');
  el.className = 'page'; el.dataset.page = index;
  const im = new Image(); im.src = url; im.alt = `Page ${index + 1}`; im.draggable = false;
  el.append(im);
  const lines = texts.map(t => ({ x: t.x * k, w: t.w * k, size: t.h / 1.1 * k, base: (t.y + t.h / 1.1) * k }));
  doc.pages.push({ source: page, lines, vp, w: vp.width, h: vp.height, k, el, url });
  $('pages').append(el);
  el.addEventListener('pointerdown', pageDown);
  el.addEventListener('pointermove', moveGhost);
  el.addEventListener('pointerleave', () => ghost.remove());
  el.addEventListener('dblclick', e => { if (e.target === im) placeAt(e, 'text'); });

  // reading order, so Tab goes where you expect
  found.sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2);
  const rows = [];
  for (const f of found) {
    const r = rows[rows.length - 1], c = f.y + f.h / 2;
    if (r && c - r.c < 7 * k) r.items.push(f); else rows.push({ c, items: [f] });
  }
  for (const r of rows) for (const f of r.items.sort((a, b) => a.x - b.x)) addField({ page: index, value: f.type === 'check' ? false : '', ...f });
}

/* ---------- fields on the page ---------- */
function addField(f) {
  f.id = nextId++;
  fields.push(f);
  const el = f.el = document.createElement('div');
  el.className = `field ${f.type}`;
  let inp;
  if (f.type === 'check') {
    inp = document.createElement('button'); inp.type = 'button'; inp.setAttribute('role', 'checkbox');
    inp.onclick = () => {
      const on = !f.value;
      if (on && f.radio) fields.forEach(o => { if (o.radio === f.radio && o.value) { o.value = false; paint(o); } });
      f.value = on; changed(); paint(f);
    };
  } else if (f.type === 'choice') {
    inp = document.createElement('select');
    for (const o of ['', ...f.options.filter(Boolean)]) inp.add(new Option(o, o));
    inp.onchange = () => { f.value = inp.value; changed(); paint(f); };
  } else if (f.type === 'image') {
    inp = document.createElement('button'); inp.type = 'button';
    const im = new Image(); im.src = f.value; im.alt = ''; im.draggable = false; inp.append(im);
  } else {
    inp = document.createElement(f.multi ? 'textarea' : 'input');
    if (!f.multi) inp.type = 'text';
    inp.autocomplete = 'off'; inp.spellcheck = false;
    if (f.type === 'comb') {
      inp.maxLength = f.n;
      f.cells = document.createElement('div'); f.cells.className = 'cells';
      for (let i = 0; i < f.n; i++) f.cells.append(document.createElement('span'));
      el.append(f.cells);
    }
    inp.oninput = () => { f.value = inp.value; changed(); paint(f); };
    inp.onkeydown = e => { if (e.key === 'Enter' && !f.multi && !e.isComposing) { e.preventDefault(); const l = fields.filter(o => o.type !== 'image'), n = l[l.indexOf(f) + 1]; if (n) n.inp.focus(); } };
  }
  inp.setAttribute('aria-label', f.type === 'image' ? 'Signature' : f.label || (f.type === 'check' ? 'Tick box' : 'Text box'));
  if (f.label && f.type !== 'image') inp.title = f.label;
  inp.onfocus = () => { if (active !== f) select(f); };
  if (f.type === 'check') inp.oncontextmenu = e => { e.preventDefault(); select(f, true); };
  f.inp = inp; el.append(inp);
  doc.pages[f.page].el.append(el);
  paint(f);
  return f;
}

/* Text size: chosen by the person, or whatever fits the blank. */
function textSize(f) {
  const k = doc.pages[f.page].k;
  let s = f.size || Math.max(6 * k, f.drop != null ? Math.min(f.h * 0.95, f.auto || 11 * k) : Math.min(f.h * 0.74, 11.5 * k));
  if (f.multi) { if (!f.size) while (s > 5 * k && wrap(f, s).length * s * 1.2 > f.h - 3) s -= 0.5; return s; }
  if (f.type === 'comb') return Math.min(s, f.w / f.n * 1.1);
  if (!f.size) { const w = measure(String(f.value), s), room = f.w - 4; if (w > room) s = Math.max(4 * k, s * room / w); }
  return s;
}
function wrap(f, s) {
  const out = [], room = f.w - 5;
  for (const para of String(f.value).split('\n')) {
    let line = '';
    for (const word of (para.match(/\S*\s|\S+$/g) || [''])) {
      if (measure((line + word).trimEnd(), s) <= room) { line += word; continue; }
      if (line) { out.push(line); line = ''; }
      let w = word;
      while (measure(w.trimEnd(), s) > room && w.length > 1) {
        let n = w.length - 1; while (n > 1 && measure(w.slice(0, n), s) > room) n--;
        out.push(w.slice(0, n)); w = w.slice(n);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

function paint(f) {
  const z = zoom, st = f.el.style;
  st.left = f.x * z + 'px'; st.top = f.y * z + 'px'; st.width = f.w * z + 'px'; st.height = f.h * z + 'px';
  f.el.classList.toggle('filled', !!f.value);
  if (f.type === 'check') {
    // small boxes get a bigger click area, stopping halfway to any neighbour
    const gap = Math.min(...fields.filter(o => o !== f && o.page === f.page).map(o => Math.max(o.x - f.x - f.w, f.x - o.x - o.w, o.y - f.y - f.h, f.y - o.y - o.h)));
    st.setProperty('--pad', clamp(Math.min((34 - Math.min(f.w, f.h) * z) / 2, gap * z / 2), 0, 14) + 'px');
    f.inp.setAttribute('aria-checked', f.value); f.inp.innerHTML = f.value ? '<svg viewBox="0 0 10 10"><path d="M1.6 5.4 4 7.9 8.5 2.2"/></svg>' : ''; return; }
  if (f.type === 'image') return;
  if (f.inp.value !== f.value) f.inp.value = f.value;
  const s = textSize(f) * z;
  f.inp.style.fontSize = s + 'px';
  const over = f.type === 'text' && (f.multi ? wrap(f, s / z).length * s / z * 1.2 > f.h + 2 : measure(String(f.value), s / z) > f.w - 2);
  f.el.classList.toggle('over', over);
  f.inp.title = over ? 'This text is longer than the box. Drag the corner to make room.' : f.label || '';
  // shift the centred text so its baseline lands where the label's is
  const nudge = f.drop != null && !f.multi ? 2 * ((f.h - f.drop) * z - (f.h * z / 2 + 0.3465 * s)) : 0;
  f.inp.style.padding = f.multi ? `${1.5 * z}px ${2.5 * z}px` : `${Math.max(0, nudge)}px ${2 * z}px ${Math.max(0, -nudge)}px`;
  if (f.type === 'comb') [...f.cells.children].forEach((c, i) => {
    c.textContent = [...String(f.value)][i] || ''; c.style.fontSize = s + 'px';
    c.classList.toggle('next', i === Math.min([...String(f.value)].length, f.n - 1));
  });
}

/* The toolbar and resize dot would cover small tick boxes, so a found one shows them only on right-click. */
function select(f, withTools) {
  if (active && active !== f) active.el.classList.remove('active');
  active = f;
  $('tools').hidden = !f;
  if (!f) return;
  f.el.classList.add('active');
  if (f.type === 'check' && !f.added && !withTools) {
    $('tools').hidden = $('grip').hidden = true; document.body.append($('tools'), $('grip'));
    return;
  }
  const sized = f.type === 'text' || f.type === 'comb';
  $('smaller').hidden = $('bigger').hidden = !sized;
  f.el.append($('tools'), $('grip'));
  $('grip').hidden = false;
  $('tools').classList.toggle('under', f.y * zoom < 44);
}
function deselect() {
  if (active) active.el.classList.remove('active');
  active = null; $('tools').hidden = $('grip').hidden = true; document.body.append($('tools'), $('grip'));
}
function removeField(f) {
  const at = fields.indexOf(f), next = f.el.nextSibling;
  deselect(); fields.splice(at, 1); f.el.remove(); changed();
  toast('Box removed.', ['Undo', () => { fields.splice(at, 0, f); doc.pages[f.page].el.insertBefore(f.el, next && next.parentNode === doc.pages[f.page].el ? next : null); paint(f); changed(); }]);
}

/* dragging and resizing */
function dragWith(e, move) {
  e.preventDefault(); e.stopPropagation();
  const f = active, x0 = e.clientX, y0 = e.clientY, s = { x: f.x, y: f.y, w: f.w, h: f.h }, p = doc.pages[f.page];
  const mv = ev => { move(f, s, (ev.clientX - x0) / zoom, (ev.clientY - y0) / zoom, p); paint(f); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); changed(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const moveBy = (f, s, dx, dy, p) => { f.x = clamp(s.x + dx, 0, p.w - f.w); f.y = clamp(s.y + dy, 0, p.h - f.h); };
$('move').onpointerdown = e => dragWith(e, moveBy);
$('grip').onpointerdown = e => dragWith(e, (f, s, dx, dy, p) => {
  f.w = clamp(s.w + dx, 8, p.w - f.x);
  f.h = f.type === 'image' ? f.w * s.h / s.w : clamp(s.h + dy, 8, p.h - f.y);
  if (f.type === 'text' && !f.multi && f.h > 34 * p.k) toMulti(f);
});
function toMulti(f) {
  f.multi = true; f.drop = null;
  const t = document.createElement('textarea'); t.value = f.value; t.spellcheck = false;
  t.setAttribute('aria-label', f.inp.getAttribute('aria-label'));
  t.oninput = () => { f.value = t.value; changed(); paint(f); }; t.onfocus = () => select(f);
  f.inp.replaceWith(t); f.inp = t;
}
$('smaller').onclick = () => { active.size = Math.max(4, textSize(active) - 1); paint(active); changed(); };
$('bigger').onclick = () => { active.size = Math.min(72, textSize(active) + 1); paint(active); changed(); };
$('remove').onclick = () => removeField(active);
$('tools').addEventListener('pointerdown', e => { if (e.target.closest('button') !== $('move')) e.preventDefault(); e.stopPropagation(); });

function pageDown(e) {
  if (tool) { e.preventDefault(); placeAt(e, tool); return; }
  const f = active;
  if (e.target.closest('.field.image')) { select(fields.find(o => o.el === e.target.closest('.field'))); dragWith(e, moveBy); return; }
  if (!e.target.closest('.field')) { if (document.activeElement !== document.body) document.activeElement.blur(); if (f) deselect(); }
}
/* What a click will put down: a new box, a tick, a signature or a copy. */
function stamp(type, k) {
  if (type === 'copy') return { ...copied };
  if (type === 'check') return { type, label: '', w: 12 * k, h: 12 * k, value: true };
  if (type === 'image') return { type, label: '', w: 130 * k, h: 130 * k * signature.h / signature.w, value: signature.url };
  return { type: 'text', label: '', w: 160 * k, h: 15 * k, drop: 4 * k, auto: 11 * k, value: '' };
}
/* Text boxes start at the pointer and snap to the printed line of text beside them. */
function stampAt(f, x, y, p) {
  const centred = f.type === 'check' || f.type === 'image', at = { x: centred ? x - f.w / 2 : x, y: y - f.h / 2 };
  if (f.type === 'text' && !f.multi) {
    const drop = f.drop ?? f.h / 2 - 3.8 * p.k, base = at.y + f.h - drop;
    const l = p.lines.filter(l => Math.abs(l.base - base) < 7 * p.k && l.x < x + f.w && l.x + l.w > x - 200 * p.k).sort((a, b) => Math.abs(a.base - base) - Math.abs(b.base - base))[0];
    if (l) { at.y = l.base + drop - f.h; at.drop = drop; if (!f.auto) at.auto = textSize({ ...f, page: doc.pages.indexOf(p) }); }
  }
  at.x = clamp(at.x, 0, Math.max(0, p.w - f.w)); at.y = clamp(at.y, 0, Math.max(0, p.h - f.h));
  return at;
}
let copied = null;
const ghost = document.createElement('div'); ghost.className = 'ghost';
function moveGhost(e) {
  if (!tool || e.pointerType === 'touch') return;
  const el = e.currentTarget, p = doc.pages[+el.dataset.page], r = el.getBoundingClientRect(), f = stamp(tool, p.k);
  const at = stampAt(f, (e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom, p);
  Object.assign(ghost.style, { left: at.x * zoom + 'px', top: at.y * zoom + 'px', width: f.w * zoom + 'px', height: f.h * zoom + 'px' });
  if (ghost.parentNode !== el) el.append(ghost);
}
function copyField(f) {
  const { el, inp, cells, id, name, native, radio, grid, page, x, y, ...rest } = f;
  copied = rest; document.activeElement.blur(); deselect(); setTool('copy');
}
$('copy').onclick = () => copyField(active);
function placeAt(e, type) {
  const el = e.currentTarget, page = +el.dataset.page, p = doc.pages[page], r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / zoom, y = (e.clientY - r.top) / zoom, k = p.k;
  const f = { ...stamp(type, k), page, added: true }, spot = stampAt(f, x, y, p);
  Object.assign(f, spot);
  addField(f); setTool(null); $('toast').hidden = true; changed();
  setTimeout(() => { f.inp.focus(); select(f); });
}
function setTool(t) {
  tool = t; ghost.remove();
  document.body.classList.toggle('placing', !!t);
  for (const [id, n] of [['add-text', 'text'], ['add-check', 'check'], ['add-sign', 'image']]) $(id).setAttribute('aria-pressed', t === n);
  if (t) toast({ text: 'Click where the text box should go.', check: 'Click where the tick should go.', image: 'Click where the signature should go.', copy: 'Click where the copy should go. Any page works.' }[t], null, 5000);
}
$('add-text').onclick = () => setTool(tool === 'text' ? null : 'text');
$('add-check').onclick = () => setTool(tool === 'check' ? null : 'check');
$('add-sign').onclick = () => { if (tool === 'image') setTool(null); else openSign(); };

/* ---------- sharp pages ----------
   The picture made while looking for blanks is only a stand-in. Pages in view are redrawn
   from the PDF itself at the exact size on screen, so print stays crisp at any zoom. */
const MAX_PIXELS = 16e6;   // phones refuse bigger canvases
async function drawPage(p, scale) {
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (p.w * p.h)));
  const cv = document.createElement('canvas');
  cv.width = Math.round(p.w * scale); cv.height = Math.round(p.h * scale);
  const task = p.source.render({
    canvasContext: cv.getContext('2d'), viewport: p.source.getViewport({ scale }),
    transform: [cv.width / (p.w * scale), 0, 0, cv.height / (p.h * scale), 0, 0], annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
  return { cv, task };
}
async function sharpen(p) {
  const want = zoom * devicePixelRatio;
  if (p.sharpAt === want) return;
  p.sharpAt = want; p.task?.cancel();
  try {
    const { cv, task } = await drawPage(p, want);
    if (p.sharpAt !== want) { task.cancel(); task.promise.catch(() => {}); return; }
    p.task = task;
    await task.promise;
    if (p.sharpAt !== want) return;
    p.canvas?.remove(); p.canvas = cv; p.el.querySelector('img').after(cv);
  } catch (e) { if (e.name !== 'RenderingCancelledException') { console.warn(e); p.sharpAt = null; } }
}
function blurPage(p) { p.task?.cancel(); p.canvas?.remove(); if (p.canvas) p.canvas.width = 0; p.canvas = p.sharpAt = p.task = null; }
const inView = new IntersectionObserver(list => {
  for (const e of list) {
    const p = doc && doc.pages.find(p => p.el === e.target);
    if (!p) continue;
    p.seen = e.isIntersecting;
    if (p.seen) sharpen(p); else blurPage(p);
  }
}, { root: $('stage'), rootMargin: '500px' });
let sharpTimer;
function sharpenSoon() { clearTimeout(sharpTimer); sharpTimer = setTimeout(() => doc && doc.pages.forEach(p => { if (p.seen) sharpen(p); }), 120); }
addEventListener('resize', sharpenSoon);

/* ---------- zoom ---------- */
function setZoom(z) {
  zoom = clamp(z, 0.1, 4);
  // whole screen pixels, so the page is never stretched by a fraction
  const px = devicePixelRatio, size = v => Math.round(v * zoom * px) / px + 'px';
  for (const p of doc.pages) { p.el.style.width = size(p.w); p.el.style.height = size(p.h); }
  sharpenSoon();
  fields.forEach(paint);
  $('zoom').textContent = Math.round(zoom * 100) + '%';
}
function fitWidth() { const w = Math.max(...doc.pages.map(p => p.w)); setZoom(Math.min(($('stage').clientWidth - (innerWidth < 640 ? 16 : 64)) / w, 1.5 * 612 / Math.min(w, 900) )); }
$('zoom-in').onclick = () => setZoom(zoom * 1.2);
$('zoom-out').onclick = () => setZoom(zoom / 1.2);
$('zoom').onclick = fitWidth;

/* ---------- my details ---------- */
const DETAILS = [
  ['name', 'Full name'], ['first', 'First name'], ['last', 'Last name'], ['email', 'Email'], ['phone', 'Phone'], ['dob', 'Date of birth'],
  ['address', 'Street address'], ['city', 'City'], ['state', 'State or province'], ['zip', 'Postal code'], ['country', 'Country'], ['company', 'Company or school'], ['job', 'Job title']];
let details = {};
try { details = JSON.parse(localStorage.getItem('pdf-filler-details')) || {}; } catch {}
for (const [k, label] of DETAILS) {
  const l = document.createElement('label'); l.textContent = label;
  const i = document.createElement('input'); i.id = 'd-' + k; i.value = details[k] || ''; l.append(i); $('details-grid').append(l);
}
/* Which saved detail belongs in a blank with this label? Unsure means leave it empty. */
function matchDetail(label) {
  const s = ' ' + label.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  if (/ (father|mother|parent|guardian|spouse|husband|wife|partner|emergency|kin|reference|referee|witness|supervisor|manager|employer s|doctor|physician|bank|account|card|maiden|child|beneficiary|landlord|sponsor|previous|office use) /.test(s) || / s name /.test(s) && !/(applicant|student|employee|customer|patient|owner|participant|candidate|member) s name/.test(s)) return null;
  if (/ e ?mail /.test(s)) return 'email';
  if (/ (phone|mobile|telephone|tel|cell|contact (no|number)|whatsapp) /.test(s)) return 'phone';
  if (/ (date of birth|birth ?date|dob|d o b) /.test(s)) return 'dob';
  if (/ (first|given) names? /.test(s)) return / last | sur/.test(s) ? 'name' : 'first';
  if (/ (last|family) name | surname /.test(s)) return 'last';
  if (/ (company|organi[sz]ation|school|employer|university|college|institution|business)( name)? /.test(s) && !/address/.test(s)) return 'company';
  if (/ (job title|occupation|designation|position|profession) /.test(s)) return 'job';
  if (/ (zip|postal|post ?code|pin code|pincode|zipcode)/.test(s)) return 'zip';
  const parts = [/ city | town /, / state | province /, / country /].filter(r => r.test(s)).length;
  if (parts > 1) return null;
  if (/ (place|city|town|country) of birth /.test(s)) return null;
  if (/ city | town /.test(s) && s.length < 30) return 'city';
  if (/ state | province /.test(s) && s.length < 30) return 'state';
  if (/ country /.test(s) && s.length < 35) return 'country';
  if (/ address /.test(s) && !/ ip | web /.test(s)) return 'address';
  if (/ (full|print|printed|your|applicant|student|employee|customer|patient|candidate|participant|member)( s)? (full )?name | name in full /.test(s) || /^ (\d+ )?name( |$)/.test(s) && s.length < 24) return 'name';
  if (/^ (today s )?date( signed)? $/.test(s)) return 'today';
  return null;
}
function fillDetails() {
  const today = new Date().toLocaleDateString();
  const seen = {}; let n = 0;
  for (const f of fields) {
    if ((f.type !== 'text' && f.type !== 'comb' && f.type !== 'choice') || f.value || !f.label || f.grid) continue;
    const key = matchDetail(f.label);
    let v = key === 'today' ? today : details[key];
    if (!v) continue;
    if (f.type === 'comb') { v = v.replace(/[^\p{L}\p{N}]/gu, ''); if (v.length > f.n) continue; }
    if (f.type === 'choice') { v = f.options.find(o => o && o.toLowerCase() === v.toLowerCase()); if (!v) continue; }
    f.value = v; f.el.classList.add('flash'); setTimeout(() => f.el.classList.remove('flash'), 1500); paint(f); n++;
  }
  if (n) changed();
  toast(n ? `Filled ${n} ${n === 1 ? 'blank' : 'blanks'} from your details. Check them before you send.` : 'No empty blanks matched your details.', null, 5000);
}
const saveDetails = () => {
  for (const [k] of DETAILS) details[k] = $('d-' + k).value.trim();
  try { localStorage.setItem('pdf-filler-details', JSON.stringify(details)); } catch { toast('Your details work for now, but this browser would not save them.'); }
};
$('autofill').onclick = () => { $('fill-now').hidden = !doc; $('details').showModal(); };
$('details-form').onsubmit = e => { e.preventDefault(); saveDetails(); $('details').close(); if (e.submitter === $('fill-now')) fillDetails(); else toast('Details saved in this browser.'); };
$('clear-details').onclick = () => { for (const [k] of DETAILS) $('d-' + k).value = ''; details = {}; try { localStorage.removeItem('pdf-filler-details'); } catch {} };

/* ---------- signature ---------- */
const pad = $('pad'), pctx = pad.getContext('2d');
let strokes = [];
let signs = [];
try { signs = JSON.parse(localStorage.getItem('pdf-filler-signatures')) || []; } catch {}
function storeSigns() { try { localStorage.setItem('pdf-filler-signatures', JSON.stringify(signs)); return true; } catch { return false; } }
function useSign(s) { signature = s; $('sign').close(); setTool('image'); }
function listSigns() {
  $('saved').hidden = !signs.length; $('saved-list').textContent = '';
  signs.forEach((s, i) => {
    const box = document.createElement('div'), use = document.createElement('button'), del = document.createElement('button'), im = new Image();
    im.src = s.url; im.alt = ''; use.append(im); use.className = 'use'; use.setAttribute('aria-label', `Use saved signature ${i + 1}`); use.onclick = () => useSign(s);
    del.textContent = '\u00d7'; del.className = 'del'; del.title = 'Delete this signature'; del.setAttribute('aria-label', `Delete saved signature ${i + 1}`);
    del.onclick = () => { signs.splice(i, 1); storeSigns(); listSigns(); };
    box.append(use, del); $('saved-list').append(box);
  });
}
function openSign() { strokes = []; $('sign').showModal(); listSigns(); drawPad(); }
function drawPad() {
  pctx.clearRect(0, 0, pad.width, pad.height);
  pctx.lineWidth = 5; pctx.lineCap = pctx.lineJoin = 'round'; pctx.strokeStyle = pctx.fillStyle = '#14213d';
  for (const s of strokes) {
    pctx.beginPath(); pctx.moveTo(...s[0]);
    if (s.length === 1) { pctx.arc(...s[0], 2.5, 0, 7); pctx.fill(); continue; }
    for (let i = 1; i < s.length - 1; i++) pctx.quadraticCurveTo(...s[i], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
    pctx.lineTo(...s[s.length - 1]); pctx.stroke();
  }
  $('use-sign').disabled = !strokes.length;
}
const padXY = e => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
pad.onpointerdown = e => { e.preventDefault(); try { pad.setPointerCapture(e.pointerId); } catch {} strokes.push([padXY(e)]); pad.drawing = true; drawPad(); };
pad.onpointermove = e => { if (pad.drawing) { strokes[strokes.length - 1].push(padXY(e)); drawPad(); } };
pad.onpointerup = pad.onpointercancel = () => { pad.drawing = false; };
$('clear-sign').onclick = () => { strokes = []; drawPad(); };
$('use-sign').onclick = () => {
  const pts = strokes.flat(), m = 8;
  const x0 = Math.max(0, Math.min(...pts.map(p => p[0])) - m), y0 = Math.max(0, Math.min(...pts.map(p => p[1])) - m);
  const x1 = Math.min(pad.width, Math.max(...pts.map(p => p[0])) + m), y1 = Math.min(pad.height, Math.max(...pts.map(p => p[1])) + m);
  const c = document.createElement('canvas'); c.width = Math.max(1, x1 - x0); c.height = Math.max(1, y1 - y0);
  c.getContext('2d').drawImage(pad, -x0, -y0);
  const s = { url: c.toDataURL('image/png'), w: c.width, h: c.height };
  let kept = true;
  if ($('keep-sign').checked) { signs = [s, ...signs].slice(0, 6); kept = storeSigns(); }
  useSign(s);
  if (!kept) toast('Click where the signature should go. This browser would not save it for next time.');
};
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

/* ---------- saving ---------- */
const b64 = url => Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));

async function buildPdf() {
  const { PDFDocument, StandardFonts, degrees, rgb, PDFName } = PDFLib;
  let out = null, raster = doc.locked;
  if (!raster) {
    try {
      out = await PDFDocument.load(doc.bytes, { updateMetadata: false });
      flattenForm(out, PDFName);
    } catch (e) { console.warn('Copying pages as pictures instead:', e.message); raster = true; }
  }
  if (raster) {
    // locked or unusual file: rebuild it from the page pictures
    out = await PDFDocument.create();
    for (const p of doc.pages) {
      const { cv, task } = await drawPage(p, 300 / 72);   // print quality
      await task.promise;
      const im = await out.embedPng(new Uint8Array(await (await new Promise(r => cv.toBlob(r, 'image/png'))).arrayBuffer()));
      cv.width = 0;
      out.addPage([p.w, p.h]).drawImage(im, { x: 0, y: 0, width: p.w, height: p.h });
    }
  }
  const font = await out.embedFont(StandardFonts.Helvetica);
  const pages = out.getPages(), color = rgb(0.05, 0.08, 0.2);
  for (const f of fields) {
    if (!f.value) continue;
    const p = doc.pages[f.page], page = pages[f.page];
    const rot = raster ? 0 : p.vp.rotation;
    const at = (x, y) => { if (raster) return { x, y: p.h - y }; const [a, b] = p.vp.convertToPdfPoint(x, y); return { x: a, y: b }; };
    const rotate = degrees(rot);
    if (f.type === 'image') { const im = await out.embedPng(b64(f.value)); page.drawImage(im, { ...at(f.x, f.y + f.h), width: f.w, height: f.h, rotate }); continue; }
    if (f.type === 'check') {
      const s = Math.min(f.w, f.h), ox = f.x + (f.w - s) / 2, oy = f.y + (f.h - s) / 2, pt = (a, b) => at(ox + a * s, oy + b * s);
      for (const [a, b] of [[pt(.16, .54), pt(.4, .79)], [pt(.4, .79), pt(.85, .22)]]) page.drawLine({ start: a, end: b, thickness: Math.max(1, s * .13), color, lineCap: 1 });
      continue;
    }
    const size = textSize(f);
    const put = async (str, x, base) => {
      if (!str.trim()) return;
      let ok = true; try { font.encodeText(str); } catch { ok = false; }
      if (ok) { page.drawText(str, { ...at(x, base), size, font, color, rotate }); return; }
      // scripts the built-in PDF font lacks: draw as a sharp picture
      const q = 6, w = measure(str, size), c = document.createElement('canvas');
      c.width = Math.ceil((w + 4) * q); c.height = Math.ceil(size * 1.8 * q);
      const g = c.getContext('2d'); g.font = `${size * q}px ${FONT}`; g.fillStyle = 'rgb(13,20,51)'; g.fillText(str, 2 * q, size * 1.2 * q);
      const im = await out.embedPng(b64(c.toDataURL('image/png')));
      page.drawImage(im, { ...at(x - 2, base + size * 0.6), width: c.width / q, height: c.height / q, rotate });
    };
    const mid = f.drop != null ? f.y + f.h - f.drop : f.y + f.h / 2 + size * 0.35;
    if (f.type === 'comb') { let i = 0; for (const ch of [...String(f.value)]) { const cw = f.w / f.n; await put(ch, f.x + cw * (i++ + .5) - measure(ch, size) / 2, mid); } }
    else if (f.multi) { let i = 0; for (const line of wrap(f, size)) await put(line.replace(/\t/g, '  '), f.x + 2.5, f.y + 1.5 + size * (0.95 + 1.2 * i++)); }
    else await put(String(f.value).replace(/\t/g, '  '), f.x + 2, mid);
  }
  return out.save();
}

/* Blank the PDF's own fields and bake them in; our text is then drawn on top. */
function flattenForm(pdf, PDFName) {
  if (!pdf.catalog.get(PDFName.of('AcroForm'))) return;
  const mine = new Set(fields.filter(f => f.native).map(f => f.name));
  // boxes the person removed should also come out blank
  try {
    const form = pdf.getForm();
    if (form.hasXFA()) form.deleteXFA();
    for (const fl of form.getFields()) {
      if (!mine.has(fl.getName()) && fl.isReadOnly()) continue;
      if (fl instanceof PDFLib.PDFTextField) { if (fl.isRichFormatted()) fl.disableRichFormatting(); fl.setText(''); }
      else if (fl instanceof PDFLib.PDFCheckBox) fl.uncheck();
      else if (fl instanceof PDFLib.PDFRadioGroup || fl instanceof PDFLib.PDFDropdown || fl instanceof PDFLib.PDFOptionList) fl.clear();
    }
    form.flatten();
  } catch (e) {
    console.warn('Removing form fields directly:', e.message);
    for (const page of pdf.getPages()) {
      const an = page.node.Annots(); if (!an) continue;
      for (let i = an.size() - 1; i >= 0; i--) { const a = an.lookup(i); if (a && a.get && String(a.get(PDFName.of('Subtype'))) === '/Widget') an.remove(i); }
    }
    pdf.catalog.delete(PDFName.of('AcroForm'));
  }
}

$('download').onclick = async () => {
  busy('Saving…');
  try {
    const bytes = await buildPdf();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    a.download = doc.name.replace(/\.pdf$/i, '') + ' - filled.pdf';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    dirty = false;
    toast('Saved to your downloads. The original file is unchanged.', null, 5000);
  } catch (e) { console.error(e); toast('The PDF could not be saved: ' + e.message, null, 8000); }
  busy(null);
};

/* ---------- small things ---------- */
function changed() { dirty = true; status(); }
function status() { const n = fields.filter(f => f.value).length; $('count').textContent = fields.length ? `${n} of ${fields.length} filled` : 'No blanks found'; }
function busy(msg) { $('busy').hidden = !msg; if (msg) $('busy-text').textContent = msg; }
let tt;
function toast(msg, action, ms = 5000) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  if (action) { const b = document.createElement('button'); b.textContent = action[0]; b.onclick = () => { t.hidden = true; action[1](); }; t.append(b); }
  clearTimeout(tt); tt = setTimeout(() => t.hidden = true, ms);
}
function askPassword(wrong) {
  return new Promise(res => {
    const d = $('password'); $('pw-msg').textContent = wrong ? 'That password did not work. Try again.' : 'This PDF is locked. Enter its password to open it.';
    $('pw').value = ''; let v = null;
    $('pw-form').onsubmit = e => { e.preventDefault(); v = $('pw').value; d.close(); };
    d.onclose = () => { $('pw').value = ''; res(v); };
    d.showModal();
  });
}
async function takeFile(file) {
  if (!file) return;
  if (dirty && !(await confirmLeave())) return;
  openPdf(new Uint8Array(await file.arrayBuffer()), file.name);
}
function confirmLeave() { return new Promise(res => { const d = $('leave'); let ok = false; $('leave-yes').onclick = () => { ok = true; d.close(); }; d.onclose = () => res(ok); d.showModal(); }); }
$('file').onchange = e => { takeFile(e.target.files[0]); e.target.value = ''; };
document.querySelectorAll('.open').forEach(b => b.onclick = () => $('file').click());
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); takeFile(e.dataTransfer.files[0]); });
addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { if (tool) setTool(null); else { document.activeElement.blur(); deselect(); } }
  if ((e.key === 'Delete' || e.key === 'Backspace') && active && (active.type === 'image' || active.type === 'check')) { e.preventDefault(); removeField(active); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && active) { e.preventDefault(); copyField(active); }
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && doc) { e.preventDefault(); $('download').click(); }
});
addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });
