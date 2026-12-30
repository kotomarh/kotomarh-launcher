'use strict';

/**
 * Социальная система лаунчера: постоянный ID пользователя, друзья по ID,
 * онлайн-статус, статистика, сообщения и обмен сборкой модов.
 *
 * Транспорт — публичный релей ntfy.sh (JSON-сообщения в топики, производные от ID):
 *   presence-топик: kotomarh1p<hex12>   (периодический «я онлайн + сборка + статистика»)
 *   inbox-топик:    kotomarh1i<hex12>   (личные сообщения, hello, запросы сборки)
 * ID — случайные 48 бит, поэтому топик нельзя угадать перебором ника, но это НЕ
 * приватный ключ: не публикуйте ID там, где не хотите получать сообщения.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const bus = require('./bus');
const settings = require('./settings');
const skins = require('./skins');
const profile = require('./profile');
const radmin = require('./radmin');
const { readJson, writeJson, ensureDir, hashFileSync, downloadToFile, nowStamp, UA, sleep } = require('./util');

const NTFY = 'https://ntfy.sh';
const TOPIC_P = 'kotomarh1p';
const TOPIC_I = 'kotomarh1i';
// ntfy.sh бесплатно пропускает ~250 сообщений в сутки на IP, поэтому «я онлайн»
// шлём редко (раз в 9 минут), а запас на потерю пакетов держим большим (25 минут).
// Раньше heartbeat шёл раз в минуту и к вечеру упирался в лимит — человек «пропадал» из онлайна.
const ONLINE_MS = 25 * 60 * 1000;  // 25 мин: heartbeat раз в 9 минут + запас
const PRESENCE_EVERY = 9 * 60 * 1000; // heartbeat «я онлайн»
const STREAM_WATCHDOG_MS = 180000; // стрим молчит дольше 3 мин — переподключаем
const STREAM_RETRY_MIN = 3000;
const STREAM_RETRY_MAX = 30000;
const DAY_PRESENCE_LIMIT = 190;    // сколько сообщений в сутки максимум тратим на плановый heartbeat
const DAY_MSG_LIMIT = 230;         // общий безопасный предел (реальный лимит ntfy.sh ~250/сутки на IP)
const FORCE_MIN_GAP = 6000;        // принудительные публикации не чаще раза в 6 секунд (пачка событий запуска игры схлопывается в одну)
const FALLBACK_POLL_EVERY = 40000; // если потоковый стрим не подключён — опрашиваем presence/инбокс сами
const CHUNK = 2400;
const MAX_CHAT = 500;
const BIO_MAX = 140;
const MSG_MAX = 1500;

const relayNote = 'Друзья, статусы и сообщения идут через публичный релей ntfy.sh. ID — случайный адрес вашего лаунчера (не приватный ключ): передавайте его только тем, кого хотите видеть в друзьях.';

let identity = null;
let state = null;
let initialized = false;
let timers = [];
let inboxBusy = false;
let presenceBusy = false;
let lastInboxAt = 0;
let lastPresencePollAt = 0;
let seen = new Map(); // id сообщения ntfy → время
let gameStatus = { running: false, lanPort: 0, startedAt: 0 };
// Сервер для друзей: работает ли выделенный сервер, мир, порт, игроки
let serverStatus = { running: false, port: 0, world: '', players: 0, maxPlayers: 0, upnp: false, build: null };
let publicIp = '';
let publicIpAt = 0;
let publicIpBusy = false;
let publishSoonTimer = null;
let publishSoonForce = false;
let lastForcePublishAt = 0;
let lastPublishOkAt = 0;
let lastPublishError = '';
let lastPublishErrorAt = 0;
let relayQuotaUntil = 0;
let streamConnected = false;
// Хуки для модуля групп: дополнительные топики в общем стриме и обработчики входящих.
const extraHooks = { extraTopics: null, onExtraMessage: null, onInboxExtra: null };
function setHooks(h) {
  if (!h || typeof h !== 'object') return;
  for (const k of ['extraTopics', 'onExtraMessage', 'onInboxExtra']) {
    if (typeof h[k] === 'function' || h[k] === null) extraHooks[k] = h[k];
  }
}
const signature = new Map(); // friendId → строка для отслеживания изменений
let streamAbort = null;
let streamTopics = '';
let streamRetryTimer = null;
let streamBackoff = STREAM_RETRY_MIN;
let streamToken = 0;
// Поколение данных аккаунта: увеличивается при переключении/остановке соцсети.
// Асинхронные операции, начатые для прошлого аккаунта, после await видят чужое поколение
// и прекращают работу, не трогая состояние нового аккаунта.
let accountEpoch = 0;
let streamStartedAt = 0;
let streamLastDataAt = 0;
let streamLineBuf = '';
let streamCursor = 0; // unix-секунда, с которой продолжать чтение после переподключения
const pendingReq = new Map(); // reqId → { parts, total, at, resolve, reject, timer }
const headCache = new Map(); // friendId → { nick, dataUrl }
const buildCache = { files: {}, sig: '' };
let reqSeq = 0;

/* ---------------- пути и состояние ---------------- */

let activeAccountKey = '';

function root() {
  return ensureDir(path.join(settings.getPaths().userData, 'social'));
}

/** Ключ активного игрового аккаунта: у каждого аккаунта свой социальный ID и свои данные. */
function resolveAccountKey() {
  try {
    const s = settings.getSettings() || {};
    let id = String(s.activeAccountId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) {
      const accs = Array.isArray(s.accounts) ? s.accounts : [];
      const act = accs.find((a) => a && a.id === s.activeAccountId) || accs[0];
      id = act && /^[A-Za-z0-9_-]{1,40}$/.test(String(act.id)) ? String(act.id) : '';
    }
    if (id) return id;
    const nick = String(s.nickname || 'player').replace(/[^A-Za-z0-9_]/g, '').slice(0, 24) || 'player';
    return 'nick-' + nick.toLowerCase();
  } catch { return 'default'; }
}

/** Один раз переносит старые общие файлы (до мультиаккаунта) в папку первого аккаунта. */
function migrateLegacySocial(dir) {
  try {
    for (const name of ['identity.json', 'state.json']) {
      const src = path.join(root(), name);
      const dst = path.join(dir, name);
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.renameSync(src, dst);
    }
  } catch {}
}

/** Папка социальных данных текущего аккаунта: ID, друзья, чаты, статистика — у каждого свои. */
function accountDir() {
  const key = activeAccountKey || (activeAccountKey = resolveAccountKey());
  const dir = ensureDir(path.join(root(), 'accounts', key));
  migrateLegacySocial(dir);
  return dir;
}
function identityFile() { return path.join(accountDir(), 'identity.json'); }
function stateFile() { return path.join(accountDir(), 'state.json'); }
function headsDir() { return ensureDir(path.join(root(), 'heads')); }
function buildCacheFile() { return path.join(root(), 'build-cache.json'); }

function formatId(hex) {
  const h = String(hex || '').toUpperCase();
  return `KM-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
}
/** Принимает «KM-XXXX-XXXX-XXXX» или просто 12 hex-символов; возвращает формат ID или null. */
function normalizeId(input) {
  let raw = String(input || '').trim().toUpperCase().replace(/^KM[\s\-_:]*/, '');
  raw = raw.replace(/[^0-9A-F]/g, '');
  if (raw.length !== 12) return null;
  return formatId(raw);
}
function topicKey(id) {
  return String(id || '').toUpperCase().replace(/[^0-9A-F]/g, '');
}

function loadIdentity() {
  let data = readJson(identityFile(), null);
  if (!data || !normalizeId(data.id)) {
    const hex = crypto.randomBytes(6).toString('hex');
    data = { id: formatId(hex), createdAt: Date.now() };
    writeJson(identityFile(), data);
  }
  return data;
}

function defaultState() {
  return {
    version: 1,
    bio: '',
    friends: [], // { id, nick, addedAt, profile, lastSeen, headNick }
    stats: { totalSec: 0, sessions: 0, byVersion: {} },
    activeSession: null,
    chats: {},
    unread: {},
    bundles: {},
    seen: [], // [[id, time], ...]
    dayKey: '', // день (локальная дата), к которому относится dayMsgs
    dayMsgs: 0, // сколько сообщений отправлено через релей за этот день
  };
}

function loadState() {
  const raw = readJson(stateFile(), null);
  const s = defaultState();
  if (raw && typeof raw === 'object') {
    if (typeof raw.bio === 'string') s.bio = raw.bio.slice(0, BIO_MAX);
    if (Array.isArray(raw.friends)) {
      s.friends = raw.friends.filter((f) => f && normalizeId(f.id)).map((f) => ({
        id: normalizeId(f.id),
        nick: typeof f.nick === 'string' ? f.nick : '',
        addedAt: f.addedAt || Date.now(),
        profile: f.profile && typeof f.profile === 'object' ? f.profile : null,
        lastSeen: f.lastSeen || 0,
        headNick: f.headNick || '',
      }));
    }
    if (raw.stats && typeof raw.stats === 'object') {
      s.stats.totalSec = Math.max(0, Number(raw.stats.totalSec) || 0);
      s.stats.sessions = Math.max(0, Number(raw.stats.sessions) || 0);
      s.stats.byVersion = raw.stats.byVersion && typeof raw.stats.byVersion === 'object' ? raw.stats.byVersion : {};
    }
    s.activeSession = raw.activeSession && raw.activeSession.startedAt ? raw.activeSession : null;
    s.chats = raw.chats && typeof raw.chats === 'object' ? raw.chats : {};
    s.unread = raw.unread && typeof raw.unread === 'object' ? raw.unread : {};
    s.bundles = raw.bundles && typeof raw.bundles === 'object' ? raw.bundles : {};
    s.seen = Array.isArray(raw.seen) ? raw.seen.filter((x) => Array.isArray(x) && x[0]) : [];
    s.dayKey = typeof raw.dayKey === 'string' ? raw.dayKey : '';
    s.dayMsgs = Math.max(0, Number(raw.dayMsgs) || 0);
  }
  return s;
}

function save() {
  try {
    // Храним только последние 400 id сообщений
    if (state.seen.length > 400) state.seen = state.seen.slice(-400);
    writeJson(stateFile(), state);
  } catch {}
}

function markSeen(id) {
  if (!id) return false;
  if (seen.has(id)) return false;
  seen.set(id, Date.now());
  state.seen.push([id, Date.now()]);
  return true;
}

/* ---------------- сеть ---------------- */

function fetchWithTimeout(url, opts = {}, ms = 9000) {
  const o = { ...opts };
  if (!o.signal) o.signal = AbortSignal.timeout(ms);
  if (!o.headers) o.headers = {};
  if (!o.headers['User-Agent']) o.headers['User-Agent'] = UA;
  return fetch(url, o);
}

function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Сколько сообщений уже отправлено через релей сегодня (сбрасывается в полночь). */
function dayMsgsUsed() {
  if (!state) return 0;
  const k = todayKey();
  if (state.dayKey !== k) {
    state.dayKey = k;
    state.dayMsgs = 0;
    save();
  }
  return Number(state.dayMsgs) || 0;
}

/** Понятная ошибка HTTP от ntfy.sh: лимиты публичного релея объясняем по-русски. */
function relayHttpError(res, txt) {
  let obj = null;
  try { obj = JSON.parse(txt); } catch {}
  const code = obj && Number(obj.code);
  let msg = `Релей вернул ошибку ${res.status}${txt ? ': ' + txt.slice(0, 120) : ''}`;
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after')) || 0;
    if (code === 42908 || /daily message quota|daily limit/i.test(txt)) {
      msg = 'Суточный лимит сообщений публичного релея ntfy.sh исчерпан (бесплатно — около 250 сообщений в сутки на IP).';
      if (retry > 0) {
        const d = new Date(Date.now() + retry * 1000);
        const p = (n) => String(n).padStart(2, '0');
        msg += ` Лимит сбросится примерно в ${p(d.getHours())}:${p(d.getMinutes())} (${p(d.getDate())}.${p(d.getMonth() + 1)}).`;
      } else {
        msg += ' Соцфункции заработают после сброса лимита (обычно в полночь по UTC).';
      }
    } else if (code === 42901 || /too many requests/i.test(txt)) {
      msg = 'Слишком много запросов к ntfy.sh подряд — подождите несколько секунд и повторите.';
    }
  }
  const err = new Error(msg);
  err.status = res.status;
  if (code) err.relayCode = code;
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after')) || 0;
    const nextUtcMidnight = Math.ceil((Math.floor(Date.now() / 86400000) + 1) * 86400 - Date.now() / 1000);
    if (code === 42908 || /daily message quota|daily limit/i.test(txt)) err.retryAfterSec = retry > 0 ? retry : nextUtcMidnight;
    else if (retry > 0) err.retryAfterSec = retry;
  }
  return err;
}

async function publish(topic, payload, opts = {}) {
  const epoch = accountEpoch;
  const res = await fetchWithTimeout(`${NTFY}/${topic}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: JSON.stringify(payload),
  }, Number(opts.timeout) || 8000);
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const err = relayHttpError(res, txt);
    if (err.retryAfterSec) {
      relayQuotaUntil = Math.max(relayQuotaUntil, Date.now() + Math.max(10, Number(err.retryAfterSec) || 0) * 1000);
    }
    throw err;
  }
  try { await res.arrayBuffer(); } catch {}
  if (!opts.noCount && state && epoch === accountEpoch) {
    const k = todayKey();
    if (state.dayKey !== k) { state.dayKey = k; state.dayMsgs = 0; }
    state.dayMsgs = (Number(state.dayMsgs) || 0) + 1;
    save();
  }
  return true;
}

