/* Adviesrapport-vertaler – app-logica (alles lokaal in de browser) */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const { PDFDocument, StandardFonts, rgb } = PDFLib;

  // pdf.js worker vanuit inline code (geen externe bestanden nodig)
  const workerSrc = document.getElementById('pdfjs-worker').textContent;
  pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));

  const state = {
    file: null, bytes: null, pages: [], entities: [], tr: null, missing: new Map(),
    outBytes: null, srcDoc: null, outDoc: null, user: {}, previewPage: 2
  };
  const fmt = n => n.toLocaleString('nl-NL');

  function newTranslator() {
    const tr = new VCore.Translator(VERTAAL_TM, VERTAAL_RULES);
    tr.addKeep(VERTAAL_KEEP);
    tr.setEntities(state.entities);
    for (const s in state.user) setUser(tr, s, state.user[s]);
    return tr;
  }
  function setUser(tr, s, en) {
    tr.user[s] = en;
    // ook als patroon opslaan, zodat dezelfde zin met andere bedragen/namen ook herkend wordt
    const { key, vals } = tr.key(s);
    let tpl = en;
    vals.forEach((v, i) => { if (v && tpl.includes(v)) tpl = tpl.split(v).join('{' + i + '}'); });
    tr.tm[key] = tpl;
  }

  // ---------- UI helpers ----------
  function progress(p, msg) {
    $('#progress').hidden = false;
    $('#bar').style.width = Math.round(p * 100) + '%';
    $('#progressText').textContent = msg;
  }
  function show(id, on) { $(id).hidden = !on; }

  // ---------- Kleuren uit de gerenderde pagina ----------
  function sampleColors(ctx, vp, x0, y0, x1, y1) {
    const p0 = vp.convertToViewportPoint(x0, y1), p1 = vp.convertToViewportPoint(x1, y0);
    let cx = Math.max(0, Math.floor(Math.min(p0[0], p1[0]))), cy = Math.max(0, Math.floor(Math.min(p0[1], p1[1])));
    let cw = Math.max(1, Math.ceil(Math.abs(p1[0] - p0[0]))), ch = Math.max(1, Math.ceil(Math.abs(p1[1] - p0[1])));
    cw = Math.min(cw, ctx.canvas.width - cx); ch = Math.min(ch, ctx.canvas.height - cy);
    if (cw <= 0 || ch <= 0) return { bg: [255, 255, 255], fg: [60, 60, 70] };
    const d = ctx.getImageData(cx, cy, cw, ch).data;
    const hist = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      const e = hist.get(k); if (e) { e.n++; e.r += d[i]; e.g += d[i + 1]; e.b += d[i + 2]; } else hist.set(k, { n: 1, r: d[i], g: d[i + 1], b: d[i + 2] });
    }
    const arr = [...hist.values()].sort((a, b) => b.n - a.n);
    const c = e => [e.r / e.n, e.g / e.n, e.b / e.n];
    const bg = c(arr[0]);
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // tekstkleur = gemiddelde van de 'kern'-pixels (verst van achtergrond), niet de anti-alias randen
    const ink = arr.map(e => ({ e, d: dist(c(e), bg) })).filter(o => o.d > 60).sort((a, b) => b.d - a.d);
    const tot = ink.reduce((t, o) => t + o.e.n, 0);
    let fg = null;
    if (tot > 0) {
      let take = Math.max(1, tot * 0.3), r = 0, g = 0, bl = 0, n = 0;
      for (const o of ink) { const k = Math.min(o.e.n, take - n); r += o.e.r / o.e.n * k; g += o.e.g / o.e.n * k; bl += o.e.b / o.e.n * k; n += k; if (n >= take) break; }
      fg = [r / n, g / n, bl / n];
    }
    return { bg, fg: fg || [60, 60, 70] };
  }

  // ---------- Stap 1: PDF analyseren ----------
  async function analyze(bytes) {
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
    state.srcDoc = doc;
    const pages = [];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    for (let p = 1; p <= doc.numPages; p++) {
      progress((p - 1) / doc.numPages * 0.85, `Pagina ${p} van ${doc.numPages} analyseren…`);
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 2 });
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const tc = await page.getTextContent();
      const items = tc.items.filter(i => i.str !== undefined).map(i => ({
        str: i.str, x: i.transform[4], y: i.transform[5], w: i.width,
        size: Math.hypot(i.transform[2], i.transform[3]) || Math.abs(i.transform[0]), font: i.fontName
      }));
      const blocks = VCore.buildBlocks(VCore.buildLines(items));
      for (const b of blocks) {
        let name = '';
        try { const f = page.commonObjs.get(b.font); name = (f && (f.name || f.loadedName)) || ''; } catch (e) { }
        b.bold = /bold|black|heavy|semibold|demi/i.test(name);
        const col = sampleColors(ctx, vp, b.x - 0.5, b.yBottom, b.x2 + 0.5, b.yTop);
        b.bg = col.bg; b.fg = col.fg;
        b.lineCols = b.lines.length > 1 ? b.lines.map(l => sampleColors(ctx, vp, l.x - 0.5, l.y - l.size * 0.28, l.x2 + 0.5, l.y + l.size * 0.95)) : null;
      }
      // uitlijning van losse regels afleiden uit kolom-buren
      for (const b of blocks) {
        if (b.align) continue;
        let L = 0, R = 0, C = 0;
        for (const c of blocks) {
          if (c === b) continue;
          if (Math.abs(c.lines[0].y - b.lines[0].y) > 160) continue;
          if (Math.min(c.x2, b.x2) - Math.max(c.x, b.x) <= 0) continue;
          const dl = Math.abs(c.x - b.x), dr = Math.abs(c.x2 - b.x2), dc = Math.abs((c.x + c.x2) / 2 - (b.x + b.x2) / 2);
          if (dl < 1.2) L++; else if (dr < 1.2 && dl > 2) R++; else if (dc < 1.2 && dl > 2) C++;
        }
        b.align = (R > L && R >= C) ? 'right' : (C > L && C > R) ? 'center' : 'left';
      }
      const v1 = page.getViewport({ scale: 1 });
      // ruimte links/rechts tot de buren op dezelfde regel (voor langere Engelse labels)
      for (const b of blocks) {
        const y = b.lines[0].y; let lo = 18, hi = v1.width - 18;
        for (const c of blocks) {
          if (c === b) continue;
          const hit = c.lines.some(l => Math.abs(l.y - y) < b.size * 1.2);
          if (!hit) continue;
          if (c.x2 <= b.x + 0.5) lo = Math.max(lo, c.x2 + b.size * 0.8);
          else if (c.x >= b.x2 - 0.5) hi = Math.min(hi, c.x - b.size * 0.8);
        }
        b.lo = Math.min(lo, b.x); b.hi = Math.max(hi, b.x2);
        if (b.lines.length > 1) b.lines.forEach(l => {
          let lhi = v1.width - 18, llo = 18;
          for (const c of blocks) { if (c === b) continue; for (const m of c.lines) {
            if (Math.abs(m.y - l.y) > l.size * 1.2) continue;
            if (m.x >= l.x2 - 0.5) lhi = Math.min(lhi, m.x - l.size * 0.8);
            else if (m.x2 <= l.x + 0.5) llo = Math.max(llo, m.x2 + l.size * 0.8);
          } }
          l.lo = Math.min(llo, l.x); l.hi = Math.max(lhi, l.x2);
        });
      }
      pages.push({ blocks, w: v1.width, h: v1.height });
    }
    return pages;
  }

  // ---------- Stap 2: vertalen ----------
  function parseSkip(str, n) {
    const set = new Set();
    (str || '').split(/[,;\s]+/).filter(Boolean).forEach(part => {
      const m = part.match(/^(\d+)(?:-(\d+))?$/);
      if (m) { const a = +m[1], b = m[2] ? +m[2] : a; for (let i = Math.min(a, b); i <= Math.max(a, b) && i <= n; i++) set.add(i); }
    });
    return set;
  }
  function translateAll() {
    state.entities = VCore.expandNames($('#entities').value.split('\n').map(s => s.trim()).filter(Boolean));
    state.tr = newTranslator();
    const skip = parseSkip($('#skipPages').value, state.pages.length);
    state.missing = new Map();
    let total = 0, done = 0;
    state.pages.forEach((pg, pi) => {
      for (const b of pg.blocks) {
        b.res = null;
        if (skip.has(pi + 1)) continue;
        const r = state.tr.translateBlock(b);
        b.res = r;
        if (r.src === 'num') continue;
        total++;
        if (r.src === 'missing' || r.src === 'partial') {
          for (const s of r.missing) {
            const e = state.missing.get(s) || { count: 0, pages: new Set() };
            e.count++; e.pages.add(pi + 1); state.missing.set(s, e);
          }
          if (r.src === 'partial') done++;
        } else done++;
      }
    });
    $('#statPages').textContent = fmt(state.pages.length);
    $('#statBlocks').textContent = fmt(total);
    $('#statDone').textContent = total ? Math.round(done / total * 100) + '%' : '–';
    $('#statMissing').textContent = fmt(state.missing.size);
    renderMissing();
  }

  // ---------- Stap 3: Engelse PDF bouwen ----------
  function sanitizer(font) {
    const set = new Set(font.getCharacterSet());
    const map = { '≤': '<=', '≥': '>=', '≈': '~', '→': '->', ' ': ' ', ' ': ' ', ' ': ' ' };
    return s => Array.from(s).map(ch => set.has(ch.codePointAt(0)) ? ch : (map[ch] !== undefined ? map[ch] : '')).join('');
  }
  function wrap(text, font, size, width) {
    const words = text.split(' '); const lines = []; let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (!cur || font.widthOfTextAtSize(t, size) <= width) cur = t; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  }
  const C = a => rgb(a[0] / 255, a[1] / 255, a[2] / 255);

  function drawLine(page, font, txt, size, x, x2, y, align, fg) {
    const w = font.widthOfTextAtSize(txt, size);
    let px = x;
    if (align === 'right') px = x2 - w; else if (align === 'center') px = (x + x2) / 2 - w / 2;
    page.drawText(txt, { x: px, y, size, font, color: C(fg) });
  }
  function fitSingle(font, txt, size, avail) {
    const w = font.widthOfTextAtSize(txt, size);
    if (avail > 4 && w > avail * 1.12) return Math.max(size * 0.72, size * avail * 1.12 / w);
    return size;
  }

  async function buildPdf() {
    progress(0.9, 'Engelse PDF opbouwen…');
    const pdf = await PDFDocument.load(state.bytes, { ignoreEncryption: true });
    const reg = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const sanR = sanitizer(reg), sanB = sanitizer(bold);
    const pages = pdf.getPages();
    state.pages.forEach((pg, pi) => {
      const page = pages[pi];
      const texts = [];
      // Labels (bijv. "Einde relatie:") die in het Engels langer zijn: de tekst erachter op dezelfde regel opschuiven i.p.v. het label te verkleinen
      const isTr = x => x.res && x.res.src !== 'num' && x.res.mode !== 'lines' && x.res.en !== x.text && x.lines.length === 1;
      const shiftNb = (x2, y0, xEnd, size, fits) => {
        const nb = pg.blocks.filter(o => o.x > x2 - 0.5 && Math.abs(o.lines[0].y - y0) < 1.5).sort((a, c) => a.x - c.x)[0];
        if (!nb || nb.lines.length !== 1 || !nb.res || nb.res.mode === 'lines') return false;
        if (!fits && !isTr(nb)) nb.redraw = true;
        if (!fits || (isTr(nb) && nb.x - x2 < size * 1.5)) { nb.shiftX = xEnd + size * 0.45; nb.align = 'left'; return true; }
        return false;
      };
      for (const b of pg.blocks) {
        if (!b.res || b.res.mode !== 'lines' || b.align === 'right' || b.align === 'center') continue;
        const font = b.bold ? bold : reg, san = b.bold ? sanB : sanR;
        b.lines.forEach((l, i) => {
          const en = b.res.lines[i]; if (!en || en === l.str) return;
          const t0 = san(en); if (!t0) return;
          const w = font.widthOfTextAtSize(t0, l.size);
          const fits = w <= Math.max((l.hi || l.x2) - l.x, l.x2 - l.x);
          if (fits) return;
          if (shiftNb(l.x2, l.y, l.x + w, l.size, false)) l.fullWidth = true;
        });
      }
      for (const b of pg.blocks) {
        if (!isTr(b) || b.align === 'right' || b.align === 'center') continue;
        const t0 = (b.bold ? sanB : sanR)(b.res.en); if (!t0) continue;
        const w = (b.bold ? bold : reg).widthOfTextAtSize(t0, b.size);
        const fits = w <= Math.max(b.hi - b.x, b.x2 - b.x);
        if (fits && !/:\s*$/.test(t0)) continue;
        const y0 = b.lines[0].y;
        const nb = pg.blocks.filter(o => o !== b && o.x > b.x2 - 0.5 && Math.abs(o.lines[0].y - y0) < 1.5).sort((a, c) => a.x - c.x)[0];
        if (!nb || nb.lines.length !== 1 || !nb.res || nb.res.mode === 'lines') continue;
        if (!isTr(nb)) { if (fits) continue; nb.redraw = true; }
        const nx = b.x + w + b.size * 0.45;
        if (!fits || nb.x - b.x2 < b.size * 1.5) { nb.shiftX = nx; nb.align = 'left'; if (!fits) b.fullWidth = true; }
      }
      for (const b of pg.blocks) {
        const r = b.res; if (!r || (r.src === 'num' && !b.redraw)) continue;
        const font = b.bold ? bold : reg, san = b.bold ? sanB : sanR;
        if (r.mode === 'lines') {
          b.lines.forEach((l, i) => {
            const en = r.lines[i];
            if (en === l.str) return;
            const col = b.lineCols ? b.lineCols[i] : b;
            page.drawRectangle({ x: l.x - 0.8, y: l.y - l.size * 0.3, width: l.x2 - l.x + 1.6, height: l.size * 1.28, color: C(col.bg) });
            const t = san(en); if (!t) return;
            const av = b.align === 'right' ? l.x2 - (l.lo || l.x) : b.align === 'center' ? (l.x2 - l.x) * 1.12 : (l.hi || l.x2) - l.x;
            const w0 = font.widthOfTextAtSize(t, l.size);
            const s = l.fullWidth || w0 <= av ? l.size : Math.max(l.size * 0.7, l.size * av / w0);
            texts.push(() => drawLine(page, font, t, s, l.x, l.x2, l.y, b.align, col.fg));
          });
          continue;
        }
        if (r.en === b.text && !b.redraw) continue;
        const t = san(b.redraw ? (r.src === 'num' ? b.text : (r.en || b.text)) : r.en);
        const ext = b.lines.length > 1 ? b.size * 0.08 : 0;
        page.drawRectangle({ x: b.x - 0.8 - ext, y: b.yBottom - 0.3, width: b.x2 - b.x + 0.8 + 2 * ext, height: b.yTop - b.yBottom + 0.6, color: C(b.bg) });
        if (!t) continue;
        const W = b.x2 - b.x;
        if (b.lines.length === 1) {
          const bx = b.shiftX || b.x;
          let avail = b.align === 'right' ? b.x2 - b.lo : b.align === 'center' ? 2 * Math.min((b.x + b.x2) / 2 - b.lo, b.hi - (b.x + b.x2) / 2) : b.hi - bx;
          avail = Math.max(avail, b.shiftX ? Math.max(b.hi, b.x2) - bx : W);
          const w0 = font.widthOfTextAtSize(t, b.size);
          const s = b.fullWidth || w0 <= avail ? b.size : Math.max(b.size * 0.7, b.size * avail / w0);
          texts.push(() => drawLine(page, font, t, s, bx, Math.max(b.x2, bx), b.lines[0].y, b.align, b.fg));
        } else {
          let s = b.size, lines;
          for (; ;) {
            lines = wrap(t, font, s, W + 0.5);
            if (lines.length <= b.lines.length || s <= b.size * 0.7) break;
            s -= b.size * 0.03;
          }
          const lead = b.leading * s / b.size;
          texts.push(() => lines.forEach((ln, i) => drawLine(page, font, ln, s, b.x, b.x2, b.lines[0].y - i * lead, b.align === 'right' || b.align === 'center' ? b.align : 'left', b.fg)));
        }
      }
      texts.forEach(f => f());
    });
    if ($('#addNote').checked && pages[0]) {
      const p = pages[0], { width, height } = p.getSize();
      const note = 'English translation for information purposes only. The Dutch original is legally binding.';
      const s = 7, w = reg.widthOfTextAtSize(note, s);
      p.drawRectangle({ x: width - w - 34, y: height - 26, width: w + 12, height: 14, color: rgb(1, 1, 1), opacity: 0.85 });
      p.drawText(note, { x: width - w - 28, y: height - 22, size: s, font: reg, color: rgb(0.35, 0.35, 0.4) });
    }
    pdf.setTitle((pdf.getTitle() || 'Advice report') + ' (EN)');
    pdf.setLanguage && pdf.setLanguage('en');
    state.outBytes = await pdf.save();
    state.outDoc = await pdfjsLib.getDocument({ data: state.outBytes.slice(0) }).promise;
    progress(1, 'Klaar.');
  }

  // ---------- Voorvertoning ----------
  async function renderInto(doc, n, canvas) {
    const page = await doc.getPage(n);
    const box = canvas.parentElement.clientWidth || 400;
    const base = page.getViewport({ scale: 1 });
    const scale = box / base.width * (window.devicePixelRatio || 1);
    const vp = page.getViewport({ scale });
    canvas.width = vp.width; canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  }
  async function preview() {
    const n = Math.min(Math.max(1, state.previewPage), state.pages.length);
    state.previewPage = n;
    $('#pageNo').textContent = `Pagina ${n} van ${state.pages.length}`;
    await Promise.all([renderInto(state.srcDoc, n, $('#cvSrc')), renderInto(state.outDoc, n, $('#cvOut'))]);
  }

  // ---------- Controlelijst ontbrekende zinnen ----------
  function renderMissing() {
    const box = $('#missingList'); box.innerHTML = '';
    const arr = [...state.missing.entries()].sort((a, b) => Math.min(...a[1].pages) - Math.min(...b[1].pages));
    show('#missingEmpty', arr.length === 0);
    for (const [s, info] of arr) {
      const row = document.createElement('div'); row.className = 'mrow';
      const pgs = [...info.pages].sort((a, b) => a - b);
      row.innerHTML = '<div class="msrc"><span class="mpg"></span><span class="mtxt"></span></div><textarea rows="2" placeholder="Engelse vertaling (leeg = Nederlands laten staan)"></textarea>';
      row.querySelector('.mpg').textContent = 'p. ' + pgs.slice(0, 6).join(', ') + (pgs.length > 6 ? '…' : '');
      row.querySelector('.mpg').title = 'Toon pagina ' + pgs[0];
      row.querySelector('.mpg').onclick = () => { state.previewPage = pgs[0]; preview(); $('#previewCard').scrollIntoView({ behavior: 'smooth' }); };
      row.querySelector('.mtxt').textContent = s;
      const ta = row.querySelector('textarea'); ta.dataset.src = s;
      if (state.user[s]) ta.value = state.user[s];
      box.appendChild(row);
    }
  }
  function collectUser() {
    document.querySelectorAll('#missingList textarea').forEach(ta => {
      const v = ta.value.trim(); if (v) state.user[ta.dataset.src] = v;
    });
  }

  // ---------- Hoofdflow ----------
  async function run(file) {
    try {
      state.file = file;
      state.bytes = new Uint8Array(await file.arrayBuffer());
      show('#results', false); show('#error', false);
      $('#fileName').textContent = file.name;
      state.pages = await analyze(state.bytes);
      if (!$('#entities').dataset.touched) {
        $('#entities').value = VCore.detectPeople(state.pages.map(pg => pg.blocks.map(b => b.text))).join('\n');
      }
      translateAll();
      await buildPdf();
      show('#results', true);
      state.previewPage = Math.min(2, state.pages.length);
      await preview();
      setTimeout(() => { $('#progress').hidden = true; }, 600);
    } catch (e) {
      console.error(e);
      $('#error').textContent = 'Er ging iets mis bij het verwerken van de PDF: ' + (e && e.message ? e.message : e);
      show('#error', true); $('#progress').hidden = true;
    }
  }
  async function rebuild() {
    if (!state.bytes) return;
    collectUser();
    translateAll();
    await buildPdf();
    await preview();
    setTimeout(() => { $('#progress').hidden = true; }, 600);
  }

  function download(bytes, name, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ---------- Events ----------
  const drop = $('#drop'), inp = $('#fileInput');
  drop.addEventListener('click', () => inp.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); } });
  inp.addEventListener('change', () => { if (inp.files[0]) run(inp.files[0]); });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) run(f); });
  $('#entities').addEventListener('input', e => { e.target.dataset.touched = '1'; });

  $('#btnDownload').onclick = () => {
    const base = (state.file ? state.file.name.replace(/\.pdf$/i, '') : 'adviesrapport');
    download(state.outBytes, base + ' - EN.pdf', 'application/pdf');
  };
  $('#btnApply').onclick = rebuild;
  $('#btnRebuild').onclick = rebuild;
  $('#prev').onclick = () => { state.previewPage--; preview(); };
  $('#next').onclick = () => { state.previewPage++; preview(); };
  $('#btnExport').onclick = () => {
    collectUser();
    download(JSON.stringify(state.user, null, 2), 'vertaalgeheugen-eigen.json', 'application/json');
  };
  $('#btnImport').onclick = () => $('#importInput').click();
  $('#importInput').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      Object.assign(state.user, obj);
      $('#importMsg').textContent = fmt(Object.keys(obj).length) + ' vertalingen geïmporteerd.';
      if (state.bytes) rebuild(); else renderMissing();
    } catch (err) { $('#importMsg').textContent = 'Ongeldig JSON-bestand.'; }
    e.target.value = '';
  };
  $('#btnCopy').onclick = async () => {
    const obj = {}; for (const s of state.missing.keys()) obj[s] = '';
    const txt = 'Vertaal de waarden van dit JSON-object naar het Engels (Britse spelling, hypotheekterminologie). ' +
      'Laat bedragen, data, namen en {0}-variabelen ongewijzigd. Geef alleen geldig JSON terug, met dezelfde sleutels:\n\n' + JSON.stringify(obj, null, 2);
    try { await navigator.clipboard.writeText(txt); $('#importMsg').textContent = 'Gekopieerd naar klembord.'; }
    catch (e) { $('#importMsg').textContent = 'Kopiëren niet toegestaan in deze browser.'; }
  };
  window.addEventListener('resize', () => { if (state.outDoc) { clearTimeout(window.__rz); window.__rz = setTimeout(preview, 250); } });
})();
