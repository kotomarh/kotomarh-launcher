'use strict';

/**
 * Выбор «ядра» при скачивании версии Minecraft:
 * чистая Ванилла, Fabric, Forge или NeoForge.
 *
 * Fabric ставится без Java-установщика: берём profile JSON с meta.fabricmc.net,
 * сливаем с ванильным JSON и кладём готовую самодостаточную сборку в versions.
 * Forge и NeoForge ставятся официальными installer.jar (--installClient <mcDir>),
 * после чего их JSON тоже сливается с родительским ванильным JSON.
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const settings = require('./settings');
const versions = require('./versions');
const game = require('./game');
const { UA, ensureDir, readJson, writeJson, downloadToFile, formatBytes } = require('./util');

const FABRIC_LOADERS_URL = 'https://meta.fabricmc.net/v2/versions/loader/';
const FABRIC_PROFILE_URL = 'https://meta.fabricmc.net/v2/versions/loader/';
const FORGE_META_URL = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml';
const NEOFORGE_META_BASE = 'https://maven.neoforged.net/releases/net/neoforged/';
const FORGE_INSTALLER_BASE = 'https://maven.minecraftforge.net/net/minecraftforge/forge/';
const NEOFORGE_INSTALLER_BASE = 'https://maven.neoforged.net/releases/net/neoforged/';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MINIMAL_PROFILES = JSON.stringify({
  profiles: {},
  selectedProfile: '',
  clientToken: '',
  authenticationDatabase: {},
  launcherVersion: { name: '2.1.1', format: 21 },
});

const LABELS = {
  vanilla: 'Ванилла',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
};

const listCache = new Map();
let installing = null;

function emit(onProgress, taskId, payload) {
  if (typeof onProgress !== 'function') return;
  try {
    onProgress({ versionId: taskId || '', ...payload });
  } catch {}
}

function normalizeLoader(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (k === 'vanilla' || k === 'ванилла' || k === 'minecraft' || k === '') return 'vanilla';
  if (k === 'fabric' || k === 'фабрик') return 'fabric';
  if (k === 'forge' || k === 'фордж') return 'forge';
  if (k === 'neoforge' || k === 'neo' || k === 'неофордж' || k === 'нео') return 'neoforge';
  throw new Error('Неизвестное ядро: ' + raw);
}

function labelOf(loader) {
  return LABELS[normalizeLoader(loader)] || String(loader || '');
}

function safeToken(s, what) {
  const v = String(s || '').trim();
  if (!v) throw new Error(`Не указано: ${what}`);
  if (!/^[0-9A-Za-z._+-]+$/.test(v)) throw new Error(`Некорректное значение (${what}): ${v}`);
  return v;
}

/** Натуральное сравнение версий по всем числовым сегментам (1.21.1-52.1.22 и т.п.). */
function naturalCompare(a, b) {
  const A = String(a).split(/(\d+)/).filter((x) => x !== '');
  const B = String(b).split(/(\d+)/).filter((x) => x !== '');
  const n = Math.max(A.length, B.length);
  for (let i = 0; i < n; i++) {
    const x = A[i];
    const y = B[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

async function netFetch(url, init) {
  const proxy = require('./proxy');
  return proxy.isEnabled() ? proxy.request(url, init) : fetch(url, init);
}

async function fetchText(url) {
  let res;
  try {
    res = await netFetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow' });
  } catch (e) {
    throw new Error(`Не удалось подключиться к ${new URL(url).host}: ${e.cause?.code || e.message}`);
  }
  if (!res.ok) throw new Error(`Сервер вернул HTTP ${res.status}`);
  return res.text();
}

/** Разбор maven-metadata.xml → массив версий. */
function parseMavenVersions(xml) {
  const out = [];
  const re = /<version>([^<]+)<\/version>/g;
  let m;
  while ((m = re.exec(String(xml || '')))) out.push(m[1].trim());
  return out;
}

/**
 * Куда NeoForge кладёт свои версии для данной MC.
 * 1.20.1 → net.neoforged:forge (1.20.1-47.1.x), 1.20.2+ → net.neoforged:neoforge (21.1.x и т.п.).
 */
function neoforgeSpec(mc) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(mc || ''));
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = m[3] === undefined ? 0 : Number(m[3]);
  if (a === 1 && b < 20) return null;
  if (a === 1 && b === 20 && c === 0) return null;
  if (a === 1 && b === 20) {
    if (c === 1) return { artifact: 'forge', prefix: '1.20.1-47.1.', legacy: true };
    if (c === 2) return { artifact: 'neoforge', prefix: '20.2.' };
    if (c === 3 || c === 4) return { artifact: 'neoforge', prefix: '20.4.' };
    if (c === 5 || c === 6) return { artifact: 'neoforge', prefix: '20.6.' };
    return null;
  }
  if (a === 1) return { artifact: 'neoforge', prefix: `${b}.${c}.` };
  return null;
}

async function fetchFabricItems(mc) {
  const url = `${FABRIC_LOADERS_URL}${encodeURIComponent(mc)}`;
  let arr;
  try {
    arr = await gameFetchJson(url);
  } catch (e) {
    // Для старых версий игры (например, 1.12.2) meta.fabricmc.net отвечает 400 —
    // это значит «Fabric сюда не ставится», а не ошибка сети.
    if (/HTTP (400|404)\b/.test(String((e && e.message) || ''))) return [];
    throw new Error('Не удалось получить список версий Fabric: ' + e.message);
  }
  if (!Array.isArray(arr)) arr = [];
  const items = arr
    .map((x) => {
      const ver = x && x.loader && String(x.loader.version || '').trim();
      if (!ver) return null;
      return { version: ver, stable: !!(x.loader && x.loader.stable), label: ver + (x.loader && x.loader.stable ? ' · рекомендуется' : '') };
    })
    .filter(Boolean);
  items.sort((x, y) => naturalCompare(y.version, x.version));
  // Стабильные версии показываем выше, но самые новые — первыми
  return items;
}

async function gameFetchJson(url) {
  let res;
  try {
    res = await netFetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'follow' });
  } catch (e) {
    throw new Error(`Не удалось подключиться к ${new URL(url).host}: ${e.cause?.code || e.message}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

async function fetchForgeItems(mc) {
  let xml = '';
  try {
    xml = await fetchText(FORGE_META_URL);
  } catch (e) {
    throw new Error('Не удалось получить список версий Forge: ' + e.message);
  }
  const prefix = mc + '-';
  const items = parseMavenVersions(xml)
    .filter((v) => v.startsWith(prefix))
    .map((v) => ({ version: v, label: v.replace(prefix, 'Forge ') }))
    .sort((a, b) => naturalCompare(b.version, a.version));
  return items;
}

async function fetchNeoForgeItems(mc) {
  const spec = neoforgeSpec(mc);
  if (!spec) return [];
  const url = `${NEOFORGE_META_BASE}${spec.artifact}/maven-metadata.xml`;
  let xml = '';
  try {
    xml = await fetchText(url);
  } catch (e) {
    // Для некоторых промежуточных версий MC метаданных может не быть — это не ошибка, просто нет NeoForge
    return [];
  }
  const all = parseMavenVersions(xml);
  let items = all
    .filter((v) => v.startsWith(spec.prefix))
    .map((v) => ({ version: v, label: v + (spec.legacy ? '' : '') }))
    .sort((a, b) => naturalCompare(b.version, a.version));
  if (!items.length && spec.prefix === '20.4.' && mc !== '1.20.4') {
    items = all
      .filter((v) => v.startsWith('20.4.'))
      .map((v) => ({ version: v, label: v }))
      .sort((a, b) => naturalCompare(b.version, a.version));
  }
  return items;
}

/**
 * Список версий ядра для выбранной версии Minecraft.
 * Возвращает { mcVersion, loader, supported, items:[{version,label,stable?}], latest }.
 */
async function listLoaderVersions(mcRaw, loaderRaw) {
  const mc = safeToken(mcRaw, 'версия Minecraft');
  const loader = normalizeLoader(loaderRaw);
  if (loader === 'vanilla') {
    return { mcVersion: mc, loader, supported: true, items: [{ version: mc, label: 'Vanilla ' + mc }], latest: mc };
  }
  const key = `${loader}:${mc}`;
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  let items = [];
  if (loader === 'fabric') items = await fetchFabricItems(mc);
  else if (loader === 'forge') items = await fetchForgeItems(mc);
  else if (loader === 'neoforge') items = await fetchNeoForgeItems(mc);
  const value = {
    mcVersion: mc,
    loader,
    supported: items.length > 0,
    items,
    latest: items.length ? items[0].version : '',
  };
  listCache.set(key, { at: Date.now(), value });
  return value;
}

// ---------- Установка ----------

function makeTaskProgress(onProgress, taskId) {
  let lastEmit = 0;
  return (payload, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;
    emit(onProgress, taskId, payload);
  };
}

async function ensureVanillaParent(mc, send, warnings) {
  const mcDir = settings.getSettings().mcDir;
  const parentJson = path.join(mcDir, 'versions', mc, mc + '.json');
  if (fs.existsSync(parentJson)) {
    const vj = readJson(parentJson, null);
    if (vj) return vj;
  }
  send({ phase: 'prepare', message: `Сначала скачиваю Minecraft ${mc}…`, percent: 2, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
  try {
    await versions.install(mc, {
      onProgress: (p) => {
        const mapped = Math.round((Number(p.percent) || 0) * 0.35);
        send({
          phase: p.phase || 'prepare',
          message: `Minecraft ${mc}: ${p.message || 'загрузка…'}`,
          percent: Math.max(2, Math.min(35, mapped)),
          done: Number(p.done) || 0,
          total: Number(p.total) || 0,
          bytesDone: Number(p.bytesDone) || 0,
          bytesTotal: Number(p.bytesTotal) || 0,
        });
      },
    });
  } catch (e) {
    throw new Error(`Не удалось скачать базовую версию Minecraft ${mc}: ${e.message}`);
  }
  const vj = readJson(parentJson, null);
  if (!vj) throw new Error(`Не удалось прочитать описание Minecraft ${mc} после установки.`);
  return vj;
}

function libKey(name) {
  const p = String(name || '').split(':');
  return `${p[0] || ''}:${p[1] || ''}:${p[3] || ''}`;
}

function normalizeArgList(list) {
  return Array.isArray(list) ? list.slice() : [];
}

/**
 * Слияние дочернего JSON загрузчика с родительским ванильным JSON в один
 * самодостаточный файл (лаунчер не читает inheritsFrom при запуске).
 */
function mergeVersionJson(parent, child, opts = {}) {
  const mcVersion = String(opts.mcVersion || parent.id || '');
  const loader = normalizeLoader(opts.loader || 'vanilla');
  const loaderVersion = String(opts.loaderVersion || '');
  const merged = { ...parent, ...child };
  delete merged.inheritsFrom;
  delete merged.jar;
  delete merged._comment;

  merged.id = String(opts.id || child.id || parent.id || '');
  merged.type = child.type || parent.type || 'release';
  merged.mainClass = child.mainClass || parent.mainClass || '';

  const childLibs = Array.isArray(child.libraries) ? child.libraries : [];
  const parentLibs = Array.isArray(parent.libraries) ? parent.libraries : [];
  const taken = new Set(childLibs.map((l) => libKey(l && l.name)));
  merged.libraries = [
    ...childLibs,
    ...parentLibs.filter((l) => !taken.has(libKey(l && l.name))),
  ];

  const childArgs = child.arguments && typeof child.arguments === 'object' ? child.arguments : {};
  const parentArgs = parent.arguments && typeof parent.arguments === 'object' ? parent.arguments : {};
  const jvmArgs = [...normalizeArgList(childArgs.jvm), ...normalizeArgList(parentArgs.jvm)];
  const gameArgs = [...normalizeArgList(childArgs.game), ...normalizeArgList(parentArgs.game)];
  if (jvmArgs.length || gameArgs.length) {
    merged.arguments = { ...parentArgs, ...childArgs };
    if (jvmArgs.length) merged.arguments.jvm = jvmArgs; else delete merged.arguments.jvm;
    if (gameArgs.length) merged.arguments.game = gameArgs; else delete merged.arguments.game;
  } else {
    delete merged.arguments;
  }
  // Свои аргументы запуска дочернего JSON (например, --tweakClass у старого Forge) важнее родительских.
  if (!child.arguments && !child.minecraftArguments && parent.minecraftArguments) merged.minecraftArguments = parent.minecraftArguments;

  for (const key of ['downloads', 'assetIndex', 'assets', 'logging', 'javaVersion', 'minimumLauncherVersion', 'complianceLevel', 'releaseTime', 'time']) {
    if (merged[key] == null && parent[key] != null) merged[key] = parent[key];
  }
  // Метка для settings.getInstanceInfo: откуда сборка и какое у неё ядро
  merged.kotomarh = { mcVersion, loader, loaderVersion };
  return merged;
}

function parentJarPath(mcDir, mc) {
  return path.join(mcDir, 'versions', mc, mc + '.jar');
}

async function copyParentJar(mcDir, mc, id) {
  const src = parentJarPath(mcDir, mc);
  const dest = path.join(mcDir, 'versions', id, id + '.jar');
  try {
    const st = fs.statSync(src);
    if (!st.isFile() || st.size <= 0) return false;
    ensureDir(path.dirname(dest));
    await fsp.copyFile(src, dest);
    return true;
  } catch {
    return false;
  }
}

async function downloadMissingLibraries(mcDir, merged, send, basePercent, spanPercent, warnings) {
  let libs;
  try {
    libs = game.collectLibraries(mcDir, merged);
  } catch (e) {
    warnings.push('Не удалось проверить библиотеки: ' + e.message);
    return;
  }
  const missing = libs.filter((l) => {
    try {
      const st = fs.statSync(l.abs);
      return !(st.isFile() && st.size > 0);
    } catch {
      return true;
    }
  });
  if (!missing.length) return;
  send({ phase: 'libraries', message: `Скачиваю библиотеки ядра: ${missing.length}…`, percent: basePercent, done: 0, total: missing.length, bytesDone: 0, bytesTotal: 0 }, true);
  let next = 0;
  let done = 0;
  let failed = 0;
  const workers = Array.from({ length: Math.min(6, missing.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= missing.length) return;
      const lib = missing[i];
      let ok = false;
      let lastErr = '';
      for (const url of lib.urls || []) {
        if (!url) continue;
        try {
          await downloadToFile(url, lib.abs, { sha1: lib.sha1 || undefined });
          ok = true;
          break;
        } catch (e) {
          lastErr = e.message;
        }
      }
      if (!ok) {
        failed++;
        warnings.push(`Не скачалась библиотека ${lib.name}: ${lastErr || 'нет ссылки'}`);
      }
      done++;
      const percent = basePercent + Math.round((done / missing.length) * spanPercent);
      send({ phase: 'libraries', message: `Библиотеки: ${done} / ${missing.length}`, percent, done, total: missing.length, bytesDone: 0, bytesTotal: 0 });
    }
  });
  await Promise.all(workers);
  if (failed) warnings.push(`Не удалось скачать библиотек: ${failed} (лаунчер попробует докачать их при запуске)`);
}

async function installFabric(mc, loaderVersion, { taskId, onProgress, name } = {}) {
  const mcDir = settings.getSettings().mcDir;
  const send = makeTaskProgress(onProgress, taskId);
  const warnings = [];
  const parent = await ensureVanillaParent(mc, send, warnings);
  send({ phase: 'prepare', message: `Получаю профиль Fabric ${loaderVersion} для ${mc}…`, percent: 36, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
  let profile;
  try {
    profile = await gameFetchJson(`${FABRIC_PROFILE_URL}${encodeURIComponent(mc)}/${encodeURIComponent(loaderVersion)}/profile/json`);
  } catch (e) {
    throw new Error(`Не удалось получить профиль Fabric ${loaderVersion} для ${mc}: ${e.message}`);
  }
  if (!profile || typeof profile !== 'object' || !profile.mainClass) {
    throw new Error('Fabric вернул некорректный профиль загрузчика.');
  }
  const profileId = String(profile.id || `fabric-loader-${loaderVersion}-${mc}`);
  const customId = name != null && String(name).trim() !== '' ? versions.validateVersionName(name) : '';
  const id = customId || profileId;
  const versionsDir = path.join(mcDir, 'versions');
  const targetDir = path.join(versionsDir, id);
  if (findVersionDirCI(versionsDir, id) || fs.existsSync(targetDir)) {
    if (customId) throw friendlyNameTaken(id);
    throw new Error(`Сборка «${id}» уже установлена. Выберите её в «Моих сборках».`);
  }
  const merged = mergeVersionJson(parent, profile, { id, mcVersion: mc, loader: 'fabric', loaderVersion });
  // Скачиваем клиентский jar и библиотеки Fabric
  await copyParentJar(mcDir, mc, id);
  ensureDir(targetDir);
  writeJson(path.join(targetDir, id + '.json'), merged);
  send({ phase: 'libraries', message: 'Скачиваю библиотеки Fabric…', percent: 40, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
  await downloadMissingLibraries(mcDir, merged, send, 40, 58, warnings);
  send({ phase: 'done', message: `Fabric ${loaderVersion} для Minecraft ${mc} установлен`, percent: 100, done: 1, total: 1, bytesDone: 0, bytesTotal: 0 }, true);
  return { id, mcVersion: mc, loader: 'fabric', loaderVersion, installed: true, warnings };
}

function runsOnWindowsHide() {
  return process.platform === 'win32';
}

function looksLikeLoader(vj, dirName, mc, loader, loaderVersion) {
  if (!vj || typeof vj !== 'object') return false;
  const mark = vj.kotomarh;
  if (mark && typeof mark === 'object') {
    return mark.loader === loader && String(mark.loaderVersion || '') === String(loaderVersion) && String(mark.mcVersion || '') === String(mc);
  }
  const id = String(vj.id || dirName || '');
  const libs = JSON.stringify(vj.libraries || []);
  if (loader === 'fabric') {
    return id === `fabric-loader-${loaderVersion}-${mc}` || (vj.inheritsFrom === mc && /fabric/i.test(String(vj.mainClass || '')) && id.includes(String(loaderVersion)));
  }
  if (loader === 'neoforge') {
    if (vj.inheritsFrom !== mc) return false;
    const gameArgs = JSON.stringify((vj.arguments && vj.arguments.game) || []);
    const hasNf = id.toLowerCase().includes('neoforge') || /net\.neoforged:(neoforge|forge):/.test(libs);
    const versionIn = libs.includes(':' + loaderVersion + ':') || gameArgs.includes('"' + loaderVersion + '"') || libs.includes(':' + loaderVersion);
    return hasNf && versionIn;
  }
  if (loader === 'forge') {
    if (vj.inheritsFrom !== mc) return false;
    if (id.toLowerCase().includes('neoforge')) return false;
    const hasForge = id.toLowerCase().includes('forge') || libs.includes('net.minecraftforge:forge:');
    const versionIn = libs.includes('net.minecraftforge:forge:' + loaderVersion) || id.includes(loaderVersion);
    return hasForge && versionIn;
  }
  return false;
}

function listVersionDirs(mcDir) {
  const dir = path.join(mcDir, 'versions');
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

function readVersionJsonSafe(mcDir, id) {
  return readJson(path.join(mcDir, 'versions', id, id + '.json'), null);
}

/** Ищет папку в versions без учёта регистра (Windows-пути регистронезависимы). */
function findVersionDirCI(versionsDir, name) {
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch { return ''; }
  const low = String(name || '').toLowerCase();
  const hit = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === low);
  return hit ? hit.name : '';
}

function friendlyNameTaken(name) {
  return new Error(`Сборка с названием «${name}» уже есть в «Моих сборках». Выберите другое название.`);
}

function findInstalledLoaderDir(mcDir, mc, loader, loaderVersion, onlyDirs) {
  const dirs = Array.isArray(onlyDirs) ? onlyDirs : listVersionDirs(mcDir);
  for (const d of dirs) {
    if (d === mc) continue;
    const vj = readVersionJsonSafe(mcDir, d);
    if (vj && looksLikeLoader(vj, d, mc, loader, loaderVersion)) return d;
  }
  return '';
}

function runInstaller(javaPath, installerJar, mcDir, { cwd, taskId, onProgress, timeoutMs = 20 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    const send = makeTaskProgress(onProgress, taskId);
    const child = spawn(javaPath, ['-jar', installerJar, '--installClient', mcDir], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tail = [];
    let lineBuf = '';
    let settled = false;
    const startAt = Date.now();
    const tick = setInterval(() => {
      const elapsed = (Date.now() - startAt) / 1000;
      const percent = Math.min(90, 58 + Math.round(Math.min(1, elapsed / 150) * 32));
      const last = tail[tail.length - 1] || 'Установщик работает…';
      send({ phase: 'installer', message: String(last).slice(0, 180), percent, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 });
    }, 1000);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearInterval(tick);
      try { child.kill(); } catch {}
      reject(new Error('Установщик не ответил за 20 минут. Проверьте интернет и попробуйте ещё раз.'));
    }, timeoutMs);
    const pushText = (chunk) => {
      lineBuf += chunk.toString('utf8');
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (!line) continue;
        tail.push(line);
        if (tail.length > 40) tail.shift();
      }
    };
    child.stdout.on('data', pushText);
    child.stderr.on('data', pushText);
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearInterval(tick);
      clearTimeout(timer);
      reject(new Error('Не удалось запустить установщик Java: ' + e.message));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearInterval(tick);
      clearTimeout(timer);
      if (code === 0) resolve({ code, tail });
      else {
        const tailText = tail.slice(-8).join('\n');
        const hint = /UnsupportedClassVersion|class file version|Could not find or load main class/i.test(tailText)
          ? '\nПохоже, установщику нужна другая версия Java (для старых версий Minecraft — Java 8).'
          : '';
        reject(new Error(`Установщик завершился с ошибкой (код ${code}).${tailText ? '\n' + tailText : ''}${hint}`));
      }
    });
  });
}

async function installForgeLike(mc, loader, loaderVersion, { taskId, onProgress, name } = {}) {
  const mcDir = settings.getSettings().mcDir;
  const versionsDir = path.join(mcDir, 'versions');
  const send = makeTaskProgress(onProgress, taskId);
  const warnings = [];
  let meta;
  if (loader === 'forge') meta = { artifact: 'forge', installerUrl: `${FORGE_INSTALLER_BASE}${encodeURIComponent(loaderVersion)}/forge-${encodeURIComponent(loaderVersion)}-installer.jar` };
  else {
    const spec = neoforgeSpec(mc);
    if (!spec) throw new Error(`NeoForge не поддерживает Minecraft ${mc}.`);
    meta = { artifact: spec.artifact, installerUrl: `${NEOFORGE_INSTALLER_BASE}${spec.artifact}/${encodeURIComponent(loaderVersion)}/${spec.artifact}-${encodeURIComponent(loaderVersion)}-installer.jar` };
  }

  const parent = await ensureVanillaParent(mc, send, warnings);

  // Своё название сборки: можно ставить то же ядро и версию ещё раз — под другим именем.
  const wantedId = name != null && String(name).trim() !== '' ? versions.validateVersionName(name) : '';
  if (wantedId) {
    const clash = findVersionDirCI(versionsDir, wantedId) || (fs.existsSync(path.join(versionsDir, wantedId)) ? wantedId : '');
    if (clash) {
      const clashJson = readVersionJsonSafe(mcDir, clash);
      const clashComplete = !!(clashJson && clashJson.kotomarh && !clashJson.inheritsFrom);
      // Неполную сборку (например, остатки прерванной установки Forge) можно починить
      // повторной установкой с тем же названием — установщик перезапишет её, а мы соберём JSON заново.
      if (clashComplete || !(loader === 'forge' || loader === 'neoforge')) throw friendlyNameTaken(wantedId);
    }
  } else {
    const existing = findInstalledLoaderDir(mcDir, mc, loader, loaderVersion);
    if (existing) {
      const exJson = readVersionJsonSafe(mcDir, existing);
      const complete = !!(exJson && exJson.kotomarh && !exJson.inheritsFrom);
      // Если в папке осталась недоделанная сборка (сырой JSON установщика), не блокируем установку —
      // установщик запустится заново, а сборка будет починена на месте.
      if (complete) throw new Error(`Сборка «${existing}» уже установлена. Выберите её в «Моих сборках».`);
    }
  }

  const java = settings.detectJava(mcDir, settings.getSettings().javaPath);
  if (!java || !java.ok || !java.path) {
    throw new Error('Не найдена Java — укажите путь к java.exe в настройках, чтобы установить ' + labelOf(loader) + '.');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kotomarh-loader-'));
  const installerJar = path.join(tmp, `${loader}-${loaderVersion}-installer.jar`);
  const profilesFile = path.join(mcDir, 'launcher_profiles.json');
  let originalProfiles = null;
  let profilesExisted = false;
  let before = null;
  let done = false;
  try {
    send({ phase: 'prepare', message: `Скачиваю установщик ${labelOf(loader)} ${loaderVersion}…`, percent: 36, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
    await downloadToFile(meta.installerUrl, installerJar, {
      onProgress: (received, total) => {
        const pct = total ? Math.min(1, received / total) : 0;
        send({ phase: 'prepare', message: `Установщик ${labelOf(loader)}: ${formatBytes(received)}${total ? ' из ' + formatBytes(total) : ''}`, percent: 36 + Math.round(pct * 18), done: 0, total: 0, bytesDone: received, bytesTotal: total || 0 });
      },
    }).catch((e) => {
      throw new Error(`Не удалось скачать установщик ${labelOf(loader)}: ${e.message}`);
    });

    // Официальный установщик требует launcher_profiles.json. Подменяем его на время
    // установки минимальным и возвращаем исходный файл как был (или удаляем свой).
    try {
      originalProfiles = fs.readFileSync(profilesFile);
      profilesExisted = true;
    } catch {
      profilesExisted = false;
    }
    ensureDir(mcDir);
    fs.writeFileSync(profilesFile, MINIMAL_PROFILES, 'utf8');

    before = new Set(listVersionDirs(mcDir));
    send({ phase: 'installer', message: `Запускаю установщик ${labelOf(loader)} ${loaderVersion}…`, percent: 56, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
    await runInstaller(java.path, installerJar, mcDir, { cwd: tmp, taskId, onProgress });

    const after = listVersionDirs(mcDir);
    const newDirs = after.filter((d) => !before.has(d) && d !== mc);
    const sourceId = findInstalledLoaderDir(mcDir, mc, loader, loaderVersion, newDirs)
      || findInstalledLoaderDir(mcDir, mc, loader, loaderVersion, after);
    if (!sourceId) throw new Error(`Установщик ${labelOf(loader)} завершился, но не удалось найти установленную сборку в versions.`);
    const rawChild = readVersionJsonSafe(mcDir, sourceId);
    if (!rawChild) throw new Error(`Не найден JSON установленной сборки «${sourceId}».`);

    send({ phase: 'prepare', message: 'Собираю самодостаточное описание сборки…', percent: 92, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 }, true);
    let id = sourceId;
    if (wantedId) {
      if (wantedId.toLowerCase() === sourceId.toLowerCase()) {
        // Имя совпадает с папкой установщика (возможно, отличается только регистр) — пишем на месте
        id = sourceId;
      } else if (!before.has(sourceId)) {
        // Установщик создал свежую папку — переносим её под выбранное название,
        // чтобы в «Моих сборках» не оставалось лишнего дубля.
        const srcDir = path.join(versionsDir, sourceId);
        const dstDir = path.join(versionsDir, wantedId);
        try {
          // Неполная сборка с тем же названием (остатки прерванной установки) — убираем перед переносом.
          if (fs.existsSync(dstDir)) fs.rmSync(dstDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
          fs.renameSync(srcDir, dstDir);
        } catch (e) {
          throw new Error(`Не удалось переименовать сборку «${sourceId}» в «${wantedId}»: ${e.message}`);
        }
        try { fs.renameSync(path.join(dstDir, `${sourceId}.json`), path.join(dstDir, `${wantedId}.json`)); } catch {}
        try {
          const srcJar = path.join(dstDir, `${sourceId}.jar`);
          const dstJar = path.join(dstDir, `${wantedId}.jar`);
          if (fs.existsSync(srcJar) && !fs.existsSync(dstJar)) fs.renameSync(srcJar, dstJar);
        } catch {}
        id = wantedId;
      } else {
        // Установщик переиспользовал уже существующую сборку того же ядра —
        // делаем рядом ещё одну независимую сборку с выбранным названием,
        // а прежнюю сборку возвращаем к самодостаточному JSON с маркером.
        const srcMerged = mergeVersionJson(parent, rawChild, { id: sourceId, mcVersion: mc, loader, loaderVersion });
        writeJson(path.join(versionsDir, sourceId, sourceId + '.json'), srcMerged);
        id = wantedId;
      }
    }
    const merged = mergeVersionJson(parent, rawChild, { id, mcVersion: mc, loader, loaderVersion });
    const targetDir = path.join(versionsDir, id);
    ensureDir(targetDir);
    writeJson(path.join(targetDir, id + '.json'), merged);
    const copied = await copyParentJar(mcDir, mc, id);
    if (!copied) warnings.push('Клиентский jar не скопирован — лаунчер скачает его при первом запуске.');

    send({ phase: 'done', message: `${labelOf(loader)} ${loaderVersion} для Minecraft ${mc} установлен`, percent: 100, done: 1, total: 1, bytesDone: 0, bytesTotal: 0 }, true);
    done = true;
    return { id, mcVersion: mc, loader, loaderVersion, installed: true, warnings };
  } finally {
    // Возвращаем исходный launcher_profiles.json (или убираем наш временный)
    try {
      if (profilesExisted && originalProfiles != null) fs.writeFileSync(profilesFile, originalProfiles);
      else if (!profilesExisted) { try { fs.unlinkSync(profilesFile); } catch {} }
    } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    // Установка не удалась (установщик упал или не собрался JSON сборки) — не оставляем
    // в versions битую сборку, созданную установщиком, чтобы она не висела в «Моих сборках».
    if (!done && before) {
      for (const d of listVersionDirs(mcDir)) {
        if (!before.has(d) && d !== mc) {
          try { fs.rmSync(path.join(versionsDir, d), { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); } catch {}
        }
      }
    }
  }
}

/**
 * Установка выбранного ядра для версии Minecraft.
 * opts: { taskId, onProgress }
 * Возвращает { id, mcVersion, loader, loaderVersion, installed:true, warnings }.
 */
async function installLoader(mcRaw, loaderRaw, versionRaw, opts = {}) {
  const mc = safeToken(mcRaw, 'версия Minecraft');
  const loader = normalizeLoader(loaderRaw);
  const taskId = String(opts.taskId || (loader === 'vanilla' ? mc : `loader:${mc}:${loader}`));
  const onProgress = opts.onProgress;
  // Необязательное своё название новой сборки (можно ставить одну и ту же версию/ядро много раз)
  const buildName = opts.name != null && String(opts.name).trim() !== '' ? versions.validateVersionName(opts.name) : '';
  if (installing) throw new Error('Уже идёт установка ядра. Дождитесь её окончания.');
  installing = `${loader}:${mc}`;
  const mcDir = settings.getSettings().mcDir || '';
  if (!mcDir || !fs.existsSync(mcDir)) throw new Error('Папка .minecraft не найдена. Укажите её в настройках.');
  try {
    if (loader === 'vanilla') {
      const res = await versions.install(mc, {
        name: buildName || undefined,
        onProgress: (p) => emit(onProgress, taskId, { ...p, versionId: taskId }),
      });
      return { id: res.id || mc, sourceId: mc, mcVersion: mc, loader: 'vanilla', loaderVersion: mc, installed: true, warnings: [] };
    }
    const version = safeToken(versionRaw, 'версия ядра');
    const list = await listLoaderVersions(mc, loader);
    if (!list.items.some((x) => x.version === version)) {
      throw new Error(`${labelOf(loader)} ${version} не найден для Minecraft ${mc}. Обновите список версий.`);
    }
    if (loader === 'fabric') return await installFabric(mc, version, { taskId, onProgress, name: buildName || undefined });
    return await installForgeLike(mc, loader, version, { taskId, onProgress, name: buildName || undefined });
  } finally {
    installing = null;
  }
}

module.exports = {
  LABELS,
  normalizeLoader,
  labelOf,
  naturalCompare,
  parseMavenVersions,
  neoforgeSpec,
  mergeVersionJson,
  listLoaderVersions,
  installLoader,
};