function inboxTopic(id) { return TOPIC_I + topicKey(id); }
function presenceTopic(id) { return TOPIC_P + topicKey(id); }

function parseNdjson(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s[0] !== '{') continue;
    try {
      const obj = JSON.parse(s);
      if (obj && obj.event === 'message' && typeof obj.message === 'string') out.push(obj);
    } catch {}
  }
  return out;
}

async function pollTopicList(topics, sinceSec) {
  const url = `${NTFY}/${topics}/json?poll=1&since=${sinceSec}`;
  const res = await fetchWithTimeout(url, {}, 9000);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  return parseNdjson(text);
}

/* ---------------- потоковая подписка на ntfy (один GET-стрим вместо опроса) ---------------- */

function wantedStreamTopics() {
  if (!identity || !state) return '';
  const list = [inboxTopic(identity.id)];
  for (const f of state.friends) {
    if (f && f.id && f.id !== identity.id) list.push(presenceTopic(f.id));
  }
  if (extraHooks.extraTopics) {
    try {
      for (const t of extraHooks.extraTopics() || []) if (t) list.push(String(t));
    } catch {}
  }
  return list.join(',');
}

function scheduleStream(ms) {
  if (!initialized) return;
  if (streamRetryTimer) { try { clearTimeout(streamRetryTimer); } catch {} }
  streamRetryTimer = setTimeout(() => {
    streamRetryTimer = null;
    streamLoop().catch(() => {});
  }, Math.max(0, Number(ms) || 0));
  if (streamRetryTimer.unref) streamRetryTimer.unref();
}

/** Перезапустить стрим (сменился список друзей или стрим завис). */
function kickStream(ms = 80) {
  if (!initialized) return;
  streamToken++;
  if (streamAbort) { try { streamAbort.abort(); } catch {} streamAbort = null; }
  streamTopics = '';
  scheduleStream(ms);
}

async function streamLoop() {
  if (!initialized) return;
  const topics = wantedStreamTopics();
  if (!topics) return;
  const token = ++streamToken;
  const epoch = accountEpoch;
  const ctrl = new AbortController();
  streamAbort = ctrl;
  streamTopics = topics;
  const startedAt = Date.now();
  streamStartedAt = startedAt;
  streamLineBuf = '';
  let connected = false;
  let status = 0;
  let retryDelay = streamBackoff;
  const nowSec = Math.floor(Date.now() / 1000);
  const base = streamCursor ? Math.min(streamCursor, nowSec) : nowSec - 45;
  const since = Math.max(nowSec - 6 * 3600, base);
  try {
    const res = await fetch(`${NTFY}/${topics}/json?since=${since}`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'application/x-ndjson' },
    });
    if (!res.ok) {
      status = res.status;
      const txt = await res.text().catch(() => '');
      throw relayHttpError(res, txt);
    }
    if (!res.body) throw new Error('Пустой ответ релея');
    connected = true;
    if (token === streamToken && epoch === accountEpoch) streamConnected = true;
    streamLastDataAt = Date.now();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (token !== streamToken || epoch !== accountEpoch) { try { reader.cancel(); } catch {} return; }
      if (chunk.done) break;
      streamLastDataAt = Date.now();
      streamLineBuf += dec.decode(chunk.value, { stream: true });
      let nl;
      while ((nl = streamLineBuf.indexOf('\n')) >= 0) {
        const line = streamLineBuf.slice(0, nl).trim();
        streamLineBuf = streamLineBuf.slice(nl + 1);
        if (!line || line[0] !== '{') continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj && obj.event === 'message') await handleStreamMessage(obj);
      }
      if (streamLineBuf.length > 262144) streamLineBuf = '';
    }
  } catch (e) {
    if (e && e.status) status = e.status;
  }
  // Если этот цикл уже заменён kickStream или аккаунт переключён — ничего не делаем
  if (token !== streamToken || epoch !== accountEpoch) return;
  streamConnected = false;
  streamAbort = null;
  streamTopics = '';
  if (!initialized) return;
  const lived = Date.now() - startedAt;
  if (connected && lived > 15000) {
    streamBackoff = STREAM_RETRY_MIN;
    retryDelay = STREAM_RETRY_MIN;
  }
  if (status === 429) retryDelay = Math.max(retryDelay, 15000);
  scheduleStream(retryDelay);
  streamBackoff = Math.min(STREAM_RETRY_MAX, Math.max(STREAM_RETRY_MIN, retryDelay * 1.8));
}

async function handleStreamMessage(obj) {
  if (!obj || obj.event !== 'message' || typeof obj.message !== 'string') return;
  const epoch = accountEpoch;
  const myId = initialized && identity ? identity.id : '';
  if (!myId) return;
  try {
    const t = Number(obj.time);
    if (t) {
      const sec = t > 1e12 ? Math.floor(t / 1000) : t;
      streamCursor = Math.max(streamCursor, sec + 1);
    }
    if (obj.topic === inboxTopic(myId)) {
      await handleInbox(obj);
      // Пока обрабатывали входящее, могли переключить аккаунт — новый не трогаем
      if (epoch !== accountEpoch || !initialized || !identity || identity.id !== myId) return;
      // Появился новый друг (взаимное hello) — переподключаемся, чтобы слушать его presence-топик
      if (wantedStreamTopics() !== streamTopics) kickStream(80);
      return;
    }
    if (!String(obj.topic || '').startsWith(TOPIC_P)) {
      // Сообщения групп (топики kotomarh1g…)
      if (!extraHooks.onExtraMessage) return;
      if (obj.id && seen.has(obj.id)) return;
      let gp;
      try { gp = JSON.parse(obj.message); } catch { return; }
      if (!gp || typeof gp !== 'object') return;
      try { await extraHooks.onExtraMessage(String(obj.topic || ''), gp, obj); } catch {}
      return;
    }
    if (obj.id && seen.has(obj.id)) return;
    let p;
    try { p = JSON.parse(obj.message); } catch { return; }
    if (!p || typeof p !== 'object') return;
    const res = applyPresencePayload(p, obj.id || '');
    if (res.fromId) {
      save();
      if (res.changed) bus.emit('social:event', { type: 'presence', id: res.fromId });
    }
  } catch {}
}

/* ---------------- IP и сеть ---------------- */

function getRadminIp() {
  try {
    const ad = radmin.adapterInfo();
    return ad && ad.ip ? String(ad.ip) : '';
  } catch {
    return '';
  }
}

/** Проверяет, что строка — корректный IPv4-адрес (для данных из сети). */
function cleanIpv4(v) {
  const s = String(v || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return '';
  return s.split('.').every((n) => Number(n) >= 0 && Number(n) <= 255) ? s : '';
}

function getLanIp() {
  try {
    const ifs = os.networkInterfaces();
    const cands = [];
    for (const name of Object.keys(ifs)) {
      for (const ni of ifs[name] || []) {
        if (ni.family !== 'IPv4' || ni.internal) continue;
        const a = ni.address;
        let score = 0;
        if (/^192\.168\./.test(a)) score = 3;
        else if (/^10\./.test(a)) score = 2;
        else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a)) score = 2;
        else score = 1;
        if (/^169\.254\./.test(a)) score = -1;
        cands.push({ a, score });
      }
    }
    cands.sort((x, y) => y.score - x.score);
    return cands.length ? cands[0].a : '';
  } catch {
    return '';
  }
}

