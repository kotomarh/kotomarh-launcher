'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { app } = require('electron');
const { readJson, writeJson, ensureDir } = require('./util');

const UI_THEMES = ['dodge', 'graphite', 'mac', 'midnight', 'ocean', 'emerald', 'sunset'];

const DEFAULTS = {
  mcDir: '',
  versionId: '',
  javaPath: '',
  ramMb: 0,
  nickname: '',
  // Аккаунты (офлайн и официальные Майкрософт): список и выбранный. nickname всегда совпадает с ником активного.
  accounts: [],
  activeAccountId: '',
  aiSessionId: '',
  opencodeCli: '',
  // Пользователь уже отказался от стартового предложения скачать OpenCode — больше не спрашиваем.
  opencodePromptDone: false,
  boostThreads: 0,
  // Оформление интерфейса
  uiTheme: 'dodge',
  uiAccent: '',
  uiGlass: 82,
  uiTransparentIcons: false,
  uiCompactSidebar: false,
  uiGlassHover: true,
  // Аналитика нагрузки: автоматически записывать при запуске игры
  perfAutoRecord: false,
  // Сервер для друзей: выбранный мир, порт и память
  serverWorld: '',
  serverPort: 25565,
  serverMemMb: 0,
  serverCheats: false,
  // Сеть Radmin VPN, в которой находится хост (для приглашения друзей)
  radminNetwork: '',
  // Автообновления лаунчера
  autoUpdate: true,
  // Встроенный прокси для запросов лаунчера (каталог, загрузки Minecraft/модов).
  // Не меняет системный прокси и не влияет на другие программы.
  proxyEnabled: false,
  proxyUrl: 'http://127.0.0.1:10810',
};

let settings = { ...DEFAULTS };
let paths = null;
let javaCache = new Map();

function getPaths() {
  if (!paths) {
    const userData = app.getPath('userData');
    paths = {
      userData,
      settingsFile: path.join(userData, 'settings.json'),
      stateFile: path.join(userData, 'state.json'),
      aiHistoryFile: path.join(userData, 'ai-history.json'),
      aiStateFile: path.join(userData, 'ai-state.json'),
      packsStateFile: path.join(userData, 'packs-state.json'),
      userData,
    };
    ensureDir(userData);
  }
  return paths;
}

function defaultRamMb() {
  const total = Math.floor(os.totalmem() / 1048576);
  if (total >= 24000) return 8192;
  if (total >= 12000) return 6144;
  if (total >= 8000) return 4096;
  return 2048;
}

function detectMcDir() {
  const candidates = [
    process.env.APPDATA ? path.join(process.env.APPDATA, '.minecraft') : null,
    path.join(os.homedir(), 'AppData', 'Roaming', '.minecraft'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'versions'))) return c;
  }
  return '';
}

function listVersions(mcDir) {
  const dir = path.join(mcDir, 'versions');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => fs.existsSync(path.join(dir, name, name + '.json')));
}

function detectVersionId(mcDir) {
  const all = listVersions(mcDir);
  if (all.includes('kotomarh')) return 'kotomarh';
  // Предпочитаем версии с модами
  for (const v of all) {
    try {
      const mods = path.join(mcDir, 'versions', v, 'mods');
      if (fs.existsSync(mods) && fs.readdirSync(mods).some((f) => f.endsWith('.jar'))) return v;
    } catch {}
  }
  return all[0] || '';
}

function detectNickname(mcDir) {
  const file = path.join(mcDir, 'TlauncherProfiles.json');
  const data = readJson(file, null);
  if (data && data.accounts) {
    const sel = data.selectedAccountUUID && data.accounts[data.selectedAccountUUID];
    if (sel && sel.username) return sel.username;
    for (const key of Object.keys(data.accounts)) {
      if (data.accounts[key].username) return data.accounts[key].username;
    }
  }
  // Чистый первый запуск: не подставляем имя учётной записи Windows,
  // чтобы в чужой сборке не появлялись личные данные с компьютера.
  return 'Player';
}

function newAccountId() {
  return 'acc-' + crypto.randomBytes(4).toString('hex');
}

function normalizeAccountNick(nick) {
  return String(nick || '').trim().slice(0, 32);
}

function encodeSecret(v) {
  const str = String(v || '');
  if (!str) return '';
  return 'b64:' + Buffer.from(str, 'utf8').toString('base64');
}

