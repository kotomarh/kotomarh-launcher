'use strict';

/**
 * Скины и плащи: локальная библиотека в userData/skins, генерация по описанию,
 * импорт PNG, поиск по нику (Mojang), применение через CustomSkinLoader.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const settings = require('./settings');
const { readJson, writeJson, ensureDir, UA, hashBuffer } = require('./util');
const { encodePng, decodePng } = require('./skins-png');
const { generateSkin } = require('./skins-gen');

const CSL_PROJECT_ID = 'idMHQ4n2';
const CSL_SLUG = 'customskinloader';
const DEFAULT_PROFILES = ['LocalSkin', 'Mojang', 'LittleSkin', 'BlessingSkin', 'ElyBy', 'TLauncher', 'GlitchlessGames', 'MinecraftCapes', 'OptiFine', 'CloakPlus', 'Wynntils'];
const NICK_RE = /^[A-Za-z0-9_]{2,16}$/;

function skinsDir() {
  return ensureDir(path.join(settings.getPaths().userData, 'skins'));
}
function libraryFile() {
  return path.join(skinsDir(), 'library.json');
}

function loadLibrary() {
  const raw = readJson(libraryFile(), null);
  const lib = raw && typeof raw === 'object' && Array.isArray(raw.items) ? raw : { version: 1, items: [], applied: null };
  lib.items = lib.items.filter((x) => x && typeof x.id === 'string' && typeof x.file === 'string');
  if (!lib.applied || typeof lib.applied !== 'object') lib.applied = null;
  return lib;
}
function saveLibrary(lib) {
  writeJson(libraryFile(), lib);
}

function currentNick() {
  const raw = String((settings.getSettings() && settings.getSettings().nickname) || 'Player').trim() || 'Player';
  const clean = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 32);
  return clean || 'Player';
}

function pngDataUrl(file) {
  return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
}

function viewItem(item) {
  if (!item) return null;
  const file = path.join(skinsDir(), item.file);
  if (!fs.existsSync(file)) return null;
  return { ...item, dataUrl: pngDataUrl(file) };
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
}

/**
 * Старый формат 64×32 → 64×64, как в Minecraft (SkinTextureDownloader.processLegacySkin):
 * правая рука/нога зеркально копируются в области левых конечностей, слой шляпы чистится
 * для «Notch-скинов», базовые слои становятся непрозрачными.
 */
function convertLegacySkin(src) {
  const out = new Uint8Array(64 * 64 * 4);
  out.set(src.subarray(0, 64 * 32 * 4));
  // Смещения dx/dy относительны исходной точке (sx, sy), столбцы отражаются зеркально.
  const copyMirror = (sx, sy, dx, dy, w, h) => {
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const si = ((sy + row) * 64 + (sx + col)) * 4;
        const di = ((sy + dy + row) * 64 + (sx + dx + (w - 1 - col))) * 4;
        out[di] = out[si]; out[di + 1] = out[si + 1]; out[di + 2] = out[si + 2]; out[di + 3] = out[si + 3];
      }
    }
  };
  copyMirror(4, 16, 16, 32, 4, 4);
  copyMirror(8, 16, 16, 32, 4, 4);
  copyMirror(0, 20, 24, 32, 4, 12);
  copyMirror(4, 20, 16, 32, 4, 12);
  copyMirror(8, 20, 8, 32, 4, 12);
  copyMirror(12, 20, 16, 32, 4, 12);
  copyMirror(44, 16, -8, 32, 4, 4);
  copyMirror(48, 16, -8, 32, 4, 4);
  copyMirror(40, 20, 0, 32, 4, 12);
  copyMirror(44, 20, -8, 32, 4, 12);
  copyMirror(48, 20, -16, 32, 4, 12);
  copyMirror(52, 20, -8, 32, 4, 12);
  const setNoAlpha = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) out[(y * 64 + x) * 4 + 3] = 255;
    }
  };
  setNoAlpha(0, 0, 32, 16);
  // Notch transparency hack: если в области шляпы есть хоть один полупрозрачный пиксель — не трогаем.
  let anyTranslucent = false;
  for (let y = 0; y < 32 && !anyTranslucent; y++) {
    for (let x = 32; x < 64; x++) {
      if (out[(y * 64 + x) * 4 + 3] < 128) { anyTranslucent = true; break; }
    }
  }
  if (!anyTranslucent) {
    for (let y = 0; y < 32; y++) {
      for (let x = 32; x < 64; x++) out[(y * 64 + x) * 4 + 3] = 0;
    }
  }
  setNoAlpha(0, 16, 64, 32);
  setNoAlpha(16, 48, 48, 64);
  return out;
}