async function refreshPublicIp() {
  if (publicIpBusy) return;
  if (publicIp && Date.now() - publicIpAt < 10 * 60 * 1000) return;
  publicIpBusy = true;
  try {
    const res = await fetchWithTimeout('https://api.ipify.org', {}, 5000);
    if (res.ok) {
      const txt = (await res.text()).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(txt)) { publicIp = txt; publicIpAt = Date.now(); }
    }
  } catch {}
  publicIpBusy = false;
}

/* ---------------- сборка: манифест модов ---------------- */

function sha1Of(file) {
  try { return hashFileSync(file, 'sha1'); } catch { return ''; }
}

function buildInfo(withManifest, infoArg) {
  const s = settings.getSettings();
  const info = infoArg || settings.getInstanceInfo();
  const nick = s.nickname || 'Player';
  const inst = info.instanceDir;
  const modsDir = inst ? path.join(inst, 'mods') : '';
  const manifest = [];
  let modsHash = '';
  if (modsDir && fs.existsSync(modsDir)) {
    let files = [];
    try { files = fs.readdirSync(modsDir).filter((f) => /\.jar$/i.test(f)).sort(); } catch {}
    if (buildCache.sig !== modsDir) {
      const disk = readJson(buildCacheFile(), null);
      buildCache.files = disk && disk.files && typeof disk.files === 'object' ? disk.files : {};
      buildCache.sig = modsDir;
    }
    let cacheDirty = false;
    const nextCache = {};
    for (const f of files) {
      const full = path.join(modsDir, f);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      const key = st.size + ':' + Math.round(st.mtimeMs);
      let ent = buildCache.files[f];
      let sha1;
      if (ent && ent.key === key) sha1 = ent.sha1;
      else {
        sha1 = sha1Of(full);
        cacheDirty = true;
      }
      nextCache[f] = { key, sha1 };
      manifest.push({ file: f, sha1, size: st.size });
    }
    if (cacheDirty || Object.keys(nextCache).length !== Object.keys(buildCache.files).length) {
      buildCache.files = nextCache;
      try { writeJson(buildCacheFile(), { files: nextCache }); } catch {}
    }
    const h = crypto.createHash('sha1');
    for (const m of manifest) h.update(`${m.file}:${m.sha1}\n`);
    modsHash = h.digest('hex').slice(0, 12);
  }
  const out = {
    nick,
    buildName: info.versionId || '',
    mc: info.mcVersion || '',
    loader: info.loader || '',
    loaderVersion: info.loaderVersion || '',
    modsCount: manifest.length,
    modsHash,
    playing: !!gameStatus.running,
    lanPort: gameStatus.running ? (gameStatus.lanPort || 0) : 0,
  };
  if (withManifest) { out.mods = manifest; out.instanceDir = inst || ''; }
  return out;
}

/* ---------------- профиль, присутствие ---------------- */

/** Сведения о моём сервере для presence: друзья видят его, даже когда я не в игре. */
function serverPresence() {
  if (!serverStatus || !serverStatus.running) return { running: false };
  const bi = buildInfo(false);
  const sb = serverStatus.build || {};
  return {
    running: true,
    port: Number(serverStatus.port) || 0,
    world: String(serverStatus.world || '').slice(0, 80),
    players: Math.max(0, Number(serverStatus.players) || 0),
    maxPlayers: Math.max(0, Number(serverStatus.maxPlayers) || 0),
    upnp: !!serverStatus.upnp,
    build: {
      buildName: String(sb.buildName || bi.buildName || '').slice(0, 60),
      mc: String(sb.mc || bi.mc || '').slice(0, 30),
      loader: String(sb.loader || bi.loader || '').slice(0, 30),
      loaderVersion: String(sb.loaderVersion || bi.loaderVersion || '').slice(0, 40),
      // Отпечаток модов именно той сборки, на которой работает сервер (а не выбранной сейчас в лаунчере)
      modsCount: Number(sb.modsCount) || Number(bi.modsCount) || 0,
      modsHash: String(sb.modsHash || bi.modsHash || '').slice(0, 24),
    },
  };
}

function myPresence() {
  const build = buildInfo(false);
  return {
    t: 'presence',
    v: 1,
    from: { id: identity.id, nick: build.nick },
    at: Date.now(),
    bio: state.bio || '',
    stats: {
      totalSec: Math.round(state.stats.totalSec || 0),
      sessions: state.stats.sessions || 0,
      byVersion: state.stats.byVersion || {},
    },
    build: {
      buildName: build.buildName, mc: build.mc, loader: build.loader,
      loaderVersion: build.loaderVersion, modsCount: build.modsCount,
      modsHash: build.modsHash, playing: build.playing, lanPort: build.lanPort,
    },
    server: serverPresence(),
    lanIp: getLanIp(),
    publicIp: publicIp || '',
    // IP в Radmin VPN: по нему друг может подключиться к LAN-миру или серверу даже через CGNAT
    radminIp: getRadminIp(),
  };
}

function quotaWaitLeftMs() {
  return relayQuotaUntil > Date.now() ? relayQuotaUntil - Date.now() : 0;
}

async function publishPresence(opts = {}) {
  if (!identity || !state) return false;
  const epoch = accountEpoch;
  const myId = identity.id;
  // Если релей уже ответил «суточный лимит исчерпан», не долбим его впустую до сброса квоты.
  if (!opts.offline && quotaWaitLeftMs() > 0) return false;
  // Плановый heartbeat не тратит последние сообщения дневного лимита ntfy.sh;
  // важные изменения (force) и сообщение «вышел из игры» отправляются всегда.
  if (!opts.force && (dayMsgsUsed() >= DAY_PRESENCE_LIMIT || dayMsgsUsed() >= DAY_MSG_LIMIT)) return false;
  const payload = myPresence();
  if (opts.offline) payload.offline = true;
  try {
    if (!opts.offline) await refreshPublicIp();
    // Аккаунт успели сменить, пока узнавали IP — чужой профиль не отправляем.
    if (epoch !== accountEpoch || !identity || identity.id !== myId) return false;
    // Пока узнавали IP, мог истечь суточный лимит — перепроверяем перед отправкой.
    if (!opts.offline && quotaWaitLeftMs() > 0) return false;
    await publish(presenceTopic(myId), payload, { timeout: Number(opts.timeout) || 8000, noCount: !!opts.noCount });
    lastPublishOkAt = Date.now();
    lastPublishError = '';
    lastPublishErrorAt = 0;
    return true;
  } catch (e) {
    if (e && (e.relayCode === 42908 || (e.status === 429 && e.retryAfterSec))) {
      // Суточный лимит общий для чатов и статусов: запоминаем, когда релей снова оживёт.
      const until = Date.now() + Math.max(30, Number(e.retryAfterSec) || 0) * 1000;
      relayQuotaUntil = Math.max(relayQuotaUntil, until);
    }
    if (e && e.message) { lastPublishError = e.message; lastPublishErrorAt = Date.now(); }
    return false;
  }
}

function publishPresenceSoon(opts = {}) {
  const force = !!(opts && opts.force);
  // Важное событие (запуск игры, сервер, смена ника) не теряется, даже если
  // в этот момент уже запланирована отложенная публикация: поднимаем её до force.
  if (force) publishSoonForce = true;
  if (publishSoonTimer) return;
  const fire = () => {
    publishSoonTimer = null;
    const f = publishSoonForce;
    publishSoonForce = false;
    // Схлопываем частые force-события (запуск игры порождает несколько подряд),
    // чтобы не жечь лимит ntfy.sh пачкой одинаковых presence.
    if (f) {
      const wait = Math.max(0, FORCE_MIN_GAP - (Date.now() - lastForcePublishAt));
      if (wait > 0) {
        publishSoonForce = true;
        publishSoonTimer = setTimeout(fire, wait);
        if (publishSoonTimer.unref) publishSoonTimer.unref();
        return;
      }
      lastForcePublishAt = Date.now();
    }
    publishPresence({ force: f }).catch(() => {});
  };
  publishSoonTimer = setTimeout(fire, 350);
  if (publishSoonTimer.unref) publishSoonTimer.unref();
}

async function sendHello(toId) {
  const payload = { ...myPresence(), t: 'hello', at: Date.now() };
  delete payload.v;
  await publish(inboxTopic(toId), payload);
}

/* ---------------- учёт игровых сессий ---------------- */

function finishSession() {
  const a = state.activeSession;
  state.activeSession = null;
  if (!a || !a.startedAt) return;
  const sec = Math.max(0, Math.min(12 * 3600, Math.round((Date.now() - a.startedAt) / 1000)));
  if (sec < 5) return;
  state.stats.totalSec = (state.stats.totalSec || 0) + sec;
  const v = a.mcVersion || 'неизвестно';
  state.stats.byVersion = state.stats.byVersion || {};
  state.stats.byVersion[v] = (state.stats.byVersion[v] || 0) + sec;
  if (sec >= 30) state.stats.sessions = (state.stats.sessions || 0) + 1;
}

function syncGame(status) {
  if (!state) return;
  const running = !!(status && status.running);
  const prevLan = gameStatus.lanPort;
  const prevPlaying = gameStatus.running;
  gameStatus = { running, lanPort: running ? (Number(status.lanPort) || 0) : 0, startedAt: (status && status.startedAt) || 0 };
  let changed = false;
  if (running && !state.activeSession) {
    const info = settings.getInstanceInfo();
    state.activeSession = { startedAt: status.startedAt || Date.now(), mcVersion: info.mcVersion || '', buildName: info.versionId || '' };
    changed = true;
  } else if (!running && state.activeSession) {
    finishSession();
    changed = true;
  }
  if (changed) save();
  if (changed || prevLan !== gameStatus.lanPort || prevPlaying !== running) publishPresenceSoon({ force: true });
}

