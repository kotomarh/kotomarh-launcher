'use strict';

/**
 * Шейдер-паки (shaderpacks/) и ресурс-паки (resourcepacks/):
 * список, разбор метаданных, импорт (.zip), включение/выключение,
 * выбор активного шейдера в Iris (config/iris.properties) и подключение
 * ресурс-паков в options.txt.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');
const { shell } = require('electron');
const bus = require('./bus');
const settings = require('./settings');
const { hashFileSync, ensureDir, fetchJson, readJson, writeJson } = require('./util');

const API = 'https://api.modrinth.com/v2';
const DIRS = { shader: 'shaderpacks', resourcepack: 'resourcepacks' };
const KIND_LABEL = { shader: 'шейдер-пак', resourcepack: 'ресурс-пак' };
const IDENTIFY_TTL = 20000;

// Встроенный лёгкий шейдер-пак (лежит в src/main/assets, внутри app.asar)
const BUILTIN_SHADER_VERSION = '2.1.0';
const BUILTIN_SHADER_FILE = 'Kotomarh Shaders.zip';
const BUILTIN_SHADER_PATH = path.join(__dirname, '..', 'assets', BUILTIN_SHADER_FILE);

// Формат ресурс-паков (pack_format) по версиям Minecraft
const RP_FORMATS = {
  '1.20.1': 15, '1.20.2': 18, '1.20.3': 22, '1.20.4': 22, '1.20.5': 32, '1.20.6': 32,
  '1.21': 34, '1.21.1': 34, '1.21.2': 42, '1.21.3': 42, '1.21.4': 46, '1.21.5': 55,
  '1.21.6': 63, '1.21.7': 64, '1.21.8': 64, '1.21.9': 69, '1.21.10': 69, '1.21.11': 75,
};

let state = null;
const metaCache = new Map();
let identifyAt = 0;
let identifyPromise = null;

function normKind(kind) {
  if (kind === 'shader' || kind === 'shaders') return 'shader';
  if (kind === 'resourcepack' || kind === 'resourcepacks' || kind === 'rp' || kind === 'packs') return 'resourcepack';
  throw new Error('Неизвестный тип пака: ' + kind);
}

function instanceDir() {
  const info = settings.getInstanceInfo();
  if (!info.instanceDir) throw new Error('Не выбрана папка сборки Minecraft');
  return info.instanceDir;
}

function mcVersion() {
  const v = settings.getInstanceInfo().mcVersion;
  return v && v !== '?' ? v : '';
}

function packsDir(kind) {
  return path.join(instanceDir(), DIRS[normKind(kind)]);
}

function stateFile() {
  const p = settings.getPaths();
  return p.packsStateFile || path.join(p.userData, 'packs-state.json');
}

function loadState() {
  if (state) return state;
  const raw = readJson(stateFile(), {}) || {};
  state = {
    packs: raw.packs || {},
    hashCache: raw.hashCache || {},
    hashLookup: raw.hashLookup || {},
  };
  return state;
}

function saveState() {
  if (state) writeJson(stateFile(), state);
}

function resetState() {
  state = { packs: {}, hashCache: {}, hashLookup: {} };
  metaCache.clear();
  identifyAt = 0;
  saveState();
}

function packKey(kind, realName) {
  return `${normKind(kind)}:${realName}`;
}

// ---------- Разбор метаданных ----------

function findEntry(zip, names) {
  const entries = zip.getEntries();
  for (const n of names) {
    const e = entries.find((x) => x.entryName === n);
    if (e) return e;
  }
  for (const n of names) {
    const e = entries.find((x) => x.entryName.toLowerCase() === n.toLowerCase());
    if (e) return e;
  }
  return null;
}

function stripColor(s) {
  return String(s || '').replace(/§./g, '').replace(/\s+/g, ' ').trim();
}

function plainText(v, depth = 0) {
  if (v == null || depth > 6) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => plainText(x, depth + 1)).join('');
  if (typeof v === 'object') {
    let out = '';
    if (typeof v.text === 'string') out += v.text;
    else if (typeof v.translate === 'string') out += v.translate;
    else if (typeof v.fallback === 'string') out += v.fallback;
    if (Array.isArray(v.extra)) out += v.extra.map((x) => plainText(x, depth + 1)).join('');
    return out;
  }
  return '';
}

function fallbackName(realName) {
  const s = String(realName || '')
    .replace(/\.zip$/i, '')
    .replace(/%20/gi, ' ')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || String(realName || '');
}

function formatCovers(p, expected) {
  if (expected == null) return true;
  const sf = p.supported_formats;
  if (Array.isArray(sf) && sf.length >= 2) {
    if (Number(sf[0]) <= expected && expected <= Number(sf[1])) return true;
  } else if (sf && typeof sf === 'object') {
    if (Number(sf.min_inclusive ?? 0) <= expected && expected <= Number(sf.max_inclusive ?? 9999)) return true;
  }
  // Новые поля (1.21.9+): min_format / max_format
  if (p.min_format != null || p.max_format != null) {
    const lo = Number(p.min_format ?? p.max_format ?? 0);
    const hi = Number(p.max_format ?? p.min_format ?? 9999);
    if (lo <= expected && expected <= hi) return true;
  }
  if (Number(p.pack_format) === expected) return true;
  return false;
}

function shaderProfiles(zip) {
  const langs = [
    'shaders/lang/ru_ru.lang',
    'shaders/lang/en_us.lang',
    'shaders/lang/en_US.lang',
    'shaders/lang/en_gb.lang',
  ];
  for (const n of langs) {
    const e = findEntry(zip, [n]);
    if (!e) continue;
    try {
      if (e.header.size > 700 * 1024) continue;
      const txt = e.getData().toString('utf8');
      const out = [];
      for (const line of txt.split(/\r?\n/)) {
        const m = line.match(/^\s*profile\.([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$/);
        if (!m) continue;
        const name = m[1];
        if (/comment/i.test(name) || name.includes('.')) continue;
        const val = stripColor(m[2]);
        if (val && !out.some((x) => x.toLowerCase() === val.toLowerCase())) out.push(val);
      }
      if (out.length) return out;
    } catch {}
  }
  return [];
}

function parsePack(kind, abs, fileName) {
  kind = normKind(kind);
  const enabled = !/\.disabled$/i.test(fileName);
  const realName = fileName.replace(/\.disabled$/i, '');
  const stat = fs.statSync(abs);
  const meta = {
    kind,
    fileName,
    realName,
    enabled,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    valid: false,
    reason: '',
    name: fallbackName(realName),
    version: '',
    description: '',
    profiles: [],
    packFormat: null,
    formatRange: null,
    compat: true,
    logo: null,
    projectId: '',
    slug: '',
    iconUrl: '',
    active: false,
    inGame: false,
  };
  let zip;
  try {
    zip = new AdmZip(abs);
    if (!zip.getEntries().length) throw new Error('пустой архив');
  } catch {
    meta.reason = 'Файл повреждён или не является ZIP-архивом';
    return meta;
  }
  try {
    if (kind === 'shader') {
      const hasShaders = zip
        .getEntries()
        .some((e) => {
          const n = e.entryName.toLowerCase();
          return n.startsWith('shaders/') || /\.(fsh|vsh|gsh)$/.test(n);
        });
      if (!hasShaders) {
        meta.reason = 'Внутри нет папки shaders/ — это не шейдер-пак для Iris/OptiFine';
        return meta;
      }
      meta.valid = true;
      const profiles = shaderProfiles(zip);
      meta.profiles = profiles;
      if (profiles.length) meta.description = `Профили качества: ${profiles.join(', ')}`;
    } else {
      const mcmeta = findEntry(zip, ['pack.mcmeta']);
      if (!mcmeta) {
        meta.reason = 'Внутри нет pack.mcmeta — это не ресурс-пак Minecraft';
        return meta;
      }
      if (mcmeta.header.size > 512 * 1024) {
        meta.reason = 'Слишком большой pack.mcmeta';
        return meta;
      }
      let parsed;
      try {
        parsed = JSON.parse(mcmeta.getData().toString('utf8').replace(/^\uFEFF/, ''));
      } catch {
        meta.reason = 'Не удалось прочитать pack.mcmeta (некорректный JSON)';
        return meta;
      }
      const p = (parsed && parsed.pack) || {};
      meta.valid = true;
      meta.description = stripColor(plainText(p.description)).slice(0, 500);
      meta.packFormat = Number.isFinite(Number(p.pack_format)) ? Number(p.pack_format) : null;
      const expected = RP_FORMATS[mcVersion()];
      meta.compat = formatCovers(p, expected);
      if (!meta.compat && expected != null) {
        meta.reason = `Пак сделан для другого формата (pack_format ${meta.packFormat ?? '?'}, у Minecraft ${mcVersion()} нужен ${expected})`;
      }
      // pack.png → data URL
      try {
        const icon = findEntry(zip, ['pack.png']);
        if (icon && icon.header.size > 0 && icon.header.size <= 300 * 1024) {
          meta.logo = `data:image/png;base64,${icon.getData().toString('base64')}`;
        }
      } catch {}
    }
  } catch (e) {
    meta.valid = false;
    meta.reason = 'Ошибка чтения архива: ' + e.message;
  }
  return meta;
}

function readPackMeta(kind, abs, fileName) {
  kind = normKind(kind);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return null;
  }
  const key = `${kind}|${abs}|${stat.size}|${stat.mtimeMs}|${mcVersion()}`;
  const cached = metaCache.get(key);
  if (cached) return { ...cached, fileName, realName: fileName.replace(/\.disabled$/i, ''), enabled: !/\.disabled$/i.test(fileName) };
  const meta = parsePack(kind, abs, fileName);
  metaCache.set(key, meta);
  return meta;
}

function invalidateCache(abs) {
  if (!abs) return;
  for (const k of Array.from(metaCache.keys())) {
    if (k.includes(`|${abs}|`)) metaCache.delete(k);
  }
}

// ---------- Iris (config/iris.properties) и options.txt ----------

function irisPath() {
  return path.join(instanceDir(), 'config', 'iris.properties');
}

function readIrisProps() {
  const map = {};
  try {
    for (const line of fs.readFileSync(irisPath(), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([^#!\s=:]+)\s*[=:]\s*(.*)$/);
      if (m) map[m[1]] = m[2];
    }
  } catch {}
  return map;
}

function writeTextAtomic(file, text) {
  ensureDir(path.dirname(file));
  const tmp = file + '.kot.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function writeIrisProps(patch) {
  const file = irisPath();
  let lines = [];
  try {
    lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  } catch {}
  if (!lines.some((l) => /^#This file stores configuration options for Iris/.test(l))) {
    lines.unshift('#This file stores configuration options for Iris, such as the currently active shaderpack', `#${new Date().toString()}`);
  }
  for (const [k, v] of Object.entries(patch)) {
    const re = new RegExp('^\\s*' + k + '\\s*[=:]');
    const idx = lines.findIndex((l) => re.test(l));
    if (idx >= 0) lines[idx] = `${k}=${v}`;
    else {
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push(`${k}=${v}`);
    }
  }
  writeTextAtomic(file, lines.join('\n').replace(/\n*$/, '\n'));
}

/** { shaderPack, enabled, active } — active непустой, только если шейдеры включены. */
function getActiveShader() {
  const map = readIrisProps();
  const pack = map.shaderPack || '';
  const enabled = String(map.enableShaders || '').toLowerCase() === 'true';
  return { shaderPack: pack, enabled, active: enabled && pack ? pack : '' };
}

