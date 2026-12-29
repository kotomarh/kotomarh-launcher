'use strict';

/**
 * Автоперевод описаний модов, шейдеров и ресурс-паков на русский.
 * Использует бесплатный публичный endpoint Google Translate (без ключа и регистрации),
 * результат кэшируется на диске, чтобы не дёргать сеть при каждом открытии.
 */

const path = require('path');
const settings = require('./settings');
const { readJson, writeJson } = require('./util');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_CACHE = 3000;
const MAX_CHUNK = 1600;

let cache = null;
let saveTimer = null;
let lastCallAt = 0;

function cacheFile() {
  return path.join(settings.getPaths().userData, 'translations-cache.json');
}

function loadCache() {
  if (cache) return cache;
  const raw = readJson(cacheFile(), null);
  cache = raw && typeof raw === 'object' ? raw : {};
  return cache;
}

function saveCacheSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const c = loadCache();
      const keys = Object.keys(c);
      if (keys.length > MAX_CACHE) {
        // Выкидываем самые старые записи (по времени добавления)
        keys.sort((a, b) => (c[a].ts || 0) - (c[b].ts || 0));
        for (const k of keys.slice(0, keys.length - MAX_CACHE)) delete c[k];
      }
      writeJson(cacheFile(), c);
    } catch {}
  }, 1500);
}

const cyrRe = /[А-Яа-яЁё]/g;
const latRe = /[A-Za-z]/g;

/** Текст уже на русском (кириллицы больше, чем латиницы)? */
function looksRussian(text) {
  const s = String(text || '');
  const cyr = (s.match(cyrRe) || []).length;
  const lat = (s.match(latRe) || []).length;
  return cyr >= 2 && cyr >= lat * 0.8;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } });
}

function splitChunks(text, maxLen = MAX_CHUNK) {
  const s = String(text || '');
  if (s.length <= maxLen) return s.trim() ? [s] : [];
  // Сначала режем по абзацам, потом по предложениям, потом по словам
  const out = [];
  let rest = s;
  while (rest.length > maxLen) {
    let cut = -1;
    const window = rest.slice(0, maxLen);
    for (const sep of ['\n\n', '\n', '. ', '! ', '? ', '; ', ', ', ' ']) {
      const i = window.lastIndexOf(sep);
      if (i > maxLen * 0.35) { cut = i + sep.length; break; }
    }
    if (cut < 0) cut = maxLen;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim()) out.push(rest);
  return out.map((x) => x.trim()).filter(Boolean);
}

async function googleRequest(texts) {
  const qs = texts.map((t) => 'q=' + encodeURIComponent(t)).join('&');
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=ru&${qs}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Переводчик вернул HTTP ${res.status}`);
  const data = await res.json();
  let arr;
  if (Array.isArray(data) && typeof data[0] === 'string') arr = [data[0]];
  else if (Array.isArray(data)) arr = data.map((x) => (Array.isArray(x) ? String(x[0] ?? '') : String(x ?? '')));
  else throw new Error('Неожиданный ответ переводчика');
  if (arr.length !== texts.length) {
    // Иногда сервис склеивает/теряет элементы — переводим по одному
    const one = [];
    for (const t of texts) {
      const r = await googleRequest([t]);
      one.push(r[0]);
    }
    return one;
  }
  return arr;
}

async function googleSingleFallback(text) {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=' + encodeURIComponent(text);
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Переводчик вернул HTTP ${res.status}`);
  const data = await res.json();
  const parts = Array.isArray(data && data[0]) ? data[0] : [];
  return parts.map((p) => (Array.isArray(p) ? p[0] || '' : '')).join('');
}

async function translateChunk(chunk) {
  try {
    const res = await googleRequest([chunk]);
    if (res[0] && res[0].trim()) return res[0];
  } catch {}
  return googleSingleFallback(chunk);
}