function onLan(port) {
  const p = Number(port) || 0;
  if (!p) return;
  gameStatus.lanPort = p;
  if (state) { save(); }
  publishPresenceSoon({ force: true });
}

/** Сервер запущен/остановлен/изменилось число игроков — сразу обновляем присутствие у друзей. */
function syncServer(status) {
  const s = status || {};
  const running = !!(s.running || s.phase === 'running');
  const sb = s.build && typeof s.build === 'object' ? s.build : {};
  const next = {
    running,
    port: running ? (Number(s.port) || 0) : 0,
    world: running ? String(s.world || '').slice(0, 80) : '',
    // server.getStatus() отдаёт список ников игроков, а готовое присутствие — уже число
    players: running ? (Array.isArray(s.players) ? s.players.length : Math.max(0, Number(s.players) || 0)) : 0,
    maxPlayers: running ? Math.max(0, Number(s.maxPlayers) || 0) : 0,
    upnp: !!(running && s.upnp && s.upnp.mapped),
    build: running ? {
      buildName: String(sb.buildName || '').slice(0, 60),
      mc: String(sb.mc || '').slice(0, 30),
      loader: String(sb.loader || '').slice(0, 30),
      loaderVersion: String(sb.loaderVersion || '').slice(0, 40),
      modsCount: Number(sb.modsCount) || 0,
      modsHash: String(sb.modsHash || '').slice(0, 24),
    } : null,
  };
  const prev = JSON.stringify(serverStatus);
  serverStatus = next;
  if (!initialized || !state) return;
  if (prev !== JSON.stringify(next)) publishPresenceSoon({ force: true });
}

/** Сменился игровой аккаунт (ник) — сразу сообщаем друзьям обновлённый профиль. */
function accountChanged() {
  if (!initialized) return;
  publishPresenceSoon({ force: true });
}

/* ---------------- друзья ---------------- */

function findFriend(id) {
  const nid = normalizeId(id);
  if (!nid) return null;
  return state.friends.find((f) => f.id === nid) || null;
}

function headDataUrl(id) {
  try {
    const f = path.join(headsDir(), `${topicKey(id)}.png`);
    if (!fs.existsSync(f)) return null;
    const st = fs.statSync(f);
    const ent = { nick: '', dataUrl: '', mtime: st.mtimeMs };
    const cached = headsCacheGet(topicKey(id));
    if (cached && cached.mtime === st.mtimeMs) return cached.dataUrl;
    const dataUrl = 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
    headsCacheSet(topicKey(id), { mtime: st.mtimeMs, dataUrl });
    return dataUrl;
  } catch { return null; }
}
const _headsCache = new Map();
function headsCacheGet(k) { return _headsCache.get(k) || null; }
function headsCacheSet(k, v) { _headsCache.set(k, v); }

async function ensureHead(f) {
  const nick = String(f.nick || '').trim();
  if (!nick || !skins.NICK_RE.test(nick)) return;
  const epoch = accountEpoch;
  const file = path.join(headsDir(), `${topicKey(f.id)}.png`);
  if (f.headNick === nick && fs.existsSync(file)) return;
  try {
    const prof = await skins.lookupProfile(nick);
    if (!prof || !prof.found || !prof.skinUrl) return;
    const res = await fetchWithTimeout(prof.skinUrl, {}, 12000);
    if (!res.ok) return;
    const buf = Buffer.from(await res.arrayBuffer());
    const norm = skins.normalizeSkinPng(buf);
    if (!norm || !norm.data) return;
    fs.writeFileSync(file, skins.renderHeadPng(norm.data));
    // Файл головы общий для всех аккаунтов, а состояние друга — только текущего
    if (epoch !== accountEpoch) return;
    _headsCache.delete(topicKey(f.id));
    f.headNick = nick;
    if (!state || !state.friends.includes(f)) return;
    save();
    bus.emit('social:event', { type: 'state' });
  } catch {}
}

function applyProfile(f, p) {
  if (!p || typeof p !== 'object') return;
  const from = p.from && typeof p.from === 'object' ? p.from : {};
  const prevSig = friendSig(f);
  const nick = typeof from.nick === 'string' ? from.nick.slice(0, 32) : (f.nick || '');
  if (nick) f.nick = nick;
  const b = p.build && typeof p.build === 'object' ? p.build : {};
  const st = p.stats && typeof p.stats === 'object' ? p.stats : {};
  const sv = p.server && typeof p.server === 'object' ? p.server : {};
  const svb = sv.build && typeof sv.build === 'object' ? sv.build : b;
  f.profile = {
    nick: f.nick,
    bio: typeof p.bio === 'string' ? p.bio.slice(0, BIO_MAX) : '',
    build: {
      buildName: String(b.buildName || '').slice(0, 60),
      mc: String(b.mc || '').slice(0, 30),
      loader: String(b.loader || '').slice(0, 30),
      loaderVersion: String(b.loaderVersion || '').slice(0, 40),
      modsCount: Number(b.modsCount) || 0,
      modsHash: String(b.modsHash || '').slice(0, 24),
      playing: !!b.playing,
      lanPort: Number(b.lanPort) || 0,
    },
    server: {
      running: !!sv.running,
      port: Number(sv.port) || 0,
      world: String(sv.world || '').slice(0, 80),
      players: Math.max(0, Number(sv.players) || 0),
      maxPlayers: Math.max(0, Number(sv.maxPlayers) || 0),
      upnp: !!sv.upnp,
      build: {
        buildName: String(svb.buildName || b.buildName || '').slice(0, 60),
        mc: String(svb.mc || b.mc || '').slice(0, 30),
        loader: String(svb.loader || b.loader || '').slice(0, 30),
        loaderVersion: String(svb.loaderVersion || b.loaderVersion || '').slice(0, 40),
        modsCount: Number(svb.modsCount !== undefined ? svb.modsCount : (b.modsCount || 0)) || 0,
        modsHash: String(svb.modsHash || b.modsHash || '').slice(0, 24),
      },
    },
    stats: {
      totalSec: Math.max(0, Number(st.totalSec) || 0),
      sessions: Math.max(0, Number(st.sessions) || 0),
      byVersion: st.byVersion && typeof st.byVersion === 'object' ? st.byVersion : {},
    },
    lanIp: cleanIpv4(p.lanIp),
    publicIp: cleanIpv4(p.publicIp),
    radminIp: cleanIpv4(p.radminIp),
    at: Date.now(),
  };
  f.lastSeen = Date.now();
  if (f.nick && f.headNick !== f.nick) ensureHead(f);
  return prevSig !== friendSig(f);
}

function friendSig(f) {
  const p = f.profile || {};
  const b = p.build || {};
  const s = p.server || {};
  const sb = s.build || {};
  return [f.nick, p.bio || '', b.playing ? 1 : 0, b.lanPort || 0, b.modsHash || '', b.mc || '', b.modsCount || 0, Math.round(p.stats ? (p.stats.totalSec || 0) / 60 : 0),
    s.running ? 1 : 0, s.port || 0, s.world || '', s.players || 0, s.upnp ? 1 : 0, sb.modsHash || '', sb.mc || '', p.lanIp || '', p.publicIp || '', p.radminIp || ''].join('|');
}

function friendOnline(f) {
  return !!(f.lastSeen && Date.now() - f.lastSeen < ONLINE_MS);
}

/** Применяет presence/hello одного друга. Возвращает { fromId, changed }. */
function applyPresencePayload(p, msgId) {
  if (!p || (p.t !== 'presence' && p.t !== 'hello')) return { fromId: '', changed: false };
  const fromId = normalizeId(p.from && p.from.id);
  if (!fromId || fromId === identity.id) return { fromId: '', changed: false };
  const f = findFriend(fromId);
  if (!f) return { fromId: '', changed: false };
  if (msgId) markSeen(msgId);
  if (p.offline) {
    // Друг корректно закрыл лаунчер: сразу показываем «не в сети», не дожидаясь таймаута
    const was = !!(f.lastSeen || (f.profile && f.profile.build && f.profile.build.playing) || (f.profile && f.profile.server && f.profile.server.running));
    f.lastSeen = 0;
    if (f.profile) {
      f.profile.build = { ...(f.profile.build || {}), playing: false, lanPort: 0 };
      f.profile.server = { ...(f.profile.server || {}), running: false, port: 0, players: 0 };
    }
    return { fromId, changed: was };
  }
  return { fromId, changed: applyProfile(f, p) };
}

/* ---------------- входящие сообщения ---------------- */