function setActiveShader(fileName) {
  const ref = String(fileName || '').trim();
  if (!ref || /^(none|off|нет|выкл)$/i.test(ref)) {
    writeIrisProps({ enableShaders: 'false' });
    bus.emit('mods:changed');
    return { active: '', shaderPack: readIrisProps().shaderPack || '' };
  }
  const realName = ref.replace(/\.disabled$/i, '');
  if (path.basename(realName) !== realName) throw new Error('Некорректное имя файла');
  const dir = packsDir('shader');
  if (fs.existsSync(path.join(dir, realName)) && /\.zip$/i.test(realName)) {
    writeIrisProps({ shaderPack: realName, enableShaders: 'true' });
    bus.emit('mods:changed');
    return { active: realName, shaderPack: realName };
  }
  if (fs.existsSync(path.join(dir, realName + '.disabled'))) {
    throw new Error('Шейдер-пак выключен в лаунчере — сначала включите его переключателем');
  }
  throw new Error('Шейдер-пак не найден в shaderpacks: ' + realName);
}

function optionsPath() {
  return path.join(instanceDir(), 'options.txt');
}

function parseOptionsArray(lines, key) {
  const idx = lines.findIndex((l) => l.startsWith(key + ':'));
  if (idx < 0) return { idx: -1, arr: [] };
  try {
    const parsed = JSON.parse(lines[idx].slice(key.length + 1));
    return { idx, arr: Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [] };
  } catch {
    return { idx, arr: [] };
  }
}

