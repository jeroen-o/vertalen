/* Gedeelde kern: segmentatie + vertaling. Werkt in browser en Node. */
(function (root) {
  'use strict';

  // ---------- Segmentatie ----------
  // items: [{str, x, y, w, size, font}] in PDF-coördinaten (y = baseline, omhoog)
  function buildLines(items) {
    const its = items.filter(i => i.str && i.str.trim() !== '' || (i.str === ' '))
      .map(i => Object.assign({}, i));
    its.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const chunks = [];
    for (const it of its) {
      if (it.str.trim() === '') continue;
      let best = null;
      for (let k = chunks.length - 1; k >= 0 && k >= chunks.length - 40; k--) {
        const c = chunks[k];
        if (Math.abs(c.y - it.y) > Math.max(c.size, it.size) * 0.3) continue;
        if (Math.abs(c.size - it.size) > 0.6) continue;
        const gap = it.x - c.x2;
        if (gap > -0.5 * it.size && gap < 0.55 * it.size && c.font === it.font) { best = c; break; }
      }
      if (best) {
        const gap = it.x - best.x2;
        const needSpace = gap > 0.12 * it.size && !/\s$/.test(best.str) && !/^\s/.test(it.str);
        best.str += (needSpace ? ' ' : '') + it.str;
        best.x2 = Math.max(best.x2, it.x + it.w);
      } else {
        chunks.push({ str: it.str, x: it.x, x2: it.x + it.w, y: it.y, size: it.size, font: it.font });
      }
    }
    chunks.forEach(c => { c.str = c.str.replace(/\s+/g, ' ').trim(); });
    return chunks.filter(c => c.str);
  }

  function buildBlocks(chunks) {
    const cs = chunks.slice().sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const blocks = [];
    for (const c of cs) {
      let target = null;
      for (let k = blocks.length - 1; k >= 0; k--) {
        const b = blocks[k];
        const last = b.lines[b.lines.length - 1];
        const dy = last.y - c.y;
        if (dy <= 0.3 * c.size) continue;
        if (dy > 2.45 * c.size) continue;
        if (Math.abs(last.size - c.size) > 0.3 || last.font !== c.font) continue;
        const overlap = Math.min(b.x2, c.x2) - Math.max(b.x, c.x);
        if (overlap <= 0) continue;
        // niet samenvoegen als de huidige regel al een "losse cel" is (getal/bedrag)
        if (isNumberish(last.str) || isNumberish(c.str)) continue;
        // regels in alinea: x-start gelijk, of beide gecentreerd/rechts uitgelijnd
        const sameLeft = Math.abs(b.x - c.x) < 1.5;
        const sameRight = Math.abs(last.x2 - c.x2) < 1.5;
        const sameCenter = Math.abs((last.x + last.x2) / 2 - (c.x + c.x2) / 2) < 2;
        if (!(sameLeft || sameRight || sameCenter)) continue;
        // woordafbreking: vorige regel moet 'vol' zijn (volgende woord paste er niet meer achter)
        const avg = (c.x2 - c.x) / Math.max(1, c.str.length);
        const fw = (c.str.split(' ')[0].length + 1) * avg;
        const wmax = Math.max(b.x2 - b.x, c.x2 - c.x, ...b.lines.map(l => l.x2 - l.x));
        if ((last.x2 - last.x) + fw < 0.9 * wmax) continue;
        // lijn-afstand consistent met eerdere regels
        if (b.lines.length >= 2) {
          const prevDy = b.lines[b.lines.length - 2].y - last.y;
          if (Math.abs(prevDy - dy) > 0.35 * c.size) continue;
        }
        target = b; break;
      }
      if (target) {
        target.lines.push(c);
        target.x = Math.min(target.x, c.x);
        target.x2 = Math.max(target.x2, c.x2);
      } else {
        blocks.push({ lines: [c], x: c.x, x2: c.x2, size: c.size, font: c.font });
      }
    }
    for (const b of blocks) {
      b.text = joinLines(b.lines.map(l => l.str));
      b.yTop = b.lines[0].y + b.size * 0.95;
      b.yBottom = b.lines[b.lines.length - 1].y - b.size * 0.28;
      if (b.lines.length > 1) b.leading = (b.lines[0].y - b.lines[b.lines.length - 1].y) / (b.lines.length - 1);
      else b.leading = b.size * 1.5;
      const L = b.lines;
      if (L.length > 1) {
        const sl = L.every(l => Math.abs(l.x - L[0].x) < 1.5);
        const sr = L.every(l => Math.abs(l.x2 - L[0].x2) < 1.5);
        b.align = sl ? 'left' : sr ? 'right' : 'center';
      } else b.align = null;
    }
    return blocks;
  }

  function joinLines(arr) {
    let s = '';
    for (const t of arr) {
      if (!s) { s = t; continue; }
      if (/[a-zà-ÿ]-$/.test(s) && /^[a-zà-ÿ]/.test(t)) s = s.slice(0, -1) + t; // afbreekstreepje
      else s += ' ' + t;
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  // ---------- Normalisatie / placeholders ----------
  const NUM_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|-?€\s?-?\d+(?:\.\d{3})*(?:,\d+)?(?:,-)?|\d+(?:[.,]\d+)*\s?%|\d{1,2}-\d{1,2}-\d{4}|\d{4}-\d{2}-\d{2}|\d+(?:[.,]\d+)*/g;

  function isNumberish(s) {
    const t = s.replace(NUM_RE, '').replace(/[\s\-–+*()/:|x×]/g, '');
    return t === '';
  }

  function escRe(x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function makeTokenRe(entities) {
    const ents = (entities || []).filter(e => e && e.length > 1).sort((a, b) => b.length - a.length).map(escRe);
    const num = NUM_RE.source;
    const src = ents.length ? '(?<![\\wÀ-ÿ])(?:' + ents.join('|') + ')(?![\\wÀ-ÿ])|' + num : num;
    return new RegExp(src, 'g');
  }
  function toKey(s, tokRe) {
    const vals = [];
    const re = tokRe || new RegExp(NUM_RE.source, 'g');
    re.lastIndex = 0;
    const key = s.replace(/\s+/g, ' ').trim().replace(re, m => { vals.push(m); return '{' + (vals.length - 1) + '}'; });
    return { key, vals };
  }
  function fill(tpl, vals) {
    const out = tpl.replace(/\{(\d+)\}/g, (m, i) => (vals[+i] !== undefined ? vals[+i] : m));
    // enkelvoud: "1 years" -> "1 year"
    return out.replace(/(^|[^\d.,])1 (year|month|day|yr|mth)s\b/g, '$11 $2');
  }

  // Herken namen van klanten/adviseur uit de tekstblokken van het rapport
  function detectPeople(pages) {
    const ents = new Set();
    const dateRe = /^(.+?)\s*\|\s*\d{2}-\d{2}-\d{4}$/;
    for (const pg of pages.slice(0, 3)) for (const t of pg) {
      const m = t.match(dateRe);
      if (m) m[1].split(/\s+&\s+|\s+en\s+/).forEach(n => ents.add(n.trim()));
    }
    for (const pg of pages.slice(0, 4)) for (const t of pg) {
      const m = t.match(/^([A-ZÀ-Ý][\wÀ-ÿ'’-]+(?: [\wÀ-ÿ'’-]+){1,4}) \(\d{2}\)$/);
      if (m) ents.add(m[1].trim());
    }
    for (const pg of pages) for (const t of pg) {
      const m = t.match(/Neem (?:gerust )?contact op met (.+?) via /);
      if (m) ents.add(m[1].trim());
      const g = t.match(/^(?:Beste|Geachte) (.+?),/);
      if (g) g[1].split(/\s+en\s+|\s*&\s*/).forEach(n => { n = n.trim(); if (/^[A-ZÀ-Ý]/.test(n) && n.split(' ').length <= 4) ents.add(n); });
    }
    return [...ents].filter(e => e.length > 1);
  }
  function expandNames(people) {
    const ents = new Set(people);
    for (const full of people) {
      if (/[()]/.test(full)) { ents.add(full.replace(/\s*\(.*?\)\s*/g, ' ').trim()); continue; } // kantoor/adviseur
      const parts = full.split(/\s+/);
      if (parts.length >= 2) {
        const first = parts[0], last = parts.slice(1).join(' ');
        ents.add(first); ents.add(last); ents.add(last + ', ' + first[0] + '.');
        ents.add('(' + first + ')'); ents.add('(' + first.toUpperCase() + ')');
      }
    }
    for (const e of [...ents]) ents.add(e.toUpperCase());
    return [...ents].filter(e => e.length > 1);
  }
  function detectEntities(pages) { return expandNames(detectPeople(pages)); }

  function splitSentences(s) {
    // splits op . ? ! gevolgd door spatie + hoofdletter / € / *
    const out = [];
    const re = /(.+?[.?!])(?=\s+(?:[A-ZÀ-Ý€*"(]|$))|(.+?)$/g;
    let m; const str = s.trim();
    let rest = str;
    const parts = str.split(/(?<=[.?!])\s+(?=[A-ZÀ-Ý€*"(])/);
    for (const p of parts) if (p.trim()) out.push(p.trim());
    return out;
  }

  // ---------- Vertaler ----------
  function Translator(tm, rules) {
    this.tm = Object.create(null);
    this.tokRe = null;     // key -> template
    this.user = Object.create(null);   // gebruikerscorrecties (volledige tekst -> vertaling)
    this.rules = (rules || []).map(r => ({ re: new RegExp('^' + r[0] + '$'), en: r[1] }));
    this.addTM(tm || {});
  }
  Translator.prototype.addTM = function (obj) {
    // sleutels in het TM zijn al genormaliseerd ({0}, {1}, ...); array van paren of object
    const pairs = Array.isArray(obj) ? obj : Object.keys(obj).map(k => [k, obj[k]]);
    for (const p of pairs) this.tm[p[0]] = p[1];
    // meerzins-items ook per zin registreren (zodat losse zinnen elders ook herkend worden)
    for (const [nl, en] of pairs) {
      const a = splitSentences(nl), b = splitSentences(en);
      if (a.length < 2 || a.length !== b.length) continue;
      a.forEach((sn, i) => {
        const ph = []; sn.replace(/\{(\d+)\}/g, (m, d) => { if (!ph.includes(d)) ph.push(d); return m; });
        const ok = (b[i].match(/\{(\d+)\}/g) || []).every(m => ph.includes(m.slice(1, -1)));
        if (!ok) return;
        const ren = s => s.replace(/\{(\d+)\}/g, (m, d) => '{' + ph.indexOf(d) + '}');
        const k = ren(sn); if (this.tm[k] === undefined) this.tm[k] = ren(b[i]);
      });
    }
  };
  Translator.prototype.addKeep = function (arr) { for (const k of arr) { const kk = /\{\d+\}/.test(k) ? k : toKey(k).key; this.tm[kk] = kk; } };
  Translator.prototype.setEntities = function (ents) {
    this.entities = ents.slice();
    this.tokRe = makeTokenRe(ents);
  };
  Translator.prototype.key = function (s) { return toKey(s, this.tokRe); };
  Translator.prototype.lookupSentence = function (s) {
    s = s.replace(/\s+/g, ' ').trim();
    if (this.user[s] !== undefined) return { en: this.user[s], src: 'user' };
    if (isNumberish(s)) return { en: s, src: 'num' };
    const { key, vals } = toKey(s, this.tokRe);
    if (key.replace(/\{\d+\}/g, '').replace(/[\s\-–+*()/:|&,.]/g, '') === '') return { en: s, src: 'num' };
    if (this.tm[key] !== undefined) return { en: fill(this.tm[key], vals), src: 'tm' };
    for (const r of this.rules) {
      const m = s.match(r.re);
      if (m) {
        const self = this;
        const en = r.en.replace(/\$(\d)|\$T(\d)/g, (x, a, b) => {
          if (a) return m[+a] || '';
          const inner = self.lookupSentence(m[+b] || '');
          return inner ? inner.en : (m[+b] || '');
        });
        return { en, src: 'rule' };
      }
    }
    // label met dubbele punt: "Label: waarde"
    const lm = s.match(/^([^:]{2,60}):(?:\s+(.*))?$/);
    if (lm) {
      const L = this.lookupSentence(lm[1]);
      if (L && L.src !== 'num') {
        if (!lm[2]) return { en: L.en + ':', src: 'tm' };
        const V = this.lookupSentence(lm[2]);
        return { en: L.en + ': ' + (V ? V.en : lm[2]), src: 'tm' };
      }
    }
    // rij met losse waarden ("Ja Nee Ja", "Beperkt Volledig Niet")
    const words = s.split(' ');
    if (words.length > 1 && words.length <= 10) {
      const tw = words.map(w => { const k = toKey(w, this.tokRe); return this.tm[k.key] !== undefined ? fill(this.tm[k.key], k.vals) : null; });
      if (tw.every(x => x !== null)) return { en: tw.join(' '), src: 'tm' };
    }
    // codes zonder spaties (polis-/rekeningnummers, IBAN, kenmerken)
    if (!/\s/.test(s) && /\d|\{\d+\}/.test(s) && !/[a-z]{4,}/.test(s.replace(/\{\d+\}/g, ''))) return { en: s, src: 'num' };
    // adresregels (postcode / straatnaam + huisnummer) ongewijzigd laten
    if (s.split(' ').length <= 8 && (/\b\d{4} ?[A-Z]{2}\b/.test(s) || /[a-zà-ÿ](straat|weg|laan|plein|gracht|kade|singel|dijk|steeg|hof|park|dreef|pad)\s+\d+/i.test(s))) return { en: s, src: 'num' };
    return null;
  };
  Translator.prototype.translate = function (text) {
    const t = text.replace(/\s+/g, ' ').trim();
    const whole = this.lookupSentence(t);
    if (whole) return whole;
    const sents = splitSentences(t);
    if (sents.length > 1) {
      const out = []; let miss = 0; const missing = [];
      for (const s of sents) {
        const r = this.lookupSentence(s);
        if (r) out.push(r.en); else { out.push(s); miss++; missing.push(s); }
      }
      if (miss === 0) return { en: out.join(' '), src: 'tm' };
      if (miss < sents.length) return { en: out.join(' '), src: 'partial', missing };
    }
    return { en: t, src: 'missing', missing: [t] };
  };

  // Blok vertalen: per regel als elke regel los bekend is (tabellen), anders als alinea
  Translator.prototype.translateBlock = function (b) {
    if (b.lines.length > 1) {
      const per = b.lines.map(l => this.lookupSentence(l.str));
      if (per.every(Boolean)) return { mode: 'lines', lines: per.map(p => p.en), src: per.some(p => p.src !== 'num') ? 'tm' : 'num' };
      // afsluitgroet: per regel, naam/kantoor ongewijzigd
      if (per[0] && /groet,?$|^Hoogachtend,?$/i.test(b.lines[0].str)) return { mode: 'lines', lines: per.map((p, i) => p ? p.en : b.lines[i].str), src: 'tm' };
    }
    const r = this.translate(b.text);
    r.mode = 'block';
    return r;
  };

  const api = { detectEntities, detectPeople, expandNames, makeTokenRe, buildLines, buildBlocks, isNumberish, toKey, fill, splitSentences, Translator, NUM_RE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VCore = api;
})(typeof self !== 'undefined' ? self : this);