async function handleInbox(msg) {
  if (!msg || !identity || !state) return;
  // Входящее должно быть из инбокса ТЕКУЩЕГО аккаунта: чужие/устаревшие данные отбрасываем.
  if (msg.topic && msg.topic !== inboxTopic(identity.id)) return;
  const epoch = accountEpoch;
  const myId = identity.id;
  const id = msg.id || '';
  if (id && !markSeen(id)) return;
  let p;
  try { p = JSON.parse(msg.message); } catch { return; }
  if (!p || typeof p !== 'object' || !p.t) return;
  const from = p.from && typeof p.from === 'object' ? p.from : {};
  const fromId = normalizeId(from.id);
  if (!fromId || fromId === identity.id) return;

  if (p.t === 'hello' || p.t === 'presence') {
    let f = findFriend(fromId);
    if (!f) {
      if (p.t !== 'hello') return;
      // Нам прислали hello — значит, нас хотят добавить в друзья: добавляем и отвечаем взаимностью.
      f = { id: fromId, nick: '', addedAt: Date.now(), profile: null, lastSeen: 0, headNick: '' };
      state.friends.push(f);
      applyProfile(f, p);
      save();
      bus.emit('social:event', { type: 'newfriend', id: fromId, nick: f.nick });
      sendHello(fromId).catch(() => {});
      return;
    }
    if (p.offline) {
      const was = !!(f.lastSeen || (f.profile && f.profile.build && f.profile.build.playing) || (f.profile && f.profile.server && f.profile.server.running));
      f.lastSeen = 0;
      if (f.profile) {
        f.profile.build = { ...(f.profile.build || {}), playing: false, lanPort: 0 };
        f.profile.server = { ...(f.profile.server || {}), running: false, port: 0, players: 0 };
      }
      save();
      if (was) bus.emit('social:event', { type: 'presence', id: fromId });
      return;
    }
    const changed = applyProfile(f, p);
    save();
    if (changed) bus.emit('social:event', { type: 'presence', id: fromId });
    return;
  }

  if (p.t === 'msg') {
    const f = findFriend(fromId);
    if (!f) return;
    const text = String(p.text || '').slice(0, MSG_MAX);
    if (!text) return;
    if (from.nick && f.nick !== from.nick) { f.nick = String(from.nick).slice(0, 32); ensureHead(f); }
    const at = Number(p.at) || Date.now();
    const list = state.chats[fromId] || (state.chats[fromId] = []);
    const mid = String(p.mid || msg.id || '');
    if (mid && list.some((m) => m.mid === mid)) return;
    list.push({ mid, from: 'them', text, at });
    if (list.length > MAX_CHAT) state.chats[fromId] = list.slice(-MAX_CHAT);
    state.unread[fromId] = (Number(state.unread[fromId]) || 0) + 1;
    save();
    bus.emit('social:event', { type: 'msg', id: fromId, nick: f.nick, text, at });
    return;
  }

  if (p.t === 'build-req') {
    const f = findFriend(fromId);
    if (!f) return;
    const reqId = String(p.reqId || '').slice(0, 40);
    if (!reqId) return;
    const mine = () => (epoch === accountEpoch && initialized && identity && identity.id === myId);
    let failNick = '';
    try {
      const build = buildInfo(true);
      failNick = build.nick || '';
      const payload = {
        t: 'build', from: { id: myId, nick: build.nick }, at: Date.now(),
        build: { ...build, instanceDir: undefined },
        profile: { bio: state.bio || '', stats: { totalSec: Math.round(state.stats.totalSec || 0), sessions: state.stats.sessions || 0, byVersion: state.stats.byVersion || {} } },
      };
      const json = JSON.stringify(payload);
      const total = Math.max(1, Math.ceil(json.length / CHUNK));
      for (let i = 0; i < total; i++) {
        // Отправка идёт частями с await: если аккаунт переключили посреди отправки — прекращаем.
        if (!mine()) return;
        await publish(inboxTopic(fromId), {
          t: 'build-part', from: { id: myId, nick: build.nick }, at: Date.now(),
          reqId, idx: i, total, data: json.slice(i * CHUNK, (i + 1) * CHUNK),
        });
      }
    } catch (e) {
      if (!mine()) return;
      try {
        await publish(inboxTopic(fromId), { t: 'build-fail', from: { id: myId, nick: failNick }, reqId, reason: String(e.message || e).slice(0, 120) });
      } catch {}
    }
    return;
  }

  if (p.t === 'build-part') {
    const f = findFriend(fromId);
    if (!f) return;
    const reqId = String(p.reqId || '');
    const pending = pendingReq.get(reqId);
    if (!pending) return;
    pending.parts.set(Number(p.idx) || 0, String(p.data || ''));
    pending.total = Number(p.total) || pending.total;
    if (pending.parts.size >= pending.total) {
      clearTimeout(pending.timer);
      pendingReq.delete(reqId);
      try {
        const json = [];
        for (let i = 0; i < pending.total; i++) json.push(pending.parts.get(i) || '');
        const payload = JSON.parse(json.join(''));
        const build = payload.build && typeof payload.build === 'object' ? payload.build : {};
        const mods = Array.isArray(build.mods) ? build.mods : (Array.isArray(payload.mods) ? payload.mods : []);
        const prof = payload.profile || {};
        if (prof.bio != null) f.profile = { ...(f.profile || {}), bio: String(prof.bio).slice(0, BIO_MAX) };
        state.bundles[fromId] = {
          at: payload.at || Date.now(),
          build: { buildName: build.buildName || '', mc: build.mc || '', loader: build.loader || '', loaderVersion: build.loaderVersion || '', modsCount: Number(build.modsCount) || mods.length, modsHash: build.modsHash || '' },
          // Имена файлов — только basename (защита от путей вроде ../../evil.jar); не-JAR и битые SHA-1 отбрасываем
          mods: safeModsList(mods),
          profile: { nick: f.nick, bio: prof.bio || (f.profile && f.profile.bio) || '', stats: prof.stats || {} },
        };
        save();
        pending.resolve(state.bundles[fromId]);
        bus.emit('social:event', { type: 'build', id: fromId });
      } catch (e) { pending.reject(new Error('Не удалось собрать сборку друга: ' + e.message)); }
    }
    return;
  }

  if (p.t === 'build-fail') {
    const pending = pendingReq.get(String(p.reqId || ''));
    if (pending) {
      clearTimeout(pending.timer);
      pendingReq.delete(String(p.reqId || ''));
      pending.reject(new Error('Друг не смог отправить сборку: ' + (p.reason || 'ошибка')));
    }
    return;
  }

  // Приглашения и прочие сообщения групп (grp-…) приходят в личный инбокс.
  if (String(p.t || '').startsWith('grp-') && extraHooks.onInboxExtra) {
    try { await extraHooks.onInboxExtra(p, { id: fromId, nick: String(from.nick || '').slice(0, 32) }, msg); } catch {}
  }
}

async function pollInbox() {
  if (!initialized || inboxBusy || !identity) return;
  const epoch = accountEpoch;
  const myId = identity.id;
  inboxBusy = true;
  const mine = () => epoch === accountEpoch && initialized && identity && identity.id === myId;
  try {
    const now = Date.now();
    const since = lastInboxAt ? Math.max(0, Math.floor((lastInboxAt - 20000) / 1000)) : Math.floor((now - 6 * 3600 * 1000) / 1000);
    const list = await pollTopicList(inboxTopic(myId), since);
    // Пока шёл запрос, могли переключить аккаунт — историю инбокса прошлого аккаунта
    // нельзя применять к новому (иначе друзья/чаты «перетекают» между аккаунтами).
    if (!mine()) return;
    lastInboxAt = now;
    for (const m of list) {
      if (!mine()) return;
      try { await handleInbox(m); } catch {}
    }
    if (mine() && wantedStreamTopics() !== streamTopics) kickStream(120);
  } catch {} finally { if (epoch === accountEpoch) inboxBusy = false; }
}

async function pollPresence() {
  if (!initialized || presenceBusy || !identity || !state) return;
  const epoch = accountEpoch;
  const myId = identity.id;
  const fids = state.friends.map((f) => f.id).filter((id) => id !== myId);
  if (!fids.length) return;
  presenceBusy = true;
  const prevSigs = new Map(state.friends.map((f) => [f.id, friendSig(f)]));
  try {
    const topics = fids.map(presenceTopic).join(',');
    const now = Date.now();
    // Опрашиваем с запасом 15 секунд от прошлого успешного опроса, чтобы не терять
    // presence при обрывах потока; в первый раз — минута.
    const from = lastPresencePollAt ? lastPresencePollAt - 15000 : now - 60000;
    const since = Math.max(0, Math.floor(Math.max(now - 6 * 3600 * 1000, from) / 1000));
    const list = await pollTopicList(topics, since);
    if (epoch !== accountEpoch || !initialized || !identity || identity.id !== myId) return;
    lastPresencePollAt = now;
    let dirty = false;
    // Сортируем по времени, чтобы последние данные были применены последними
    list.sort((a, b) => (a.time || 0) - (b.time || 0));
    for (const m of list) {
      if (epoch !== accountEpoch || !initialized || !identity || identity.id !== myId) return;
      if (m.id && seen.has(m.id)) continue;
      let p;
      try { p = JSON.parse(m.message); } catch { continue; }
      const r = applyPresencePayload(p, m.id || '');
      if (r.fromId) dirty = true;
    }
    if (dirty) {
      save();
      const changed = state.friends.filter((f) => prevSigs.get(f.id) !== friendSig(f)).map((f) => f.id);
      if (changed.length) bus.emit('social:event', { type: 'presence', ids: changed });
    }
  } catch {} finally { if (epoch === accountEpoch) presenceBusy = false; }
}

/* ---------------- публичное API ---------------- */

function viewFriend(f) {
  const p = f.profile || {};
  const b = p.build || {};
  const sv = p.server || {};
  const svb = sv.build || {};
  const online = friendOnline(f);
  return {
    id: f.id,
    nick: f.nick || '',
    addedAt: f.addedAt || 0,
    head: headDataUrl(f.id),
    online,
    playing: !!(online && b.playing),
    unread: Number(state.unread[f.id]) || 0,
    bio: p.bio || '',
    build: {
      buildName: b.buildName || '', mc: b.mc || '', loader: b.loader || '', loaderVersion: b.loaderVersion || '',
      modsCount: Number(b.modsCount) || 0, modsHash: b.modsHash || '',
      playing: !!(online && b.playing), lanPort: Number(b.lanPort) || 0,
    },
    server: {
      running: !!(online && sv.running),
      port: Number(sv.port) || 0,
      world: sv.world || '',
      players: Math.max(0, Number(sv.players) || 0),
      maxPlayers: Math.max(0, Number(sv.maxPlayers) || 0),
      upnp: !!sv.upnp,
      build: {
        buildName: svb.buildName || '', mc: svb.mc || '', loader: svb.loader || '', loaderVersion: svb.loaderVersion || '',
        modsCount: Number(svb.modsCount) || 0, modsHash: svb.modsHash || '',
      },
    },
    stats: p.stats || { totalSec: 0, sessions: 0, byVersion: {} },
    lanIp: p.lanIp || '',
    publicIp: p.publicIp || '',
    radminIp: p.radminIp || '',
    lastSeen: f.lastSeen || 0,
    bundleAt: state.bundles[f.id] ? state.bundles[f.id].at : 0,
  };
}

