'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { app } = require('electron');
const bus = require('./bus');
const settings = require('./settings');
const mods = require('./mods');
const packs = require('./packs');
const proxy = require('./proxy');
const { fetchJson, hashFileSync, ensureDir } = require('./util');

const API = 'https://api.modrinth.com/v2';
const CACHE_TTL = 10 * 60 * 1000;
const IRIS_PROJECT_ID = 'YL57xq9U';
const BETA_RE = /(?:^|[^a-z])beta(?:[^a-z]|$)/i;
const ALPHA_RE = /(?:^|[^a-z])alpha(?:[^a-z]|$)/i;
const UNSTABLE_RE = /(alpha|beta|snapshot|pre-?release|rc\d)/i;
const compatCache = new Map(); // key -> { ts, ok }

/** Реальный тип версии с учётом пометок beta/alpha в номере или имени файла. */
function effectiveVersionType(versionType, versionNumber) {
  const t = String(versionType || '').toLowerCase();
  const n = String(versionNumber || '');
  if (t === 'beta' || BETA_RE.test(n)) return 'beta';
  if (t === 'alpha' || ALPHA_RE.test(n)) return 'alpha';
  return t || 'release';
}
// CurseForge: официальный API требует ключ, поэтому используем публичное зеркало api.curse.tools
// (облако Cloudflare пропускает только запросы с браузерным User-Agent).
const CF = 'https://api.curse.tools/v1';
const CF_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CF_HEADERS = {
  'User-Agent': CF_UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
  Origin: 'https://www.curseforge.com',
  Referer: 'https://www.curseforge.com/',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};
const CF_CLASS = { mod: 6, resourcepack: 12, shader: 6552 };
const CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

let state = null;
const installedCache = new Map(); // key сборки -> { ts, byProject, jars, vid }
const identifyPromises = new Map(); // key сборки -> Promise
const IDENTIFY_TTL = 20000;

function getPaths() {
  return settings.getPaths();
}

function loadState() {
  if (state) return state;
  const raw = require('./util').readJson(getPaths().stateFile, {}) || {};
  state = {
    projects: raw.projects || {},
    hashCache: raw.hashCache || {},
    hashLookup: raw.hashLookup || {},
    jarMeta: raw.jarMeta || {},
    latestCache: raw.latestCache || {},
  };
  return state;
}

function saveState() {
  if (!state) return;
  require('./util').writeJson(getPaths().stateFile, state);
}

function tmpDir() {
  const dir = path.join(app.getPath('temp'), 'kotomarh-launcher');
  ensureDir(dir);
  return dir;
}

function normKind(kind) {
  if (kind === 'shader' || kind === 'shaders') return 'shader';
  if (kind === 'resourcepack' || kind === 'resourcepacks' || kind === 'rp') return 'resourcepack';
  return 'mod';
}

function gameContext() {
  const info = settings.getInstanceInfo();
  const mc = info.mcVersion && info.mcVersion !== '?' ? info.mcVersion : '';
  const loader = info.loader === 'Fabric' ? 'fabric' : info.loader === 'Forge' ? 'forge' : info.loader === 'NeoForge' ? 'neoforge' : '';
  return { mc, loader };
}

/* ---------------- CurseForge (публичное зеркало api.curse.tools) ---------------- */

function normSource(src) {
  const s = String(src || '').toLowerCase();
  if (s === 'curseforge' || s === 'cf') return 'curseforge';
  if (s === 'modrinth') return 'modrinth';
  return 'all';
}

function cfIdOf(idOrSlug) {
  const raw = String(idOrSlug || '').trim();
  if (/^cf-\d+$/i.test(raw)) return raw.slice(3);
  if (/^\d+$/.test(raw)) return raw;
  return '';
}