/** Перевод одного текста на русский (с кэшем). При ошибке возвращает исходный текст. */
async function translateText(text) {
  const src = String(text ?? '').trim();
  if (!src) return '';
  if (looksRussian(src)) return src;
  const c = loadCache();
  const hit = c[src];
  if (hit && typeof hit.ru === 'string') return hit.ru;
  const chunks = splitChunks(src);
  const parts = [];
  try {
    for (let i = 0; i < chunks.length; i++) {
      // Небольшая пауза между запросами, чтобы не получить 429
      const wait = 120 - (Date.now() - lastCallAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastCallAt = Date.now();
      parts.push(await translateChunk(chunks[i]));
    }
    const ru = parts.join(' ').replace(/\s+([.,!?;:])/g, '$1').trim();
    if (!ru) return src;
    c[src] = { ru, ts: Date.now() };
    saveCacheSoon();
    return ru;
  } catch {
    return src;
  }
}

/**
 * Пакетный перевод коротких строк (например, описаний карточек каталога).
 * Возвращает массив { text, ru, translated } в исходном порядке.
 */
async function translateMany(texts, opts = {}) {
  const list = Array.isArray(texts) ? texts.map((t) => String(t ?? '')) : [];
  const c = loadCache();
  const out = new Array(list.length);
  const pending = []; // { idx, text, chunks? }
  for (let i = 0; i < list.length; i++) {
    const src = list[i].trim();
    if (!src) { out[i] = { text: list[i], ru: '', translated: false }; continue; }
    if (looksRussian(src)) { out[i] = { text: list[i], ru: src, translated: false }; continue; }
    const hit = c[src];
    if (hit && typeof hit.ru === 'string') { out[i] = { text: list[i], ru: hit.ru, translated: hit.ru !== src }; continue; }
    pending.push({ idx: i, src });
  }
  if (pending.length) {
    // Группируем короткие строки в один запрос, длинные — отдельно
    const batches = [];
    let cur = [];
    let curLen = 0;
    for (const p of pending) {
      const len = encodeURIComponent(p.src).length + 3;
      if (len > 4200) { batches.push({ long: p }); continue; }
      if (cur.length && (curLen + len > 4200 || cur.length >= 20)) {
        batches.push({ items: cur });
        cur = [];
        curLen = 0;
      }
      cur.push(p);
      curLen += len;
    }
    if (cur.length) batches.push({ items: cur });

    for (const b of batches) {
      try {
        const wait = 100 - (Date.now() - lastCallAt);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        lastCallAt = Date.now();
        let results;
        if (b.long) {
          const ru = await translateText(b.long.src);
          results = [ru];
          out[b.long.idx] = { text: list[b.long.idx], ru, translated: ru !== b.long.src };
          continue;
        }
        try {
          results = await googleRequest(b.items.map((p) => p.src));
        } catch {
          results = [];
          for (const p of b.items) {
            try { results.push(await googleSingleFallback(p.src)); } catch { results.push(p.src); }
          }
        }
        b.items.forEach((p, k) => {
          const ru = String(results[k] ?? p.src).trim() || p.src;
          if (ru !== p.src) { c[p.src] = { ru, ts: Date.now() }; }
          out[p.idx] = { text: list[p.idx], ru, translated: ru !== p.src };
        });
      } catch {
        for (const p of b.items || [b.long]) {
          if (p && p.idx != null) out[p.idx] = { text: list[p.idx], ru: p.src, translated: false };
        }
      }
    }
    saveCacheSoon();
  }
  return list.map((_, i) => out[i] || { text: list[i], ru: list[i], translated: false });
}

/**
 * Разбирает markdown-описание Modrinth в блоки (заголовок / абзац / список / код),
 * чистит HTML и inline-разметку. Возвращает массив { type, text }.
 */
function markdownToBlocks(md) {
  let s = String(md || '').replace(/\r\n?/g, '\n');
  if (!s.trim()) return [];
  const codeBlocks = [];
  s = s.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code) => {
    codeBlocks.push(code.replace(/\n+$/, ''));
    return `\n\u0000CODE${codeBlocks.length - 1}\u0000\n`;
  });
  // Картинки не переводим — они есть в галерее
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  s = s.replace(/<img[^>]*>/gi, '');
  s = s.replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const t = decodeEntities(label.replace(/<[^>]+>/g, '')).trim();
    if (!t) return href;
    return /^https?:\/\//i.test(href) && !/modrinth\.com/i.test(href) ? `${t} (${href})` : t;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|summary|details)>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);

  const cleanInline = (t) =>
    String(t || '')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
        const l = label.trim();
        if (!l) return '';
        if (/^https?:\/\//i.test(url) && !/modrinth\.com/i.test(url)) return `${l} (${url})`;
        return l;
      })
      .replace(/(\*\*|__|\*|_|~~|`)/g, (m, tok, off, str, ) => {
        // Не трогаем подчёркивания внутри слов (snake_case)
        if (tok && tok[0] === '_') {
          const prev = str[off - 1] || '';
          const next = str[off + tok.length] || '';
          if (/\w/.test(prev) && /\w/.test(next)) return tok;
        }
        return '';
      })
      .replace(/\s+/g, ' ')
      .trim();

  const blocks = [];
  const lines = s.split('\n');
  let para = [];
  let list = [];
  const flushPara = () => {
    if (para.length) {
      const t = cleanInline(para.join(' '));
      if (t) blocks.push({ type: 'p', text: t });
      para = [];
    }
  };
  const flushList = () => {
    if (list.length) {
      const items = list.map(cleanInline).filter(Boolean);
      if (items.length) blocks.push({ type: 'list', items });
      list = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    const codeRef = line.match(/^\u0000CODE(\d+)\u0000$/);
    if (codeRef) {
      flushPara(); flushList();
      blocks.push({ type: 'code', text: codeBlocks[Number(codeRef[1])] || '' });
      continue;
    }
    if (!line) { flushPara(); flushList(); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flushPara(); flushList(); continue; }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      flushPara(); flushList();
      const t = cleanInline(h[1]);
      if (t) blocks.push({ type: 'h', text: t });
      continue;
    }
    const li = line.match(/^(?:[-*+•]|\d+[.)])\s+(.*)$/);
    if (li) {
      flushPara();
      list.push(li[1]);
      continue;
    }
    if (line.startsWith('>')) {
      flushList();
      para.push(line.replace(/^>\s?/, ''));
      continue;
    }
    if (/^\|.*\|$/.test(line)) {
      flushPara(); flushList();
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length) {
        const t = cleanInline(cells.join(' — '));
        if (t) blocks.push({ type: 'p', text: t });
      }
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

/** Переводит блоки описания и возвращает { blocks: [{type, text|items, original}], translated } */
async function translateBlocks(md) {
  const blocks = markdownToBlocks(md);
  const strings = [];
  const map = []; // ссылки на строки в blocks
  blocks.forEach((b, bi) => {
    if (b.type === 'code') return;
    if (b.type === 'list') {
      b.items.forEach((it, ii) => { strings.push(it); map.push({ bi, ii }); });
    } else {
      strings.push(b.text);
      map.push({ bi, ii: -1 });
    }
  });
  const origBlocks = blocks.map((b) => (b.type === 'list' ? { type: 'list', items: b.items.slice() } : { ...b }));
  let translatedAny = false;
  if (strings.length) {
    const res = await translateMany(strings);
    res.forEach((r, k) => {
      const ref = map[k];
      if (!ref) return;
      const b = blocks[ref.bi];
      if (ref.ii >= 0) b.items[ref.ii] = r.ru || b.items[ref.ii];
      else b.text = r.ru || b.text;
      if (r.translated) translatedAny = true;
    });
    // Слишком длинные списки перевода: если строк было > 0, но всё осталось как было — translated=false
  }
  // original: исходный текст в том же виде (для кнопки «Показать оригинал»)
  const originals = origBlocks.map((b) => {
    if (b.type === 'list') return { type: 'list', text: b.items.join('\n') };
    return { type: b.type, text: b.text };
  });
  return {
    blocks: blocks.map((b) => (b.type === 'list' ? { type: 'list', items: b.items } : { type: b.type, text: b.text })),
    originals,
    translated: translatedAny,
  };
}

module.exports = {
  translateText,
  translateMany,
  translateBlocks,
  markdownToBlocks,
  looksRussian,
  decodeEntities,
};