function getState() {
  const s = settings.getSettings();
  const info = settings.getInstanceInfo();
  const prof = profile.getProfileSync();
  const build = buildInfo(false);
  return {
    me: {
      id: identity.id,
      nick: s.nickname || 'Player',
      bio: state.bio || '',
      head: prof && prof.avatar ? prof.avatar : null,
      build: {
        buildName: build.buildName, mc: build.mc, loader: build.loader, loaderVersion: build.loaderVersion,
        modsCount: build.modsCount, modsHash: build.modsHash, playing: build.playing,
      },
      stats: {
        totalSec: Math.round(state.stats.totalSec || 0),
        sessions: state.stats.sessions || 0,
        byVersion: state.stats.byVersion || {},
      },
      versionId: info.versionId || '',
      online: true,
      lanIp: getLanIp(),
      publicIp: publicIp || '',
      radminIp: getRadminIp(),
      server: serverPresence(),
    },
    friends: state.friends.map(viewFriend),
    note: relayNote,
    relayOk: relayOk(),
    relay: {
      ok: relayOk(),
      dayMsgs: dayMsgsUsed(),
      dayLimit: DAY_MSG_LIMIT,
      error: lastPublishError || (quotaWaitLeftMs() > 0 ? 'Суточный лимит публичного релея ntfy.sh исчерпан — статус и чат заработают после сброса квоты.' : ''),
      quotaBlocked: quotaWaitLeftMs() > 0,
      quotaUntil: relayQuotaUntil || 0,
      streamConnected: !!streamConnected,
      streamStaleMs: streamLastDataAt ? Math.max(0, Date.now() - streamLastDataAt) : 0,
      lastOkAt: lastPublishOkAt,
      lastErrorAt: lastPublishErrorAt,
    },
  };
}

function relayOk() {
  return quotaWaitLeftMs() <= 0 && (!lastPublishErrorAt || lastPublishErrorAt < lastPublishOkAt);
}

function setBio(text) {
  state.bio = String(text || '').replace(/\s+/g, ' ').trim().slice(0, BIO_MAX);
  save();
  publishPresence({ force: true }).catch(() => {});
  return getState();
}

async function addFriend(idInput) {
  const nid = normalizeId(idInput);
  if (!nid) throw new Error('ID должен выглядеть так: KM-XXXX-XXXX-XXXX (12 шестнадцатеричных символов)');
  if (nid === identity.id) throw new Error('Это ваш собственный ID — его нельзя добавить в друзья');
  if (findFriend(nid)) throw new Error('Этот друг уже есть в списке');
  const f = { id: nid, nick: '', addedAt: Date.now(), profile: null, lastSeen: 0, headNick: '' };
  state.friends.push(f);
  save();
  try {
    await sendHello(nid);
  } catch (e) {
    // Откатываем добавление, если релей недоступен
    state.friends = state.friends.filter((x) => x.id !== nid);
    save();
    throw new Error('Не удалось отправить запрос другу через релей ntfy.sh: ' + (e.message || 'нет связи'));
  }
  // Друг добавлен: сразу подписываемся на его presence-топик (hello-ответ и presence придут стримом)
  if (initialized) kickStream(120);
  return getState();
}

function removeFriend(id) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  state.friends = state.friends.filter((x) => x.id !== f.id);
  delete state.chats[f.id];
  delete state.unread[f.id];
  delete state.bundles[f.id];
  try { const h = path.join(headsDir(), `${topicKey(f.id)}.png`); if (fs.existsSync(h)) fs.unlinkSync(h); } catch {}
  _headsCache.delete(topicKey(f.id));
  save();
  if (initialized) kickStream(120);
  return getState();
}

async function sendMessage(id, text) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  const clean = String(text || '').trim().slice(0, MSG_MAX);
  if (!clean) throw new Error('Введите текст сообщения');
  const mid = crypto.randomBytes(8).toString('hex');
  const at = Date.now();
  const nick = settings.getSettings().nickname || 'Player';
  const entry = { mid, from: 'me', text: clean, at };
  const list = state.chats[f.id] || (state.chats[f.id] = []);
  list.push(entry);
  if (list.length > MAX_CHAT) state.chats[f.id] = list.slice(-MAX_CHAT);
  save();
  try {
    await publish(inboxTopic(f.id), { t: 'msg', mid, from: { id: identity.id, nick }, text: clean, at });
  } catch (e) {
    entry.failed = true;
    save();
    throw new Error('Сообщение не отправлено (релей недоступен): ' + (e.message || 'нет связи'));
  }
  return { state: getState(), chat: state.chats[f.id] || [] };
}

function markRead(id) {
  const f = findFriend(id);
  if (!f) return getState();
  if (state.unread[f.id]) { state.unread[f.id] = 0; save(); }
  return getState();
}

function getChat(id) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  if (state.unread[f.id]) { state.unread[f.id] = 0; save(); }
  return { messages: state.chats[f.id] || [], friend: viewFriend(f), me: { id: identity.id, nick: settings.getSettings().nickname || 'Player' }, state: getState() };
}

function getBundle(id) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  const b = state.bundles[f.id];
  if (!b) return null;
  return { at: b.at, build: b.build, mods: b.mods, profile: b.profile };
}

function requestBuild(id) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  return ensureBundle(f, 25000).then((b) => ({ at: state.bundles[f.id].at, build: state.bundles[f.id].build, mods: state.bundles[f.id].mods, profile: state.bundles[f.id].profile }));
}

function ensureBundle(f, timeoutMs) {
  const reqId = crypto.randomBytes(6).toString('hex') + (++reqSeq).toString(36);
  const waitMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 25000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingReq.has(reqId)) {
        pendingReq.delete(reqId);
        reject(new Error('Друг не ответил. Сборку можно скачать, только когда у друга запущен лаунчер и он в сети.'));
      }
    }, waitMs);
    if (timer.unref) timer.unref();
    pendingReq.set(reqId, { parts: new Map(), total: 0, at: Date.now(), timer, resolve, reject });
    publish(inboxTopic(f.id), { t: 'build-req', reqId, from: { id: identity.id, nick: settings.getSettings().nickname || 'Player' }, at: Date.now() })
      .catch((e) => {
        if (pendingReq.has(reqId)) {
          clearTimeout(timer);
          pendingReq.delete(reqId);
          reject(new Error('Не удалось запросить сборку: ' + (e.message || 'нет связи')));
        }
      });
  });
}

/* ---------------- установка сборки друга ---------------- */

function moveToBackup(file, backupModsDir) {
  ensureDir(backupModsDir);
  let dest = path.join(backupModsDir, path.basename(file));
  if (fs.existsSync(dest)) dest = path.join(backupModsDir, `${Date.now()}-${path.basename(file)}`);
  try { fs.renameSync(file, dest); } catch { try { fs.copyFileSync(file, dest); fs.unlinkSync(file); } catch {} }
  return path.basename(dest);
}

function safeModName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).trim();
  if (!base || base === '.' || base === '..' || !/\.jar$/i.test(base)) return '';
  return base;
}

function safeModsList(list) {
  return (Array.isArray(list) ? list : [])
    .map((m) => ({ file: safeModName(m && m.file), sha1: String((m && m.sha1) || '').toLowerCase(), size: Number(m && m.size) || 0 }))
    .filter((m) => m.file && /^[0-9a-f]{40}$/.test(m.sha1));
}

async function modrinthLookup(hashes, timeoutMs = 25000) {
  const uniq = Array.from(new Set((hashes || []).filter(Boolean)));
  if (!uniq.length) return { ok: true, map: {}, error: '' };
  try {
    const res = await fetchWithTimeout('https://api.modrinth.com/v2/version_files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hashes: uniq, algorithm: 'sha1' }),
    }, timeoutMs);
    if (!res.ok) return { ok: false, map: {}, error: 'Modrinth вернул HTTP ' + res.status };
    const data = await res.json();
    return { ok: true, map: data && typeof data === 'object' ? data : {}, error: '' };
  } catch (e) {
    return { ok: false, map: {}, error: (e && e.message) || String(e) };
  }
}

function pickModrinthFile(v, sha1) {
  const files = v && Array.isArray(v.files) ? v.files : [];
  return files.find((x) => x && x.url && x.hashes && String(x.hashes.sha1 || '').toLowerCase() === sha1) || null;
}

/**
 * Сверяет ФАКТИЧЕСКИЕ файлы модов на диске (по SHA-1) со сборкой друга. Диск не меняет.
 * Возвращает { check, urls } (urls: Map sha1 → ссылка на скачивание с Modrinth).
 */