/** UUID профиля Minecraft в виде 32 hex-символов без дефисов (или пустая строка). */
function normalizeMcUuid(v) {
  const h = String(v || '').replace(/-/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(h) ? h : '';
}

function sealedOrEmpty(v) {
  return typeof v === 'string' && /^(safe|b64):/.test(v) ? v.slice(0, 16384) : '';
}

/**
 * Безопасное представление аккаунта для интерфейса: без паролей и токенов.
 * Офлайн: type='offline', login/hasPassword. Официальный: type='microsoft', hasMicrosoft.
 */
function publicAccount(a) {
  if (a.type === 'microsoft') {
    return {
      id: a.id, type: 'microsoft', nick: a.nick, createdAt: a.createdAt,
      login: '', hasPassword: false,
      official: true, mcUuid: a.mcUuid || '',
      hasMicrosoft: !!a.msRefresh,
      msTokenExpiresAt: Number(a.mcExpiresAt) || 0,
      lastLoginAt: Number(a.lastLoginAt) || 0,
      active: a.id === settings.activeAccountId,
    };
  }
  return {
    id: a.id, type: 'offline', nick: a.nick, createdAt: a.createdAt,
    login: a.login || '', hasPassword: !!a.pass,
    active: a.id === settings.activeAccountId,
  };
}

/**
 * Приводит список аккаунтов в порядок: чинит старые записи, сохраняет официальные
 * аккаунты Майкрософт вместе с их токенами, переносит ник из старых настроек в первый
 * офлайн-аккаунт, синхронизирует nickname с активным аккаунтом.
 * Возвращает true, если что-то изменилось.
 */
function ensureAccounts() {
  let changed = false;
  const raw = Array.isArray(settings.accounts) ? settings.accounts : [];
  const out = [];
  const seenIdentities = new Set();
  const seenNicks = new Set();
  const usedIds = new Set();
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const nick = normalizeAccountNick(a.nick);
    if (!nick) continue;
    const type = a.type === 'microsoft' ? 'microsoft' : 'offline';
    const mcUuid = type === 'microsoft' ? normalizeMcUuid(a.mcUuid) : '';
    const nickKey = nick.toLowerCase();
    const identityKey = type === 'microsoft'
      ? (mcUuid ? 'ms:' + mcUuid : 'msnick:' + nickKey)
      : 'offline:' + nickKey;
    // Один и тот же аккаунт Майкрософт (по UUID) и одинаковые ники не дублируем.
    if (seenIdentities.has(identityKey) || seenNicks.has(nickKey)) continue;
    seenIdentities.add(identityKey);
    seenNicks.add(nickKey);
    let id = typeof a.id === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(a.id) ? a.id : '';
    if (!id || usedIds.has(id)) id = newAccountId();
    usedIds.add(id);
    if (type === 'microsoft') {
      const rec = { id, type: 'microsoft', nick, createdAt: Number(a.createdAt) || Date.now() };
      if (mcUuid) rec.mcUuid = mcUuid;
      if (a.xuid && /^\d{1,32}$/.test(String(a.xuid))) rec.xuid = String(a.xuid);
      const msRefresh = sealedOrEmpty(a.msRefresh);
      if (msRefresh) rec.msRefresh = msRefresh;
      const mcToken = sealedOrEmpty(a.mcToken);
      if (mcToken) rec.mcToken = mcToken;
      const mcExpiresAt = Number(a.mcExpiresAt);
      if (Number.isFinite(mcExpiresAt) && mcExpiresAt > 0) rec.mcExpiresAt = Math.floor(mcExpiresAt);
      const lastLoginAt = Number(a.lastLoginAt);
      if (Number.isFinite(lastLoginAt) && lastLoginAt > 0) rec.lastLoginAt = Math.floor(lastLoginAt);
      out.push(rec);
    } else {
      const rec = { id, type: 'offline', nick, createdAt: Number(a.createdAt) || Date.now() };
      const login = String(a.login || '').trim().slice(0, 64);
      if (login) rec.login = login;
      if (typeof a.pass === 'string' && a.pass) rec.pass = a.pass.slice(0, 512);
      out.push(rec);
    }
  }
  if (JSON.stringify(out) !== JSON.stringify(raw)) changed = true;
  settings.accounts = out;
  if (!out.length) {
    const nick = normalizeAccountNick(settings.nickname) || 'Player';
    const acc = { id: newAccountId(), type: 'offline', nick, createdAt: Date.now() };
    out.push(acc);
    settings.activeAccountId = acc.id;
    changed = true;
  }
  let active = out.find((a) => a.id === settings.activeAccountId);
  if (!active) {
    // При совпадении ника предпочитаем офлайн-аккаунт (старое поведение).
    const byNick = out.filter((a) => a.nick.toLowerCase() === normalizeAccountNick(settings.nickname).toLowerCase());
    active = byNick.find((a) => a.type === 'offline') || byNick[0] || out[0];
    settings.activeAccountId = active.id;
    changed = true;
  }
  if (settings.nickname !== active.nick) {
    settings.nickname = active.nick;
    changed = true;
  }
  return changed;
}