/** Приводит PNG к стандартному виду 64×64 RGBA (старые 64×32 полноценно конвертируются). */
function normalizeSkinPng(buf) {
  const img = decodePng(buf);
  let data;
  if (img.width === 64 && img.height === 64) {
    data = img.data;
  } else if (img.width === 64 && img.height === 32) {
    data = convertLegacySkin(img.data);
  } else {
    throw new Error(`Нужен стандартный скин 64×64 (или старый 64×32), а этот — ${img.width}×${img.height}`);
  }
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 8) opaque++;
  if (opaque < 100) throw new Error('На картинке нет видимых пикселей');
  return { data, width: 64, height: 64 };
}

/** Определяет модель по прозрачной колонке 54 у руки (как это делает игра). */
function detectModel(data) {
  const a = (x, y) => data[(y * 64 + x) * 4 + 3];
  if (a(54, 20) === 0 && a(54, 25) === 0 && a(44, 20) > 0) return 'slim';
  return 'wide';
}

/** PNG головы 128×128 (лицо + слой шляпы) из RGBA-массива 64×64. */
function renderHeadPng(data) {
  const S = 16;
  const out = new Uint8Array(128 * 128 * 4);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const bi = ((8 + y) * 64 + (8 + x)) * 4;
      let r = data[bi], g = data[bi + 1], b = data[bi + 2], a = data[bi + 3];
      const oi = ((8 + y) * 64 + (40 + x)) * 4;
      const oa = data[oi + 3] / 255;
      if (oa > 0) {
        const na = oa + (a / 255) * (1 - oa);
        r = Math.round((data[oi] * oa + r * (a / 255) * (1 - oa)) / na);
        g = Math.round((data[oi + 1] * oa + g * (a / 255) * (1 - oa)) / na);
        b = Math.round((data[oi + 2] * oa + b * (a / 255) * (1 - oa)) / na);
        a = Math.round(na * 255);
      }
      for (let dy = 0; dy < S; dy++) {
        for (let dx = 0; dx < S; dx++) {
          const o = ((y * S + dy) * 128 + x * S + dx) * 4;
          out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
        }
      }
    }
  }
  return encodePng(128, 128, out);
}

function headDataUrlFromPngFile(file) {
  const { data } = normalizeSkinPng(fs.readFileSync(file));
  return 'data:image/png;base64,' + renderHeadPng(data).toString('base64');
}

/* ---------- Mojang ---------- */

async function lookupProfile(nick) {
  const clean = String(nick || '').trim();
  if (!NICK_RE.test(clean)) throw new Error('Ник может содержать только латинские буквы, цифры и _ (от 2 до 16 символов)');
  let res;
  try {
    res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(clean)}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    throw new Error('Нет связи с Mojang: ' + (e.cause?.code || e.message));
  }
  if (res.status === 404 || res.status === 204) return { found: false, nick: clean };
  if (!res.ok) throw new Error(`Mojang вернул HTTP ${res.status}`);
  const prof = await res.json();
  const uuid = prof.id || '';
  const name = prof.name || clean;
  let skinUrl = '';
  let model = 'wide';
  try {
    const sres = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(12000),
    });
    if (sres.ok) {
      const sp = await sres.json();
      const tex = (sp.properties || []).find((p) => p && p.name === 'textures');
      if (tex && tex.value) {
        const decoded = JSON.parse(Buffer.from(tex.value, 'base64').toString('utf8'));
        const skin = decoded && decoded.textures && decoded.textures.SKIN;
        if (skin && skin.url) {
          skinUrl = skin.url;
          model = skin.metadata && skin.metadata.model === 'slim' ? 'slim' : 'wide';
        }
      }
    }
  } catch {}
  return { found: true, uuid, name, skinUrl, model };
}