/** Запрос к api.curse.tools: возвращает весь JSON-ответ (обычно { data, pagination }). */
async function cfFetch(pathAndQuery) {
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const viaProxy = proxy.isEnabled();
    try {
      res = viaProxy
        ? await proxy.request(`${CF}${pathAndQuery}`, { headers: CF_HEADERS, signal, timeoutMs: 15000 })
        : await fetch(`${CF}${pathAndQuery}`, { headers: CF_HEADERS, signal });
    } catch (e) {
      throw new Error(viaProxy
        ? `Не удалось подключиться к CurseForge через прокси: ${e.message}`
        : `Не удалось подключиться к CurseForge: ${e.message}`);
    }
    if (attempt === 0 && (res.status === 403 || res.status === 429 || res.status >= 500)) {
      await res.text().catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    break;
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const brief = String(txt || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(`CurseForge ответил HTTP ${res.status}${brief ? ' — ' + brief : ''}`);
  }
  return res.json();
}

function cfHtmlToText(html) {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cfLoaderNames(m) {
  const out = new Set();
  const map = { 1: 'forge', 4: 'fabric', 5: 'quilt', 6: 'neoforge' };
  for (const idx of Array.isArray(m.latestFilesIndexes) ? m.latestFilesIndexes : []) {
    if (idx && map[idx.modLoader]) out.add(map[idx.modLoader]);
  }
  return Array.from(out);
}

function cfGameVersions(m) {
  const out = new Set();
  for (const idx of Array.isArray(m.latestFilesIndexes) ? m.latestFilesIndexes : []) {
    if (idx && idx.gameVersion && /^\d/.test(String(idx.gameVersion))) out.add(String(idx.gameVersion));
  }
  return Array.from(out).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function cfKindOf(m) {
  const cls = Number(m && m.classId);
  if (cls === 12) return 'resourcepack';
  if (cls === 6552) return 'shader';
  return 'mod';
}

function cfModToHit(m, kind, installedMap) {
  const pid = `cf-${m.id}`;
  const inst = installedMap[pid] || null;
  return {
    projectId: pid,
    slug: m.slug || '',
    title: m.name || m.slug || `CurseForge #${m.id}`,
    description: m.summary || '',
    iconUrl: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || null,
    downloads: Number(m.downloadCount) || 0,
    follows: Number(m.thumbsUpCount) || 0,
    author: (Array.isArray(m.authors) && m.authors[0] && m.authors[0].name) || '',
    categories: (Array.isArray(m.categories) ? m.categories : []).map((c) => c && c.name).filter(Boolean),
    installed: inst && inst.versionNumber ? inst.versionNumber : null,
    source: 'curseforge',
    kind,
  };
}

/** Есть ли у мода CurseForge файл ровно под эту версию игры и загрузчик. */
async function cfModSupports(m, { mc, loader }) {
  if (!m || !mc) return true;
  const id = m.id;
  if (!id) return true;
  const ld = String(loader || '').toLowerCase();
  const ml = CF_LOADER[ld];
  const idxs = Array.isArray(m.latestFilesIndexes) ? m.latestFilesIndexes : [];
  if (idxs.length) {
    const ok = idxs.some((x) => x && String(x.gameVersion || '') === mc && (!ld || !ml || Number(x.modLoader) === ml));
    if (ok) return true;
  }
  if (ld && !ml) return true; // неизвестный загрузчик — не можем строго проверить
  const key = `cf|${id}|${mc}|${ld}`;
  const hit = compatCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.ok;
  try {
    const files = await cfFiles(id, { gameVersion: mc, loader: ld });
    const ok = files.length > 0;
    compatCache.set(key, { ts: Date.now(), ok });
    return ok;
  } catch {
    return true;
  }
}

async function cfSearchMod({ kind, query, offset, limit, sort, mc, loader, scan }) {
  const cls = CF_CLASS[kind] || 6;
  const q = String(query || '').trim();
  const sortField = sort === 'downloads' ? 6 : sort === 'newest' ? 11 : sort === 'updated' ? 3 : (q ? 1 : 2);
  const params = new URLSearchParams({
    gameId: '432',
    classId: String(cls),
    index: String(Math.max(0, Number(offset) || 0)),
    pageSize: String(Math.min(50, Math.max(1, Number(limit) || 12))),
    sortField: String(sortField),
    sortOrder: 'desc',
  });
  if (q) params.set('searchFilter', q);
  if (mc) params.set('gameVersion', mc);
  if (kind === 'mod' && loader && CF_LOADER[loader]) params.set('modLoaderType', String(CF_LOADER[loader]));
  const raw = await cfFetch(`/mods/search?${params.toString()}`);
  let list = Array.isArray(raw && raw.data) ? raw.data : [];
  const rawCount = list.length;
  if (kind === 'mod' && mc) {
    const flags = await Promise.all(list.map((m) => cfModSupports(m, { mc, loader })));
    list = list.filter((_, i) => flags[i]);
  }
  const installedMap = kind === 'mod' && scan ? scan.byProject : {};
  const hits = list.map((m) => cfModToHit(m, kind, installedMap));
  if (kind === 'mod' && scan) applyInstalledToHits(hits, scan);
  const reqLimit = Math.min(50, Math.max(1, Number(limit) || 12));
  const rawTotal = raw && raw.pagination ? Number(raw.pagination.totalCount) || 0 : hits.length;
  const total = offset === 0 && rawCount < reqLimit ? hits.length : rawTotal;
  return { hits, total, rawCount, source: 'curseforge' };
}

/** Нормализованные данные проекта CurseForge в форме, похожей на проект Modrinth. */
async function cfProjectNorm(idOrSlug) {
  let id = cfIdOf(idOrSlug);
  if (!id) {
    const slug = String(idOrSlug || '').trim();
    if (!slug) throw new Error('Не указан проект');
    const sr = await cfFetch(`/mods/search?gameId=432&slug=${encodeURIComponent(slug)}&pageSize=10`);
    const list = Array.isArray(sr && sr.data) ? sr.data : [];
    const m0 = list.find((x) => [6, 12, 6552].includes(Number(x.classId))) || list[0];
    if (!m0) throw new Error(`Проект «${slug}» не найден в CurseForge`);
    id = String(m0.id);
  }
  const mr = await cfFetch(`/mods/${id}`);
  const m = mr && mr.data;
  if (!m || !m.id) throw new Error('Проект CurseForge не найден');
  let bodyHtml = '';
  try {
    const dr = await cfFetch(`/mods/${m.id}/description`);
    bodyHtml = String((dr && dr.data) || '');
  } catch {}
  const kind = cfKindOf(m);
  const links = m.links || {};
  const icon = (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || null;
  const gallery = (Array.isArray(m.screenshots) ? m.screenshots : [])
    .filter((x) => x && (x.url || x.thumbnailUrl))
    .slice(0, 12)
    .map((x) => ({
      url: x.url || x.thumbnailUrl,
      title: String(x.title || '').slice(0, 160),
      description: String(x.description || '').slice(0, 400),
      featured: false,
    }));
  const cats = (Array.isArray(m.categories) ? m.categories : []).map((c) => c && c.name).filter(Boolean);
  const authors = (Array.isArray(m.authors) ? m.authors : []).map((a) => a && a.name).filter(Boolean);
  return {
    source: 'curseforge',
    id: `cf-${m.id}`,
    cfId: Number(m.id),
    slug: m.slug || String(m.id),
    title: m.name || m.slug || `CurseForge #${m.id}`,
    description: m.summary || '',
    body: cfHtmlToText(bodyHtml),
    project_type: kind,
    icon_url: icon,
    gallery,
    organization: { name: authors.join(', ') },
    team: '',
    downloads: Number(m.downloadCount) || 0,
    followers: Number(m.thumbsUpCount) || 0,
    categories: cats,
    additional_categories: [],
    license: '',
    loaders: cfLoaderNames(m),
    game_versions: cfGameVersions(m),
    published: m.dateReleased || m.dateCreated || '',
    updated: m.dateModified || '',
    source_url: links.sourceUrl || '',
    issues_url: links.issuesUrl || '',
    wiki_url: links.wikiUrl || '',
    discord_url: '',
    client_side: '',
    server_side: '',
  };
}

async function cfFiles(modId, { gameVersion = '', loader = '' } = {}) {
  const gv = String(gameVersion || '').trim();
  const ld = String(loader || '').trim().toLowerCase();
  const params = new URLSearchParams({ pageSize: '50', index: '0' });
  if (gv) params.set('gameVersion', gv);
  const ml = CF_LOADER[ld];
  if (ml) params.set('modLoaderType', String(ml));
  let all = [];
  for (let page = 0; page < 4; page++) {
    params.set('index', String(page * 50));
    const r = await cfFetch(`/mods/${modId}/files?${params.toString()}`);
    const list = Array.isArray(r && r.data) ? r.data : [];
    all = all.concat(list);
    if (list.length < 50) break;
  }
  return all.filter((f) => {
    if (!f) return false;
    const gvs = (f.gameVersions || []).map((x) => String(x));
    if (gv && !gvs.includes(gv)) return false;
    if (ld && ml) {
      const low = gvs.map((x) => x.toLowerCase());
      if (!low.includes(ld)) return false;
    }
    return true;
  });
}

function cfFileToVersion(f, kind = 'mod') {
  const modId = String(f.modId || '');
  const sha1Entry = (Array.isArray(f.hashes) ? f.hashes : []).find((h) => h && Number(h.algo) === 1);
  const sha1 = (sha1Entry && sha1Entry.value) || '';
  let url = f.downloadUrl || '';
  if (!url && f.id && f.fileName) {
    const n = Number(f.id);
    if (Number.isFinite(n) && n > 0) {
      url = `https://edge.forgecdn.net/files/${Math.floor(n / 1000)}/${n % 1000}/${encodeURIComponent(f.fileName)}`;
    }
  }
  const deps = (Array.isArray(f.dependencies) ? f.dependencies : [])
    .filter((d) => d && Number(d.relationType) === 3 && d.modId)
    .map((d) => ({ dependency_type: 'required', project_id: `cf-${d.modId}` }));
  const releaseType = Number(f.releaseType);
  const versionType = effectiveVersionType(releaseType === 1 ? 'release' : releaseType === 2 ? 'beta' : 'alpha', f.displayName || f.fileName || '');
  const gvs = (Array.isArray(f.gameVersions) ? f.gameVersions : []).map((x) => String(x));
  const loaders = gvs.map((x) => x.toLowerCase()).filter((x) => ['forge', 'neoforge', 'fabric', 'quilt'].includes(x));
  return {
    kind,
    source: 'curseforge',
    projectId: modId ? `cf-${modId}` : '',
    versionId: String(f.id),
    versionNumber: String(f.displayName || f.fileName || f.id),
    versionType,
    loaders,
    gameVersions: gvs.filter((x) => /^\d/.test(x)),
    fileName: f.fileName || '',
    url,
    sha1,
    sha512: '',
    size: Number(f.fileLength) || 0,
    dependencies: deps,
    datePublished: f.fileDate || '',
  };
}

function activeVersionId() {
  try {
    const info = settings.getInstanceInfo();
    return info && info.versionId ? String(info.versionId) : '';
  } catch {
    return '';
  }
}

function normKey(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Ключи, по которым jar можно узнать без хеша: modId, название, имя файла без версии. */
function jarKeysFor(m) {
  const keys = new Set();
  const add = (v) => { const k = normKey(v); if (k && k.length >= 2) keys.add(k); };
  add(m.modId);
  add(m.name);
  const base = String(m.realName || m.fileName || '').replace(/\.jar(?:\.disabled)?$/i, '');
  add(base);
  const simplified = base.replace(/[-_+ ]?v?\d[\w.\-+()]*$/i, '').replace(/[-_+ ]+$/g, '');
  add(simplified);
  const parts = base.split(/[-_+ ]+/).filter(Boolean);
  if (parts.length > 1) add(parts[0]);
  if (parts.length > 2) add(parts.slice(0, 2).join(''));
  return keys;
}

function jarMatchesProject(jar, { projectId = '', slug = '', title = '' } = {}) {
  const keys = jar.keySet || new Set(jar.keys || []);
  if (jar.projectId && projectId && jar.projectId === projectId) return true;
  const check = (v) => { const k = normKey(v); return k && keys.has(k); };
  return check(slug) || check(title);
}

function findJarForProject(jars, info) {
  for (const jar of jars) if (jarMatchesProject(jar, info)) return jar;
  return null;
}

function modFileExists(dir, fileName) {
  if (!fileName) return false;
  try {
    if (fs.existsSync(path.join(dir, fileName))) return true;
    if (!/\.disabled$/i.test(fileName) && fs.existsSync(path.join(dir, fileName + '.disabled'))) return true;
  } catch {}
  return false;
}

/**
 * Сканирует jar-файлы конкретной сборки, считает SHA-1, подтягивает метаданные
 * из Modrinth (по хешу) и из сохранённого индекса, плюс оставляет keys для
 * узнавания модов по modId/названию даже без интернета и без хеш-совпадения.
 */
async function scanBuildInstalled(versionId, force = false) {
  const vid = versionId === null || versionId === undefined || versionId === '' ? activeVersionId() : String(versionId);
  const cacheKey = vid || '__active__';
  const cached = installedCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.ts < IDENTIFY_TTL) return cached;
  if (!force && identifyPromises.has(cacheKey)) return identifyPromises.get(cacheKey);
  const p = (async () => {
    const st = loadState();
    let list = [];
    let mdir = '';
    try {
      list = vid ? mods.listMods(vid) : mods.listMods();
      mdir = mods.modsDir(vid || undefined);
    } catch {
      list = [];
    }
    const jars = [];
    const hashes = [];
    const seenFileNames = new Set();
    // Старые записи state.projects помогают не ходить в сеть повторно (в т.ч. CurseForge/ручные)
    const byFileName = new Map();
    for (const proj of Object.values(st.projects || {})) {
      if (!proj) continue;
      if (proj.fileName) byFileName.set(String(proj.fileName).toLowerCase(), proj);
      if (proj.realName) byFileName.set(String(proj.realName).toLowerCase(), proj);
    }
    for (const m of list) {
      seenFileNames.add(m.fileName);
      const abs = mdir ? path.join(mdir, m.fileName) : '';
      const hkey = `${vid || 'active'}::${m.fileName}`;
      let hc = st.hashCache[hkey];
      if (!abs) continue;
      if (!hc || hc.size !== m.size || hc.mtimeMs !== m.mtimeMs) {
        let sha1;
        try { sha1 = hashFileSync(abs, 'sha1'); } catch { continue; }
        hc = { size: m.size, mtimeMs: m.mtimeMs, sha1 };
        st.hashCache[hkey] = hc;
      }
      if (!st.jarMeta[hc.sha1]) {
        const known = byFileName.get(String(m.fileName).toLowerCase()) || byFileName.get(String(m.realName || '').toLowerCase());
        if (known && known.projectId) {
          st.jarMeta[hc.sha1] = {
            projectId: known.projectId, slug: known.slug || '', title: known.title || '',
            versionId: known.versionId || '', versionNumber: known.versionNumber || '',
            source: known.source || 'modrinth', fileName: m.fileName,
          };
        }
      }
      const meta = st.jarMeta[hc.sha1];
      if (!meta || (meta.none && Date.now() - (Number(meta.ts) || 0) > 24 * 3600 * 1000)) {
        hashes.push(hc.sha1);
      }
      const keys = jarKeysFor(m);
      const jar = {
        fileName: m.fileName, realName: m.realName || m.fileName,
        modId: m.modId || '', name: m.name || '', version: m.version || '',
        sha1: hc.sha1, keys: [...keys], keySet: keys,
        projectId: meta && meta.projectId ? meta.projectId : '',
        versionNumber: meta && meta.versionNumber ? meta.versionNumber : '',
        source: meta && meta.source ? meta.source : '',
      };
      jars.push(jar);
    }
    // Чистим кэш хешей только для текущей сборки
    const prefix = `${vid || 'active'}::`;
    for (const k of Object.keys(st.hashCache)) {
      if (k.startsWith(prefix) && !seenFileNames.has(k.slice(prefix.length))) delete st.hashCache[k];
    }
    const unknown = [...new Set(hashes)];
    if (unknown.length && mdir) {
      try {
        const found = await fetchJson(`${API}/version_files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hashes: unknown, algorithm: 'sha1' }),
        });
        const projectIds = [...new Set(Object.values(found || {}).map((v) => v.project_id))];
        const titles = {};
        if (projectIds.length) {
          try {
            const projects = await fetchJson(`${API}/projects?ids=${encodeURIComponent(JSON.stringify(projectIds))}`);
            for (const pr of projects) titles[pr.id] = { slug: pr.slug || '', title: pr.title || '' };
          } catch {}
        }
        for (const h of unknown) {
          const v = (found || {})[h];
          if (v && v.project_id) {
            const jar = jars.find((j) => j.sha1 === h);
            const fn = (v.files || []).map((f) => f.filename).find((f) => list.some((m) => m.fileName === f)) || (jar ? jar.fileName : '');
            const entry = {
              projectId: v.project_id,
              slug: (titles[v.project_id] && titles[v.project_id].slug) || '',
              title: (titles[v.project_id] && titles[v.project_id].title) || v.name || '',
              versionId: v.id || '', versionNumber: v.version_number || '',
              source: 'modrinth', fileName: fn,
            };
            st.jarMeta[h] = entry;
            if (jar) {
              jar.projectId = entry.projectId;
              jar.versionNumber = entry.versionNumber;
              jar.source = entry.source;
              if (!jar.version) jar.version = entry.versionNumber;
            }
          } else {
            st.jarMeta[h] = { none: true, ts: Date.now() };
          }
        }
        saveState();
      } catch {
        // Нет сети — работаем по локальным ключам и сохранённому индексу
      }
    }
    const byProject = {};
    // 1) Сохранённые записи state.projects, файл которых реально есть в этой сборке
    for (const [pid, pr] of Object.entries(st.projects || {})) {
      if (!pr) continue;
      const still = list.find((m) => m.fileName === pr.fileName || m.realName === pr.fileName || m.realName === pr.realName);
      if (still) byProject[pid] = { ...pr, slug: pr.slug || '', title: pr.title || '', fileName: still.fileName };
    }
    // 2) Индекс jarMeta по SHA-1 (переживает переключение сборок и очистку projects)
    for (const jar of jars) {
      const meta = st.jarMeta[jar.sha1];
      if (!meta || !meta.projectId || meta.none) continue;
      byProject[meta.projectId] = {
        projectId: meta.projectId,
        slug: meta.slug || (byProject[meta.projectId] && byProject[meta.projectId].slug) || '',
        title: meta.title || (byProject[meta.projectId] && byProject[meta.projectId].title) || '',
        versionId: meta.versionId || '',
        versionNumber: meta.versionNumber || jar.version || '',
        versionType: meta.versionType || 'release',
        fileName: jar.fileName,
        source: meta.source || 'modrinth',
      };
    }
    // 3) Совпадение по метаданным уже известных записей (на случай отсутствия хеша)
    for (const jar of jars) {
      if (jar.projectId) continue;
      for (const [pid, pr] of Object.entries(byProject)) {
        if (pr.fileName === jar.fileName) continue;
        if (jarMatchesProject(jar, { projectId: pid, slug: pr.slug, title: pr.title })) {
          jar.projectId = pid;
          jar.versionNumber = jar.versionNumber || pr.versionNumber || '';
          break;
        }
      }
    }
    const result = { ts: Date.now(), vid, byProject, jars };
    installedCache.set(cacheKey, result);
    const active = activeVersionId();
    if (!vid || vid === active || cacheKey === '__active__') {
      st.projects = byProject;
      saveState();
    }
    return result;
  })();
  identifyPromises.set(cacheKey, p);
  try {
    return await p;
  } finally {
    identifyPromises.delete(cacheKey);
  }
}

/** Отмечает установленные моды в текущей (или указанной) сборке. */
async function identifyInstalled(force = false, versionId = null) {
  const scan = await scanBuildInstalled(versionId, force);
  return scan.byProject;
}

/** Проставляет hit.installed по индексу сборки и по совпадению имени/modId. */
function applyInstalledToHits(hits, scan) {
  if (!Array.isArray(hits) || !scan) return hits;
  for (const h of hits) {
    if (!h) continue;
    let inst = scan.byProject[h.projectId] || null;
    let jar = null;
    if (!inst) {
      jar = findJarForProject(scan.jars || [], { projectId: h.projectId, slug: h.slug, title: h.title });
    }
    if (inst) {
      h.installed = inst.versionNumber || inst.version || 'установлен';
      h.installedFileName = inst.fileName || '';
    } else if (jar) {
      const ver = jar.versionNumber || jar.version || '';
      h.installed = ver || 'установлен';
      h.installedFileName = jar.fileName;
      // Запоминаем соответствие jar -> проект, чтобы оно пережило переключение сборки и работало без сети
      const entry = {
        projectId: h.projectId, slug: h.slug || '', title: h.title || '',
        versionId: '', versionNumber: ver, versionType: 'release',
        source: h.source || 'modrinth', fileName: jar.fileName,
      };
      jar.projectId = h.projectId;
      jar.versionNumber = ver;
      scan.byProject[h.projectId] = entry;
      try {
        const st = loadState();
        if (jar.sha1) st.jarMeta[jar.sha1] = entry;
        saveState();
      } catch {}
    } else {
      h.installed = null;
    }
  }
  return hits;
}

// ---------- Поиск ----------

/** Проверяет, что у проекта Modrinth реально есть версия под пару Minecraft + загрузчик. */
async function modrinthSupports(id, mc, loader) {
  if (!id || !mc || !loader) return true;
  const key = `mr|${id}|${mc}|${loader}`;
  const hit = compatCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.ok;
  try {
    const params = new URLSearchParams({
      game_versions: JSON.stringify([mc]),
      loaders: JSON.stringify([loader]),
    });
    const versions = await fetchJson(`${API}/project/${encodeURIComponent(id)}/version?${params.toString()}`);
    if (!Array.isArray(versions)) return true;
    const ok = versions.some((v) =>
      Array.isArray(v.game_versions) && v.game_versions.includes(mc) &&
      Array.isArray(v.loaders) && v.loaders.map((x) => String(x).toLowerCase()).includes(loader)
    );
    compatCache.set(key, { ts: Date.now(), ok });
    return ok;
  } catch {
    return true;
  }
}

async function searchModrinth({ kind, query, offset, limit, sort, mc, loader, categories, scan }) {
  const typeFacet = kind === 'shader' ? 'project_type:shader' : kind === 'resourcepack' ? 'project_type:resourcepack' : 'project_type:mod';
  const facetGroups = [[typeFacet]];
  if (mc) facetGroups.push([`versions:${mc}`]);
  if (kind === 'mod' && loader) facetGroups.push([`categories:${loader}`]);
  const cats = Array.isArray(categories) ? categories.map((c) => String(c || '').trim()).filter(Boolean) : [];
  if (cats.length) facetGroups.push(cats.map((c) => `categories:${c}`));

  let index = 'downloads';
  if (sort === 'downloads') index = 'downloads';
  else if (sort === 'newest') index = 'newest';
  else if (sort === 'updated') index = 'updated';
  else index = String(query || '').trim() ? 'relevance' : 'downloads';

  const params = new URLSearchParams({
    query: String(query || '').trim(),
    facets: JSON.stringify(facetGroups),
    index,
    limit: String(Math.min(30, Math.max(1, limit))),
    offset: String(Math.max(0, offset)),
  });
  const data = await fetchJson(`${API}/search?${params.toString()}`);
  let rawHits = Array.isArray(data.hits) ? data.hits : [];
  const rawCount = rawHits.length;
  if (kind === 'mod' && mc && loader) {
    const flags = await Promise.all(rawHits.map((h) => modrinthSupports(h.project_id, mc, loader)));
    rawHits = rawHits.filter((_, i) => flags[i]);
  }
  const installed = kind === 'mod' && scan ? scan.byProject : (kind === 'mod' ? loadState().projects : packs.installedMap(kind));
  const hits = rawHits.map((h) => {
    const inst = installed[h.project_id] || null;
    return {
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      iconUrl: h.icon_url || null,
      downloads: h.downloads || 0,
      follows: h.follows || 0,
      author: h.author || '',
      categories: h.categories || [],
      installed: inst ? (inst.versionNumber || inst.version || 'установлен') : null,
      source: 'modrinth',
      kind,
    };
  });
  if (kind === 'mod' && scan) applyInstalledToHits(hits, scan);
  const reqLimit = Math.min(30, Math.max(1, Number(limit) || 12));
  const rawTotal = data.total_hits || 0;
  const total = offset === 0 && rawCount < reqLimit ? hits.length : rawTotal;
  return { hits, total, rawCount, source: 'modrinth' };
}

async function search({ kind = 'mod', query = '', offset = 0, limit = 12, sort = 'relevance', categories = [], source = 'all', mc: mcArg = '', loader: loaderArg = '', versionId = '' } = {}) {
  kind = normKind(kind);
  const src = normSource(source);
  const gctx = gameContext();
  const mc = mcArg ? String(mcArg) : gctx.mc;
  const loader = loaderArg ? String(loaderArg).toLowerCase() : gctx.loader;
  let scan = null;
  if (kind === 'mod') {
    scan = await scanBuildInstalled(versionId || null).catch(() => ({ byProject: {}, jars: [] }));
  } else {
    await packs.identify().catch(() => {});
  }

  const useMr = src === 'modrinth' || src === 'all';
  const useCf = kind === 'mod' && (src === 'curseforge' || src === 'all');
  // В режиме ALL забираем по limit результатов из каждого источника; offset делится пополам,
  // чтобы «Показать ещё» не перескакивало через элементы.
  const dual = useMr && useCf;
  const perOffset = dual ? Math.floor(Math.max(0, Number(offset) || 0) / 2) : Math.max(0, Number(offset) || 0);
  const perLimit = Math.min(30, Math.max(1, Number(limit) || 12));
  const tasks = [];
  if (useMr) tasks.push(searchModrinth({ kind, query, offset: perOffset, limit: perLimit, sort, mc, loader, categories, scan }).then((r) => ({ src: 'modrinth', r })).catch((e) => ({ src: 'modrinth', err: e })));
  if (useCf) tasks.push(cfSearchMod({ kind, query, offset: perOffset, limit: perLimit, sort, mc, loader, scan }).then((r) => ({ src: 'curseforge', r })).catch((e) => ({ src: 'curseforge', err: e })));
  const settled = await Promise.all(tasks);
  const ok = settled.filter((x) => x.r);
  const errors = settled.filter((x) => x.err);
  if (!ok.length) {
    const e = errors[0] && errors[0].err;
    throw new Error((e && e.message) || 'Каталог недоступен');
  }
  let hits = [];
  let total = 0;
  for (const x of ok) {
    hits = hits.concat(x.r.hits || []);
    total += Number(x.r.total) || 0;
  }
  if (dual && ok.length === 2) {
    // Убираем дубли (один и тот же мод есть в обоих каталогах) и сортируем по популярности
    const seenTitles = new Set();
    hits = hits.filter((h) => {
      const k = String(h.title || '').trim().toLowerCase();
      if (!k) return true;
      if (seenTitles.has(k)) return false;
      seenTitles.add(k);
      return true;
    });
    hits.sort((a, b) => (Number(b.downloads) || 0) - (Number(a.downloads) || 0));
  }
  const reqOffset = Number(offset) || 0;
  const hasMore = ok.some((x) => {
    const rc = Number(x.r.rawCount) || 0;
    const rt = Number(x.r.total) || 0;
    return rc >= perLimit && perOffset + perLimit < rt;
  });
  return {
    hits,
    total,
    hasMore,
    offset: reqOffset,
    nextOffset: reqOffset + (dual ? perLimit * 2 : perLimit),
    limit: Number(limit) || 12,
    warnings: errors.map((x) => `${x.src === 'curseforge' ? 'CurseForge' : 'Modrinth'}: ${(x.err && x.err.message) || 'недоступен'}`),
    context: { mc, loader, kind, source: src },
  };
}

async function getProject(idOrSlug, source = '') {
  if (normSource(source) === 'curseforge' || /^cf-\d+$/i.test(String(idOrSlug || ''))) return cfProjectNorm(idOrSlug);
  return fetchJson(`${API}/project/${encodeURIComponent(idOrSlug)}`);
}

// ---------- Выбор и скачивание версии ----------

async function fetchProjectVersions(idOrSlug) {
  const all = await fetchJson(`${API}/project/${encodeURIComponent(idOrSlug)}/version`);
  return Array.isArray(all) ? all : [];
}

function buildVersionData(v, kind) {
  const primary = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
  if (!primary) throw new Error(kind === 'mod' ? 'У версии мода нет файла для скачивания' : 'У версии пака нет файла для скачивания');
  return {
    kind,
    projectId: v.project_id,
    versionId: v.id,
    versionNumber: v.version_number,
    versionType: effectiveVersionType(v.version_type, v.version_number),
    loaders: v.loaders || [],
    gameVersions: v.game_versions || [],
    fileName: primary.filename,
    url: primary.url,
    sha1: primary.hashes?.sha1 || '',
    sha512: primary.hashes?.sha512 || '',
    size: primary.size || 0,
    dependencies: v.dependencies || [],
    datePublished: v.date_published || '',
  };
}

/**
 * Возвращает ВСЕ доступные версии проекта Modrinth (включая старые и для других версий игры),
 * чтобы игрок мог сам выбрать нужную, а не только последнюю под текущую сборку.
 */
async function listVersions(idOrSlug, { kind = 'mod', gameVersion = '', loader = '', source = '' } = {}) {
  kind = normKind(kind);
  if (!idOrSlug) throw new Error('Не указан проект');
  const isCf = normSource(source) === 'curseforge' || /^cf-\d+$/i.test(String(idOrSlug || ''));
  if (isCf) {
    if (kind !== 'mod') throw new Error('CurseForge пока поддерживается только для модов');
    const modId = cfIdOf(idOrSlug);
    if (!modId) throw new Error('Не указан проект CurseForge');
    const gv = String(gameVersion || '').trim();
    const ld = String(loader || '').trim().toLowerCase();
    const files = await cfFiles(modId, { gameVersion: gv, loader: ld });
    const items = files.map((f) => {
      const v = cfFileToVersion(f, kind);
      return {
        kind,
        source: 'curseforge',
        projectId: v.projectId,
        versionId: v.versionId,
        versionNumber: v.versionNumber,
        versionType: v.versionType,
        loaders: v.loaders,
        gameVersions: v.gameVersions,
        datePublished: v.datePublished,
        downloads: Number(f.downloadCount) || 0,
        fileName: v.fileName,
        fileSize: v.size,
        filesCount: 1,
      };
    });
    items.sort((a, b) => String(b.datePublished).localeCompare(String(a.datePublished)));
    return { items, total: items.length, kind, gameVersion: gv, loader: ld, source: 'curseforge' };
  }
  const all = await fetchProjectVersions(idOrSlug);
  const gv = String(gameVersion || '').trim();
  const ld = String(loader || '').trim().toLowerCase();
  const items = [];
  for (const v of all) {
    const gvs = Array.isArray(v.game_versions) ? v.game_versions : [];
    const loaders = Array.isArray(v.loaders) ? v.loaders : [];
    if (gv && !gvs.includes(gv)) continue;
    if (ld && !loaders.map((x) => String(x).toLowerCase()).includes(ld)) continue;
    const primary = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
    if (!primary) continue;
    items.push({
      kind,
      projectId: v.project_id || '',
      versionId: v.id,
      versionNumber: v.version_number || '',
      versionType: v.version_type || 'release',
      loaders,
      gameVersions: gvs,
      datePublished: v.date_published || '',
      downloads: Number(v.downloads) || 0,
      fileName: primary.filename || '',
      fileSize: Number(primary.size) || 0,
      filesCount: Array.isArray(v.files) ? v.files.length : 0,
    });
  }
  items.sort((a, b) => String(b.datePublished).localeCompare(String(a.datePublished)));
  return { items, total: items.length, kind, gameVersion: gv, loader: ld };
}

async function resolveVersion(idOrSlug, { versionNumber = '', versionId = '', kind = 'mod', mc: mcArg = null, loader: loaderArg = null, source = '' } = {}) {
  kind = normKind(kind);
  const st = loadState();
  const isCf = normSource(source) === 'curseforge' || (!source && /^cf-\d+$/i.test(String(idOrSlug || '')));
  if (isCf) {
    if (kind !== 'mod') throw new Error('CurseForge пока поддерживается только для модов');
    const modId = cfIdOf(idOrSlug);
    if (!modId) throw new Error('Не указан проект CurseForge');
    const ctx = gameContext();
    const mc = mcArg !== null && mcArg !== undefined ? String(mcArg).trim() : ctx.mc;
    const loader = loaderArg !== null && loaderArg !== undefined ? String(loaderArg).trim().toLowerCase() : ctx.loader;
    const cacheKey = `cf|${kind}|${modId}|${versionId || ''}|${versionNumber || ''}|${mc}|${loader}`;
    const cached = st.latestCache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;
    let files;
    if (versionId || versionNumber) files = await cfFiles(modId);
    else files = await cfFiles(modId, { gameVersion: mc, loader });
    if (versionId) {
      files = files.filter((f) => String(f.id) === String(versionId));
      if (!files.length) throw new Error('Выбранная версия не найдена у этого мода в CurseForge. Обновите список версий и попробуйте снова.');
    } else if (versionNumber) {
      files = files.filter((f) => String(f.displayName || '') === versionNumber || String(f.fileName || '') === versionNumber);
      if (!files.length) throw new Error('Выбранная версия не найдена у этого мода в CurseForge. Обновите список версий и попробуйте снова.');
    }
    if (!files.length) {
      const vLabel = mc ? ` для Minecraft ${mc}` : '';
      const lName = loader === 'neoforge' ? 'NeoForge' : loader === 'fabric' ? 'Fabric' : loader === 'forge' ? 'Forge' : '';
      throw new Error(`У мода нет версии${vLabel}${lName ? ` (${lName})` : ''} в CurseForge`);
    }
    const sorted = files.slice().sort((a, b) => String(b.fileDate || '').localeCompare(String(a.fileDate || '')));
    const picked = sorted.find((f) => Number(f.releaseType) === 1)
      || sorted.find((f) => Number(f.releaseType) === 2)
      || sorted[0];
    const data = cfFileToVersion(picked, kind);
    st.latestCache[cacheKey] = { ts: Date.now(), data };
    saveState();
    return data;
  }
  if (versionId) {
    // Пользователь явно выбрал конкретную версию в списке — ставим именно её,
    // даже если она предназначена для другой версии игры или загрузчика.
    const cacheKey = `${kind}|v3|${idOrSlug}|id|${versionId}`;
    const cached = st.latestCache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;
    const all = await fetchProjectVersions(idOrSlug);
    const picked = all.find((x) => x.id === versionId);
    if (!picked) throw new Error('Выбранная версия не найдена у этого проекта в Modrinth. Обновите список версий и попробуйте снова.');
    const pickedData = buildVersionData(picked, kind);
    st.latestCache[cacheKey] = { ts: Date.now(), data: pickedData };
    saveState();
    return pickedData;
  }
  const ctx = gameContext();
  // Явно переданный контекст (например, из подбора оптимизаций) важнее глобального:
  // так версия не может случайно подобраться под другой загрузчик или версию игры.
  const mc = mcArg !== null && mcArg !== undefined ? String(mcArg).trim() : ctx.mc;
  const loader = loaderArg !== null && loaderArg !== undefined ? String(loaderArg).trim().toLowerCase() : ctx.loader;
  const cacheKey = `${kind}|v3|${idOrSlug}|${mc}|${loader}|${versionNumber || 'latest'}`;
  const cached = st.latestCache[cacheKey];
  if (cached && Date.now() - cached.ts < CACHE_TTL) {
    const cLoaders = (cached.data.loaders || []).map((x) => String(x).toLowerCase());
    const cGvs = cached.data.gameVersions || [];
    const okCtx = (!mc || cGvs.includes(mc)) && (kind !== 'mod' || !loader || cLoaders.includes(loader));
    if (okCtx) return cached.data;
  }

  const params = new URLSearchParams();
  if (mc) params.set('game_versions', JSON.stringify([mc]));
  if (kind === 'mod' && loader) params.set('loaders', JSON.stringify([loader]));
  const q = params.toString();
  let versions = await fetchJson(`${API}/project/${encodeURIComponent(idOrSlug)}/version${q ? '?' + q : ''}`);
  if (!Array.isArray(versions)) versions = [];
  // Для паков оставляем только версии, где реально указана наша версия игры
  if (mc) versions = versions.filter((v) => Array.isArray(v.game_versions) && v.game_versions.includes(mc));
  // Защита от кэша/ответа API с чужим загрузчиком: мод обязан поддерживать загрузчик сборки
  if (kind === 'mod' && loader) {
    versions = versions.filter((v) => (Array.isArray(v.loaders) ? v.loaders : []).map((x) => String(x).toLowerCase()).includes(loader));
  }
  if (versionNumber) {
    const exact = versions.find((v) => v.version_number === versionNumber);
    if (exact) versions = [exact];
    else {
      const all = await fetchJson(`${API}/project/${encodeURIComponent(idOrSlug)}/version`);
      const found = (all || []).find((v) => v.version_number === versionNumber);
      versions = found ? [found] : [];
    }
  }
  if (!versions.length) {
    const vLabel = mc ? ` для Minecraft ${mc}` : '';
    if (kind === 'shader') throw new Error(`У шейдер-пака нет версии${vLabel}`);
    if (kind === 'resourcepack') throw new Error(`У ресурс-пака нет версии${vLabel}`);
    const lName = loader === 'neoforge' ? 'NeoForge' : loader === 'fabric' ? 'Fabric' : loader === 'forge' ? 'Forge' : '';
    throw new Error(`У мода нет версии${vLabel}${lName ? ` (${lName})` : ''}`);
  }
  let v;
  if (kind === 'mod') {
    const pool = versions.slice().sort((a, b) => String(b.date_published || '').localeCompare(String(a.date_published || '')));
    const releases = pool.filter((x) => x.version_type === 'release');
    // Стабильные релизы предпочитаем бетам/снапшотам, даже если те помечены как release
    const stable = releases.filter((x) => !UNSTABLE_RE.test(String(x.version_number || '')));
    // Если релизов нет — ставим бету (а не альфу), и помечаем установку как бету.
    const betas = pool.filter((x) => effectiveVersionType(x.version_type, x.version_number) === 'beta');
    v = stable[0] || releases[0] || betas[0] || pool[0];
  } else {
    let pool = versions.slice().sort((a, b) => String(b.date_published || '').localeCompare(String(a.date_published || '')));
    const releases = pool.filter((x) => x.version_type === 'release');
    if (releases.length) pool = releases;
    if (kind === 'shader') {
      const irisPool = pool.filter((x) => (x.loaders || []).includes('iris'));
      if (irisPool.length) pool = irisPool;
    }
    v = pool[0];
  }
  const data = buildVersionData(v, kind);
  st.latestCache[cacheKey] = { ts: Date.now(), data };
  saveState();
  return data;
}

async function downloadVersion(version, { projectId, slug = '', title = '', source = 'modrinth', kind = 'mod', iconUrl = '', description = '', ignoreCompat = false }) {
  kind = normKind(kind);
  emitProgress({ kind, stage: 'downloading', text: `Скачивание: ${title || version.fileName}`, progress: 0 });
  const dest = path.join(tmpDir(), `${Date.now()}-${version.fileName.replace(/[^\w.\-+() ]/g, '_')}`);
  const { downloadToFile } = require('./util');
  await downloadToFile(version.url, dest, {
    sha1: version.sha1 || undefined,
    sha512: version.sha512 || undefined,
  });
  let report;
  try {
    if (kind === 'mod') {
      report = await mods.importFile(dest, { fileName: version.fileName, ignoreCompat: !!ignoreCompat });
      if (report.status === 'skipped' || report.status === 'error') {
        throw new Error(report.reason || 'Не удалось установить мод');
      }
    } else {
      report = await packs.importFile(dest, {
        kind,
        fileName: version.fileName,
        projectId,
        slug,
        title,
        versionId: version.versionId,
        versionNumber: version.versionNumber,
        iconUrl,
        description,
        source,
      });
      if (report.status === 'skipped' || report.status === 'error') {
        throw new Error(report.reason || `Не удалось установить ${packs.KIND_LABEL[kind]}`);
      }
    }
  } finally {
    fsp.unlink(dest).catch(() => {});
  }
  if (kind === 'mod') {
    const st = loadState();
    const fileName = report.file || version.fileName;
    let jarSha1 = version.sha1 || '';
    if (!jarSha1 && fileName) {
      try { jarSha1 = hashFileSync(path.join(mods.modsDir(), fileName), 'sha1'); } catch {}
    }
    if (projectId) {
      const entry = {
        projectId,
        slug,
        title,
        versionId: version.versionId,
        versionNumber: version.versionNumber,
        versionType: version.versionType || 'release',
        fileName,
        source,
        installedAt: Date.now(),
      };
      st.projects[projectId] = entry;
      // Индекс по SHA-1 не зависит от выбранной сборки — по нему мод узнаётся после переключения/переноса сборки.
      if (jarSha1) {
        st.jarMeta[jarSha1] = {
          projectId, slug, title,
          versionId: version.versionId, versionNumber: version.versionNumber,
          versionType: version.versionType || 'release',
          source, fileName,
        };
      }
      // Сбрасываем кэш сканирования, чтобы поиск сразу видел новый jar
      installedCache.delete(activeVersionId() || '__active__');
      saveState();
    }
  }
  return report;
}

function emitProgress(payload) {
  bus.emit('catalog:progress', payload);
}

// ---------- Установка проекта с зависимостями ----------

async function installProject(projectId, slug, title, opts = {}) {
  const kind = normKind(opts.kind || 'mod');
  const projectSource = normSource(opts.source) === 'curseforge' || /^cf-\d+$/i.test(String(projectId || '')) ? 'curseforge' : 'modrinth';
  if (projectSource === 'curseforge' && kind !== 'mod') throw new Error('CurseForge пока поддерживается только для модов');
  const _depth = opts._depth || 0;
  const visited = opts._visited || new Set();
  const out = opts._out || { installed: [], unchanged: [], warnings: [], kind };
  if (!projectId || visited.has(projectId)) return out;
  visited.add(projectId);
  if (visited.size > 12) return out;

  let scan = null;
  if (kind === 'mod') scan = await scanBuildInstalled(null).catch(() => ({ byProject: {}, jars: [] }));
  else await packs.identify().catch(() => {});
  emitProgress({ kind, stage: 'resolving', text: `Поиск версии: ${title || slug || projectId}`, progress: 0 });
  // Выбранную пользователем версию применяем только к самому проекту; зависимости берут актуальные совместимые.
  const version = await resolveVersion(projectId || slug, {
    kind,
    source: projectSource,
    versionId: _depth === 0 ? String(opts.versionId || '') : '',
    versionNumber: _depth === 0 ? String(opts.versionNumber || '') : '',
    mc: opts.mc || null,
    loader: opts.loader || null,
  });
  // Пользователь сам выбрал версию (например, старую или для другого загрузчика) —
  // ставим её как есть, но с предупреждением о совместимости. Зависимости ставятся обычно.
  const explicitPick = _depth === 0 && !!(String(opts.versionId || '') || String(opts.versionNumber || ''));
  const have = kind === 'mod' ? (scan.byProject[projectId] || null) : packs.getInstalledByProject(kind, projectId);
  const dir = kind === 'mod' ? mods.modsDir() : packs.packsDir(kind);
  const existsFile = (name) => (kind === 'mod' ? modFileExists(dir, name) : !!(name && fs.existsSync(path.join(dir, name))));
  const metaJar = kind === 'mod' && !(have && have.fileName && existsFile(have.fileName))
    ? findJarForProject(scan.jars || [], { projectId, slug, title })
    : null;
  let effectiveHave = have && have.fileName && existsFile(have.fileName) ? have : null;
  if (!effectiveHave && metaJar && existsFile(metaJar.fileName)) {
    effectiveHave = {
      projectId, slug, title,
      versionId: metaJar.versionId || '',
      versionNumber: metaJar.versionNumber || metaJar.version || version.versionNumber,
      fileName: metaJar.fileName,
      source: projectSource,
    };
  }
  const haveFile = !!(effectiveHave && effectiveHave.fileName && existsFile(effectiveHave.fileName));
  const sameFileOnDisk = existsFile(version.fileName);
  const alreadyInstalled = !!(haveFile && effectiveHave && (
    effectiveHave.versionId === version.versionId || sameFileOnDisk || metaJar
  ));
  if (alreadyInstalled) {
    const fileName = effectiveHave.fileName || version.fileName;
    if (kind === 'mod') {
      const st = loadState();
      if (!st.projects[projectId] || !st.projects[projectId].fileName) {
        st.projects[projectId] = {
          projectId, slug, title,
          versionId: effectiveHave.versionId || version.versionId,
          versionNumber: effectiveHave.versionNumber || version.versionNumber,
          versionType: version.versionType || 'release',
          fileName,
          source: projectSource,
          installedAt: Date.now(),
        };
        saveState();
      }
    }
    out.unchanged.push({
      projectId, title,
      versionNumber: effectiveHave.versionNumber || version.versionNumber || effectiveHave.version || '',
      fileName,
      versionType: version.versionType || 'release',
      source: projectSource, url: version.url, sha1: version.sha1 || '', size: version.size || 0,
    });
  } else if (!effectiveHave && sameFileOnDisk) {
    // Файл с таким именем уже лежит в сборке, но метаданные потеряны — не качаем заново.
    const fileName = version.fileName;
    if (kind === 'mod') {
      const st = loadState();
      st.projects[projectId] = {
        projectId, slug, title,
        versionId: version.versionId,
        versionNumber: version.versionNumber,
        versionType: version.versionType || 'release',
        fileName,
        source: projectSource,
        installedAt: Date.now(),
      };
      if (version.sha1) {
        st.jarMeta[version.sha1] = {
          projectId, slug, title,
          versionId: version.versionId, versionNumber: version.versionNumber,
          versionType: version.versionType || 'release',
          source: projectSource, fileName,
        };
      }
      installedCache.delete(activeVersionId() || '__active__');
      saveState();
    }
    out.unchanged.push({
      projectId, title, versionNumber: version.versionNumber, fileName,
      versionType: version.versionType || 'release',
      source: projectSource, url: version.url, sha1: version.sha1 || '', size: version.size || 0,
    });
  } else {
    if (kind === 'shader' && Array.isArray(version.loaders) && version.loaders.length && !version.loaders.includes('iris')) {
      out.warnings.push(`«${title || slug || projectId}» помечен только для OptiFine — в Iris может работать не полностью`);
    }
    let projMeta = {};
    if (kind !== 'mod') {
      try {
        const p = await getProject(projectId, projectSource);
        projMeta = { iconUrl: p.icon_url || '', description: p.description || '' };
      } catch {}
    }
    const report = await downloadVersion(version, {
      projectId,
      slug,
      title,
      kind,
      source: projectSource,
      iconUrl: projMeta.iconUrl,
      description: projMeta.description,
      ignoreCompat: explicitPick,
    });
    if (report.compatWarning) {
      out.warnings.push(`«${title || slug || projectId}» ${version.versionNumber}: ${report.compatWarning}. Установлено по вашему выбору — в этой сборке может не работать.`);
    }
    out.installed.push({
      projectId,
      slug,
      title,
      kind,
      source: projectSource,
      url: version.url,
      sha1: version.sha1 || '',
      size: version.size || 0,
      versionNumber: version.versionNumber,
      versionType: version.versionType || 'release',
      fileName: report.file || version.fileName,
      status: report.status,
    });
    emitProgress({ kind, stage: 'installed', text: `Установлен: ${title} ${version.versionNumber}`, progress: 0 });
  }

  // Обязательные зависимости (для шейдеров их не бывает; у ресурс-паков — свои ресурс-паки)
  if (_depth < 2 && kind !== 'shader') {
    for (const dep of version.dependencies || []) {
      if (dep.dependency_type !== 'required') continue;
      if (!dep.project_id) continue;
      if (visited.has(dep.project_id)) continue;
      const already = kind === 'mod' ? loadState().projects[dep.project_id] : packs.getInstalledByProject(kind, dep.project_id);
      const alreadyFile = already && already.fileName && fs.existsSync(path.join(dir, already.fileName));
      if (already && alreadyFile) { visited.add(dep.project_id); continue; }
      try {
        const depSource = /^cf-\d+$/i.test(String(dep.project_id || '')) ? 'curseforge' : 'modrinth';
        const proj = await getProject(dep.project_id, depSource);
        const depKind = kind === 'mod' ? 'mod' : proj.project_type === 'mod' ? 'mod' : proj.project_type === 'shader' ? 'shader' : proj.project_type === 'resourcepack' ? 'resourcepack' : kind;
        await installProject(dep.project_id, proj.slug, proj.title, { kind: depKind, source: depSource, _depth: _depth + 1, _visited: visited, _out: out });
      } catch (e) {
        out.warnings.push(`Зависимость ${dep.project_id} не установлена: ${e.message}`);
      }
    }
  }
  if (_depth === 0) {
    bus.emit('mods:changed');
    installedCache.delete(activeVersionId() || '__active__');
    emitProgress({ kind, stage: 'done', text: 'Готово', progress: 1 });
  }
  return out;
}

// ---------- Iris ----------

/** Проверяет, установлен ли Iris, и при необходимости ставит его (нужен для шейдеров). */
async function ensureIris() {
  const isIris = (x) => x && (x.modId === 'iris' || /^iris([-_.]|$)/i.test(x.realName || ''));
  const findInstalled = () => {
    try {
      const list = mods.listMods().filter(isIris);
      return list.find((x) => x.enabled) || list[0] || null;
    } catch {
      return null;
    }
  };
  let have = findInstalled();
  if (have && have.fileName && fs.existsSync(path.join(mods.modsDir(), have.fileName))) {
    let enabledNow = false;
    if (have.enabled === false) {
      // Iris уже лежит в mods, но выключен — включаем
      try {
        const r = await mods.toggleMod(have.fileName);
        enabledNow = !!r.enabled;
        have = findInstalled() || have;
      } catch {}
    }
    return { installed: false, already: true, enabledNow, version: have.version || '', fileName: have.realName || have.fileName };
  }
  const res = await installProject(IRIS_PROJECT_ID, 'iris', 'Iris Shaders', { kind: 'mod' });
  have = findInstalled();
  const item = res.installed.find((x) => x.projectId === IRIS_PROJECT_ID);
  return {
    installed: !!item,
    already: false,
    version: (have && have.version) || item?.versionNumber || '',
    fileName: (have && (have.realName || have.fileName)) || item?.fileName || '',
    warnings: res.warnings,
  };
}

// ---------- Подробная информация о проекте (панель по клику на иконку) ----------

const detailsCache = new Map(); // key -> { ts, data }
const DETAILS_TTL = 10 * 60 * 1000;
const translate = require('./translate');

function kindFromType(t) {
  if (t === 'shader') return 'shader';
  if (t === 'resourcepack') return 'resourcepack';
  if (t === 'mod') return 'mod';
  return '';
}

function safeGallery(p) {
  const g = Array.isArray(p.gallery) ? p.gallery : [];
  return g
    .filter((x) => x && typeof x.url === 'string' && /^https?:\/\//i.test(x.url))
    .slice()
    .sort((a, b) => (Number(b.featured) - Number(a.featured)) || (Number(a.ordering || 0) - Number(b.ordering || 0)))
    .slice(0, 12)
    .map((x) => ({
      url: x.url,
      title: String(x.title || '').slice(0, 160),
      description: String(x.description || '').slice(0, 400),
      featured: !!x.featured,
    }));
}

/** Ищет установленную версию проекта среди модов и паков. */
function installedInfo(projectId) {
  try {
    const mp = loadState().projects[projectId];
    if (mp) {
      const dir = mods.modsDir();
      const exists = mp.fileName && fs.existsSync(path.join(dir, mp.fileName));
      return { kind: 'mod', version: mp.versionNumber || '', fileName: mp.fileName || '', enabled: exists && !/\.disabled$/i.test(mp.fileName || '') };
    }
  } catch {}
  for (const k of ['shader', 'resourcepack']) {
    try {
      const p = packs.getInstalledByProject(k, projectId);
      if (p) {
        const dir = packs.packsDir(k);
        const exists = p.fileName && fs.existsSync(path.join(dir, p.fileName));
        return { kind: k, version: p.versionNumber || '', fileName: p.fileName || '', enabled: exists && !/\.disabled$/i.test(p.fileName || '') };
      }
    } catch {}
  }
  return null;
}

function licenseText(lic) {
  if (!lic) return '';
  if (typeof lic === 'string') return lic;
  return lic.name || lic.id || '';
}

/** Подробности проекта Modrinth с переводом описания и галереей. */
async function projectDetails(idOrSlug, kindHint = '', source = '') {
  const key = String(idOrSlug || '');
  if (!key) throw new Error('Не указан проект');
  const src = normSource(source) === 'curseforge' || /^cf-\d+$/i.test(key) ? 'curseforge' : 'modrinth';
  const cacheKey = `${src}|${key}`;
  const cached = detailsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DETAILS_TTL) return cached.data;

  const p = await getProject(key, src);
  const rawDesc = String(p.description || '').trim();
  const rawBody = String(p.body || '');
  const kind = kindFromType(p.project_type) || normKind(kindHint);

  const [descRes, bodyRes] = await Promise.all([
    rawDesc ? translate.translateMany([rawDesc]) : Promise.resolve([]),
    rawBody.trim() ? translate.translateBlocks(rawBody).catch(() => null) : Promise.resolve(null),
  ]);
  const descRu = descRes[0] && descRes[0].translated ? descRes[0].ru : rawDesc;
  const descTranslated = !!(descRes[0] && descRes[0].translated);

  let blocks = [];
  let originals = [];
  let bodyTranslated = false;
  if (bodyRes && bodyRes.blocks && bodyRes.blocks.length) {
    blocks = bodyRes.blocks;
    originals = bodyRes.originals || [];
    bodyTranslated = !!bodyRes.translated;
  } else if (rawDesc) {
    blocks = [{ type: 'p', text: descRu || rawDesc }];
    originals = [{ type: 'p', text: rawDesc }];
  }

  const data = {
    source: src,
    kind,
    projectId: p.id,
    slug: p.slug || '',
    title: p.title || p.slug || '',
    description: rawDesc,
    descriptionRu: descRu,
    translated: descTranslated || bodyTranslated,
    bodyTranslated,
    blocks,
    originals,
    gallery: safeGallery(p),
    iconUrl: p.icon_url || null,
    author: (p.organization && p.organization.name) || '',
    teamId: p.team || '',
    downloads: p.downloads || 0,
    follows: p.followers || 0,
    categories: Array.isArray(p.categories) ? p.categories : [],
    additionalCategories: Array.isArray(p.additional_categories) ? p.additional_categories : [],
    license: licenseText(p.license),
    loaders: Array.isArray(p.loaders) ? p.loaders : [],
    gameVersions: Array.isArray(p.game_versions) ? p.game_versions.slice().reverse().slice(0, 8) : [],
    published: p.published || '',
    updated: p.updated || '',
    sourceUrl: p.source_url || '',
    issuesUrl: p.issues_url || '',
    wikiUrl: p.wiki_url || '',
    discordUrl: p.discord_url || '',
    clientSide: p.client_side || '',
    serverSide: p.server_side || '',
    installed: installedInfo(p.id),
    projectType: p.project_type || '',
  };
  detailsCache.set(cacheKey, { ts: Date.now(), data });
  if (detailsCache.size > 80) {
    for (const k of detailsCache.keys()) { detailsCache.delete(k); if (detailsCache.size <= 60) break; }
  }
  return data;
}

function localModDetails(m, extra = {}) {
  return {
    source: 'local',
    kind: 'mod',
    projectId: '',
    slug: '',
    title: m.name || m.realName || m.fileName,
    description: m.description || '',
    descriptionRu: '',
    translated: false,
    bodyTranslated: false,
    blocks: [],
    originals: [],
    gallery: [],
    iconUrl: m.logo || m.iconUrl || null,
    author: m.authors || '',
    downloads: 0,
    follows: 0,
    categories: [],
    additionalCategories: [],
    license: '',
    loaders: m.loader && m.loader !== 'unknown' ? [m.loader] : [],
    gameVersions: [],
    published: '',
    updated: '',
    sourceUrl: '',
    issuesUrl: '',
    wikiUrl: '',
    discordUrl: '',
    installed: { kind: 'mod', version: m.version || '', fileName: m.fileName || '', enabled: !!m.enabled },
    fileName: m.fileName || '',
    size: m.size || 0,
    compat: m.compat || { ok: true, reason: '' },
    ...extra,
  };
}

function localPackDetails(kind, m) {
  return {
    source: 'local',
    kind,
    projectId: m.projectId || '',
    slug: m.slug || '',
    title: m.name || m.realName || m.fileName,
    description: m.description || '',
    descriptionRu: '',
    translated: false,
    bodyTranslated: false,
    blocks: [],
    originals: [],
    gallery: [],
    iconUrl: m.logo || m.iconUrl || null,
    author: '',
    downloads: 0,
    follows: 0,
    categories: [],
    additionalCategories: [],
    license: '',
    loaders: [],
    gameVersions: [],
    published: '',
    updated: '',
    sourceUrl: '',
    issuesUrl: '',
    wikiUrl: '',
    discordUrl: '',
    installed: { kind, version: m.version || '', fileName: m.fileName || '', enabled: m.enabled !== false, inGame: !!m.inGame, active: !!m.active },
    fileName: m.fileName || '',
    size: m.size || 0,
    profiles: Array.isArray(m.profiles) ? m.profiles : [],
    packFormat: m.packFormat != null ? m.packFormat : null,
    valid: m.valid !== false,
    reason: m.reason || '',
    compat: m.compat,
  };
}

/** Подробности установленного мода/шейдера/ресурс-пака по имени файла (или проект Modrinth). */
async function itemDetails(args = {}) {
  const kind = args.kind === 'shader' || args.kind === 'resourcepack' ? args.kind : 'mod';
  const fileName = String(args.fileName || '');
  let projectId = String(args.projectId || '');
  let slug = String(args.slug || args.idOrSlug || '');

  if (kind === 'mod') {
    let m = null;
    if (fileName) {
      try { m = mods.listMods().find((x) => x.fileName === fileName) || null; } catch {}
    }
    if (!projectId && fileName) {
      const st = loadState();
      let entry = Object.values(st.projects).find((p) => p && p.fileName === fileName && p.projectId);
      if (!entry) {
        await identifyInstalled(true).catch(() => {});
        entry = Object.values(loadState().projects).find((p) => p && p.fileName === fileName && p.projectId);
      }
      if (entry) projectId = entry.projectId;
    }
    if (projectId || slug) {
      const src = normSource(args.source) === 'curseforge' || /^cf-\d+$/i.test(projectId) ? 'curseforge' : 'modrinth';
      try {
        const d = await projectDetails(projectId || slug, 'mod', src);
        if (m) {
          d.local = localModDetails(m);
          if (!d.installed) d.installed = { kind: 'mod', version: m.version || '', fileName: m.fileName, enabled: !!m.enabled };
        }
        return d;
      } catch (e) {
        if (!m) throw e;
        if (!m.description) throw new Error(`Не удалось загрузить описание с ${src === 'curseforge' ? 'CurseForge' : 'Modrinth'}: ${e.message}`);
      }
    }
    if (!m) throw new Error('Мод не найден в папке mods');
    const d = localModDetails(m);
    if (d.description) {
      const res = await translate.translateMany([d.description]).catch(() => []);
      if (res[0] && res[0].translated) { d.descriptionRu = res[0].ru; d.translated = true; }
      d.blocks = [{ type: 'p', text: d.descriptionRu || d.description }];
      d.originals = [{ type: 'p', text: d.description }];
    }
    return d;
  }

  // Шейдер или ресурс-пак
  let item = null;
  if (fileName) {
    try {
      const data = packs.listPacks(kind);
      item = (data.items || []).find((x) => x.fileName === fileName) || null;
    } catch {}
  }
  if (!projectId && item && item.projectId) projectId = item.projectId;
  if (!slug && item && item.slug) slug = item.slug;
  if (projectId || slug) {
    try {
      const d = await projectDetails(projectId || slug, kind);
      if (item) d.local = localPackDetails(kind, item);
      return d;
    } catch (e) {
      if (!item) throw e;
      if (!item.description) throw new Error(`Не удалось загрузить описание с Modrinth: ${e.message}`);
    }
  }
  if (!item) throw new Error(kind === 'shader' ? 'Шейдер-пак не найден' : 'Ресурс-пак не найден');
  const d = localPackDetails(kind, item);
  if (d.description) {
    const res = await translate.translateMany([d.description]).catch(() => []);
    if (res[0] && res[0].translated) { d.descriptionRu = res[0].ru; d.translated = true; }
    d.blocks = [{ type: 'p', text: d.descriptionRu || d.description }];
    d.originals = [{ type: 'p', text: d.description }];
  }
  return d;
}

// ---------- Импорт по ссылке ----------

/**
 * Импорт мода по ссылке: страница Modrinth (мод или конкретная версия) либо прямая ссылка на .jar.
 */
async function importFromUrl(rawUrl) {
  const kind = 'mod';
  let input = String(rawUrl || '').trim();
  if (!input) throw new Error('Вставьте ссылку на мод');
  if (!/^https?:\/\//i.test(input)) input = 'https://' + input;
  let u;
  try {
    u = new URL(input);
  } catch {
    throw new Error('Некорректная ссылка');
  }
  const host = u.hostname.toLowerCase();

  if (/(^|\.)modrinth\.com$/.test(host)) {
    const m = u.pathname.match(/^\/mod\/([^/]+)(?:\/version\/([^/]+))?/);
    if (!m) throw new Error('Не похоже на ссылку на мод Modrinth (нужен вид modrinth.com/mod/название)');
    const slug = m[1];
    const versionNumber = m[2] ? decodeURIComponent(m[2]) : '';
    emitProgress({ kind, stage: 'resolving', text: 'Поиск мода на Modrinth…', progress: 0 });
    const proj = await getProject(slug);
    const pid = proj.id;
    if (versionNumber) {
      const version = await resolveVersion(pid, { versionNumber });
      const report = await downloadVersion(version, { projectId: pid, slug: proj.slug, title: proj.title });
      bus.emit('mods:changed');
      installedCache.delete(activeVersionId() || '__active__');
      emitProgress({ kind, stage: 'done', text: 'Готово', progress: 1 });
      return {
        status: report.status,
        source: input,
        name: `${proj.title} ${version.versionNumber}`,
        file: report.file || version.fileName,
        reason: report.reason || '',
        extra: [],
        warnings: [],
      };
    }
    const res = await installProject(pid, proj.slug, proj.title);
    bus.emit('mods:changed');
    installedCache.delete(activeVersionId() || '__active__');
    const first = res.installed.find((x) => x.projectId === pid);
    return {
      status: first ? first.status : 'unchanged',
      source: input,
      name: proj.title,
      file: first?.fileName || loadState().projects[pid]?.fileName || '',
      reason: res.installed.length ? '' : 'Уже установлен',
      extra: res.installed.filter((x) => x.projectId !== pid),
      warnings: res.warnings,
    };
  }

  if (/(^|\.)curseforge\.com$/.test(host)) {
    const cm = u.pathname.match(/^\/minecraft\/mc-mods\/([^/]+)/);
    if (!cm) throw new Error('Не похоже на ссылку на мод CurseForge (нужен вид curseforge.com/minecraft/mc-mods/название)');
    const slug = decodeURIComponent(cm[1]);
    emitProgress({ kind, stage: 'resolving', text: 'Поиск мода на CurseForge…', progress: 0 });
    const proj = await cfProjectNorm(slug);
    const res = await installProject(proj.id, proj.slug, proj.title, { source: 'curseforge' });
    bus.emit('mods:changed');
    installedCache.delete(activeVersionId() || '__active__');
    const first = res.installed.find((x) => x.projectId === proj.id);
    return {
      status: first ? first.status : 'unchanged',
      source: input,
      name: proj.title,
      file: first?.fileName || loadState().projects[proj.id]?.fileName || '',
      reason: res.installed.length ? '' : 'Уже установлен',
      extra: res.installed.filter((x) => x.projectId !== proj.id),
      warnings: res.warnings,
    };
  }

  // Прямая ссылка на файл
  let fileName = decodeURIComponent(path.posix.basename(u.pathname)) || 'downloaded-mod.jar';
  if (!/\.jar$/i.test(fileName)) fileName += '.jar';
  fileName = fileName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  emitProgress({ kind, stage: 'downloading', text: `Скачивание: ${fileName}`, progress: 0 });
  const { downloadToFile } = require('./util');
  const dest = path.join(tmpDir(), `${Date.now()}-${fileName}`);
  await downloadToFile(u.toString(), dest);
  let report;
  try {
    report = await mods.importFile(dest, { fileName });
  } finally {
    fsp.unlink(dest).catch(() => {});
  }
  if (report.status === 'added' || report.status === 'replaced') {
    bus.emit('mods:changed');
    installedCache.delete(activeVersionId() || '__active__');
  }
  emitProgress({ kind, stage: 'done', text: 'Готово', progress: 1 });
  return report;
}

function kindFromProjectType(t) {
  if (t === 'shader') return 'shader';
  if (t === 'resourcepack') return 'resourcepack';
  if (t === 'mod') return 'mod';
  return '';
}

/**
 * Импорт шейдер-пака или ресурс-пака по ссылке: страница Modrinth (/shader/…, /resourcepack/…, /project/…)
 * либо прямая ссылка на .zip. Если тип в ссылке не совпал с разделом — пак попадёт в свой раздел (note).
 */
async function importPackFromUrl(kindHint, rawUrl) {
  const requested = kindHint && kindHint !== 'auto' ? packs.normKind(kindHint) : '';
  let input = String(rawUrl || '').trim();
  if (!input) throw new Error('Вставьте ссылку на шейдер-пак или ресурс-пак');
  if (!/^https?:\/\//i.test(input)) input = 'https://' + input;
  let u;
  try {
    u = new URL(input);
  } catch {
    throw new Error('Некорректная ссылка');
  }
  const host = u.hostname.toLowerCase();

  if (/(^|\.)modrinth\.com$/.test(host)) {
    const m = u.pathname.match(/^\/(shader|resourcepack|project)\/([^/]+)(?:\/version\/([^/]+))?/);
    if (!m) {
      if (/^\/mod\//.test(u.pathname)) throw new Error('Это ссылка на мод — вставьте её на странице «Моды»');
      throw new Error('Не похоже на ссылку на шейдер или ресурс-пак Modrinth');
    }
    const slug = m[2];
    const versionNumber = m[3] ? decodeURIComponent(m[3]) : '';
    emitProgress({ kind: requested || 'auto', stage: 'resolving', text: 'Поиск на Modrinth…', progress: 0 });
    const proj = await getProject(slug);
    const realKind = kindFromProjectType(proj.project_type || m[1]);
    if (realKind !== 'shader' && realKind !== 'resourcepack') {
      throw new Error(`«${proj.title}» — это ${realKind === 'mod' ? 'мод, вставьте ссылку на странице «Моды»' : 'не шейдер и не ресурс-пак'}`);
    }
    const note =
      requested && requested !== realKind
        ? `Это ${realKind === 'shader' ? 'шейдер-пак' : 'ресурс-пак'} — добавлен в раздел «${realKind === 'shader' ? 'Шейдеры' : 'Ресурс-паки'}»`
        : '';
    if (versionNumber) {
      const version = await resolveVersion(proj.id, { versionNumber, kind: realKind });
      const report = await downloadVersion(version, {
        projectId: proj.id,
        slug: proj.slug,
        title: proj.title,
        kind: realKind,
        iconUrl: proj.icon_url || '',
        description: proj.description || '',
      });
      return {
        status: report.status,
        source: input,
        name: `${proj.title} ${version.versionNumber}`,
        file: report.file || version.fileName,
        kind: realKind,
        reason: report.reason || '',
        extra: [],
        warnings: [],
        note,
      };
    }
    const res = await installProject(proj.id, proj.slug, proj.title, { kind: realKind });
    const first = res.installed.find((x) => x.projectId === proj.id);
    return {
      status: first ? first.status : 'unchanged',
      source: input,
      name: proj.title,
      file: first?.fileName || packs.getInstalledByProject(realKind, proj.id)?.fileName || '',
      kind: realKind,
      reason: res.installed.length ? '' : `Уже установлен`,
      extra: res.installed.filter((x) => x.projectId !== proj.id),
      warnings: res.warnings,
      note,
    };
  }

  if (/curseforge\.com$/.test(host)) {
    throw new Error('Ссылки CurseForge пока не поддерживаются. Используйте Modrinth или прямую ссылку на .zip');
  }

  // Прямая ссылка на файл
  const kind = requested || 'auto';
  let fileName = decodeURIComponent(path.posix.basename(u.pathname)) || 'pack.zip';
  if (!/\.zip$/i.test(fileName)) {
    if (/\.jar$/i.test(fileName)) throw new Error('Это .jar (мод) — вставьте ссылку на странице «Моды»');
    fileName += '.zip';
  }
  fileName = fileName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  emitProgress({ kind, stage: 'downloading', text: `Скачивание: ${fileName}`, progress: 0 });
  const { downloadToFile } = require('./util');
  const dest = path.join(tmpDir(), `${Date.now()}-${fileName.replace(/[^\w.\-+() %]/g, '_')}`);
  await downloadToFile(u.toString(), dest);
  try {
    let report;
    if (kind === 'auto') {
      const reports = await packs.importPaths([dest], 'auto');
      report = reports[0] || { status: 'error', source: fileName, reason: 'Не удалось определить тип пака' };
    } else {
      report = await packs.importFile(dest, { kind, fileName });
      if (report.status === 'skipped') {
        const other = kind === 'shader' ? 'resourcepack' : 'shader';
        if (packs.detectZipKind(dest) === other) {
          const r2 = await packs.importFile(dest, { kind: other, fileName });
          if (r2.status === 'added' || r2.status === 'replaced' || r2.status === 'unchanged') {
            r2.note = `Это ${other === 'shader' ? 'шейдер-пак' : 'ресурс-пак'} — добавлен в раздел «${other === 'shader' ? 'Шейдеры' : 'Ресурс-паки'}»`;
            report = r2;
          }
        }
      }
      if (report.status === 'added' || report.status === 'replaced') report.source = input;
    }
    emitProgress({ kind: report.kind || kind, stage: 'done', text: 'Готово', progress: 1 });
    return report;
  } finally {
    fsp.unlink(dest).catch(() => {});
  }
}

module.exports = {
  API,
  IRIS_PROJECT_ID,
  loadState,
  saveState,
  tmpDir,
  gameContext,
  identifyInstalled,
  search,
  getProject,
  listVersions,
  resolveVersion,
  downloadVersion,
  installProject,
  ensureIris,
  importFromUrl,
  importPackFromUrl,
  emitProgress,
  projectDetails,
  itemDetails,
};