async function inspectBuild(f, opts = {}) {
  if (!f) throw new Error('Друг не найден');
  const epoch = accountEpoch;
  const info = settings.getInstanceInfo();
  const myBuild = buildInfo(true);
  const pb = (f.profile && f.profile.build) || {};
  const presenceSame = !!pb.modsHash && pb.modsHash === myBuild.modsHash;
  // Друг в сети и его presence уже подтверждает, что версия, загрузчик и весь набор модов совпадают:
  // не ждём запрос манифеста (это занимает время и тратит лимит ntfy) — отвечаем сразу.
  const presenceMc = myBuild.mc || info.mcVersion || '';
  const presenceLoader = myBuild.loader || info.loader || '';
  const presenceConfirms = !!(presenceSame && pb.mc && pb.mc === presenceMc
    && (pb.loader || '') === (presenceLoader || '')
    && (Number(pb.modsCount) || 0) === myBuild.modsCount);
  let bundle = state.bundles[f.id] || null;
  let fetched = false;
  let fetchError = '';
  const canAsk = friendOnline(f);
  const allowFetch = !opts.useExisting && !opts.noFetch;
  if (allowFetch && canAsk && !presenceConfirms) {
    const fresh = !!bundle && Date.now() - bundle.at < 2 * 60 * 1000;
    const presenceMatchesBundle = !!bundle && (!pb.modsHash || pb.modsHash === bundle.build.modsHash);
    if (!bundle || !fresh || !presenceMatchesBundle) {
      try {
        await ensureBundle(f, Number(opts.timeout) > 0 ? Number(opts.timeout) : 12000);
        if (epoch !== accountEpoch) throw new Error('Аккаунт переключили во время проверки — повторите');
        bundle = state.bundles[f.id] || bundle;
        fetched = true;
      } catch (e) {
        if (epoch !== accountEpoch) throw e;
        fetchError = (e && e.message) || String(e);
      }
    }
  }
  if (epoch !== accountEpoch) throw new Error('Аккаунт переключили во время проверки — повторите');
  if (state.bundles[f.id]) bundle = state.bundles[f.id];
  const bb = bundle ? (bundle.build || {}) : null;
  // Друг сменил сборку после того, как мы сохранили его манифест → сохранённый список модов устарел
  const stale = !!(bb && pb.modsHash && bb.modsHash && pb.modsHash !== bb.modsHash);
  // Версию и загрузчик берём из свежего presence (друг мог сменить только версию/загрузчик,
  // не меняя набор модов — тогда старый bundle по modsHash не считается устаревшим).
  const verRef = pb.mc ? pb : (bb || pb);
  const modsRef = (stale && pb.mc) ? pb : (bb || pb);
  const myMc = myBuild.mc || info.mcVersion || '';
  const myLoader = myBuild.loader || info.loader || '';
  const fMc = verRef.mc || '';
  const fLoader = verRef.loader || '';
  const mcOk = !!(myMc && fMc && myMc === fMc);
  const loaderOk = (myLoader || '') === (fLoader || '');
  const versionOk = mcOk && loaderOk;
  const mineMeta = {
    buildName: myBuild.buildName || info.versionId || '', mc: myMc, loader: myLoader,
    loaderVersion: myBuild.loaderVersion || info.loaderVersion || '',
    modsCount: myBuild.modsCount, modsHash: myBuild.modsHash,
  };
  const friendMeta = {
    buildName: modsRef.buildName || verRef.buildName || '', mc: fMc, loader: fLoader, loaderVersion: verRef.loaderVersion || '',
    modsCount: Number(modsRef.modsCount) || 0, modsHash: modsRef.modsHash || '',
  };
  const base = {
    ok: false, verified: false, versionOk, mcOk, loaderOk,
    presenceSame, stale, bundleAvailable: !!bundle, fetched, fetchError, fresh: fetched,
    bundleAt: bundle ? bundle.at : 0, bundleBuild: bb || null,
    modrinthOk: true, modrinthError: '',
    missing: [], mismatch: [], extra: [], matched: [], items: [], unresolved: [], failed: [],
    counts: { local: myBuild.modsCount, friend: friendMeta.modsCount, matched: 0, missing: 0, mismatch: 0, extra: 0, need: 0, available: 0, unresolved: 0 },
    mine: mineMeta, friend: friendMeta,
    reason: '', message: '',
  };
  const urls = new Map();
  if (!versionOk) {
    base.reason = 'version';
    base.message = 'Версия игры или загрузчик не совпадают.';
    return { check: base, urls };
  }
  // Манифеста нет: если presence-хэши совпали — считаем сборку совпадающей, иначе просим друга открыть лаунчер
  if (!bundle || stale) {
    if (presenceConfirms || (!bundle && presenceSame && (Number(pb.modsCount) || 0) === myBuild.modsCount)) {
      base.ok = true; base.verified = false; base.reason = 'presence';
      base.counts.matched = myBuild.modsCount;
      base.message = 'Набор модов совпадает (по данным друга).';
      return { check: base, urls };
    }
    base.reason = stale ? 'stale' : 'nobundle';
    base.message = stale
      ? 'Сохранённая сборка друга устарела: у друга сейчас другой набор модов. Попросите его держать открытым лаунчер и повторите проверку.'
      : 'Не удалось получить список модов друга. Скачать его сборку можно, пока у друга открыт лаунчер и он в сети.';
    return { check: base, urls };
  }
  const wantedMods = safeModsList(bundle.mods);
  if (!wantedMods.length) throw new Error('В сборке друга нет модов для обмена (или список пуст)');
  const modsDir = path.join(info.instanceDir || '', 'mods');
  const local = new Map(); // lower(file) → { file, sha1, size }
  if (info.exists && info.instanceDir && fs.existsSync(modsDir)) {
    for (const file of fs.readdirSync(modsDir)) {
      if (!/\.jar$/i.test(file)) continue;
      const full = path.join(modsDir, file);
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        local.set(file.toLowerCase(), { file, sha1: sha1Of(full), size: st.size });
      } catch {}
    }
  }
  const wanted = new Map(wantedMods.map((m) => [m.file.toLowerCase(), m]));
  const matched = [];
  const missing = [];
  const extra = [];
  for (const [lower, l] of local) {
    const w = wanted.get(lower);
    if (!w) { extra.push(l.file); continue; }
    if (w.sha1 === l.sha1) matched.push(w.file);
    else missing.push({ ...w, kind: 'mismatch', localFile: l.file, localSha1: l.sha1 });
  }
  for (const w of wantedMods) {
    if (local.has(w.file.toLowerCase())) continue;
    missing.push({ ...w, kind: 'missing', localFile: '', localSha1: '' });
  }
  // Доступность недостающих модов на Modrinth (только если они реально нужны)
  let mr = { ok: true, map: {}, error: '' };
  if (missing.length) mr = await modrinthLookup(missing.map((m) => m.sha1));
  if (epoch !== accountEpoch) throw new Error('Аккаунт переключили во время проверки — повторите');
  base.modrinthOk = mr.ok;
  base.modrinthError = mr.error || '';
  for (const m of missing) {
    const file = pickModrinthFile(mr.map[m.sha1], m.sha1);
    let downloadable = null;
    if (!mr.ok) downloadable = null;
    else if (file) { downloadable = true; urls.set(m.sha1, file.url); }
    else downloadable = false;
    const item = {
      file: m.file, sha1: m.sha1, size: m.size, kind: m.kind,
      localFile: m.localFile || '', localSha1: m.localSha1 || '', downloadable,
    };
    base.items.push(item);
    if (m.kind === 'mismatch') base.mismatch.push(item); else base.missing.push(item);
    if (downloadable === false) base.unresolved.push(m.file);
  }
  base.matched = matched;
  base.extra = extra;
  base.counts.matched = matched.length;
  base.counts.missing = base.missing.length;
  base.counts.mismatch = base.mismatch.length;
  base.counts.extra = extra.length;
  base.counts.need = base.items.length;
  base.counts.available = base.items.filter((it) => it.downloadable !== false).length;
  base.counts.unresolved = base.unresolved.length;
  base.verified = true;
  base.ok = base.items.length === 0 && extra.length === 0;
  if (base.ok) { base.reason = 'ok'; base.message = 'Сборка и моды полностью совпадают.'; }
  else {
    base.reason = 'mods';
    const parts = [];
    if (base.counts.need) parts.push(`не хватает или отличаются ${base.counts.need}`);
    if (extra.length) parts.push(`лишних у вас ${extra.length}`);
    base.message = 'Сборка модов отличается: ' + parts.join(', ') + '.';
  }
  return { check: base, urls };
}

/** Проверка сборки друга без изменения файлов: чего не хватает, что отличается, что лишнее. */
async function checkBuild(id, opts = {}) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  const { check } = await inspectBuild(f, opts);
  return check;
}

async function installBuild(id, opts = {}) {
  const f = findFriend(id);
  if (!f) throw new Error('Друг не найден');
  // keepExtra: не трогать собственные дополнительные моды пользователя (по умолчанию они уходят в бэкап)
  const keepExtra = opts.keepExtra === true;
  const info = settings.getInstanceInfo();
  if (!info.exists || !info.instanceDir) throw new Error('Сборка не найдена. Проверьте папку .minecraft в настройках.');
  const { check, urls } = await inspectBuild(f, opts);
  const stateNow = () => { try { return getState(); } catch { return null; } };
  const fail = (reason, message) => ({
    added: [], removed: [], keptExtra: check.extra || [], unresolved: check.unresolved || [], failed: [], backupDir: '', total: check.counts.friend,
    ready: false, check, myModsCount: check.counts.local, myModsHash: check.mine.modsHash,
    friendModsCount: check.counts.friend, reason: reason || check.reason, error: message || check.message, state: stateNow(),
  });
  if (!check.versionOk) return fail('version', 'Версия игры или загрузчик не совпадают — устанавливать моды другой версии нельзя.');
  if (check.ok && !check.verified) {
    return {
      added: [], removed: [], keptExtra: [], unresolved: [], failed: [], backupDir: '', total: check.counts.friend,
      ready: true, check, myModsCount: check.counts.local, myModsHash: check.mine.modsHash,
      friendModsCount: check.counts.friend, state: stateNow(),
    };
  }
  if (!check.bundleAvailable || check.stale) return fail(check.stale ? 'stale' : 'nobundle');
  const bundle = state.bundles[f.id];
  const modsDir = ensureDir(path.join(info.instanceDir, 'mods'));
  const toDownload = (check.items || []).filter((it) => it.downloadable !== false && urls.has(it.sha1));
  const unresolved = (check.items || []).filter((it) => it.downloadable === false).map((it) => it.file);
  const failed = [];
  const staged = [];
  let stagingDir = '';
  // 1) Сначала скачиваем всё во временную папку и проверяем SHA-1. Файлы сборки пока не трогаем.
  if (toDownload.length) {
    stagingDir = path.join(info.instanceDir, 'launcher-backups', `social-stage-${nowStamp()}-${crypto.randomBytes(3).toString('hex')}`);
    ensureDir(stagingDir);
    for (const it of toDownload) {
      const dest = path.join(stagingDir, safeModName(it.file));
      try {
        await downloadToFile(urls.get(it.sha1), dest, { sha1: it.sha1 });
        staged.push({ item: it, path: dest, file: safeModName(it.file) });
      } catch (e) {
        failed.push({ file: it.file, error: (e && e.message) || String(e) });
      }
    }
  }
  const added = [];
  let backupDir = '';
  const removed = [];
  let backupModsDir = '';
  try {
    // 2) В бэкап уходят заменяемые версии (только успешно скачанные во временную папку).
    //    Лишние моды пользователя уходят в бэкап только если он сам этого не запретил (keepExtra).
    const backupList = [];
    if (!keepExtra) for (const file of check.extra || []) backupList.push({ file, full: path.join(modsDir, file) });
    for (const st of staged) {
      if (st.item.kind === 'mismatch' && st.item.localFile) backupList.push({ file: st.item.localFile, full: path.join(modsDir, st.item.localFile) });
    }
    for (const st of staged) {
      const dest = path.join(modsDir, st.file);
      if (fs.existsSync(dest) && !backupList.some((b) => b.full.toLowerCase() === dest.toLowerCase())) {
        backupList.push({ file: path.basename(dest), full: dest });
      }
    }
    if (backupList.length) {
      backupDir = path.join(info.instanceDir, 'launcher-backups', `social-${nowStamp()}-${crypto.randomBytes(2).toString('hex')}`);
      backupModsDir = ensureDir(path.join(backupDir, 'mods-removed'));
      for (const b of backupList) {
        if (!fs.existsSync(b.full)) continue;
        moveToBackup(b.full, backupModsDir);
        if (!removed.includes(b.file)) removed.push(b.file);
      }
    }
    // 3) Переносим проверенные скачанные файлы в mods
    for (const st of staged) {
      const dest = path.join(modsDir, st.file);
      try {
        try { fs.renameSync(st.path, dest); } catch { fs.copyFileSync(st.path, dest); try { fs.unlinkSync(st.path); } catch {} }
        added.push(st.item.file);
      } catch (e) {
        failed.push({ file: st.item.file, error: (e && e.message) || String(e) });
        // Старую версию заменяемого мода возвращаем на место, чтобы не остаться без мода
        if (st.item.kind === 'mismatch' && st.item.localFile && backupModsDir) {
          const old = path.join(backupModsDir, st.item.localFile);
          try { if (fs.existsSync(old)) fs.renameSync(old, path.join(modsDir, st.item.localFile)); } catch {}
        }
      }
    }
    if (backupDir) {
      try {
        writeJson(path.join(backupDir, 'meta.json'), {
          type: 'social-build', friend: { id: f.id, nick: f.nick }, at: Date.now(), friendBuild: bundle.build,
          removed, added, unresolved, failed, keptExtra: keepExtra ? (check.extra || []) : [],
          check: { counts: check.counts, matched: check.matched, extra: check.extra },
        });
      } catch {}
    }
    if (added.length || removed.length) {
      try { bus.emit('mods:changed'); } catch {}
    }
    // 4) Итоговая сверка по фактическим файлам на диске (без повторного запроса сборки)
    let finalCheck = check;
    try {
      const fin = await inspectBuild(f, { ...opts, noFetch: true });
      finalCheck = fin.check;
    } catch {}
    const keptExtra = keepExtra ? (finalCheck.extra || []) : [];
    // Если пользователь решил оставить свои дополнительные моды, они не мешают запуску:
    // готовность определяется совпадением всех модов друга (нет missing/mismatch/версионных проблем).
    const ready = keepExtra
      ? !!(finalCheck.versionOk && finalCheck.bundleAvailable && !finalCheck.stale && (finalCheck.counts.need || 0) === 0)
      : !!finalCheck.ok;
    return {
      added, removed, keptExtra, unresolved, failed, backupDir: backupDir || '', total: check.counts.friend,
      ready, check: finalCheck,
      myModsCount: finalCheck.counts.local, myModsHash: finalCheck.mine.modsHash,
      friendModsCount: check.counts.friend, state: stateNow(),
    };
  } finally {
    if (stagingDir) { try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {} }
  }
}