async function downloadSkin(url) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new Error('Не удалось скачать скин: ' + (e.cause?.code || e.message));
  }
  if (!res.ok) throw new Error(`Сервер скинов вернул HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Ищет скин игрока по нику в Mojang и добавляет его в библиотеку. */
async function lookupNick(nick) {
  const prof = await lookupProfile(nick);
  if (!prof.found) throw new Error(`Игрок «${nick}» не найден в Mojang (возможно, это офлайн-ник)`);
  if (!prof.skinUrl) throw new Error(`Mojang не отдал скин для «${prof.name}» — попробуйте позже`);
  const raw = await downloadSkin(prof.skinUrl);
  const { data } = normalizeSkinPng(raw);
  const png = encodePng(64, 64, data);
  const model = prof.model || detectModel(data);
  const lib = loadLibrary();
  const existing = lib.items.find((x) => x.source === 'nick' && x.uuid === prof.uuid);
  let item;
  if (existing) {
    fs.writeFileSync(path.join(skinsDir(), existing.file), png);
    existing.name = prof.name;
    existing.nick = prof.name;
    existing.model = model;
    existing.updatedAt = Date.now();
    item = existing;
  } else {
    const id = newId('n');
    const file = id + '.png';
    fs.writeFileSync(path.join(skinsDir(), file), png);
    item = { id, name: prof.name, model, source: 'nick', nick: prof.name, uuid: prof.uuid, file, createdAt: Date.now() };
    lib.items.unshift(item);
  }
  saveLibrary(lib);
  return { item: viewItem(item), profile: prof };
}

/* ---------- Библиотека ---------- */

function library() {
  const lib = loadLibrary();
  const items = lib.items.map(viewItem).filter(Boolean);
  return { items, applied: lib.applied, csl: cslStatus(), dir: skinsDir(), nick: currentNick() };
}

function generate(opts = {}) {
  const prompt = String(opts.prompt || '').trim();
  if (!prompt) throw new Error('Опишите скин словами: образ, цвета, стиль');
  const gen = generateSkin(prompt, { model: opts.model });
  const png = encodePng(64, 64, gen.data);
  const id = newId('g');
  const file = id + '.png';
  fs.writeFileSync(path.join(skinsDir(), file), png);
  const item = {
    id,
    name: String(opts.name || '').trim().slice(0, 60) || gen.name,
    model: gen.model,
    source: 'generated',
    prompt: gen.prompt,
    fileName: gen.name,
    palette: gen.palette,
    file,
    createdAt: Date.now(),
  };
  const lib = loadLibrary();
  lib.items.unshift(item);
  saveLibrary(lib);
  return { item: viewItem(item), library: library() };
}

function importBuffer(buf, rawName, source = 'imported', extra = {}) {
  const { data } = normalizeSkinPng(buf);
  const png = encodePng(64, 64, data);
  const model = detectModel(data);
  const id = newId('i');
  const file = id + '.png';
  fs.writeFileSync(path.join(skinsDir(), file), png);
  const baseName = String(rawName || 'Скин').replace(/\.png$/i, '').trim().slice(0, 60) || 'Скин';
  const item = { id, name: baseName, model, source, file, createdAt: Date.now() };
  if (extra && typeof extra === 'object') {
    if (extra.title) item.name = String(extra.title).replace(/\.png$/i, '').trim().slice(0, 60) || baseName;
    if (extra.slug) item.slug = String(extra.slug).slice(0, 120);
    if (extra.designer) item.designer = String(extra.designer).slice(0, 80);
    if (extra.url) item.url = String(extra.url).slice(0, 500);
  }
  const lib = loadLibrary();
  lib.items.unshift(item);
  saveLibrary(lib);
  return viewItem(item);
}

async function importPaths(paths) {
  const list = Array.isArray(paths) ? paths : [];
  const reports = [];
  for (const p of list) {
    const name = path.basename(p);
    try {
      if (!/\.png$/i.test(p)) throw new Error('Нужен файл .png (скин 64×64)');
      const buf = await fsp.readFile(p);
      const item = importBuffer(buf, name);
      reports.push({ status: 'added', name, id: item.id, model: item.model });
    } catch (e) {
      reports.push({ status: 'error', name, reason: e.message });
    }
  }
  return { reports, library: library() };
}

function removeSkin(id) {
  const lib = loadLibrary();
  const idx = lib.items.findIndex((x) => x.id === id);
  if (idx < 0) throw new Error('Скин не найден в библиотеке');
  if (lib.applied && lib.applied.id === id) removeLocalApplied(lib);
  const file = path.join(skinsDir(), lib.items[idx].file);
  try { fs.unlinkSync(file); } catch {}
  lib.items.splice(idx, 1);
  saveLibrary(lib);
  return { library: library() };
}

/* ---------- CustomSkinLoader ---------- */

/**
 * CustomSkinLoader хранит конфиг и LocalSkin не в корне .minecraft, а в папке
 * данных игры — DataDir = <gameDir>/CustomSkinLoader. Лаунчер запускает игру с
 * --gameDir = папка версии (versions/<versionId>), поэтому и CSL читает
 * versions/<versionId>/CustomSkinLoader. Пишем именно туда.
 */
function cslPaths(versionId) {
  const info = settings.getInstanceInfo(versionId ? String(versionId) : undefined);
  if (!info.mcDir) throw new Error('Не найдена папка .minecraft — проверьте настройки');
  if (!info.instanceDir) throw new Error('Не выбрана сборка Minecraft');
  const root = path.join(info.instanceDir, 'CustomSkinLoader');
  return {
    root,
    versionId: info.versionId || '',
    configFile: path.join(root, 'CustomSkinLoader.json'),
    backupFile: path.join(root, 'CustomSkinLoader.json.launcher-backup'),
    localDir: path.join(root, 'LocalSkin'),
    skinsDir: path.join(root, 'LocalSkin', 'skins'),
    capesDir: path.join(root, 'LocalSkin', 'capes'),
    elytrasDir: path.join(root, 'LocalSkin', 'elytras'),
  };
}

/** Полный набор профилей CSL 15.2 (как в его стандартном конфиге) с LocalSkin первым. */
function defaultLoadlist() {
  return [
    { name: 'LocalSkin', type: 'Legacy', checkPNG: false, skin: 'LocalSkin/skins/{USERNAME}.png', model: 'auto', cape: 'LocalSkin/capes/{USERNAME}.png', elytra: 'LocalSkin/elytras/{USERNAME}.png' },
    { name: 'Mojang', type: 'MojangAPI', apiRoot: 'https://api.mojang.com/', sessionRoot: 'https://sessionserver.mojang.com/' },
    { name: 'LittleSkin', type: 'CustomSkinAPI', root: 'https://littleskin.cn/csl/' },
    { name: 'BlessingSkin', type: 'CustomSkinAPI', root: 'https://skin.prinzeugen.net/' },
    { name: 'ElyBy', type: 'ElyByAPI', root: 'http://skinsystem.ely.by/textures/' },
    { name: 'TLauncher', type: 'ElyByAPI', root: 'https://auth.tlauncher.org/skin/profile/texture/login/' },
    { name: 'GlitchlessGames', type: 'ElyByAPI', root: 'https://games.glitchless.ru/api/minecraft/users/profiles/textures/?nickname=' },
    { name: 'MinecraftCapes', type: 'MinecraftCapesAPI', root: 'https://api.minecraftcapes.net/profile/' },
    { name: 'OptiFine', type: 'Legacy', checkPNG: false, model: 'auto', cape: 'https://optifine.net/capes/{USERNAME}.png' },
    { name: 'CloakPlus', type: 'Legacy', checkPNG: false, model: 'auto', cape: 'http://161.35.130.99/capes/{USERNAME}.png' },
    { name: 'Wynntils', type: 'WynntilsAPI' },
  ];
}

/** Поля, без которых запись LocalSkin в loadlist не работает (или читается как старый формат). */
const LOCAL_SKIN_FIELDS = {
  type: 'Legacy',
  checkPNG: false,
  skin: 'LocalSkin/skins/{USERNAME}.png',
  model: 'auto',
  cape: 'LocalSkin/capes/{USERNAME}.png',
  elytra: 'LocalSkin/elytras/{USERNAME}.png',
};

const CSL_CONFIG_DEFAULTS = {
  version: '15.2',
  buildNumber: 42,
  enableTransparentSkin: true,
  // false: после первого найденного профиля (LocalSkin первым) не ждём остальные
  // загрузчики и не тормозим вход в игру на таймаутах недоступных сайтов.
  forceLoadAllTextures: false,
  enableCape: true,
  threadPoolSize: 8,
  enableLogStdOut: false,
  cacheExpiry: 30,
  forceUpdateSkull: false,
  enableLocalProfileCache: false,
  enableCacheAutoClean: false,
  forceDisableCache: false,
};

function findCslMod(versionId) {
  try {
    return (require('./mods').listMods(versionId) || []).find((m) => m && (m.modId === 'customskinloader' || /customskinloader/i.test(m.realName || ''))) || null;
  } catch {
    return null;
  }
}

function cslStatus(versionId) {
  let m = null;
  try { m = findCslMod(versionId); } catch {}
  let p = null;
  try { p = cslPaths(versionId); } catch {}
  return {
    installed: !!(m && m.enabled),
    disabled: !!(m && !m.enabled),
    fileName: m ? m.fileName : '',
    version: m ? m.version || '' : '',
    configExists: !!(p && fs.existsSync(p.configFile)),
    versionId: p ? p.versionId : '',
  };
}

/**
 * Готовит конфиг CustomSkinLoader в папке данных игры (versions/<versionId>):
 * современный формат CSL 15.2, LocalSkin первым и с полными полями, чтобы
 * локальный скин находился без задержек. Существующие записи пользователя сохраняются.
 */
function ensureConfig(versionId) {
  const p = cslPaths(versionId);
  ensureDir(p.skinsDir);
  ensureDir(p.capesDir);
  ensureDir(p.elytrasDir);
  let config = readJson(p.configFile, null);
  let created = false;
  let changed = false;
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    config = { ...CSL_CONFIG_DEFAULTS, loadlist: defaultLoadlist() };
    created = true;
    changed = true;
  } else {
    for (const [k, v] of Object.entries(CSL_CONFIG_DEFAULTS)) {
      if (config[k] === undefined) { config[k] = v; changed = true; }
    }
    // Старый флаг enable CSL не знает (и стирает его сам) — убираем.
    if (config.enable !== undefined) { delete config.enable; changed = true; }
    // Локальный скин должен подхватываться сразу, а не после таймаутов сети.
    if (config.forceLoadAllTextures !== false) { config.forceLoadAllTextures = false; changed = true; }

    const rawList = Array.isArray(config.loadlist) ? config.loadlist : [];
    let norm = rawList
      .map((x) => (typeof x === 'string' ? { name: x } : x && typeof x === 'object' ? { ...x } : null))
      .filter((x) => x && typeof x.name === 'string');
    if (!norm.length) {
      norm = defaultLoadlist();
      changed = true;
    } else {
      // Старый/сокращённый формат: дозаполняем поля известных профилей по имени.
      const defaults = new Map(defaultLoadlist().map((x) => [x.name, x]));
      for (const item of norm) {
        const def = defaults.get(item.name);
        if (!def) continue;
        for (const [k, v] of Object.entries(def)) {
          if (item[k] === undefined) { item[k] = v; changed = true; }
        }
      }
      const idx = norm.findIndex((x) => x.name === 'LocalSkin');
      if (idx < 0) {
        norm.unshift({ name: 'LocalSkin', ...LOCAL_SKIN_FIELDS });
        changed = true;
      } else {
        const ls = norm[idx];
        for (const [k, v] of Object.entries(LOCAL_SKIN_FIELDS)) {
          if (ls[k] === undefined) { ls[k] = v; changed = true; }
        }
        if (idx > 0) {
          const [x] = norm.splice(idx, 1);
          norm.unshift(x);
          changed = true;
        }
      }
    }
    if (changed) config.loadlist = norm;
  }
  if (changed) {
    if (fs.existsSync(p.configFile) && !fs.existsSync(p.backupFile)) {
      try { fs.copyFileSync(p.configFile, p.backupFile); } catch {}
    }
    writeJson(p.configFile, config);
  }
  return { ...p, config, created, changed };
}

/** Копирует файл применённого скина из библиотеки в LocalSkin/skins запускаемой сборки. */
function syncAppliedSkin(lib, p) {
  const ap = lib && lib.applied;
  if (!ap) return false;
  const item = (lib.items || []).find((x) => x.id === ap.id);
  const src = item ? path.join(skinsDir(), item.file) : '';
  const name = path.basename(ap.fileName || `${ap.nick || 'Player'}.png`);
  if (!src || !fs.existsSync(src)) return false;
  const dst = path.join(p.skinsDir, name);
  try {
    const a = fs.readFileSync(src);
    if (fs.existsSync(dst) && fs.readFileSync(dst).equals(a)) return true;
    ensureDir(p.skinsDir);
    fs.writeFileSync(dst, a);
    return true;
  } catch {
    return false;
  }
}

function removeLocalApplied(lib, versionId) {
  const ap = lib.applied;
  lib.applied = null;
  if (!ap) return;
  try {
    const p = cslPaths(versionId);
    const f = path.join(p.skinsDir, path.basename(ap.fileName || `${ap.nick || 'Player'}.png`));
    if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch {}
}

const BUNDLED_CSL_NAME = 'CustomSkinLoader_Universal-15.2.jar';
const BUNDLED_CSL_PATH = path.join(__dirname, '..', 'assets', BUNDLED_CSL_NAME);

async function ensureMod(versionId) {
  const m = findCslMod(versionId);
  if (m && m.enabled) {
    return { installed: true, already: true, fileName: m.fileName, version: m.version || '' };
  }
  const mods = require('./mods');
  if (m && !m.enabled) {
    await mods.toggleMod(m.fileName, versionId);
    const m2 = findCslMod(versionId);
    return { installed: !!(m2 && m2.enabled), already: false, enabledNow: true, fileName: m2 ? m2.fileName : '', version: m2 ? m2.version || '' : '' };
  }
  // Сначала ставим встроенный CustomSkinLoader (лежит в лаунчере, работает без интернета
  // и на старых версиях вроде 1.12.2 Forge). Если его нет — запасной вариант с Modrinth.
  let bundledError = '';
  try {
    if (fs.existsSync(BUNDLED_CSL_PATH)) {
      const dir = mods.modsDir(versionId);
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, BUNDLED_CSL_NAME);
      if (!fs.existsSync(dest)) fs.copyFileSync(BUNDLED_CSL_PATH, dest);
      mods.invalidate(dest);
      try { require('./bus').emit('mods:changed'); } catch {}
      const mB = findCslMod(versionId);
      if (mB && mB.enabled) {
        return { installed: true, already: false, bundled: true, fileName: mB.fileName, version: mB.version || '15.2', warnings: [] };
      }
      bundledError = 'встроенный файл не распознан как мод';
    }
  } catch (e) {
    bundledError = (e && e.message) || String(e);
  }
  const catalog = require('./catalog');
  const selected = settings.getInstanceInfo().versionId;
  if (versionId && String(versionId) !== String(selected)) {
    throw new Error(`Не удалось установить встроенный CustomSkinLoader в сборку «${versionId}»${bundledError ? ` (${bundledError})` : ''}`);
  }
  let res;
  try {
    res = await catalog.installProject(CSL_PROJECT_ID, CSL_SLUG, 'CustomSkinLoader', { kind: 'mod' });
  } catch (e) {
    if (bundledError) throw new Error(`Не удалось установить встроенный CustomSkinLoader (${bundledError}); запасной вариант с Modrinth: ${(e && e.message) || e}`);
    throw e;
  }
  const m3 = findCslMod(versionId);
  return {
    installed: !!(m3 && m3.enabled),
    already: false,
    fileName: m3 ? m3.fileName : '',
    version: m3 ? m3.version || '' : '',
    unchanged: !!(res && res.unchanged && res.unchanged.length),
    warnings: (res && res.warnings) || [],
  };
}

/**
 * Перед запуском игры: если в библиотеке выбран скин, синхронизируем его файл
 * в LocalSkin/skins и конфиг CustomSkinLoader в папке запускаемой сборки
 * (versions/<versionId>, в т.ч. версия сервера при запуске другой сборки)
 * и гарантируем наличие включённого CustomSkinLoader в этой сборке (1.12.2 Forge,
 * NeoForge, Fabric). Ничего не делает, если скин не применён.
 */
async function ensureForLaunch(versionId) {
  let lib;
  try { lib = loadLibrary(); } catch { return { skipped: true }; }
  if (!lib || !lib.applied) return { skipped: true };
  let cfg = null;
  try {
    cfg = ensureConfig(versionId);
    syncAppliedSkin(lib, cfg);
  } catch {}
  const mod = await ensureMod(versionId);
  return { ...mod, configFile: cfg ? cfg.configFile : '' };
}

/** Применяет скин из библиотеки: LocalSkin/skins/<ник>.png + конфиг CSL. */
function applySkin(id, opts = {}) {
  const lib = loadLibrary();
  const item = lib.items.find((x) => x.id === id);
  if (!item) throw new Error('Скин не найден в библиотеке');
  const src = path.join(skinsDir(), item.file);
  if (!fs.existsSync(src)) throw new Error('Файл скина пропал из библиотеки');
  const buf = fs.readFileSync(src);
  normalizeSkinPng(buf); // проверка целостности
  const nick = String(opts.nick || currentNick()).trim() || 'Player';
  const safeNick = nick.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 32) || 'Player';
  const p = ensureConfig();
  const dest = path.join(p.skinsDir, safeNick + '.png');
  fs.writeFileSync(dest, buf);
  lib.applied = { id: item.id, nick, safeNick, fileName: safeNick + '.png', name: item.name, at: Date.now() };
  saveLibrary(lib);
  return {
    applied: lib.applied,
    item: viewItem(item),
    gameRunning: !!opts.gameRunning,
    needRestart: true,
    localSkinFile: dest,
    csl: cslStatus(),
  };
}

function clearApplied() {
  const lib = loadLibrary();
  removeLocalApplied(lib);
  saveLibrary(lib);
  return { applied: null, csl: cslStatus(), library: library() };
}

/** Голова применённого скина (data URL) или null. */
function appliedHeadDataUrl() {
  try {
    const lib = loadLibrary();
    if (!lib.applied) return null;
    const item = lib.items.find((x) => x.id === lib.applied.id);
    if (!item) return null;
    const f = path.join(skinsDir(), item.file);
    if (!fs.existsSync(f)) return null;
    return headDataUrlFromPngFile(f);
  } catch {
    return null;
  }
}

module.exports = {
  CSL_PROJECT_ID,
  CSL_SLUG,
  BUNDLED_CSL_PATH,
  NICK_RE,
  skinsDir,
  libraryFile,
  loadLibrary,
  saveLibrary,
  currentNick,
  normalizeSkinPng,
  detectModel,
  renderHeadPng,
  headDataUrlFromPngFile,
  lookupProfile,
  lookupNick,
  library,
  generate,
  importBuffer,
  importPaths,
  removeSkin,
  viewItem,
  cslPaths,
  cslStatus,
  ensureConfig,
  ensureMod,
  ensureForLaunch,
  applySkin,
  clearApplied,
  appliedHeadDataUrl,
};