/** Имена ресурс-паков (без префикса file/), реально включённых в options.txt. */
function getResourcePacksInGame() {
  let text = '';
  try { text = fs.readFileSync(optionsPath(), 'utf8'); } catch { return []; }
  const { arr } = parseOptionsArray(text.split(/\r?\n/), 'resourcePacks');
  return arr.filter((x) => x.startsWith('file/')).map((x) => x.slice(5));
}

function getIncompatibleInGame() {
  let text = '';
  try { text = fs.readFileSync(optionsPath(), 'utf8'); } catch { return []; }
  const { arr } = parseOptionsArray(text.split(/\r?\n/), 'incompatibleResourcePacks');
  return arr.filter((x) => x.startsWith('file/')).map((x) => x.slice(5));
}

/** Переименовывает запись пака в options.txt (когда файл заменён версией с другим именем). */
function renameResourcePackInOptions(oldReal, newReal) {
  const file = optionsPath();
  if (!fs.existsSync(file)) return;
  const oldEntry = 'file/' + oldReal;
  const newEntry = 'file/' + newReal;
  const text = fs.readFileSync(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let touched = false;
  for (const key of ['resourcePacks', 'incompatibleResourcePacks']) {
    const { idx, arr } = parseOptionsArray(lines, key);
    if (idx < 0 || !arr.includes(oldEntry)) continue;
    lines[idx] = key + ':' + JSON.stringify(arr.map((x) => (x === oldEntry ? newEntry : x)));
    touched = true;
  }
  if (touched) writeTextAtomic(file, lines.join(eol));
}

function setResourcePackEnabled(fileName, on) {
  const realName = String(fileName || '').replace(/\.disabled$/i, '').trim();
  if (!realName || path.basename(realName) !== realName) throw new Error('Некорректное имя файла');
  const dir = packsDir('resourcepack');
  const exists = fs.existsSync(path.join(dir, realName));
  if (on && !exists) throw new Error('Ресурс-пак не найден в resourcepacks: ' + realName);
  const file = optionsPath();
  if (!fs.existsSync(file)) throw new Error('Нет файла options.txt — запустите игру хотя бы раз, чтобы Minecraft создал настройки');
  const text = fs.readFileSync(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const entry = 'file/' + realName;

  const rp = parseOptionsArray(lines, 'resourcePacks');
  let arr = rp.arr.slice();
  if (on) {
    if (!arr.includes(entry)) arr.push(entry);
    if (!arr.includes('vanilla')) arr.unshift('vanilla');
  } else {
    arr = arr.filter((x) => x !== entry);
  }
  const rpLine = 'resourcePacks:' + JSON.stringify(arr);
  if (rp.idx >= 0) lines[rp.idx] = rpLine;
  else lines.push(rpLine);

  // Несовместимые паки Minecraft подключает только после подтверждения — отмечаем их сами
  const inc = parseOptionsArray(lines, 'incompatibleResourcePacks');
  let incArr = inc.arr.slice();
  const meta = exists ? readPackMeta('resourcepack', path.join(dir, realName), realName) : null;
  if (on && meta && meta.valid && !meta.compat) {
    if (!incArr.includes(entry)) incArr.push(entry);
  } else if (!on) {
    incArr = incArr.filter((x) => x !== entry);
  }
  // сохраняем строку, только если она уже была или в неё что-то добавилось
  if (inc.idx >= 0 || incArr.length) {
    const incLine = 'incompatibleResourcePacks:' + JSON.stringify(incArr);
    if (inc.idx >= 0) lines[inc.idx] = incLine;
    else lines.push(incLine);
  }

  writeTextAtomic(file, lines.join(eol));
  bus.emit('mods:changed');
  return getResourcePacksInGame();
}

// ---------- Список и состояние ----------

function listRawFiles(kind) {
  const dir = packsDir(kind);
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.zip(\.disabled)?$/i.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }
}

function listPacks(kind) {
  kind = normKind(kind);
  const dir = packsDir(kind);
  const st = loadState();
  const iris = kind === 'shader' ? getActiveShader() : null;
  const inGame = kind === 'resourcepack' ? getResourcePacksInGame() : [];
  const items = [];
  for (const f of listRawFiles(kind)) {
    const meta = readPackMeta(kind, path.join(dir, f), f);
    if (!meta) continue;
    const info = st.packs[packKey(kind, meta.realName)];
    if (info && info.projectId) {
      meta.projectId = info.projectId;
      meta.slug = info.slug || '';
      meta.version = info.versionNumber || '';
      meta.name = info.title || meta.name;
      if (info.iconUrl) meta.iconUrl = info.iconUrl;
      if (info.description) meta.description = info.description;
      meta.source = info.source || 'modrinth';
    }
    if (kind === 'shader') meta.active = !!(iris && iris.active && iris.active === meta.realName);
    else meta.inGame = inGame.includes(meta.realName);
    items.push(meta);
  }
  items.sort((a, b) => {
    const aa = a.active || a.inGame ? 0 : 1;
    const bb = b.active || b.inGame ? 0 : 1;
    return aa - bb || Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name, 'ru');
  });
  // Файл из iris.properties считается активным, только если он реально лежит в shaderpacks
  const activeExists = kind === 'shader' && iris && iris.active ? (items.some((m) => m.realName === iris.active) ? iris.active : '') : '';
  return {
    kind,
    dir,
    items,
    activeShader: kind === 'shader' ? activeExists : undefined,
    shaderPack: kind === 'shader' ? (iris ? iris.shaderPack : '') : undefined,
    shaderEnabled: kind === 'shader' ? (iris ? iris.enabled : false) : undefined,
    enabledInGame: kind === 'resourcepack' ? inGame : undefined,
    incompatibleInGame: kind === 'resourcepack' ? getIncompatibleInGame() : undefined,
  };
}