function listAccounts() {
  if (ensureAccounts()) save();
  return {
    activeId: settings.activeAccountId,
    accounts: settings.accounts.map(publicAccount),
  };
}

/** Служебный доступ к записи аккаунта (включая зашифрованные токены) — только для main-процесса. */
function getAccountRaw(id) {
  if (ensureAccounts()) save();
  return settings.accounts.find((a) => a.id === id) || null;
}

function getActiveAccountRaw() {
  if (ensureAccounts()) save();
  return settings.accounts.find((a) => a.id === settings.activeAccountId) || null;
}

/**
 * Создаёт или обновляет официальный аккаунт Майкрософт (по UUID профиля Minecraft)
 * и делает его активным. Возвращает { accountId, created, nick }.
 */
function addMicrosoftAccount(session) {
  const s = session || {};
  const mcUuid = normalizeMcUuid(s.mcUuid);
  if (!mcUuid) throw new Error('Minecraft не вернул UUID профиля. Попробуйте войти через Майкрософт ещё раз.');
  const nick = normalizeAccountNick(s.nick);
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) {
    throw new Error('Minecraft вернул некорректный ник профиля. Попробуйте войти через Майкрософт ещё раз.');
  }
  const msRefresh = sealedOrEmpty(s.msRefresh || s.msRefreshToken || s.refreshToken);
  const mcToken = sealedOrEmpty(s.mcToken || s.mcAccessToken);
  if (!msRefresh || !mcToken) throw new Error('Не удалось сохранить сессию Майкрософт: нет токенов входа. Попробуйте войти ещё раз.');
  if (ensureAccounts()) save();
  let acc = settings.accounts.find((a) => a.type === 'microsoft' && a.mcUuid === mcUuid);
  const collision = settings.accounts.find((a) => a.nick.toLowerCase() === nick.toLowerCase() && (!acc || a.id !== acc.id));
  if (collision) {
    throw new Error(`Аккаунт с ником «${nick}» уже есть в списке. Переименуйте или удалите его, затем войдите через Майкрософт снова.`);
  }
  let created = false;
  if (!acc) {
    if (settings.accounts.length >= 20) throw new Error('Достигнут предел: не больше 20 аккаунтов');
    acc = { id: newAccountId(), type: 'microsoft', nick, createdAt: Date.now() };
    settings.accounts.push(acc);
    created = true;
  }
  acc.type = 'microsoft';
  acc.nick = nick;
  acc.mcUuid = mcUuid;
  const xuid = String(s.xuid || '');
  if (/^\d{1,32}$/.test(xuid)) acc.xuid = xuid;
  else delete acc.xuid;
  acc.msRefresh = msRefresh;
  acc.mcToken = mcToken;
  acc.mcExpiresAt = Number(s.mcExpiresAt) || Date.now() + 86400000;
  acc.lastLoginAt = Date.now();
  delete acc.login;
  delete acc.pass;
  settings.activeAccountId = acc.id;
  settings.nickname = acc.nick;
  save();
  return { accountId: acc.id, created, nick: acc.nick };
}

/**
 * Обновляет токены/профиль существующего официального аккаунта после refresh.
 * Возвращает безопасное представление аккаунта.
 */
