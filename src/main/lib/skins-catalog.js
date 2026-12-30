'use strict';

/**
 * Каталог готовых скинов с сайта minecraftskins.net.
 * Список/поиск — HTML страницы сайта, скачивание — /<slug>/download (PNG 64×64 или 64×32).
 * Импорт из произвольной ссылки: прямой PNG, страница minecraftskins.net или страница с og:image.
 */

const skins = require('./skins');
const { UA } = require('./util');

const SITE = 'https://www.minecraftskins.net';
const UA_BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const CATEGORIES = [
  { id: 'new', label: 'Новые' },
  { id: 'fantasy', label: 'Фэнтези' },
  { id: 'mobs', label: 'Мобы' },
  { id: 'games', label: 'Игры' },
  { id: 'people', label: 'Люди' },
  { id: 'movies', label: 'Кино' },
  { id: 'tv', label: 'Сериалы' },
  { id: 'other', label: 'Другое' },
];
const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id).filter((x) => x !== 'new'));

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const listCache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseCards(html) {
  const main = String(html || '').split('<div class="sidebar">')[0];
  const parts = main.split(/<div class="card">/i).slice(1);
  const out = [];
  const seen = new Set();
  for (const chunk of parts) {
    // Отрезаем хвост после карточки, чтобы не зацепить чужие ссылки
    const body = chunk.split(/<div class="col-md-/i)[0] || chunk;
    let slug = '';
    const panel = body.match(/class="panel-link"\s+href="\/([^"?#]+)/i);
    if (panel) slug = panel[1];
    if (!slug) {
      const all = [...body.matchAll(/href="\/([^"?#]+)/gi)].map((m) => m[1]);
      slug = all.find((s) => SLUG_RE.test(s) && !/^(category|page|search|static|upload|login|register|tag|tags|user|users|top|random)\b/i.test(s) && !s.includes('/')) || '';
    }
    slug = String(slug || '').replace(/^\/+|\/+$/g, '');
    if (!slug || !SLUG_RE.test(slug) || seen.has(slug)) continue;

    const imgTag = (body.match(/<img\b[^>]*>/i) || [''])[0];
    const alt = (imgTag.match(/\balt="([^"]*)"/i) || [])[1] || '';
    let title = stripTags((body.match(/<h2[^>]*class="[^"]*card-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '');
    if (!title) title = stripTags(alt);
    if (!title) title = slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

    let designer = stripTags((body.match(/<h3[^>]*class="[^"]*card-designer[^"]*"[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '');
    designer = designer.replace(/^Designed by\s*/i, '').trim();
    if (!designer) {
      const dm = body.match(/Designed by\s*([^<\n]+)/i);
      if (dm) designer = stripTags(dm[1]);
    }

    let desc = stripTags((body.match(/<p[^>]*class="[^"]*card-description[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '').slice(0, 200);

    seen.add(slug);
    out.push({
      slug,
      title: title.slice(0, 80),
      designer: designer.slice(0, 60),
      description: desc,
      thumb: `${SITE}/static/front_preview/${encodeURIComponent(slug)}.png`,
      thumbSmall: `${SITE}/static/small_preview/${encodeURIComponent(slug)}.png`,
      pageUrl: `${SITE}/${encodeURIComponent(slug)}`,
    });
  }
  return out;
}

async function fetchHtml(url, { method = 'GET', body = null } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        'User-Agent': UA_BROWSER,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.8',
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error('Нет связи с каталогом скинов (minecraftskins.net): ' + (e.cause?.code || e.message));
  }
  if (!res.ok) throw new Error(`Каталог скинов вернул HTTP ${res.status}`);
  return res.text();
}

async function list(args = {}) {
  const category = String(args.category || 'new').toLowerCase();
  const page = Math.max(1, Math.min(60, Number(args.page) || 1));
  const query = String(args.query || '').trim().slice(0, 60);
  const key = `${query ? 'search' : category}|${page}|${query.toLowerCase()}`;
  const now = Date.now();
  const hit = listCache.get(key);
  if (hit && now - hit.at < CACHE_TTL) return hit.value;

  let items;
  let hasMore = false;
  if (query) {
    const html = await fetchHtml(`${SITE}/search`, { method: 'POST', body: 'term=' + encodeURIComponent(query) });
    items = parseCards(html);
  } else if (category === 'new' || !CATEGORY_IDS.has(category)) {
    const html = await fetchHtml(page === 1 ? `${SITE}/` : `${SITE}/page/${page}`);
    items = parseCards(html);
    hasMore = items.length >= 10;
  } else {
    const html = await fetchHtml(`${SITE}/category/${category}`);
    items = parseCards(html);
    hasMore = false;
  }
  const value = {
    source: 'minecraftskins.net',
    site: SITE,
    category: query ? 'search' : category,
    query,
    page,
    hasMore,
    items,
  };
  listCache.set(key, { at: now, value });
  if (listCache.size > 60) {
    for (const [k, v] of listCache) { if (now - v.at > CACHE_TTL * 2) listCache.delete(k); }
  }
  return value;
}

function normalizeSlug(slug) {
  const s = String(slug || '').trim().replace(/^\/+|\/+$/g, '');
  if (!SLUG_RE.test(s)) throw new Error('Некорректный идентификатор скина в каталоге');
  return s;
}

async function downloadBuffer(url, { referer } = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': UA_BROWSER,
        Accept: 'image/png,image/*;q=0.9,*/*;q=0.5',
        ...(referer ? { Referer: referer } : {}),
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    throw new Error('Не удалось скачать скин по ссылке: ' + (e.cause?.code || e.message));
  }
  if (!res.ok) throw new Error(`Сервер вернул HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, contentType: String(res.headers.get('content-type') || ''), finalUrl: res.url || url };
}

function isPng(buf) {
  return buf && buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

/** Скачивает скин из каталога в библиотеку. */
async function fetchSkin(args = {}) {
  const slug = normalizeSlug(args.slug);
  const lib = skins.loadLibrary();
  const existing = lib.items.find((x) => x.slug === slug && (x.source === 'catalog' || x.source === 'catalog-import'));
  if (existing && existing.file) {
    const viewed = skins.viewItem(existing);
    if (viewed) return { item: viewed, library: skins.library(), already: true };
  }
  const { buf } = await downloadBuffer(`${SITE}/${encodeURIComponent(slug)}/download`, { referer: `${SITE}/${encodeURIComponent(slug)}` });
  if (!isPng(buf)) throw new Error('Сайт вернул не PNG-файл скина');
  const item = skins.importBuffer(buf, args.title || slug, 'catalog', {
    slug,
    title: args.title || '',
    designer: args.designer || '',
  });
  return { item, library: skins.library(), already: false };
}

function siteSlugFromUrl(u) {
  try {
    const url = new URL(u);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'minecraftskins.net') return null;
    const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
    if (!parts.length) return null;
    if (parts[0] === 'static') return { direct: true };
    if (parts[0] === 'category' || parts[0] === 'search' || parts[0] === 'page') return null;
    const slug = parts[0];
    if (!SLUG_RE.test(slug)) return null;
    return { slug };
  } catch { return null; }
}

function nameFromUrl(u) {
  try {
    const url = new URL(u);
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    const base = last.replace(/\.png$/i, '').replace(/[-_]+/g, ' ').trim();
    if (base && base.length <= 60 && !/^(download|image|skin|file|uploads?)$/i.test(base)) return base;
    return url.hostname.replace(/^www\./, '');
  } catch { return 'Скин по ссылке'; }
}

function absoluteUrl(src, base) {
  try { return new URL(decodeEntities(src), base).toString(); } catch { return ''; }
}

/** Импорт скина по ссылке: прямой PNG, страница/файл minecraftskins.net или страница с og:image. */
async function importFromUrl(rawUrl) {
  let input = String(rawUrl || '').trim();
  if (!input) throw new Error('Вставьте ссылку на скин (PNG)');
  if (!/^https?:\/\//i.test(input)) {
    if (/^[\w.-]+\.[a-z]{2,}\//i.test(input)) input = 'https://' + input;
    else throw new Error('Ссылка должна начинаться с http:// или https://');
  }
  let parsed;
  try { parsed = new URL(input); } catch { throw new Error('Некорректная ссылка'); }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Поддерживаются только ссылки http(s)');

  const site = siteSlugFromUrl(input);
  if (site && site.slug && !/\/download\/?$/i.test(parsed.pathname) && !/\.png$/i.test(parsed.pathname)) {
    // Страница скина на minecraftskins.net — берём сразу download и красивый заголовок со страницы
    let title = '';
    try {
      const html = await fetchHtml(`${SITE}/${encodeURIComponent(site.slug)}`);
      title = stripTags((html.match(/<h[12][^>]*class="[^"]*(?:skin-title|card-title|title)[^"]*"[^>]*>([\s\S]*?)<\/h[12]>/i) || [])[1] || (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s*[-|–]\s*Minecraft Skins.*$/i, '');
    } catch {}
    const r = await fetchSkin({ slug: site.slug, title: title || site.slug });
    return { ...r, via: 'minecraftskins.net' };
  }

  const { buf, contentType, finalUrl } = await downloadBuffer(input, { referer: SITE + '/' });
  const isImage = isPng(buf)
    || (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    || (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP')
    || /^image\/(png|jpe?g|webp)/i.test(contentType);
  if (isImage) {
    const site2 = siteSlugFromUrl(finalUrl);
    const extra = site2 && site2.slug
      ? { slug: site2.slug, title: site2.slug.replace(/[-_]+/g, ' '), url: finalUrl }
      : { url: finalUrl };
    const item = skins.importBuffer(buf, nameFromUrl(finalUrl), 'imported', extra);
    return { item, library: skins.library(), already: false, via: isPng(buf) ? 'png' : 'image' };
  }

  // Не PNG: возможно, это HTML-страница со скином
  if (/html/i.test(contentType) || /<html[\s>]/i.test(buf.subarray(0, 600).toString('utf8'))) {
    const html = buf.toString('utf8');
    const candidates = [];
    const og = html.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]*>/i);
    if (og) {
      const c = (og[0].match(/content=["']([^"']+)["']/i) || [])[1];
      if (c) candidates.push(absoluteUrl(c, finalUrl));
    }
    const tw = html.match(/<meta[^>]+(?:property|name)=["']twitter:image["'][^>]*>/i);
    if (tw) {
      const c = (tw[0].match(/content=["']([^"']+)["']/i) || [])[1];
      if (c) candidates.push(absoluteUrl(c, finalUrl));
    }
    for (const m of html.matchAll(/(?:href|src|data-src|content)=["']([^"']+\.png(?:\?[^"']*)?)["']/gi)) {
      candidates.push(absoluteUrl(m[1], finalUrl));
    }
    const seen = new Set();
    let lastErr = null;
    let tried = 0;
    for (const cand of candidates) {
      if (!cand || seen.has(cand) || !/^https?:/i.test(cand)) continue;
      seen.add(cand);
      if (/favicon|logo|sprite|icon|banner|avatar|emoji|flags?\.png/i.test(cand)) continue;
      if (++tried > 5) break;
      try {
        const r2 = await downloadBuffer(cand, { referer: finalUrl });
        if (!isPng(r2.buf)) { lastErr = new Error('не PNG'); continue; }
        const item = skins.importBuffer(r2.buf, nameFromUrl(finalUrl), 'imported', { url: cand });
        return { item, library: skins.library(), already: false, via: 'page' };
      } catch (e) { lastErr = e; }
    }
    throw new Error('По ссылке не найден PNG-скин' + (lastErr ? ` (${lastErr.message})` : '') + '. Нужна прямая ссылка на PNG 64×64 или страница со скином.');
  }
  throw new Error('По ссылке не PNG-файл скина');
}

module.exports = { SITE, CATEGORIES, list, fetchSkin, importFromUrl, parseCards };