/** Карта projectId → { fileName, versionNumber } для уже установленных паков данного типа. */
function installedMap(kind) {
  kind = normKind(kind);
  const st = loadState();
  const out = {};
  for (const info of Object.values(st.packs)) {
    if (!info || info.kind !== kind || !info.projectId) continue;
    out[info.projectId] = { fileName: info.fileName, versionNumber: info.versionNumber || '', slug: info.slug || '' };
  }
  return out;
}

function getInstalledByProject(kind, projectId) {
  return installedMap(kind)[projectId] || null;
}

// ---------- Определение паков на Modrinth (SHA-1) ----------

async function identify(force = false) {
  const st = loadState();
  if (!force && Date.now() - identifyAt < IDENTIFY_TTL) return st.packs;
  if (identifyPromise) return identifyPromise;
  identifyPromise = (async () => {
    const files = [];
    for (const kind of ['shader', 'resourcepack']) {
      let dir;
      try { dir = packsDir(kind); } catch { continue; }
      for (const f of listRawFiles(kind)) files.push({ kind, fileName: f, realName: f.replace(/\.disabled$/i, ''), abs: path.join(dir, f) });
    }
    const aliveKeys = new Set(files.map((f) => packKey(f.kind, f.realName)));
    for (const k of Object.keys(st.hashCache)) {
      const kk = k.split('|')[0] + ':' + k.split('|')[1];
      if (!aliveKeys.has(kk)) delete st.hashCache[k];
    }
    const hashes = [];
    for (const f of files) {
      try {
        const s = fs.statSync(f.abs);
        const ck = `${f.kind}|${f.realName}`;
        let hc = st.hashCache[ck];
        if (!hc || hc.size !== s.size || hc.mtimeMs !== s.mtimeMs) {
          hc = { size: s.size, mtimeMs: s.mtimeMs, sha1: hashFileSync(f.abs, 'sha1') };
          st.hashCache[ck] = hc;
        }
        f.sha1 = hc.sha1;
        if (!(hc.sha1 in st.hashLookup)) hashes.push(hc.sha1);
      } catch {}
    }
    if (hashes.length) {
      try {
        const found = await fetchJson(`${API}/version_files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hashes, algorithm: 'sha1' }),
        });
        const projectIds = [...new Set(Object.values(found || {}).map((v) => v.project_id).filter(Boolean))];
        const projects = {};
        if (projectIds.length) {
          try {
            const list = await fetchJson(`${API}/projects?ids=${encodeURIComponent(JSON.stringify(projectIds))}`);
            for (const p of list || []) {
              projects[p.id] = { slug: p.slug || '', title: p.title || '', iconUrl: p.icon_url || '', description: p.description || '' };
            }
          } catch {}
        }
        for (const h of hashes) {
          const v = (found || {})[h];
          if (v && v.project_id) {
            const p = projects[v.project_id] || {};
            st.hashLookup[h] = {
              projectId: v.project_id,
              versionId: v.id,
              versionNumber: v.version_number || '',
              slug: p.slug || '',
              title: p.title || v.name || '',
              iconUrl: p.iconUrl || '',
              description: p.description ? String(p.description).slice(0, 420) : '',
            };
          } else {
            st.hashLookup[h] = null;
          }
        }
      } catch {
        // нет сети — попробуем в следующий раз
      }
    }
    // Пересобираем привязку файлов к проектам
    const next = {};
    for (const f of files) {
      const key = packKey(f.kind, f.realName);
      const prev = st.packs[key];
      const info = f.sha1 ? st.hashLookup[f.sha1] : null;
      if (prev && (!info || prev.projectId === info.projectId)) {
        next[key] = { ...prev, kind: f.kind, fileName: f.fileName };
      } else if (info && info.projectId) {
        next[key] = {
          projectId: info.projectId,
          slug: info.slug,
          title: info.title,
          versionId: info.versionId,
          versionNumber: info.versionNumber,
          fileName: f.fileName,
          kind: f.kind,
          iconUrl: info.iconUrl || '',
          description: info.description || '',
          source: 'modrinth',
          installedAt: Date.now(),
        };
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(st.packs);
    st.packs = next;
    identifyAt = Date.now();
    saveState();
    if (changed) bus.emit('packs:identified');
    return st.packs;
  })();
  try {
    return await identifyPromise;
  } finally {
    identifyPromise = null;
  }
}

// ---------- Импорт / удаление / переключение ----------

function safeFileName(name) {
  return String(name || '')
    .replace(/\.disabled$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectZipKind(abs) {
  try {
    const zip = new AdmZip(abs);
    const names = zip.getEntries().map((e) => e.entryName.toLowerCase());
    if (names.some((n) => n.startsWith('shaders/')) || names.some((n) => /\.(fsh|vsh|gsh)$/.test(n))) return 'shader';
    if (names.includes('pack.mcmeta')) return 'resourcepack';
    return '';
  } catch {
    return '';
  }
}

/**
 * Импортирует .zip в shaderpacks/ или resourcepacks/.
 * opts: { fileName?, projectId?, slug?, title?, versionId?, versionNumber?, iconUrl?, description?, source? }
 */
async function importFile(srcPath, opts = {}) {
  const kind = normKind(opts.kind);
  const src = path.resolve(String(srcPath || ''));
  const fallbackSource = path.basename(src);
  let st0;
  try { st0 = fs.statSync(src); } catch { return { status: 'error', source: fallbackSource, reason: 'Файл не найден', kind }; }
  if (!st0.isFile()) return { status: 'error', source: fallbackSource, reason: 'Это не файл', kind };

  let fileName = safeFileName(opts.fileName || path.basename(src));
  if (!/\.zip$/i.test(fileName)) {
    return { status: 'skipped', source: fileName, reason: 'Можно добавлять только .zip файлы (шейдер-паки и ресурс-паки)', kind };
  }
  // Проверяем содержимое до копирования
  let meta;
  try {
    meta = parsePack(kind, src, fileName);
  } catch (e) {
    return { status: 'error', source: fileName, reason: e.message, kind };
  }
  if (!meta.valid) return { status: 'skipped', source: fileName, reason: meta.reason, kind };

  const dir = packsDir(kind);
  ensureDir(dir);
  const st = loadState();
  const sha1 = hashFileSync(src, 'sha1');
  const list = listPacks(kind).items;
  const sameName = list.find((m) => m.realName === fileName);
  const prevByProject = opts.projectId ? list.find((m) => m.projectId === opts.projectId && m.realName !== fileName) : null;
  const sameHash = list.find((m) => {
    try {
      const ck = `${kind}|${m.realName}`;
      let hc = st.hashCache[ck];
      const s = fs.statSync(path.join(dir, m.fileName));
      if (!hc || hc.size !== s.size || hc.mtimeMs !== s.mtimeMs) {
        hc = { size: s.size, mtimeMs: s.mtimeMs, sha1: hashFileSync(path.join(dir, m.fileName), 'sha1') };
        st.hashCache[ck] = hc;
      }
      return hc.sha1 === sha1;
    } catch {
      return false;
    }
  });
  if (sameHash && !prevByProject) {
    return {
      status: 'unchanged',
      source: fileName,
      file: sameHash.fileName,
      name: sameHash.name,
      kind,
      reason: `Этот ${KIND_LABEL[kind]} уже лежит в ${DIRS[kind]}`,
    };
  }

  let status = 'added';
  let replaced = '';
  let replacedReal = '';
  let reason = '';
  let finalName = fileName;
  // Заменяем старую версию того же проекта (с сохранением состояния «выключен», если было)
  if (prevByProject) {
    const oldPath = path.join(dir, prevByProject.fileName);
    try { await fsp.unlink(oldPath); } catch {}
    invalidateCache(oldPath);
    delete st.packs[packKey(kind, prevByProject.realName)];
    status = 'replaced';
    replaced = prevByProject.fileName;
    replacedReal = prevByProject.realName;
    reason = prevByProject.version && opts.versionNumber ? `Обновлён: ${prevByProject.version} → ${opts.versionNumber}` : `Заменён старый файл ${prevByProject.fileName}`;
    if (!prevByProject.enabled) finalName = fileName + '.disabled';
  } else if (sameName) {
    const oldPath = path.join(dir, sameName.fileName);
    let same = false;
    try {
      const s = fs.statSync(oldPath);
      let hc = st.hashCache[`${kind}|${sameName.realName}`];
      if (!hc || hc.size !== s.size || hc.mtimeMs !== s.mtimeMs) {
        hc = { size: s.size, mtimeMs: s.mtimeMs, sha1: hashFileSync(oldPath, 'sha1') };
        st.hashCache[`${kind}|${sameName.realName}`] = hc;
      }
      same = hc.sha1 === sha1;
    } catch {}
    if (same) {
      return { status: 'unchanged', source: fileName, file: sameName.fileName, name: sameName.name, kind, reason: `Этот ${KIND_LABEL[kind]} уже лежит в ${DIRS[kind]}` };
    }
    try { await fsp.unlink(oldPath); } catch {}
    invalidateCache(oldPath);
    status = 'replaced';
    replaced = sameName.fileName;
    replacedReal = sameName.realName;
    finalName = sameName.fileName; // сохраняем прежнее имя (в т.ч. .disabled)
    reason = `Файл ${fileName} заменён новой версией`;
  }

  const targetPath = path.join(dir, finalName);
  const tmp = targetPath + '.part';
  await fsp.copyFile(src, tmp);
  try {
    await fsp.rename(tmp, targetPath);
  } catch {
    await fsp.copyFile(tmp, targetPath);
    await fsp.unlink(tmp).catch(() => {});
  }
  invalidateCache(targetPath);

  const realName = finalName.replace(/\.disabled$/i, '');
  // Если заменённый файл был активен под старым именем — переносим активацию на новый файл
  if (replacedReal && replacedReal !== realName) {
    try {
      if (kind === 'shader') {
        const iris = getActiveShader();
        if (iris.active === replacedReal) {
          if (/\.disabled$/i.test(finalName)) writeIrisProps({ enableShaders: 'false' });
          else writeIrisProps({ shaderPack: realName });
        }
      } else if (getResourcePacksInGame().includes(replacedReal)) {
        renameResourcePackInOptions(replacedReal, realName);
      }
    } catch {}
  }
  const s1 = fs.statSync(targetPath);
  st.hashCache[`${kind}|${realName}`] = { size: s1.size, mtimeMs: s1.mtimeMs, sha1 };
  const parsedName = meta.name;
  if (opts.projectId) {
    const entry = {
      projectId: opts.projectId,
      slug: opts.slug || '',
      title: opts.title || parsedName,
      versionId: opts.versionId || '',
      versionNumber: opts.versionNumber || '',
      fileName: finalName,
      kind,
      iconUrl: opts.iconUrl || '',
      description: opts.description ? String(opts.description).slice(0, 420) : '',
      source: opts.source || 'modrinth',
      installedAt: Date.now(),
    };
    st.packs[packKey(kind, realName)] = entry;
    st.hashLookup[sha1] = {
      projectId: entry.projectId,
      versionId: entry.versionId,
      versionNumber: entry.versionNumber,
      slug: entry.slug,
      title: entry.title,
      iconUrl: entry.iconUrl,
      description: entry.description,
    };
  }
  saveState();
  bus.emit('mods:changed');

  return {
    status,
    source: fileName,
    file: finalName,
    name: opts.title ? `${opts.title}${opts.versionNumber ? ' ' + opts.versionNumber : ''}` : parsedName,
    kind,
    replaced: replaced || undefined,
    reason,
  };
}

function collectZipPaths(inputs) {
  const files = [];
  for (const p of inputs || []) {
    let s;
    try { s = fs.statSync(p); } catch { continue; }
    if (s.isDirectory()) {
      const stack = [{ dir: p, depth: 0 }];
      while (stack.length) {
        const cur = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(cur.dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          const full = path.join(cur.dir, e.name);
          if (e.isFile() && /\.zip$/i.test(e.name)) files.push(full);
          else if (e.isDirectory() && cur.depth < 3) stack.push({ dir: full, depth: cur.depth + 1 });
        }
      }
    } else if (s.isFile()) files.push(p);
  }
  return files;
}

/**
 * Импортирует набор путей. kind: 'shader' | 'resourcepack' | 'auto'.
 * Если файл не подходит для указанного типа, но подходит для другого — кладём в другой и помечаем note.
 */
async function importPaths(paths, kind = 'auto') {
  const requested = kind === 'auto' || !kind ? 'auto' : normKind(kind);
  const files = collectZipPaths(paths);
  const seen = new Set();
  const reports = [];
  for (const f of files) {
    const key = path.resolve(f).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const fname = path.basename(f);
      if (!/\.zip$/i.test(fname)) {
        reports.push({ status: 'skipped', source: fname, reason: 'Можно добавлять только .zip файлы (шейдер-паки и ресурс-паки)', kind: requested === 'auto' ? undefined : requested });
        continue;
      }
      let target = requested;
      if (target === 'auto') {
        target = detectZipKind(f);
        if (!target) {
          reports.push({ status: 'skipped', source: fname, reason: 'Не похоже ни на шейдер-пак (нет папки shaders/), ни на ресурс-пак (нет pack.mcmeta)', kind: 'auto' });
          continue;
        }
      }
      let r = await importFile(f, { kind: target, fileName: fname });
      if (requested !== 'auto' && r.status === 'skipped') {
        // возможно, перепутали раздел — попробуем другой тип
        const other = target === 'shader' ? 'resourcepack' : 'shader';
        if (detectZipKind(f) === other) {
          const r2 = await importFile(f, { kind: other, fileName: fname });
          if (r2.status === 'added' || r2.status === 'replaced' || r2.status === 'unchanged') {
            r2.note = `Это ${other === 'shader' ? 'шейдер-пак' : 'ресурс-пак'} — добавлен в раздел «${other === 'shader' ? 'Шейдеры' : 'Ресурс-паки'}»`;
            r = r2;
          }
        }
      }
      reports.push(r);
    } catch (e) {
      reports.push({ status: 'error', source: path.basename(f), reason: e.message, kind: requested === 'auto' ? undefined : requested });
    }
  }
  return reports;
}

async function deletePack(kind, fileName) {
  kind = normKind(kind);
  const fname = String(fileName || '');
  if (!fname || path.basename(fname) !== fname || !/\.zip(\.disabled)?$/i.test(fname)) throw new Error('Некорректное имя файла');
  const dir = packsDir(kind);
  const abs = path.join(dir, fname);
  if (!fs.existsSync(abs)) throw new Error('Файл уже удалён');
  const realName = fname.replace(/\.disabled$/i, '');

  if (kind === 'shader') {
    const iris = getActiveShader();
    if (iris.active === realName) {
      try { writeIrisProps({ enableShaders: 'false' }); } catch {}
    }
  } else {
    try {
      if (getResourcePacksInGame().includes(realName)) setResourcePackEnabled(realName, false);
    } catch {}
  }
  try {
    await shell.trashItem(abs);
  } catch {
    await fsp.unlink(abs);
  }
  invalidateCache(abs);
  const st = loadState();
  delete st.packs[packKey(kind, realName)];
  delete st.hashCache[`${kind}|${realName}`];
  saveState();
  bus.emit('mods:changed');
  return { ok: true };
}

async function togglePack(kind, fileName) {
  kind = normKind(kind);
  const fname = String(fileName || '');
  if (!fname || path.basename(fname) !== fname || !/\.zip(\.disabled)?$/i.test(fname)) throw new Error('Некорректное имя файла');
  const dir = packsDir(kind);
  const from = path.join(dir, fname);
  if (!fs.existsSync(from)) throw new Error('Файл не найден');
  const toName = /\.disabled$/i.test(fname) ? fname.slice(0, -'.disabled'.length) : fname + '.disabled';
  const to = path.join(dir, toName);
  if (fs.existsSync(to)) throw new Error('Файл с таким именем уже существует');
  const realName = fname.replace(/\.disabled$/i, '');
  const disabling = !/\.disabled$/i.test(fname);
  await fsp.rename(from, to);
  invalidateCache(from);
  invalidateCache(to);
  if (disabling && kind === 'shader') {
    const iris = getActiveShader();
    if (iris.active === realName) {
      try { writeIrisProps({ enableShaders: 'false' }); } catch {}
    }
  }
  if (disabling && kind === 'resourcepack') {
    try {
      if (getResourcePacksInGame().includes(realName)) setResourcePackEnabled(realName, false);
    } catch {}
  }
  bus.emit('mods:changed');
  return { ok: true, fileName: toName, enabled: !toName.endsWith('.disabled'), realName };
}

/** Информация о встроенном шейдер-паке Kotomarh Shaders. */
function builtinShaderInfo() {
  let available = false;
  let size = 0;
  let profiles = [];
  try {
    const st = fs.statSync(BUILTIN_SHADER_PATH);
    available = st.isFile();
    size = available ? st.size : 0;
    if (available) {
      const meta = parsePack('shader', BUILTIN_SHADER_PATH, BUILTIN_SHADER_FILE);
      if (meta.valid && Array.isArray(meta.profiles) && meta.profiles.length) profiles = meta.profiles;
    }
  } catch {}
  if (!profiles.length) profiles = ['Максимум FPS', 'Баланс', 'Красиво'];
  return {
    available,
    fileName: BUILTIN_SHADER_FILE,
    version: BUILTIN_SHADER_VERSION,
    size,
    title: 'Kotomarh Shaders',
    profiles,
    description: 'Объёмные облака, мягкие тени и лёгкий туман вдали. Профили: Максимум FPS, Баланс, Красиво.',
    note: 'Один универсальный zip для Iris и OptiFine на старых и новых версиях Minecraft. Установите в сборку одной кнопкой или скачайте файл и положите его в shaderpacks.',
  };
}

/** Ищет установленный пак по имени файла / slug / projectId / названию. */
function findInstalled(kind, ref) {
  kind = normKind(kind);
  const q = String(ref || '').trim();
  if (!q) return null;
  const items = listPacks(kind).items;
  const low = q.toLowerCase();
  return (
    items.find((m) => m.fileName === q || m.realName === q) ||
    items.find((m) => m.projectId === q) ||
    items.find((m) => m.slug && m.slug.toLowerCase() === low) ||
    items.find((m) => (m.name || '').toLowerCase() === low) ||
    items.find((m) => m.realName.toLowerCase().includes(low) || (m.slug && m.slug.toLowerCase().includes(low))) ||
    null
  );
}

module.exports = {
  DIRS,
  KIND_LABEL,
  BUILTIN_SHADER_VERSION,
  BUILTIN_SHADER_FILE,
  BUILTIN_SHADER_PATH,
  builtinShaderInfo,
  normKind,
  packsDir,
  loadState,
  saveState,
  resetState,
  parsePack,
  listPacks,
  listRawFiles,
  installedMap,
  getInstalledByProject,
  identify,
  importFile,
  importPaths,
  deletePack,
  togglePack,
  getActiveShader,
  setActiveShader,
  getResourcePacksInGame,
  getIncompatibleInGame,
  setResourcePackEnabled,
  findInstalled,
  detectZipKind,
};