function updateMicrosoftSession(id, session) {
  const s = session || {};
  if (ensureAccounts()) save();
  const acc = settings.accounts.find((a) => a.id === id && a.type === 'microsoft');
  if (!acc) throw new Error('Официальный аккаунт не найден — войдите через Майкрософт заново.');
  const msRefresh = sealedOrEmpty(s.msRefresh || s.msRefreshToken || s.refreshToken);
  if (msRefresh) acc.msRefresh = msRefresh;
  const mcToken = sealedOrEmpty(s.mcToken || s.mcAccessToken);
  if (mcToken) acc.mcToken = mcToken;
  if (Number.isFinite(Number(s.mcExpiresAt)) && Number(s.mcExpiresAt) > 0) acc.mcExpiresAt = Math.floor(Number(s.mcExpiresAt));
  const mcUuid = normalizeMcUuid(s.mcUuid);
  if (mcUuid) acc.mcUuid = mcUuid;
  const xuid = String(s.xuid || '');
  if (/^\d{1,32}$/.test(xuid)) acc.xuid = xuid;
  if (s.nick) {
    const nk = normalizeAccountNick(s.nick);
    const dup = settings.accounts.some((a) => a.id !== acc.id && a.nick.toLowerCase() === nk.toLowerCase());
    // Если официальный ник совпал с локальным аккаунтом, ник не меняем, но сессию сохраняем.
    if (/^[A-Za-z0-9_]{3,16}$/.test(nk) && !dup) acc.nick = nk;
  }
  acc.lastLoginAt = Date.now();
  if (settings.activeAccountId === acc.id) settings.nickname = acc.nick;
  save();
  return publicAccount(acc);
}

function addAccount(rawNick, opts = {}) {
  const nick = String(rawNick || '').trim();
  const login = String((opts && opts.login) || '').trim().slice(0, 64);
  const password = String((opts && opts.password) || '');
  if (login && !/^[\x21-\x7E]{1,64}$/.test(login)) {
    throw new Error('Логин — от 1 до 64 латинских символов без пробелов (можно оставить пустым)');
  }
  if (password.length > 128) throw new Error('Слишком длинный пароль (максимум 128 символов)');
  if (!nick) throw new Error('Введите никнейм');
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) {
    throw new Error('Никнейм должен быть от 3 до 16 символов: латинские буквы, цифры и «_»');
  }
  if (ensureAccounts()) save();
  if (settings.accounts.some((a) => a.nick.toLowerCase() === nick.toLowerCase())) {
    throw new Error(`Аккаунт с ником «${nick}» уже есть в списке`);
  }
  if (settings.accounts.length >= 20) throw new Error('Достигнут предел: не больше 20 аккаунтов');
  const acc = { id: newAccountId(), type: 'offline', nick, createdAt: Date.now() };
  if (login) acc.login = login;
  if (password) acc.pass = encodeSecret(password);
  settings.accounts.push(acc);
  settings.activeAccountId = acc.id;
  settings.nickname = nick;
  save();
  return listAccounts();
}

/**
 * Добавляет офлайн-аккаунт при переносе из другого лаунчера, НЕ переключая активный аккаунт.
 * Возвращает { added, id?, nick, reason? }.
 */
function importOfflineAccount(rawNick) {
  const nick = String(rawNick || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) return { added: false, nick, reason: 'invalid' };
  if (ensureAccounts()) save();
  if (settings.accounts.some((a) => a.nick.toLowerCase() === nick.toLowerCase())) {
    return { added: false, nick, reason: 'exists' };
  }
  if (settings.accounts.length >= 20) return { added: false, nick, reason: 'limit' };
  const acc = { id: newAccountId(), type: 'offline', nick, createdAt: Date.now() };
  settings.accounts.push(acc);
  save();
  return { added: true, id: acc.id, nick: acc.nick };
}

function switchAccount(id) {
  if (ensureAccounts()) save();
  const acc = settings.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('Аккаунт не найден — возможно, он уже удалён');
  if (settings.activeAccountId !== acc.id || settings.nickname !== acc.nick) {
    settings.activeAccountId = acc.id;
    settings.nickname = acc.nick;
    save();
  }
  return listAccounts();
}

function removeAccount(id) {
  if (ensureAccounts()) save();
  const acc = settings.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('Аккаунт не найден — возможно, он уже удалён');
  if (settings.accounts.length <= 1) throw new Error('Нельзя удалить единственный аккаунт — останьтесь хотя бы с одним');
  settings.accounts = settings.accounts.filter((a) => a.id !== id);
  if (settings.activeAccountId === id) {
    const next = settings.accounts[0];
    settings.activeAccountId = next.id;
    settings.nickname = next.nick;
  }
  save();
  return listAccounts();
}

