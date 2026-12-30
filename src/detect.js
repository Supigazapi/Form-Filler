/* Finds the blanks on a rendered page.
   Input:  ImageData, S = pixels per unit (always 2), texts = [{str,x,y,w,h}] in units (y = top).
   Output: [{type:'text'|'check'|'comb', x,y,w,h, multi?, n?, label}] in units.
   A "unit" is a point on a normal-sized page; oversized pages are scaled down by the caller. */
function detectFields(img, S, texts) {
  const W = img.width, H = img.height, d = img.data, N = W * H;
  const scanned = texts.length === 0;
  const lum = new Uint8Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) lum[i] = (d[j] * 77 + d[j + 1] * 151 + d[j + 2] * 28) >> 8;
  const T = scanned ? 165 : 215;
  const ink = new Uint8Array(N), wall = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (lum[i] < T) ink[i] = wall[i] = 1;
    // soft edges, so white boxes on a tinted background count too
    else if (!scanned && ((i + 1 < N && Math.abs(lum[i] - lum[i + 1]) > 9) || (i + W < N && Math.abs(lum[i] - lum[i + W]) > 9))) wall[i] = 1;
  }

  // Summed-area table: fast "how much ink is in this rectangle?"
  const sat = new Uint32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += ink[y * W + x];
      sat[(y + 1) * (W + 1) + x + 1] = sat[y * (W + 1) + x + 1] + row;
    }
  }
  const clampX = v => Math.max(0, Math.min(W, Math.round(v))), clampY = v => Math.max(0, Math.min(H, Math.round(v)));
  const inkIn = (x0, y0, x1, y1) => {
    x0 = clampX(x0); x1 = clampX(x1); y0 = clampY(y0); y1 = clampY(y1);
    if (x1 <= x0 || y1 <= y0) return 0;
    const w = W + 1;
    return sat[y1 * w + x1] - sat[y0 * w + x1] - sat[y1 * w + x0] + sat[y0 * w + x0];
  };

  // ---- 1. Enclosed white regions: boxes, table cells, tick boxes ----
  const lab = new Int32Array(N), stack = [];
  const regions = [];
  let id = 0;
  for (let s = 0; s < N; s++) {
    if (wall[s] || lab[s]) continue;
    id++;
    let x0 = W, x1 = 0, y0 = H, y1 = 0, area = 0;
    stack.push(s); lab[s] = id;
    while (stack.length) {
      const p = stack.pop(), x = p % W, y = (p - x) / W;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !wall[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < W - 1 && !wall[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && !wall[p - W] && !lab[p - W]) { lab[p - W] = id; stack.push(p - W); }
      if (y < H - 1 && !wall[p + W] && !lab[p + W]) { lab[p + W] = id; stack.push(p + W); }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 4.2 * S || h < 4.2 * S || (w > W * 0.97 && h > H * 0.5) || h > H * 0.9) continue;
    let span = 0;
    for (let y = y0; y <= y1; y++) {
      let a = -1, b = -1;
      for (let x = x0; x <= x1; x++) if (lab[y * W + x] === id) { a = x; break; }
      for (let x = x1; x >= x0; x--) if (lab[y * W + x] === id) { b = x; break; }
      if (a >= 0) span += b - a + 1;
    }
    regions.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, w, h, area, rect: span / (w * h), fill: area / (w * h) });
  }

  // Is this spot part of a real word (the hole of an "O")?
  const BOXCHARS = /^[\s☐-☒■-▫○◯⬜❑❒❏❐-_\[\]()]*$/;
  const insideWord = r => {
    const cx = (r.x0 + r.x1) / 2 / S, cy = (r.y0 + r.y1) / 2 / S;
    return texts.some(t => {
      if (cx < t.x || cx > t.x + t.w || cy < t.y || cy > t.y + t.h * 1.25 || BOXCHARS.test(t.str)) return false;
      // "☐ Yes": the first or last character may be the box itself
      const i = Math.min(t.str.length - 1, Math.floor((cx - t.x) / t.w * t.str.length));
      return !/[☐-☒■-▫○◯❑❒-]/.test(t.str.slice(Math.max(0, i - 2), i + 3));
    });
  };

  // Symbol fonts store a box as an ordinary letter ("o", "q"), so go by shape: only real boxes have four square corners
  const CJK = /[぀-ヿ㐀-鿿가-힯]/;
  const boxShape = r => r.rect > 0.965 && r.w / r.h > 0.86 && r.w / r.h < 1.16 && !texts.some(t => CJK.test(t.str) &&
    r.x0 / S > t.x - 1 && r.x1 / S < t.x + t.w + 1 && r.y0 / S > t.y - 2 && r.y1 / S < t.y + t.h * 1.3);
  // an option circle stands alone; the letter O has neighbours
  const alone = r => !inkIn(r.x0 - 5 * S, r.y0, r.x0 - 2 * S, r.y1) && !inkIn(r.x1 + 2 * S, r.y0, r.x1 + 4 * S, r.y1);

  const out = [], cells = [], small = [];
  for (const r of regions) {
    if (r.w < 30 * S && r.h < 36 * S) {
      // measure small boxes to their real edge, past any soft shading
      for (let i = 0; i < 3 && r.x0 > 0 && !inkIn(r.x0 - 1, r.y0 + 2, r.x0, r.y1 - 2); i++) r.x0--;
      for (let i = 0; i < 3 && r.x1 < W && !inkIn(r.x1, r.y0 + 2, r.x1 + 1, r.y1 - 2); i++) r.x1++;
      for (let i = 0; i < 3 && r.y0 > 0 && !inkIn(r.x0 + 2, r.y0 - 1, r.x1 - 2, r.y0); i++) r.y0--;
      for (let i = 0; i < 3 && r.y1 < H && !inkIn(r.x0 + 2, r.y1, r.x1 - 2, r.y1 + 1); i++) r.y1++;
      r.w = r.x1 - r.x0; r.h = r.y1 - r.y0;
    }
    const w = r.w / S, h = r.h / S;
    // holes in the region are things printed inside it; this ignores tilted or round outlines
    const holes = (r.rect - r.fill) * r.w * r.h;
    r.empty = holes <= (scanned ? Math.max(12, r.w * r.h * 0.006) : 6);
    const ratio = w / h;
    if (w <= 26 && h <= 34 && ratio > 0.45 && ratio < 1.5 && r.empty && r.rect > 0.88 && (boxShape(r) || w >= 5 && h >= 5 && !insideWord(r))) { small.push(r); continue; }
    if (w >= (scanned ? 7 : 6) && w <= 18 && (!scanned || alone(r)) && ratio > 0.88 && ratio < 1.13 && r.empty && r.rect > 0.72 && r.rect <= 0.88 && !insideWord(r)) {
      out.push({ type: 'check', x: r.x0 / S, y: r.y0 / S, w, h }); continue;   // round option
    }
    if (r.rect > 0.86 && w >= 18 && h >= 8) cells.push(r);
  }

  // Rows of touching small boxes are one letter-per-box field; lone ones are tick boxes
  small.sort((a, b) => Math.abs(a.y0 - b.y0) > 3 * S ? a.y0 - b.y0 : a.x0 - b.x0);
  const used = new Set();
  for (const r of small) {
    if (used.has(r)) continue;
    const run = [r];
    for (;;) {
      const last = run[run.length - 1];
      const nx = small.find(q => !used.has(q) && !run.includes(q) && Math.abs(q.y0 - r.y0) < 3 * S && Math.abs(q.w - r.w) < 3 * S &&
        Math.abs(q.h - r.h) < 3 * S && q.x0 - last.x1 >= 0 && q.x0 - last.x1 < 3.2 * S);
      if (!nx) break;
      run.push(nx);
    }
    run.forEach(q => used.add(q));
    const last = run[run.length - 1];
    if (run.length >= 3) out.push({ type: 'comb', n: run.length, x: r.x0 / S, y: r.y0 / S, w: (last.x1 - r.x0) / S, h: r.h / S });
    else for (const q of run) {
      const w = q.w / S, h = q.h / S;
      if (w <= 26 && h <= 26 && w / h > 0.7 && w / h < 1.4) out.push({ type: 'check', x: q.x0 / S, y: q.y0 / S, w, h });
      else if (w >= 18 && h >= 8) cells.push(q);
    }
  }

  // ---- 2. Horizontal rules with blank space above them ----
  const segs = [], minRun = 14 * S;
  let open = [];
  for (let y = 0; y < H; y++) {
    const runs = [];
    let a = -1, gap = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && ink[y * W + x]) { if (a < 0) a = x; gap = 0; }
      else if (a >= 0 && (++gap > 2 || x === W)) { if (x - gap + 1 - a >= minRun) runs.push([a, x - gap + 1]); a = -1; gap = 0; }
    }
    const next = [];
    for (const [r0, r1] of runs) {
      const hit = open.find(s => r0 <= s.lx1 + 3 && r1 >= s.lx0 - 3);
      if (hit) {
        hit.x0 = Math.min(hit.x0, r0); hit.x1 = Math.max(hit.x1, r1); hit.y1 = y + 1; hit.nx0 = r0; hit.nx1 = r1;
        if (!next.includes(hit)) next.push(hit);
      } else { const s = { x0: r0, x1: r1, y0: y, y1: y + 1, nx0: r0, nx1: r1 }; segs.push(s); next.push(s); }
    }
    for (const s of next) { s.lx0 = s.nx0; s.lx1 = s.nx1; }
    open = next;
  }
  const lines = segs.filter(s => (s.y1 - s.y0) <= 2.5 * S + (scanned ? (s.x1 - s.x0) * 0.02 : 0) && s.x1 - s.x0 >= 20 * S);
  // the crossbars of letters can look like a short rule
  const isLetters = s => inkIn(s.x0, s.y1 + 1, s.x1, s.y1 + 2) > (s.x1 - s.x0) * 0.25 ||
    texts.some(t => !/_{3,}/.test(t.str) && s.x0 / S > t.x - 2 && s.x1 / S < t.x + t.w + 2 && s.y0 / S > t.y && s.y1 / S < t.y + t.h * 0.88);
  const isEdge = s => regions.some(r => {
    if (r.rect < 0.86 || r.w < 5 * S) return false;
    const ov = Math.min(s.x1, r.x1) - Math.max(s.x0, r.x0);
    if (ov < Math.min(s.x1 - s.x0, r.w) * 0.6) return false;
    const tol = 2.5 * S;
    // a page-wide leftover region is not a box
    if (r.w > W * 0.93) return false;
    return Math.abs(r.y0 - s.y1) < tol || Math.abs(r.y1 - s.y0) < tol;
  });
  const lineFields = [];
  for (const s of lines) {
    if (isLetters(s) || isEdge(s)) continue;
    const len = s.x1 - s.x0, top = s.y0 - 1.5 * S, reach = 9 * S;
    if (top - reach < 0) continue;
    // split the space above the line into stretches with no ink
    const free = [];
    let a = -1;
    for (let x = s.x0; x <= s.x1; x++) {
      const busy = x === s.x1 || inkIn(x, top - reach, x + 1, top) > 0;
      if (!busy && a < 0) a = x;
      if (busy && a >= 0) { free.push([a, x]); a = -1; }
    }
    const wide = free.filter(f => f[1] - f[0] >= 20 * S);
    if (!wide.length) continue;
    const biggest = wide.reduce((m, f) => f[1] - f[0] > m[1] - m[0] ? f : m);
    const hasText = biggest[1] - biggest[0] < len - 3 * S;
    if (hasText) {
      // text sitting on the rule: a heading underline unless it reads like "Name:"
      const t = textIn(s.x0 / S - 2, (top - reach) / S, biggest[0] / S + 2, s.y0 / S + 1);
      if (!/[:?]\s*$/.test(t)) continue;
    }
    if (len > W * 0.7) {
      // page-wide rule: a divider, unless it's one of several writing lines or has a label right by it
      const mates = lines.some(q => q !== s && Math.abs(q.x0 - s.x0) < 60 * S && Math.abs(q.x1 - s.x1) < 6 * S && Math.abs(q.y0 - s.y0) > 10 * S && Math.abs(q.y0 - s.y0) < 34 * S);
      const above = textIn(s.x0 / S - 2, s.y0 / S - 34, s.x1 / S, s.y0 / S - 8);
      const beside = textIn(s.x0 / S - 120, s.y0 / S - 11, s.x0 / S, s.y0 / S + 2);
      if (!hasText && !mates && !beside && !(scanned && inkIn(s.x0 - 40 * S, s.y0 - 9 * S, s.x0 - 2 * S, s.y0 - S) > 20) && !/[:?]\s*$/.test(above)) continue;
    }
    const x0 = biggest[0] + (hasText ? 2 * S : 0), x1 = biggest[1];
    let h = reach;
    while (h < 14 * S && top - h > 1 && !inkIn(x0, top - h - 1, x1, top - h)) h++;
    lineFields.push({ type: 'text', x: x0 / S, y: (top - h) / S + 0.5, w: (x1 - x0) / S, h: h / S + 0.5, line: true, dots: dotted(s), top: s.y0 / S });
  }
  // a dotted or dashed rule has gaps in even its fullest row
  function dotted(s) {
    let most = 0;
    for (let y = s.y0; y < s.y1; y++) most = Math.max(most, inkIn(s.x0, y, s.x1, y + 1));
    return !scanned && most < (s.x1 - s.x0) * 0.88;
  }
  out.push(...lineFields);

  function textIn(x0, y0, x1, y1) {
    return texts.filter(t => { const cy = t.y + t.h / 2, cx = t.x + t.w / 2; return cx > x0 && cx < x1 && cy > y0 && cy < y1; })
      .sort((a, b) => Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x).map(t => t.str).join(' ').trim();
  }

  // ---- 3. Boxes and table cells ----
  const contains = (r, f) => { const cx = (f.x + f.w / 2) * S, cy = (f.y + f.h / 2) * S; return cx > r.x0 && cx < r.x1 && cy > r.y0 && cy < r.y1; };
  const push = (x0, y0, x1, y1) => {
    const w = (x1 - x0) / S, h = (y1 - y0) / S;
    if (w >= 18 && h >= 8) out.push({ type: 'text', x: x0 / S + 1, y: y0 / S + 0.5, w: w - 2, h: h - 1, multi: h >= 30 });
  };
  const emptyCells = cells.filter(r => r.empty);
  for (const r of cells) {
    if (out.some(f => contains(r, f))) continue;
    if (r.empty) { if (r.h / S <= 420) push(r.x0, r.y0, r.x1, r.y1); continue; }
    // box with a printed label inside: use what is left of it
    const pad = 2;
    let ix0 = r.x0 + pad, ix1 = r.x1 - pad, iy0 = r.y0 + pad, iy1 = r.y1 - pad;
    while (iy1 > iy0 && !inkIn(ix0, iy1 - 1, ix1, iy1)) iy1--;
    while (iy0 < iy1 && !inkIn(ix0, iy0, ix1, iy0 + 1)) iy0++;
    while (ix1 > ix0 && !inkIn(ix1 - 1, iy0, ix1, iy1)) ix1--;
    const below = r.y1 - iy1, right = r.x1 - ix1, above = iy0 - r.y0, inkH = iy1 - iy0;
    const nearEmpty = emptyCells.some(q =>
      (Math.abs(q.x0 - r.x1) < 4 * S && Math.min(q.y1, r.y1) - Math.max(q.y0, r.y0) > r.h * 0.5) ||
      (Math.abs(q.y0 - r.y1) < 4 * S && Math.min(q.x1, r.x1) - Math.max(q.x0, r.x0) > r.w * 0.5));
    const label = textIn(r.x0 / S, r.y0 / S, r.x1 / S, r.y1 / S);
    if (below >= 11 * S && below > above * 1.6 && (r.h <= 90 * S || inkH < r.h * 0.35)) push(r.x0, iy1 + S, r.x1, r.y1);
    else if (right >= 45 * S && r.h <= 45 * S && inkH <= 16 * S && (/[:?]\s*$/.test(label) || !nearEmpty && right > r.w * 0.5)) push(ix1 + 3 * S, r.y0, r.x1, r.y1);
  }

  // ---- 4. Blanks that only show up in the text: dotted leaders, [ ] and ( ) ----
  const ctx = detectFields.ctx || (detectFields.ctx = document.createElement('canvas').getContext('2d'));
  for (const t of texts) {
    const re = /[.…·]{5,}|(?:\. ){5,}|\[[\s_]{0,5}\]|\([\s_]{1,5}\)/g;
    let m;
    while ((m = re.exec(t.str))) {
      ctx.font = '20px Arial';
      const full = ctx.measureText(t.str).width || 1;
      const a = t.x + ctx.measureText(t.str.slice(0, m.index)).width / full * t.w;
      const b = t.x + ctx.measureText(t.str.slice(0, m.index + m[0].length)).width / full * t.w;
      if (/^[\[(]/.test(m[0])) { const c = Math.max(6, Math.min(t.h, 11, b - a + 1)); out.push({ type: 'check', x: (a + b) / 2 - c / 2, y: t.y + t.h / 2 - c / 2, w: c, h: c }); }
      // dots followed by a page number are a table of contents
      else if (b - a >= 20 && !/^\s*\d{1,4}\s*$/.test(t.str.slice(m.index + m[0].length) || nextText(t))) {
        const h = 14, base = t.y + t.h / 1.1;
        // where the dots are actually printed: usually on the baseline, sometimes below it
        let top = Math.round((base - t.h * 0.3) * S);
        const end = (base + t.h * 0.5) * S;
        while (top < end && !inkIn((a + 2) * S, top, (b - 2) * S, top + 1)) top++;
        out.push({ type: 'text', x: a, y: t.y + t.h - h + 0.5, w: b - a, h, line: true, dots: true, top: top < end ? top / S : base - 1 });
      }
    }
  }
  function nextText(t) {
    const n = texts.filter(q => q !== t && Math.abs(q.y - t.y) < 3 && q.x >= t.x + t.w - 2).sort((a, b) => a.x - b.x)[0];
    return n ? n.str : 'x';
  }

  // ---- tidy: drop overlaps, attach labels, reading order ----
  const keep = [];
  for (const f of out) {
    const dup = keep.some(k => {
      const ox = Math.min(f.x + f.w, k.x + k.w) - Math.max(f.x, k.x), oy = Math.min(f.y + f.h, k.y + k.h) - Math.max(f.y, k.y);
      return ox > 0 && oy > 0 && ox * oy > 0.4 * Math.min(f.w * f.h, k.w * k.h);
    });
    if (!dup) keep.push(f);
  }
  for (const f of keep) { f.label = labelFor(f, texts, keep); alignToLabel(f, texts); }
  // cells under a column heading are lists, not questions about you
  for (const f of keep) f.grid = f.labelFrom === 'above' && keep.some(q => q !== f && !q.label && Math.abs(q.x - f.x) < 3 && Math.abs(q.w - f.w) < 6 && q.y > f.y && q.y - f.y - f.h < 6);
  return keep;
}

/* The printed words that describe a blank: left of it, else above, else below. */
function labelFor(f, texts, all) {
  texts = splitRuns(texts);
  const words = texts.filter(t => /[\p{L}\p{N}]/u.test(t.str));   // a lone ":" is not a label
  const clean = s => s.replace(/[_…]+|\.{3,}/g, ' ').replace(/\s+/g, ' ').trim();
  const cy = f.y + f.h / 2;
  const row = words.filter(t => Math.min(t.y + t.h, f.y + f.h + 2) - Math.max(t.y, f.y) > t.h * 0.4);
  if (f.type === 'check') {
    const r = row.filter(t => t.x + t.w > f.x + f.w && t.x < f.x + f.w + 25).sort((a, b) => a.x - b.x)[0];
    return r ? clean(r.str) : '';
  }
  // nearest text to the left, stopping at another blank
  const stop = Math.max(-1, ...(all || []).filter(k => k !== f && k.type !== 'check' && k.x + k.w <= f.x + 2 && Math.abs(k.y + k.h / 2 - cy) < 8).map(k => k.x + k.w));
  const left = row.filter(t => t.x + t.w * 0.5 < f.x && t.x + t.w > stop && (t.x + t.w * 0.5 > stop)).sort((a, b) => b.x - a.x);
  let s = '', edge = f.x;
  for (const t of left) { if (edge - (t.x + t.w) > (s ? 12 : 150)) break; s = t.str + ' ' + s; edge = t.x; }
  s = clean(s);
  f.labelFrom = s ? 'left' : 'above';
  if (s) return s.slice(-60);
  const over = (t, a, b) => t.x < f.x + f.w && t.x + t.w > f.x - 4 && t.y + t.h / 2 > a && t.y + t.h / 2 < b;
  const up = words.filter(t => over(t, f.y - 18, f.y + 3)).sort((a, b) => b.y - a.y || a.x - b.x)[0];
  if (up) return clean(up.str).slice(0, 60);
  const dn = f.line && words.filter(t => over(t, f.y + f.h, f.y + f.h + 16)).sort((a, b) => a.y - b.y || a.x - b.x)[0];
  return dn ? clean(dn.str).slice(0, 60) : '';
}

/* Put typed text on the same baseline, and at the same size, as the label beside it.
   f.drop = how far the baseline sits above the bottom of the box; f.auto = preferred text size. */
function alignToLabel(f, texts) {
  if (f.type !== 'text' || f.multi) return;
  const bottom = f.y + f.h;
  const near = splitRuns(texts).filter(t => /[\p{L}\p{N}:]/u.test(t.str)).map(t => ({ t, base: t.y + t.h / 1.1 }))
    .filter(({ t, base }) => base > bottom - (f.dots ? 9 : f.line ? 7 : f.h * 0.75) && base < bottom + 3 && t.x + t.w < f.x + 4 && f.x - t.x - t.w < 150)
    .sort((a, b) => (b.t.x + b.t.w) - (a.t.x + a.t.w))[0];
  const s = near ? Math.max(9, Math.min(13, near.t.h / 1.1)) : 11;
  if (f.line) {
    // level with the label or ":" beside it; only when dots are printed on that same level, lift just enough
    // for tails (g, j, y) to clear them
    const onDots = f.dots && !(near && f.top - near.base >= 1.7);
    const base = onDots ? f.top - 0.22 * s - 0.4 : near ? near.base : bottom - 2, mid = base - 0.35 * s;
    const low = f.dots ? base + 0.28 * s : Math.max(bottom, base + 0.28 * s);
    f.h = 2 * (low - mid); f.y = low - f.h; f.drop = low - base; f.auto = s;
  } else if (near && near.base + 0.2 * s < bottom + 1 && near.base - 0.75 * s > f.y - 1) { f.drop = bottom - near.base; f.auto = s; }
}

/* One run of text can hold "Name ____ Phone ____": cut it at the blanks. */
function splitRuns(texts) {
  if (splitRuns.from === texts) return splitRuns.to;
  const ctx = splitRuns.ctx || (splitRuns.ctx = document.createElement('canvas').getContext('2d')), out = [];
  ctx.font = '20px Arial';
  for (const t of texts) {
    const re = /_{3,}|\.{5,}|\u2026{2,}|\s{4,}/g;
    if (!re.test(t.str)) { out.push(t); continue; }
    re.lastIndex = 0;
    const full = ctx.measureText(t.str).width || 1, at = i => t.x + ctx.measureText(t.str.slice(0, i)).width / full * t.w;
    let a = 0, m;
    const add = b => { if (t.str.slice(a, b).trim()) out.push({ ...t, str: t.str.slice(a, b), x: at(a), w: at(b) - at(a) }); };
    while ((m = re.exec(t.str))) { add(m.index); a = m.index + m[0].length; }
    add(t.str.length);
  }
  splitRuns.from = texts; splitRuns.to = out;
  return out;
}