/* ---------------- жизненный цикл ---------------- */

function init(initialGameStatus, initialServerStatus) {
  if (initialized) return;
  activeAccountKey = resolveAccountKey();
  identity = loadIdentity();
  state = loadState();
  seen = new Map((state.seen || []).map((x) => [x[0], x[1]]));
  // Подчищаем старые seen
  if (seen.size > 400) {
    const arr = Array.from(seen.entries()).sort((a, b) => b[1] - a[1]).slice(0, 400);
    seen = new Map(arr);
    state.seen = arr;
  }
  // Если лаунчер был закрыт во время игры — фиксируем сессию (не больше 12 часов)
  if (state.activeSession && !(initialGameStatus && initialGameStatus.running)) {
    finishSession();
    save();
  }
  initialized = true;
  streamBackoff = STREAM_RETRY_MIN;
  syncGame(initialGameStatus || { running: false, lanPort: 0, startedAt: 0 });
  if (initialServerStatus) syncServer(initialServerStatus);
  refreshPublicIp().finally(() => { publishPresence({ force: true }); });
  // Один раз при запуске догоняем пропущенное: входящие за 6 часов и присутствие за минуту.
  // Дальше всё приходит одним потоковым GET-соединением (без опроса и 429).
  pollInbox().catch(() => {});
  pollPresence().catch(() => {});
  scheduleStream(60);
  // Heartbeat «я онлайн» раз в 9 минут, пока не исчерпан дневной бюджет сообщений ntfy.sh.
  // Плюс если релей сообщил об исчерпании квоты — не шлём до её сброса.
  const t1 = setInterval(() => {
    try {
      if (quotaWaitLeftMs() > 0) return;
      if (dayMsgsUsed() < DAY_PRESENCE_LIMIT) publishPresence().catch(() => {});
    } catch {}
  }, PRESENCE_EVERY);
  // Сторож стрима: молчит дольше 3 минут — переподключаем; если стрим не запущен — запускаем.
  // Пока потокового соединения нет, подстраховываемся обычным опросом presence и инбокса.
  const t2 = setInterval(() => {
    try {
      if (!initialized) return;
      if (streamAbort && Date.now() - streamLastDataAt > STREAM_WATCHDOG_MS) kickStream(50);
      else if (!streamAbort && !streamRetryTimer) scheduleStream(50);
      const streamFresh = streamConnected && streamLastDataAt && Date.now() - streamLastDataAt < STREAM_WATCHDOG_MS;
      if (!streamFresh) {
        if (Date.now() - lastPresencePollAt > FALLBACK_POLL_EVERY) pollPresence().catch(() => {});
        if (Date.now() - lastInboxAt > FALLBACK_POLL_EVERY) pollInbox().catch(() => {});
      }
    } catch {}
  }, 30000);
  const t3 = setInterval(() => { refreshPublicIp().catch(() => {}); }, 5 * 60 * 1000);
  for (const t of [t1, t2, t3]) { if (t.unref) t.unref(); }
  timers = [t1, t2, t3];
  // Раз в минуту обновляем «онлайн» у друзей в UI, если что-то поменялось
  const t5 = setInterval(() => {
    try {
      const now = Date.now();
      const changed = state.friends.some((f) => {
        const on = !!(f.lastSeen && now - f.lastSeen < ONLINE_MS);
        const key = f.id + ':' + (on ? 1 : 0);
        const prev = onlineMemo.get(f.id);
        onlineMemo.set(f.id, key);
        return prev && prev !== key;
      });
      if (changed) bus.emit('social:event', { type: 'presence' });
    } catch {}
  }, 10000);
  if (t5.unref) t5.unref();
  timers.push(t5);
}
const onlineMemo = new Map();

function stopRuntime(offline) {
  initialized = false;
  streamToken++;
  accountEpoch++;
  for (const t of timers) { try { clearInterval(t); } catch {} }
  timers = [];
  if (streamRetryTimer) { try { clearTimeout(streamRetryTimer); } catch {} streamRetryTimer = null; }
  if (publishSoonTimer) { try { clearTimeout(publishSoonTimer); } catch {} publishSoonTimer = null; }
  publishSoonForce = false;
  if (streamAbort) { try { streamAbort.abort(); } catch {} streamAbort = null; }
  streamConnected = false;
  streamTopics = '';
  for (const [, p] of pendingReq) {
    try { clearTimeout(p.timer); } catch {}
    // Не оставляем ожидающие запросы сборки «висеть» после смены/остановки аккаунта
    try { p.reject(new Error('Запрос сборки отменён: аккаунт или сессия изменились')); } catch {}
  }
  pendingReq.clear();
  // Сообщаем друзьям «вышел из игры» — иначе статус «в сети» висел бы до 2,5 минут.
  // Запрос не ждём (приложение закрывается), поэтому таймаут короткий.
  if (offline) {
    try {
      if (identity && state) {
        publishPresence({ offline: true, force: true, noCount: true, timeout: 2000 }).catch(() => {});
      }
    } catch {}
  }
}

function shutdown() {
  stopRuntime(true);
  try { save(); } catch {}
}

/** Полный сброс состояния в памяти перед загрузкой данных другого аккаунта. */
function resetRuntime() {
  accountEpoch++;
  identity = null;
  state = null;
  seen = new Map();
  gameStatus = { running: false, lanPort: 0, startedAt: 0 };
  serverStatus = { running: false, port: 0, world: '', players: 0, maxPlayers: 0, upnp: false, build: null };
  signature.clear();
  headCache.clear();
  _headsCache.clear();
  publicIp = '';
  publicIpAt = 0;
  publicIpBusy = false;
  streamCursor = 0;
  streamLineBuf = '';
  streamTopics = '';
  streamAbort = null;
  streamRetryTimer = null;
  streamBackoff = STREAM_RETRY_MIN;
  streamStartedAt = 0;
  streamLastDataAt = 0;
  streamConnected = false;
  inboxBusy = false;
  presenceBusy = false;
  lastInboxAt = 0;
  lastPresencePollAt = 0;
  lastForcePublishAt = 0;
  lastPublishOkAt = 0;
  lastPublishError = '';
  lastPublishErrorAt = 0;
  relayQuotaUntil = 0;
  buildCache.files = {};
  buildCache.sig = '';
  onlineMemo.clear();
  activeAccountKey = '';
}

/**
 * Сменился игровой аккаунт: у каждого аккаунта свой социальный ID, друзья, чаты и статистика.
 * Старый аккаунт корректно «уходит в офлайн», новый загружается со своей папкой данных.
 */
function reloadAccount() {
  // Сервер не зависит от аккаунта — сохраняем его статус для присутствия нового аккаунта
  const prevServer = serverStatus;
  if (!initialized) { resetRuntime(); serverStatus = prevServer; return; }
  try { if (state && state.activeSession) { finishSession(); save(); } } catch {}
  stopRuntime(true);
  resetRuntime();
  // Если игра была запущена, она осталась за старым аккаунтом — новому сессию не приписываем.
  init({ running: false, lanPort: 0, startedAt: 0 }, prevServer);
}

function isInitialized() { return initialized; }

/** Удалённый аккаунт: стираем его социальную папку (ID, друзья, чаты, статистика). */
function forgetAccount(accountId) {
  try {
    const id = String(accountId || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!id) return;
    const dir = path.join(root(), 'accounts', id);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

module.exports = {
  init, shutdown, isInitialized, forgetAccount,
  getState, setBio, addFriend, removeFriend, sendMessage, markRead, getChat,
  requestBuild, getBundle, checkBuild, installBuild, syncGame, onLan, syncServer, accountChanged, reloadAccount,
  normalizeId, formatId,
  buildInfoFor: (info, withManifest) => buildInfo(!!withManifest, info),
  // для модуля групп и тестов
  setHooks, kickStream, publishRelay: publish, inboxTopic, quotaWaitLeftMs, pollTopicList,
  _paths: { identityFile, stateFile, headsDir },
};