function offlineUuid(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = h.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function findJavaExe(root, maxDepth = 6) {
  if (!fs.existsSync(root)) return null;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === 'java.exe') return full;
      if (e.isDirectory() && depth < maxDepth && e.name.toLowerCase() !== 'jre' && e.name.toLowerCase() !== 'conf') {
        stack.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return null;
}

/** Строка версии Java («1.8.0_401», «21.0.13») → мажорная версия (8, 21). */
function parseJavaMajor(ver) {
  const s = String(ver || '').trim();
  const m = /^(\d+)(?:\.(\d+))?/.exec(s);
  if (!m) return 0;
  const a = Number(m[1]);
  if (a === 1) return Number(m[2]) || 0;
  return a || 0;
}

/** Какая Java нужна для версии Minecraft: { major } — строго эта, { min } — не ниже, или null. */
function javaRequirement(mcVersion) {
  const s = String(mcVersion || '').trim();
  if (!s || s === '?') return null;
  let m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(s);
  if (m) {
    const major = Number(m[1]);
    const minor = Number(m[2]);
    const patch = Number(m[3]) || 0;
    if (major > 1) return { min: 21 }; // новая нумерация (26.x и т.п.)
    if (major === 1) {
      if (minor > 20 || (minor === 20 && patch >= 5)) return { min: 21 }; // 1.20.5+
      if (minor >= 18) return { min: 17 }; // 1.18–1.20.4
      if (minor === 17) return { min: 16 }; // 1.17
      return { major: 8 }; // 1.16.5 и старше (в т.ч. Forge 1.12.2) — только Java 8
    }
  }
  m = /^(\d{2})w(\d{2})[a-z]$/i.exec(s);
  if (m) {
    const year = Number(m[1]);
    if (year >= 24) return { min: 21 };
    if (year >= 21) return { min: 16 };
    return { major: 8 };
  }
  return null;
}

function getJavaVersion(javaExe) {
  if (!javaExe) return '';
  if (javaCache.has(javaExe)) return javaCache.get(javaExe);
  let probeExe = javaExe;
  // javaw.exe не пишет в консоль/пайпы — версию узнаём у соседнего java.exe
  if (/javaw\.exe$/i.test(probeExe)) {
    const sibling = path.join(path.dirname(probeExe), 'java.exe');
    try { if (fs.existsSync(sibling)) probeExe = sibling; } catch {}
  }
  let version = '';
  try {
    const res = spawnSync(probeExe, ['-version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8000,
      windowsHide: true,
    });
    const text = `${(res && res.stderr) || ''}\n${(res && res.stdout) || ''}`;
    const line = text.split(/\r?\n/).find((l) => /version/i.test(l)) || '';
    const m = /version\s+"?([^"\s]+)"?/i.exec(line);
    version = m ? m[1] : line.replace(/^.*version\s+/, '').replace(/"/g, '').trim();
  } catch {
    version = '';
  }
  javaCache.set(javaExe, version);
  return version;
}

function findJavaCandidates(mcDir) {
  const out = [];
  const seen = new Set();
  const add = (exe, source) => {
    if (!exe) return;
    try {
      if (!fs.existsSync(exe) || !fs.statSync(exe).isFile()) return;
    } catch { return; }
    const key = path.resolve(exe).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: exe, source });
  };
  // Встроенные рантаймы Mojang: java-runtime-delta (21), java-runtime-gamma (17), jre-legacy (8) и т.д.
  const rt = mcDir ? path.join(mcDir, 'runtime') : '';
  if (rt) {
    let names = [];
    try { names = fs.readdirSync(rt, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch {}
    for (const name of names) {
      const exe = findJavaExe(path.join(rt, name));
      if (exe) add(exe, 'bundled');
    }
  }
  // Системные Java (Adoptium, Oracle, Microsoft, Liberica/BellSoft, Zulu, Corretto, JAVA_HOME)
  const roots = [
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Adoptium',
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\BellSoft',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\Amazon Corretto',
    'C:\\Program Files (x86)\\Java',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium') : '',
    process.env.JAVA_HOME,
  ].filter(Boolean);
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root).map((d) => path.join(root, d)); } catch { continue; }
    for (const d of dirs) {
      const exe = path.join(d, 'bin', 'java.exe');
      if (fs.existsSync(exe)) add(exe, 'system');
    }
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    add(path.join(dir, 'java.exe'), 'system');
  }
  return out;
}

/**
 * Подбор Java под версию Minecraft.
 *  - 1.16.5 и старше (включая Forge 1.12.2): только Java 8 — на Java 9+ старый launchwrapper падает;
 *  - 1.17: 16+, 1.18–1.20.4: 17+, 1.20.5+: 21+;
 *  - явно выбранная в настройках Java используется, если подходит; если нет, а на ПК есть подходящая — берётся она.
 */
function detectJava(mcDir, custom, mcVersion) {
  const req = javaRequirement(mcVersion);
  const candidates = [];
  if (custom && fs.existsSync(custom)) candidates.push({ path: custom, source: 'custom' });
  for (const c of findJavaCandidates(mcDir)) candidates.push(c);
  const list = candidates.map((c) => {
    const version = getJavaVersion(c.path);
    const major = parseJavaMajor(version);
    const compatible = !req || (req.major ? major === req.major : major >= req.min);
    return {
      path: c.path, version, major, source: c.source, ok: true, compatible,
      required: req ? (req.major || req.min) : 0,
    };
  });
  const good = list.filter((j) => j.compatible);
  if (good.length) {
    const rank = { custom: 0, bundled: 1, system: 2 };
    good.sort((a, b) => {
      // для «не ниже N» предпочитаем минимально подходящую (17 для 1.18, а не 21), затем встроенную/выбранную
      if (req && req.min && a.major !== b.major) return a.major - b.major;
      return (rank[a.source] ?? 9) - (rank[b.source] ?? 9);
    });
    return good[0];
  }
  if (list.length) return list[0];
  return { path: '', version: '', major: 0, source: 'none', ok: false, compatible: false, required: req ? (req.major || req.min) : 0 };
}

function load() {
  const p = getPaths();
  const saved = readJson(p.settingsFile, {}) || {};
  settings = { ...DEFAULTS, ...saved };
  let changed = false;

  const totalMb = Math.floor(os.totalmem() / 1048576);
  if (!settings.mcDir || !fs.existsSync(settings.mcDir)) {
    const detected = detectMcDir();
    if (detected !== settings.mcDir) { settings.mcDir = detected; changed = true; }
  }
  const versions = listVersions(settings.mcDir);
  if (!settings.versionId || !versions.includes(settings.versionId)) {
    const detected = detectVersionId(settings.mcDir);
    if (detected !== settings.versionId) { settings.versionId = detected; changed = true; }
  }
  if (!settings.nickname) {
    settings.nickname = detectNickname(settings.mcDir);
    changed = true;
  }
  if (!settings.ramMb) {
    settings.ramMb = defaultRamMb();
    changed = true;
  }
  settings.ramMb = Math.max(1024, Math.min(settings.ramMb, Math.max(2048, totalMb - 2048)));
  if (ensureAccounts()) changed = true;
  if (changed) save();
  return settings;
}

function save() {
  writeJson(getPaths().settingsFile, settings);
}

function getSettings() {
  return settings;
}

function updateSettings(patch) {
  const clean = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (patch[k] !== undefined) clean[k] = patch[k];
  }
  // Аккаунты меняются только через addAccount/switchAccount/removeAccount
  delete clean.accounts;
  delete clean.activeAccountId;
  if (clean.ramMb !== undefined) {
    const totalMb = Math.floor(os.totalmem() / 1048576);
    clean.ramMb = Math.max(1024, Math.min(Number(clean.ramMb) || 4096, Math.max(2048, totalMb - 2048)));
  }
  if (clean.nickname !== undefined) clean.nickname = String(clean.nickname).trim().slice(0, 32) || 'Player';
  if (clean.boostThreads !== undefined) clean.boostThreads = Math.max(0, Math.min(32, Number(clean.boostThreads) || 0));
  if (clean.uiTheme !== undefined) clean.uiTheme = UI_THEMES.includes(clean.uiTheme) ? clean.uiTheme : 'dodge';
  if (clean.uiAccent !== undefined) {
    const v = String(clean.uiAccent || '').trim().toLowerCase();
    clean.uiAccent = /^#[0-9a-f]{6}$/.test(v) ? v : '';
  }
  if (clean.uiGlass !== undefined) clean.uiGlass = Math.max(35, Math.min(100, Math.round(Number(clean.uiGlass) || 82)));
  if (clean.uiTransparentIcons !== undefined) clean.uiTransparentIcons = !!clean.uiTransparentIcons;
  if (clean.uiCompactSidebar !== undefined) clean.uiCompactSidebar = !!clean.uiCompactSidebar;
  if (clean.uiGlassHover !== undefined) clean.uiGlassHover = !!clean.uiGlassHover;
  if (clean.perfAutoRecord !== undefined) clean.perfAutoRecord = !!clean.perfAutoRecord;
  if (clean.opencodePromptDone !== undefined) clean.opencodePromptDone = !!clean.opencodePromptDone;
  if (clean.serverPort !== undefined) clean.serverPort = Math.max(1024, Math.min(65535, Math.round(Number(clean.serverPort) || 25565)));
  if (clean.serverWorld !== undefined) clean.serverWorld = String(clean.serverWorld || '').slice(0, 200);
  if (clean.serverMemMb !== undefined) clean.serverMemMb = Math.max(0, Math.min(65536, Math.round(Number(clean.serverMemMb) || 0)));
  if (clean.radminNetwork !== undefined) clean.radminNetwork = String(clean.radminNetwork || '').trim().slice(0, 64);
  if (clean.autoUpdate !== undefined) clean.autoUpdate = !!clean.autoUpdate;
  if (clean.proxyEnabled !== undefined) clean.proxyEnabled = !!clean.proxyEnabled;
  if (clean.proxyUrl !== undefined) {
    const v = String(clean.proxyUrl || '').trim().slice(0, 300);
    clean.proxyUrl = v || DEFAULTS.proxyUrl;
  }
  if (clean.opencodeCli !== undefined) clean.opencodeCli = String(clean.opencodeCli || '');
  // Если ник меняют в настройках — переименовываем активный офлайн-аккаунт, чтобы список не расходился.
  // Официальный ник Майкрософт задаётся профилем Minecraft и здесь не меняется.
  if (clean.nickname !== undefined && Array.isArray(settings.accounts) && settings.accounts.length) {
    const acc = settings.accounts.find((a) => a.id === settings.activeAccountId);
    if (acc) {
      if (acc.type === 'microsoft') {
        clean.nickname = acc.nick;
      } else {
        const dup = settings.accounts.some((a) => a.id !== acc.id && a.nick.toLowerCase() === clean.nickname.toLowerCase());
        if (!dup) acc.nick = clean.nickname;
        else clean.nickname = acc.nick;
      }
    }
  }
  settings = { ...settings, ...clean };
  save();
  return settings;
}

/** Сведения о выбранной сборке (версии). */
function getInstanceInfo(versionIdOverride) {
  const mcDir = settings.mcDir;
  // Можно запросить конкретную сборку (например, ту, на которой запущен сервер), не меняя выбранную
  const versionId = versionIdOverride || settings.versionId;
  const instanceDir = versionId ? path.join(mcDir, 'versions', versionId) : '';
  const jsonPath = versionId ? path.join(instanceDir, versionId + '.json') : '';
  const info = {
    mcDir, versionId, instanceDir, jsonPath,
    versionJar: versionId ? path.join(instanceDir, versionId + '.jar') : '',
    exists: false,
    mcVersion: '?', loader: '?', loaderVersion: '',
    type: 'release',
    java: { path: '', version: '', source: 'none', ok: false },
    versions: listVersions(mcDir),
    nickname: settings.nickname,
    offlineUuid: offlineUuid(settings.nickname || 'Player'),
  };
  if (!jsonPath || !fs.existsSync(jsonPath)) {
    info.java = detectJava(mcDir, settings.javaPath, '');
    return info;
  }
  try {
    const vj = readJson(jsonPath, null);
    info.exists = !!vj;
    info.type = vj.type || 'release';
    info.mainClass = vj.mainClass || '';
    const game = Array.isArray(vj.arguments?.game) ? vj.arguments.game : [];
    const flat = [];
    for (const a of game) {
      if (typeof a === 'string') flat.push(a);
      else if (a && Array.isArray(a.values)) flat.push(...a.values);
      else if (a && Array.isArray(a.value)) flat.push(...a.value);
      else if (a && typeof a.value === 'string') flat.push(a.value);
    }
    const valAfter = (flag) => {
      const i = flat.indexOf(flag);
      return i >= 0 ? flat[i + 1] : '';
    };
    // Метка самодостаточных сборок, установленных через выбор ядра (Fabric/Forge/NeoForge)
    const mark = vj.kotomarh && typeof vj.kotomarh === 'object' ? vj.kotomarh : null;
    const markLoader = mark ? String(mark.loader || '').toLowerCase() : '';
    const mainClass = String(info.mainClass || '');
    const libs = Array.isArray(vj.libraries) ? vj.libraries.map((l) => String((l && l.name) || '')) : [];
    const libsText = libs.join(' ');
    const nf = valAfter('--fml.neoForgeVersion');
    const fml = valAfter('--fml.fmlVersion');
    info.mcVersion = valAfter('--fml.mcVersion') || '?';
    // Fabric важнее аргументов Forge/NeoForge: у сборок, собранных поверх чужого
    // профиля или из стороннего лаунчера, в аргументах может остаться --fml.neoForgeVersion.
    const fabricMain = /fabric/i.test(mainClass);
    const fabricLib = /net\.fabricmc:/.test(libsText);
    const forgeMain = /forge/i.test(mainClass);
    const neoLib = /net\.neoforged:(neoforge|forge):/.test(libsText);
    const forgeLib = /net\.minecraftforge:forge:/.test(libsText);
    const fabricId = String(vj.id || '').match(/^fabric-loader-(.+)-[^-]+$/);
    const fabricLibVer = (libsText.match(/net\.fabricmc:fabric-loader:([^\s:]+)/) || [])[1] || '';
    if (markLoader === 'fabric' || fabricMain) {
      info.loader = 'Fabric';
      info.loaderVersion = (markLoader === 'fabric' && mark.loaderVersion) || (fabricId ? fabricId[1] : '') || fabricLibVer || fml || '';
    } else if (markLoader === 'neoforge' || neoLib) {
      info.loader = 'NeoForge';
      info.loaderVersion = (markLoader === 'neoforge' && mark.loaderVersion) || nf || '';
    } else if (markLoader === 'forge' || (forgeMain && !/neoforge/i.test(mainClass)) || forgeLib) {
      info.loader = 'Forge';
      info.loaderVersion = (markLoader === 'forge' && mark.loaderVersion) || fml || (libsText.match(/net\.minecraftforge:forge:([^\s:]+)/) || [])[1] || '';
    } else if (fabricLib) {
      // Библиотеки Fabric важнее оставшихся в аргументах --fml.neoForgeVersion от чужого профиля
      info.loader = 'Fabric';
      info.loaderVersion = (fabricId ? fabricId[1] : '') || fabricLibVer || fml || '';
    } else if (nf) {
      info.loader = 'NeoForge';
      info.loaderVersion = nf;
    } else {
      info.loader = 'Vanilla';
      // У копии ванильной версии со своим названием ядро — настоящая версия Minecraft из метки
      info.loaderVersion = (markLoader === 'vanilla' && mark.loaderVersion) || vj.id || '';
    }
    // У ванильных версий из официального манифеста нет --fml.mcVersion — берём версию из JSON
    if (!info.mcVersion || info.mcVersion === '?') {
      info.mcVersion = (mark && mark.mcVersion) || vj.inheritsFrom || (info.loader === 'Vanilla' ? (vj.id || '?') : '?');
    }
  } catch (e) {
    info.error = e.message;
  }
  info.java = detectJava(mcDir, settings.javaPath, info.mcVersion);
  return info;
}

function loadVersionJson() {
  const info = getInstanceInfo();
  if (!info.exists) throw new Error('Не найден JSON версии: ' + info.jsonPath);
  return readJson(info.jsonPath, null);
}

function setJavaPath(p) {
  javaCache.delete(p);
  return updateSettings({ javaPath: p || '' });
}

module.exports = {
  getPaths,
  load,
  save,
  getSettings,
  updateSettings,
  listAccounts,
  publicAccount,
  getAccountRaw,
  getActiveAccountRaw,
  addAccount,
  importOfflineAccount,
  addMicrosoftAccount,
  updateMicrosoftSession,
  switchAccount,
  removeAccount,
  getInstanceInfo,
  loadVersionJson,
  detectJava,
  javaRequirement,
  parseJavaMajor,
  detectMcDir,
  listVersions,
  detectNickname,
  detectVersionId,
  offlineUuid,
  getJavaVersion,
  defaultRamMb,
};
