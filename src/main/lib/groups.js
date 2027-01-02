'use strict';

/**
 * Группы друзей: чат, общие миры и сборки, запуск сервера любым участником,
 * автоскачивание мира и модов с докачкой (Range/.part) через собственный HTTP-файл-сервер.
 *
 * Лёгкие сообщения (чат, приглашения, метаданные мира) идут через ntfy-топик группы
 * (kotomarh1g<12 hex>); тяжёлые файлы — напрямую с машины владельца мира.
 * Состояние хранится у каждого аккаунта отдельно: social/accounts/<key>/groups.json.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { once } = require('events');
const bus = require('./bus');
const settings = require('./settings');
const social = require('./social');
const server = require('./server');
const loaders = require('./loaders');
const versions = require('./versions');
const catalog = require('./catalog');
const upnp = require('./upnp');
const { ensureDir, readJson, writeJson, hashFileSync } = require('./util');

const TOPIC_G = 'kotomarh1g';
const MAX_CHAT = 400;
const MAX_MSG = 1500;
const MAX_SEEN = 900;
const FILE_PORT_MIN = 45910;
const FILE_PORT_MAX = 45990;

let initialized = false;
let epoch = 0;
let state = defaultState();
let pollTimer = null;
let emitTimer = null;
let hashSaveTimer = null;

const syncJobs = new Map(); // "gid|wid" → job
let syncActiveKey = '';
let lastPlayKey = '';

// Кэш SHA-1 файлов: полный путь → { size, mtimeMs, sha1 }
const hashCache = new Map();
const hashDirty = new Set();

// Файл-сервер (runtime)
let fileServer = null;
let filePort = 0;
let fileMapped = false;
let fileServerStarting = null;
let upnpTried = false;
// Что раздаём: "gid|wid" → { versionId, worldName }
const servedWorlds = new Map();

/* ---------------- состояние ---------------- */

function defaultState() {
  return { version: 1, groups: {}, activeId: '', invites: [], unread: {}, seen: [] };
}

function meInfo() {
  try {
    const s = social.getState();
    return { id: s.me.id, nick: s.me.nick || 'Player' };
  } catch {
    return { id: '', nick: 'Player' };
  }
}

function accountDir() {
  return path.dirname(social._paths.identityFile());
}

function groupsFile() {
  return path.join(accountDir(), 'groups.json');
}

function hashCacheFile() {
  const socialRoot = path.dirname(path.dirname(accountDir()));
  return path.join(socialRoot, 'groups-hash-cache.json');
}

function normWorld(w, ownerId, ownerNick) {
  const b = (w && w.build) || {};
  const modsAdded = (Array.isArray(w && w.modsAdded) ? w.modsAdded : [])
    .filter((m) => m && m.fileName)
    .map((m) => ({
      projectId: String(m.projectId || '').slice(0, 60),
      title: String(m.title || m.fileName).slice(0, 120),
      fileName: String(m.fileName).slice(0, 200),
      sha1: String(m.sha1 || '').slice(0, 40),
      size: Number(m.size) || 0,
      url: String(m.url || '').slice(0, 600),
      addedAt: Number(m.addedAt) || Date.now(),
      addedBy: String(m.addedBy || ''),
      addedByNick: String(m.addedByNick || ''),
    }));
  return {
    id: String((w && w.id) || ''),
    title: String((w && w.title) || (w && w.worldName) || 'Мир').slice(0, 80),
    worldName: String((w && w.worldName) || '').slice(0, 120),
    ownerId: String((w && w.ownerId) || ownerId || ''),
    ownerNick: String((w && w.ownerNick) || ownerNick || '').slice(0, 32),
    build: {
      buildName: String(b.buildName || '').slice(0, 60),
      mc: String(b.mc || '').slice(0, 30),
      loader: normLoader(b.loader),
      loaderVersion: String(b.loaderVersion || '').slice(0, 40),
    },
    port: Number((w && w.port) || 0) || 0,
    sharedAt: Number((w && w.sharedAt) || Date.now()) || Date.now(),
    updatedAt: Number((w && w.updatedAt) || Date.now()) || Date.now(),
    modsAdded,
    modsRemovedAt: Number((w && w.modsRemovedAt) || 0) || 0,
    play: w && w.play && w.play.byId ? { byId: String(w.play.byId), byNick: String(w.play.byNick || '').slice(0, 32), at: Number(w.play.at) || 0 } : null,
  };
}

function normGroup(g) {
  const out = {
    id: String(g.id),
    name: String(g.name || 'Группа').slice(0, 50),
    ownerId: String(g.ownerId || ''),
    ownerNick: String(g.ownerNick || '').slice(0, 32),
    token: String(g.token || ''),
    createdAt: Number(g.createdAt) || Date.now(),
    members: Array.isArray(g.members) ? g.members.filter((m) => m && m.id).map((m) => ({ id: String(m.id), nick: String(m.nick || '').slice(0, 32) })) : [],
    messages: Array.isArray(g.messages) ? g.messages.filter((m) => m && typeof m.text === 'string').map((m) => ({
      mid: String(m.mid || ''), fromId: String(m.fromId || ''), nick: String(m.nick || '').slice(0, 32),
      text: String(m.text).slice(0, MAX_MSG), at: Number(m.at) || Date.now(), failed: !!m.failed,
    })).slice(-MAX_CHAT) : [],
    worlds: [],
    hosts: (g.hosts && typeof g.hosts === 'object') ? g.hosts : {},
  };
  for (const w of Array.isArray(g.worlds) ? g.worlds : []) {
    if (!w || !w.id) continue;
    const nw = normWorld(w, w.ownerId, w.ownerNick);
    // локальное состояние (только для этого компьютера) сохраняем как есть
    if (w.local && w.local.versionId && w.local.worldName) {
      nw.local = {
        versionId: String(w.local.versionId),
        worldName: String(w.local.worldName),
        syncedAt: Number(w.local.syncedAt) || 0,
        isHost: !!w.local.isHost,
        files: (w.local.files && typeof w.local.files === 'object') ? w.local.files : {},
      };
    }
    out.worlds.push(nw);
  }
  return out;
}

function load() {
  const raw = readJson(groupsFile(), null);
  const s = defaultState();
  if (raw && typeof raw === 'object') {
    if (raw.groups && typeof raw.groups === 'object') {
      for (const k of Object.keys(raw.groups)) {
        const g = raw.groups[k];
        if (!g || !/^g[0-9a-f]{12}$/.test(String(g.id || k))) continue;
        try { s.groups[String(g.id || k)] = normGroup({ ...g, id: String(g.id || k) }); } catch {}
      }
    }
    if (raw.activeId && s.groups[raw.activeId]) s.activeId = raw.activeId;
    if (Array.isArray(raw.invites)) s.invites = raw.invites.filter((i) => i && i.gid && i.token).slice(0, 50);
    if (raw.unread && typeof raw.unread === 'object') s.unread = raw.unread;
    if (Array.isArray(raw.seen)) s.seen = raw.seen.filter((x) => typeof x === 'string').slice(-MAX_SEEN);
  }
  state = s;
  if (!state.activeId || !state.groups[state.activeId]) state.activeId = Object.keys(state.groups)[0] || '';
}

function save() {
  try { writeJson(groupsFile(), state); } catch {}
}

function emit() {
  try { bus.emit('groups:changed', { at: Date.now() }); } catch {}
}

function emitSoon() {
  if (emitTimer) return;
  emitTimer = setTimeout(() => { emitTimer = null; emit(); }, 300);
  if (emitTimer.unref) emitTimer.unref();
}

function normLoader(l) {
  const s = String(l || '').trim().toLowerCase();
  if (s === 'neoforge') return 'neoforge';
  if (s === 'forge') return 'forge';
  if (s === 'fabric') return 'fabric';
  if (s === 'quilt') return 'quilt';
  return 'vanilla';
}

function groupTopic(gid) {
  return TOPIC_G + String(gid || '').replace(/^g/, '');
}

function activeTopics() {
  if (!initialized) return [];
  return Object.keys(state.groups).slice(0, 20).map((gid) => groupTopic(gid));
}

/* ---------------- отдача файлов по HTTP ---------------- */

function safeWorldName(name) {
  const s = String(name || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 80);
  return s || 'world';
}

function safeVersionName(name) {
  const s = String(name || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 60);
  return s || '';
}

function safeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || s.includes('\0') || /^[A-Za-z]:/.test(s)) return '';
  const parts = s.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return '';
  return parts.join('/');
}

function hashOf(fullPath, st) {
  let c = hashCache.get(fullPath);
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.sha1;
  const sha1 = hashFileSync(fullPath);
  hashCache.set(fullPath, { size: st.size, mtimeMs: st.mtimeMs, sha1 });
  hashDirty.add(fullPath);
  scheduleHashSave();
  return sha1;
}

function scheduleHashSave() {
  if (hashSaveTimer) return;
  hashSaveTimer = setTimeout(() => {
    hashSaveTimer = null;
    saveHashCache();
  }, 1500);
  if (hashSaveTimer.unref) hashSaveTimer.unref();
}

function loadHashCache() {
  hashCache.clear();
  const raw = readJson(hashCacheFile(), null);
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(raw).slice(0, 60000)) {
      const e = raw[k];
      if (e && typeof e.sha1 === 'string' && e.sha1.length === 40) hashCache.set(k, { size: Number(e.size) || 0, mtimeMs: Number(e.mtimeMs) || 0, sha1: e.sha1 });
    }
  }
}

function saveHashCache() {
  try {
    // Ограничиваем размер кэша
    if (hashCache.size > 80000) {
      let n = 0;
      const drop = hashCache.size - 60000;
      for (const k of hashCache.keys()) { if (n++ >= drop) break; hashCache.delete(k); }
    }
    const obj = {};
    for (const [k, v] of hashCache) obj[k] = v;
    writeJson(hashCacheFile(), obj);
    hashDirty.clear();
  } catch {}
}

function walkFiles(dir, rel, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of entries) {
    const childRel = rel ? rel + '/' + d.name : d.name;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) { walkFiles(full, childRel, out); continue; }
    if (!d.isFile()) continue;
    if (d.name === 'session.lock') continue;
    // Симлинки/джанкшены не обходим
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    out.push({ rel: childRel, full, size: st.size, mtimeMs: st.mtimeMs });
  }
}

async function buildManifest(gid, wid) {
  const g = state.groups[gid];
  const served = servedWorlds.get(`${gid}|${wid}`);
  if (!g || !served) throw new Error('Мир не раздаётся');
  const w = g.worlds.find((x) => x.id === wid);
  if (!w) throw new Error('Мир не найден');
  const info = settings.getInstanceInfo(served.versionId);
  if (!info.exists) throw new Error('Сборка мира не найдена');
  const worldDir = path.join(info.instanceDir, 'saves', served.worldName);
  if (!fs.existsSync(path.join(worldDir, 'level.dat'))) throw new Error('Папка мира не найдена');
  const rawFiles = [];
  walkFiles(worldDir, '', rawFiles);
  const files = [];
  for (const f of rawFiles) {
    const sha1 = hashOf(f.full, { size: f.size, mtimeMs: f.mtimeMs });
    files.push({ path: f.rel, size: f.size, sha1 });
  }
  const mods = [];
  const mdir = path.join(info.instanceDir, 'mods');
  let ments = [];
  try { ments = fs.readdirSync(mdir, { withFileTypes: true }); } catch {}
  for (const d of ments) {
    if (!d.isFile() || !/\.jar$/i.test(d.name)) continue;
    const full = path.join(mdir, d.name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    mods.push({ fileName: d.name, size: st.size, sha1: hashOf(full, { size: st.size, mtimeMs: st.mtimeMs }) });
  }
  const totalSize = files.reduce((a, f) => a + f.size, 0);
  return {
    t: 'grp-manifest', gid, wid, title: w.title, worldName: served.worldName, build: w.build,
    files, mods, totalSize,
  };
}

function serveFileRange(req, res, full) {
  let st;
  try { st = fs.statSync(full); } catch { res.writeHead(404); res.end('not found'); return; }
  if (!st.isFile()) { res.writeHead(404); res.end('not found'); return; }
  const size = st.size;
  let start = 0;
  let end = size - 1;
  const range = String(req.headers.range || '');
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let partial = false;
  if (m) {
    if (m[1] === '' && m[2] !== '') {
      const tail = Number(m[2]);
      start = Math.max(0, size - tail);
    } else if (m[1] !== '') {
      start = Number(m[1]);
    }
    if (m[2] !== '' && m[1] !== '') end = Math.min(size - 1, Number(m[2]));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    partial = true;
  }
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (partial) { headers['Content-Range'] = `bytes ${start}-${end}/${size}`; res.writeHead(206, headers); }
  else res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = fs.createReadStream(full, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

async function handleHttp(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    const u = new URL(req.url, 'http://localhost');
    const m = /^\/g\/(g[0-9a-f]{12})\/([0-9a-f]{8,48})\/(manifest|file|mod)$/.exec(u.pathname);
    if (!m) { res.writeHead(404); res.end('not found'); return; }
    const gid = m[1];
    const token = m[2];
    const action = m[3];
    const g = state.groups[gid];
    if (!g || !g.token || String(g.token) !== token) { res.writeHead(403); res.end('forbidden'); return; }
    const wid = String(u.searchParams.get('wid') || '');
    if (action === 'manifest') {
      // обновляем порт у своих миров
      let served = servedWorlds.get(`${gid}|${wid}`);
      const w = g.worlds.find((x) => x.id === wid);
      if (!served && w && w.local && w.local.isHost && w.local.versionId && w.local.worldName) {
        served = { versionId: w.local.versionId, worldName: w.local.worldName };
        servedWorlds.set(`${gid}|${wid}`, served);
      }
      if (!served) { res.writeHead(404); res.end('not shared'); return; }
      const man = await buildManifest(gid, wid);
      const body = Buffer.from(JSON.stringify(man), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(body.length), 'Cache-Control': 'no-store' });
      if (req.method !== 'HEAD') res.end(body); else res.end();
      return;
    }
    const served = servedWorlds.get(`${gid}|${wid}`);
    const w = g.worlds.find((x) => x.id === wid);
    if (!served || !w) { res.writeHead(404); res.end('not shared'); return; }
    const info = settings.getInstanceInfo(served.versionId);
    if (!info.exists) { res.writeHead(404); res.end('build missing'); return; }
    if (action === 'file') {
      const rel = safeRel(u.searchParams.get('path') || '');
      if (!rel) { res.writeHead(400); res.end('bad path'); return; }
      const worldDir = path.resolve(info.instanceDir, 'saves', served.worldName);
      const full = path.resolve(worldDir, ...rel.split('/'));
      if (!(full === worldDir || full.startsWith(worldDir + path.sep))) { res.writeHead(400); res.end('bad path'); return; }
      if (path.basename(full) === 'session.lock') { res.writeHead(404); res.end('not found'); return; }
      serveFileRange(req, res, full);
      return;
    }
    if (action === 'mod') {
      const name = String(u.searchParams.get('name') || '');
      if (!name || name !== path.basename(name) || !/^[^\\/:*?"<>|]+\.jar$/i.test(name)) { res.writeHead(400); res.end('bad name'); return; }
      const modsDir = path.resolve(info.instanceDir, 'mods');
      const full = path.resolve(modsDir, name);
      if (!full.startsWith(modsDir + path.sep)) { res.writeHead(400); res.end('bad name'); return; }
      serveFileRange(req, res, full);
      return;
    }
  } catch (e) {
    try { res.writeHead(500); res.end(String((e && e.message) || e)); } catch {}
  }
}

function listenPort(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => { handleHttp(req, res).catch(() => { try { res.destroy(); } catch {} }); });
    srv.once('error', (e) => reject(e));
    srv.listen(port, '0.0.0.0', () => {
      srv.removeAllListeners('error');
      srv.on('error', () => {});
      fileServer = srv;
      resolve();
    });
  });
}

async function ensureFileServer() {
  if (fileServer && fileServer.listening) return filePort;
  if (fileServerStarting) return fileServerStarting;
  fileServerStarting = (async () => {
    let ok = false;
    for (let p = FILE_PORT_MIN; p <= FILE_PORT_MAX; p++) {
      try { await listenPort(p); filePort = p; ok = true; break; } catch {}
    }
    if (!ok) throw new Error('Не удалось открыть сетевой порт для раздачи файлов группы');
    if (!upnpTried) {
      upnpTried = true;
      // Проброс порта на роутере — необязателен: по Radmin/LAN всё работает и без него
      Promise.resolve().then(async () => {
        try {
          const r = await upnp.mapPort({ port: filePort, lanIp: upnp.localIp(), timeoutMs: 3500 });
          fileMapped = !!(r && r.ok);
        } catch {}
      }).catch(() => {});
    }
    return filePort;
  })().finally(() => { fileServerStarting = null; });
  return fileServerStarting;
}

/* ---------------- приём сообщений группы ---------------- */

function trimSeen() {
  if (state.seen.length > MAX_SEEN) state.seen = state.seen.slice(-Math.floor(MAX_SEEN * 0.7));
}

function markGroupSeen(id) {
  if (!id) return false;
  if (state.seen.includes(id)) return true;
  state.seen.push(id);
  trimSeen();
  return false;
}

async function sendRelay(topic, payload) {
  if (typeof social.quotaWaitLeftMs === 'function' && social.quotaWaitLeftMs() > 0) {
    throw new Error('Суточный лимит сообщений релея исчерпан — группы и чат заработают после сброса квоты (после полуночи UTC).');
  }
  return social.publishRelay(topic, payload);
}

function publishSync(g) {
  const me = meInfo();
  return sendRelay(groupTopic(g.id), {
    t: 'grp-sync', gid: g.id, name: g.name, ownerId: g.ownerId, ownerNick: g.ownerNick,
    members: g.members, from: { id: me.id, nick: me.nick }, at: Date.now(),
  }).catch(() => {});
}

async function handleInboxExtra(p, from) {
  if (!p || p.t !== 'grp-invite') return;
  const grp = p.group && typeof p.group === 'object' ? p.group : {};
  const gid = String(grp.id || '');
  if (!/^g[0-9a-f]{12}$/.test(gid)) return;
  if (state.groups[gid]) return;
  const token = String(grp.token || '');
  if (!/^[0-9a-f]{8,48}$/.test(token)) return;
  const members = Array.isArray(grp.members) ? grp.members.filter((m) => m && m.id).slice(0, 100).map((m) => ({ id: String(m.id), nick: String(m.nick || '').slice(0, 32) })) : [];
  const me = meInfo();
  if (!members.some((m) => m.id === me.id)) members.push({ id: me.id, nick: me.nick });
  state.invites = state.invites.filter((i) => i.gid !== gid);
  state.invites.push({
    gid, name: String(grp.name || 'Группа').slice(0, 50), fromId: from.id, fromNick: from.nick || '',
    at: Number(p.at) || Date.now(), token, ownerId: String(grp.ownerId || from.id),
    ownerNick: String(grp.ownerNick || from.nick || ''), members,
  });
  if (state.invites.length > 50) state.invites = state.invites.slice(-50);
  save();
  emit();
}

async function handleExtraMessage(topic, p, msg) {
  if (!initialized || !p || !p.t) return;
  if (msg && msg.id) {
    if (markGroupSeen(String(msg.id))) return;
  }
  const gid = String(p.gid || '');
  const g = state.groups[gid];
  if (!g) return;
  if (groupTopic(gid) !== topic) return;
  const me = meInfo();
  const fromRaw = p.from && typeof p.from === 'object' ? p.from : {};
  const fromId = String(fromRaw.id || '');
  const fromNick = String(fromRaw.nick || '').slice(0, 32);
  const at = Number(p.at) || Date.now();
  let changed = false;

  const ensureMember = (id, nick) => {
    if (!id) return;
    const m = g.members.find((x) => x.id === id);
    if (!m) { g.members.push({ id, nick: nick || '' }); changed = true; }
    else if (nick && m.nick !== nick) { m.nick = nick; changed = true; }
  };

  if (p.t === 'grp-msg') {
    if (!fromId) return;
    const text = String(p.text || '').slice(0, MAX_MSG);
    if (!text) return;
    const mid = String(p.mid || '');
    if (mid && g.messages.some((m) => m.mid === mid)) return;
    ensureMember(fromId, fromNick);
    g.messages.push({ mid, fromId, nick: fromNick || (g.members.find((x) => x.id === fromId) || {}).nick || '', text, at });
    if (g.messages.length > MAX_CHAT) g.messages = g.messages.slice(-MAX_CHAT);
    if (fromId !== me.id && gid !== state.activeId) state.unread[gid] = (Number(state.unread[gid]) || 0) + 1;
    changed = true;
  } else if (p.t === 'grp-sync') {
    for (const m of Array.isArray(p.members) ? p.members.slice(0, 120) : []) {
      if (m && m.id && /^KM-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(String(m.id))) {
        ensureMember(String(m.id).toUpperCase(), String(m.nick || '').slice(0, 32));
      }
    }
    if (fromId && g.ownerId === fromId && p.name) {
      const nm = String(p.name).slice(0, 50);
      if (nm && nm !== g.name) { g.name = nm; changed = true; }
    }
  } else if (p.t === 'grp-join') {
    if (fromId) {
      ensureMember(fromId, fromNick);
      changed = true;
      publishSync(g);
    }
  } else if (p.t === 'grp-leave') {
    const who = String(p.byId || fromId || '');
    if (who) {
      const before = g.members.length;
      g.members = g.members.filter((m) => m.id !== who);
      if (g.members.length !== before) changed = true;
    }
  } else if (p.t === 'grp-world' || p.t === 'grp-play') {
    if (!fromId) return;
    const wid = String((p.world && p.world.id) || p.wid || '');
    if (!/^w[0-9a-f]{8}$/.test(wid)) return;
    const existing = g.worlds.find((w) => w.id === wid);
    if (p.t === 'grp-world' && p.world && typeof p.world === 'object') {
      if (existing && existing.ownerId !== fromId) return; // чужой мир перезаписать нельзя
      const nw = normWorld({ ...p.world, id: wid, ownerId: fromId, ownerNick: fromNick || p.world.ownerNick }, fromId, fromNick);
      if (existing) {
        const local = existing.local;
        Object.assign(existing, nw);
        if (local) existing.local = local;
        else delete existing.local;
      } else {
        g.worlds.push(nw);
      }
      ensureMember(fromId, fromNick);
      if (nw.port) g.hosts[fromId] = { port: nw.port, at };
      changed = true;
      if (fromId !== me.id) syncWorld(gid, wid).catch(() => {});
    } else if (p.t === 'grp-play') {
      if (!existing) return;
      existing.play = { byId: fromId, byNick: fromNick, at };
      const port = Number(p.port) || 0;
      if (port) { existing.port = port; g.hosts[fromId] = { port, at }; }
      changed = true;
      if (fromId !== me.id) syncWorld(gid, wid).catch(() => {});
    }
  } else if (p.t === 'grp-mod') {
    if (!fromId) return;
    const wid = String(p.wid || '');
    const w = g.worlds.find((x) => x.id === wid);
    const m = p.mod && typeof p.mod === 'object' ? p.mod : null;
    if (!w || !m || !m.fileName) return;
    // Старое сообщение о добавлении мода, которое было удалено владельцем позже
    if (fromId === w.ownerId && at <= (Number(w.modsRemovedAt) || 0)) return;
    const fileName = String(m.fileName);
    if (fileName !== path.basename(fileName) || !/\.jar$/i.test(fileName)) return;
    const sha1 = String(m.sha1 || '');
    const exists = w.modsAdded.some((x) => (sha1 && x.sha1 === sha1) || x.fileName === fileName);
    if (!exists) {
      w.modsAdded.push({
        projectId: String(m.projectId || '').slice(0, 60), title: String(m.title || fileName).slice(0, 120),
        fileName, sha1, size: Number(m.size) || 0, url: String(m.url || '').slice(0, 600),
        addedAt: at, addedBy: fromId, addedByNick: fromNick,
      });
      w.updatedAt = at;
      changed = true;
    }
    if (fromId !== me.id) syncWorld(gid, wid).catch(() => {});
  } else if (p.t === 'grp-mod-del') {
    if (!fromId) return;
    const wid = String(p.wid || '');
    const w = g.worlds.find((x) => x.id === wid);
    if (!w || w.ownerId !== fromId) return; // удалять моды из мира может только владелец
    const names = (Array.isArray(p.fileNames) ? p.fileNames : [])
      .slice(0, 2000)
      .map((n) => String(n || ''))
      .filter((n) => n && n === path.basename(n) && /\.jar(\.disabled)?$/i.test(n));
    if (!names.length) return;
    const set = new Set(names);
    const before = w.modsAdded.length;
    w.modsAdded = w.modsAdded.filter((x) => !set.has(x.fileName));
    if (w.modsAdded.length !== before) changed = true;
    const when = Number(p.at) || at;
    if (when > (Number(w.modsRemovedAt) || 0)) { w.modsRemovedAt = when; changed = true; }
    if (when > (Number(w.updatedAt) || 0)) { w.updatedAt = when; changed = true; }
    if (fromId !== me.id) {
      const vid = (w.local && w.local.versionId) || '';
      if (vid) {
        try {
          const info = settings.getInstanceInfo(vid);
          if (info && info.exists) {
            const mdir = path.resolve(info.instanceDir, 'mods');
            for (const n of names) {
              const full = path.resolve(mdir, n);
              if (!full.startsWith(mdir + path.sep)) continue;
              try { if (fs.existsSync(full)) await trashOrUnlink(full); } catch {}
            }
          }
        } catch {}
      }
    }
    changed = true;
  }

  if (changed) {
    save();
    emit();
    try { social.kickStream(120); } catch {}
  }
}

/* ---------------- скачивание и синхронизация ---------------- */

function friendInfo(id) {
  try {
    const st = social.getState();
    return (st.friends || []).find((f) => f.id === id) || null;
  } catch { return null; }
}

function hostCandidates(gid, g, w) {
  const me = meInfo();
  const list = [];
  if (w.ownerId === me.id) {
    if (filePort) list.push(`http://127.0.0.1:${filePort}`);
    return list;
  }
  const f = friendInfo(w.ownerId);
  const port = Number((g.hosts[w.ownerId] && g.hosts[w.ownerId].port) || w.port || 0);
  if (!f || !port) return list;
  const ips = [f.radminIp, f.lanIp, f.publicIp].filter((ip) => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip));
  for (const ip of ips) list.push(`http://${ip}:${port}`);
  return list;
}

async function fetchManifest(gid, g, w) {
  const cands = hostCandidates(gid, g, w);
  if (!cands.length) {
    const f = friendInfo(w.ownerId);
    if (!f) throw new Error('Владелец мира не найден в друзьях');
    if (!f.online) throw new Error(`Владелец мира (${w.ownerNick || 'друг'}) сейчас не в сети`);
    throw new Error('Неизвестен адрес владельца мира — попробуйте позже');
  }
  let lastErr = null;
  for (const base of cands) {
    try {
      const res = await fetch(`${base}/g/${gid}/${g.token}/manifest?wid=${encodeURIComponent(w.id)}`, { signal: AbortSignal.timeout(9000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const man = await res.json();
      if (!man || man.t !== 'grp-manifest' || !Array.isArray(man.files)) throw new Error('Некорректный ответ сервера мира');
      return { man, base };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`Не удалось связаться с владельцем мира: ${(lastErr && lastErr.message) || 'нет связи'}`);
}

function buildInfoFor(world) {
  return world && world.build ? world.build : {};
}

async function resolveLocalBuild(build, onProgress) {
  const mc = String(build.mc || '');
  const loader = normLoader(build.loader);
  const lv = String(build.loaderVersion || '');
  const name = safeVersionName(build.buildName);
  const s = settings.getSettings();
  const list = settings.listVersions(s.mcDir);
  const sameLoader = (info, l) => normLoader(info.loader) === l;
  if (name && list.includes(name)) {
    const inf = settings.getInstanceInfo(name);
    if (inf.exists && (!mc || inf.mcVersion === mc) && sameLoader(inf, loader)) return name;
  }
  if (mc) {
    for (const v of list) {
      if (v === name) continue;
      const inf = settings.getInstanceInfo(v);
      if (!inf.exists || inf.mcVersion !== mc) continue;
      if (loader === 'vanilla') { if (sameLoader(inf, 'vanilla')) return v; }
      else if (sameLoader(inf, loader) && (!lv || String(inf.loaderVersion || '') === lv)) return v;
    }
  }
  if (!mc) throw new Error('В описании мира не указана версия Minecraft — не могу подобрать сборку');
  const nm = name || `${loader}-${mc}-group`;
  if (onProgress) onProgress({ stage: 'build', text: `Создаю сборку ${nm}…` });
  try {
    if (loader === 'vanilla') await versions.install(mc, { name: nm, onProgress: (p) => onProgress && onProgress(p) });
    else if (loader === 'quilt') throw new Error('Сборки Quilt пока не поддерживаются');
    else await loaders.installLoader(mc, loader, lv, { name: nm, onProgress: (p) => onProgress && onProgress(p) });
  } catch (e) {
    throw new Error(`Не удалось подготовить сборку ${nm}: ${(e && e.message) || e}`);
  }
  const ls = settings.listVersions(settings.getSettings().mcDir);
  if (ls.includes(nm)) return nm;
  const alt = ls.find((v) => {
    const inf = settings.getInstanceInfo(v);
    return inf.mcVersion === mc && sameLoader(inf, loader);
  });
  if (alt) return alt;
  throw new Error(`Сборка ${nm} установлена, но не найдена`);
}

function partSize(part) {
  try { const st = fs.statSync(part); return st.isFile() ? st.size : 0; } catch { return 0; }
}

async function fetchToPart(url, part, size, onBytes) {
  let have = partSize(part);
  if (size > 0 && have > size) { try { fs.unlinkSync(part); } catch {} have = 0; }
  const ac = new AbortController();
  let timer = setTimeout(() => { try { ac.abort(); } catch {} }, 30000);
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { try { ac.abort(); } catch {} }, 30000);
  };
  let res;
  try {
    res = await fetch(url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal: ac.signal });
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
  if (res.status === 416) {
    clearTimeout(timer);
    if (size > 0 && have === size) return;
    try { fs.unlinkSync(part); } catch {}
    throw new Error('Сервер отклонил докачку (HTTP 416)');
  }
  if (!res.ok) {
    clearTimeout(timer);
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.body) { clearTimeout(timer); throw new Error('Пустой ответ сервера'); }
  if (have > 0 && res.status !== 206) {
    // Сервер не поддержал Range — начинаем файл заново
    try { fs.unlinkSync(part); } catch {}
    have = 0;
  }
  ensureDir(path.dirname(part));
  const ws = fs.createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
  const reader = res.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      resetTimer();
      if (chunk.done) break;
      const buf = Buffer.from(chunk.value);
      if (!ws.write(buf)) await once(ws, 'drain');
      if (onBytes) onBytes(buf.length);
    }
    ws.end();
    await once(ws, 'finish');
  } catch (e) {
    try { ws.destroy(); } catch {}
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadResumable(urls, dest, meta, onBytes) {
  const part = dest + '.part';
  let lastErr = null;
  for (const url of urls) {
    if (!url) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await fetchToPart(url, part, Number(meta.size) || 0, onBytes);
        const want = String(meta.sha1 || '').toLowerCase();
        if (want) {
          let got = '';
          try { got = hashFileSync(part).toLowerCase(); } catch {}
          if (got !== want) {
            try { fs.unlinkSync(part); } catch {}
            throw new Error('Контрольная сумма файла не совпала');
          }
        }
        try { fs.unlinkSync(dest); } catch {}
        fs.renameSync(part, dest);
        return;
      } catch (e) { lastErr = e; }
    }
  }
  throw new Error(`Не удалось скачать ${path.basename(dest)}: ${(lastErr && lastErr.message) || 'ошибка сети'}`);
}

function fileMatches(dest, f) {
  let st;
  try { st = fs.statSync(dest); } catch { return false; }
  if (!st.isFile() || st.size !== f.size) return false;
  if (!f.sha1) return true;
  try {
    const sha1 = hashOf(dest, st);
    return String(sha1).toLowerCase() === String(f.sha1).toLowerCase();
  } catch { return false; }
}

function worldDirExists(versionId, worldName) {
  try {
    const info = settings.getInstanceInfo(versionId);
    if (!info.exists) return false;
    return fs.existsSync(path.join(info.instanceDir, 'saves', worldName, 'level.dat'));
  } catch { return false; }
}

async function syncWorldInner(gid, wid, job) {
  const myEpoch = epoch;
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  const me = meInfo();
  if (w.ownerId === me.id) {
    // Свой мир: проверяем, что он на месте
    const vid = w.local && w.local.versionId;
    if (!vid || !worldDirExists(vid, w.local.worldName)) {
      const nm = safeVersionName(w.build.buildName);
      if (nm && worldDirExists(nm, w.worldName || w.local?.worldName)) {
        w.local = { ...(w.local || {}), versionId: nm, worldName: w.local?.worldName || w.worldName, isHost: true, syncedAt: Date.now(), files: (w.local && w.local.files) || {} };
      } else {
        throw new Error('Мир не найден на диске в этой сборке');
      }
    }
    job.stage = 'done';
    return;
  }
  job.stage = 'manifest';
  job.buildText = '';
  emitSoon();
  const { man } = await fetchManifest(gid, g, w);
  const modsTotal = (man.mods || []).reduce((a, m) => a + (Number(m.size) || 0), 0);
  job.filesTotal = man.files.length;
  job.filesDone = 0;
  job.totalBytes = (Number(man.totalSize) || 0) + modsTotal;
  job.bytes = 0;
  emitSoon();

  job.stage = 'build';
  emitSoon();
  const versionId = await resolveLocalBuild(buildInfoFor(w), (p) => {
    job.stage = 'build';
    if (p && p.text) job.buildText = String(p.text).slice(0, 160);
    emitSoon();
  });
  if (myEpoch !== epoch) return;
  const info = settings.getInstanceInfo(versionId);
  if (!info.exists) throw new Error('Сборка для мира не найдена');
  const targetName = safeWorldName(w.worldName || w.title);
  const targetDir = path.join(ensureDir(path.join(info.instanceDir, 'saves')), targetName);
  ensureDir(targetDir);

  const prevLocal = w.local && w.local.versionId === versionId && w.local.worldName === targetName ? w.local : null;
  const filesCache = (prevLocal && prevLocal.files && typeof prevLocal.files === 'object') ? { ...prevLocal.files } : {};
  const gtoken = encodeURIComponent(g.token);
  const widq = encodeURIComponent(wid);

  job.stage = 'world';
  emitSoon();
  for (const f of man.files) {
    if (myEpoch !== epoch) return;
    const rel = safeRel(f.path);
    if (!rel) continue;
    const dest = path.join(targetDir, ...rel.split('/'));
    if (fileMatches(dest, f)) {
      if (!filesCache[rel]) {
        const st = fs.statSync(dest);
        filesCache[rel] = { size: f.size, sha1: f.sha1, mtimeMs: st.mtimeMs };
      }
      job.filesDone++;
      job.bytes = Math.min(job.totalBytes, job.bytes + (Number(f.size) || 0));
      emitSoon();
      continue;
    }
    // Адреса, с которых пробуем скачать файл: сначала владелец мира (по IP из presence), потом localhost
    const bases = hostCandidates(gid, g, w);
    const urls = bases.map((b) => `${b}/g/${gid}/${gtoken}/file?wid=${widq}&path=${encodeURIComponent(rel)}`);
    const before = job.bytes;
    await downloadResumable(urls, dest, { size: f.size, sha1: f.sha1 }, (n) => {
      job.bytes = Math.min(job.totalBytes, before + n);
      emitSoon();
    });
    job.filesDone++;
    try {
      const st = fs.statSync(dest);
      filesCache[rel] = { size: f.size, sha1: f.sha1, mtimeMs: st.mtimeMs };
    } catch {}
    if (myEpoch !== epoch) return;
    emitSoon();
  }

  if (myEpoch !== epoch) return;
  job.stage = 'mods';
  emitSoon();
  const modsDir = ensureDir(path.join(info.instanceDir, 'mods'));
  const fallbackUrl = {};
  for (const m of Array.isArray(w.modsAdded) ? w.modsAdded : []) if (m && m.fileName && m.url) fallbackUrl[m.fileName] = m.url;
  for (const m of Array.isArray(man.mods) ? man.mods : []) {
    if (myEpoch !== epoch) return;
    const fileName = String(m.fileName || '');
    if (!fileName || fileName !== path.basename(fileName) || !/\.jar$/i.test(fileName)) continue;
    const dest = path.join(modsDir, fileName);
    if (fileMatches(dest, { size: Number(m.size) || 0, sha1: m.sha1 })) {
      job.bytes = Math.min(job.totalBytes, job.bytes + (Number(m.size) || 0));
      emitSoon();
      continue;
    }
    const bases = hostCandidates(gid, g, w);
    const urls = bases.map((b) => `${b}/g/${gid}/${gtoken}/mod?wid=${widq}&name=${encodeURIComponent(fileName)}`);
    if (fallbackUrl[fileName]) urls.push(fallbackUrl[fileName]);
    const before = job.bytes;
    await downloadResumable(urls, dest, { size: Number(m.size) || 0, sha1: m.sha1 }, (n) => {
      job.bytes = Math.min(job.totalBytes, before + n);
      emitSoon();
    });
    job.bytes = Math.min(job.totalBytes, before + (Number(m.size) || 0));
    if (myEpoch !== epoch) return;
    emitSoon();
  }

  // Убираем из локальной сборки моды, которые владелец удалил из мира (пока мы были не в сети)
  if (myEpoch !== epoch) return;
  const manMods = new Set((Array.isArray(man.mods) ? man.mods : []).map((m) => String((m && m.fileName) || '')));
  const dropNames = [];
  for (const m of Array.isArray(w.modsAdded) ? w.modsAdded : []) {
    if (m && m.fileName && !manMods.has(String(m.fileName))) dropNames.push(String(m.fileName));
  }
  if (dropNames.length) {
    for (const fn of dropNames) {
      if (myEpoch !== epoch) return;
      if (!fn || fn !== path.basename(fn) || !/\.jar$/i.test(fn)) continue;
      const full = path.join(modsDir, fn);
      try { if (fs.existsSync(full)) await trashOrUnlink(full); } catch {}
    }
    w.modsAdded = (Array.isArray(w.modsAdded) ? w.modsAdded : []).filter((m) => !(m && dropNames.includes(String(m.fileName))));
    try { save(); } catch {}
  }

  const cur = state.groups[gid] && state.groups[gid].worlds.find((x) => x.id === wid);
  if (!cur || myEpoch !== epoch) return;
  cur.local = { versionId, worldName: targetName, syncedAt: Date.now(), isHost: false, files: filesCache };
  save();
}

function syncWorld(gid, wid) {
  const key = `${gid}|${wid}`;
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) return Promise.resolve({ ok: false, error: 'Мир не найден' });
  if (w.ownerId === meInfo().id) {
    // Свой мир не скачиваем — просто проверяем наличие
    return syncWorldInner(gid, wid, { stage: 'connecting' }).then(() => ({ ok: true })).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  }
  let job = syncJobs.get(key);
  if (job && job.promise) {
    job.again = true;
    return job.promise;
  }
  if (!job) {
    job = { running: false, queued: false, again: false, stage: 'queued', error: '', bytes: 0, totalBytes: 0, filesDone: 0, filesTotal: 0, buildText: '', startedAt: 0 };
    syncJobs.set(key, job);
  }
  job.queued = true;
  job.again = false;
  job.error = '';
  job.stage = 'queued';
  job.bytes = 0;
  job.totalBytes = 0;
  job.filesDone = 0;
  job.filesTotal = 0;
  job.buildText = '';
  job.promise = new Promise((resolve) => { job.resolve = resolve; });
  emitSoon();
  pumpSyncQueue();
  return job.promise;
}

function pumpSyncQueue() {
  if (syncActiveKey) return;
  let nextKey = '';
  for (const [k, j] of syncJobs) {
    if (j.queued && !j.running) { nextKey = k; break; }
  }
  if (!nextKey) return;
  const job = syncJobs.get(nextKey);
  syncActiveKey = nextKey;
  job.queued = false;
  job.running = true;
  runSyncJob(nextKey, job).catch(() => {}).finally(() => {
    syncActiveKey = '';
    pumpSyncQueue();
  });
}

async function runSyncJob(key, job) {
  const [gid, wid] = key.split('|');
  const myEpoch = epoch;
  job.startedAt = Date.now();
  for (;;) {
    job.again = false;
    try {
      job.stage = 'connecting';
      if (myEpoch !== epoch) throw new Error('Аккаунт переключён');
      await syncWorldInner(gid, wid, job);
      if (myEpoch !== epoch) throw new Error('Аккаунт переключён');
      job.stage = 'done';
      job.error = '';
      job.finishedAt = Date.now();
    } catch (e) {
      job.stage = 'error';
      job.error = String((e && e.message) || e).slice(0, 260);
    }
    save();
    emit();
    if (!job.again || myEpoch !== epoch) break;
  }
  job.running = false;
  const done = job.stage === 'done';
  if (done) {
    setTimeout(() => {
      const j = syncJobs.get(key);
      if (j === job && !j.running && !j.queued && !j.promise) { syncJobs.delete(key); emit(); }
    }, 12000);
    if (setTimeout && syncJobs.timerUnref) { /* no-op */ }
  } else {
    setTimeout(() => {
      const j = syncJobs.get(key);
      if (j === job && !j.running && !j.queued && !j.promise) { syncJobs.delete(key); emit(); }
    }, 30000);
  }
  const r = job.resolve;
  job.resolve = null;
  job.promise = null;
  if (r) r({ ok: done, error: job.error || '' });
}

/* ---------------- публичные операции ---------------- */

function viewState() {
  const me = meInfo();
  const now = Date.now();
  const friendMap = new Map();
  try {
    for (const f of social.getState().friends || []) friendMap.set(f.id, f);
  } catch {}
  const groups = Object.keys(state.groups).map((gid) => {
    const g = state.groups[gid];
    return {
      id: g.id, name: g.name, ownerId: g.ownerId, ownerNick: g.ownerNick, createdAt: g.createdAt,
      isOwner: g.ownerId === me.id,
      members: g.members.map((m) => {
        const f = friendMap.get(m.id);
        return { id: m.id, nick: m.nick || (f && f.nick) || '', online: m.id === me.id ? true : !!(f && f.online), isMe: m.id === me.id, isOwner: m.id === g.ownerId };
      }),
      messages: g.messages.slice(-200),
      unread: Number(state.unread[gid]) || 0,
      worlds: g.worlds.map((w) => {
        const job = syncJobs.get(`${gid}|${w.id}`);
        let sync = null;
        if (job) {
          sync = {
            running: !!job.running || !!job.queued, queued: !!job.queued, stage: job.stage, error: job.error || '',
            bytes: Number(job.bytes) || 0, totalBytes: Number(job.totalBytes) || 0,
            filesDone: Number(job.filesDone) || 0, filesTotal: Number(job.filesTotal) || 0,
            buildText: job.buildText || '', finishedAt: job.finishedAt || 0,
          };
        }
        const f = friendMap.get(w.ownerId);
        return {
          id: w.id, title: w.title, worldName: w.worldName, ownerId: w.ownerId, ownerNick: w.ownerNick,
          build: w.build, sharedAt: w.sharedAt, updatedAt: w.updatedAt, modsAdded: w.modsAdded, modsRemovedAt: w.modsRemovedAt || 0,
          isMine: w.ownerId === me.id,
          ownerOnline: w.ownerId === me.id ? true : !!(f && f.online),
          playActive: w.play && now - w.play.at < 3 * 3600 * 1000 ? w.play : null,
          local: w.local && w.local.versionId && w.local.worldName ? {
            versionId: w.local.versionId, worldName: w.local.worldName, syncedAt: w.local.syncedAt, isHost: !!w.local.isHost,
          } : null,
          sync,
        };
      }),
    };
  });
  return {
    me,
    groups,
    invites: state.invites,
    activeId: state.activeId,
    filePort: filePort || 0,
    relay: { quotaBlocked: typeof social.quotaWaitLeftMs === 'function' ? social.quotaWaitLeftMs() > 0 : false },
  };
}

function createGroup(name) {
  const nm = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 50);
  if (nm.length < 2) throw new Error('Название группы должно быть не короче 2 символов');
  const me = meInfo();
  if (!me.id) throw new Error('Профиль ещё не загружен');
  const gid = 'g' + crypto.randomBytes(6).toString('hex');
  const g = {
    id: gid, name: nm, ownerId: me.id, ownerNick: me.nick,
    token: crypto.randomBytes(12).toString('hex'), createdAt: Date.now(),
    members: [{ id: me.id, nick: me.nick }], messages: [], worlds: [], hosts: {},
  };
  state.groups[gid] = g;
  state.activeId = gid;
  save();
  try { social.kickStream(80); } catch {}
  emit();
  try { social.accountSyncChanged(); } catch {}
  return gid;
}

function removeGroup(gid) {
  const g = state.groups[gid];
  if (!g) return false;
  const me = meInfo();
  delete state.groups[gid];
  delete state.unread[gid];
  for (const w of g.worlds) {
    servedWorlds.delete(`${gid}|${w.id}`);
    const key = `${gid}|${w.id}`;
    const job = syncJobs.get(key);
    if (job && !job.running) syncJobs.delete(key);
  }
  if (state.activeId === gid) state.activeId = Object.keys(state.groups)[0] || '';
  save();
  sendRelay(groupTopic(gid), { t: 'grp-leave', gid, byId: me.id, from: { id: me.id, nick: me.nick }, at: Date.now() }).catch(() => {});
  try { social.kickStream(120); } catch {}
  emit();
  try { social.accountSyncChanged(); } catch {}
  return true;
}

function setActive(gid) {
  const id = state.groups[gid] ? gid : '';
  state.activeId = id;
  if (id) state.unread[id] = 0;
  save();
  emit();
  return true;
}

async function inviteFriend(gid, friendId) {
  const g = state.groups[gid];
  if (!g) throw new Error('Группа не найдена');
  const st = social.getState();
  const f = (st.friends || []).find((x) => x.id === friendId);
  if (!f) throw new Error('Друг не найден');
  const me = meInfo();
  const payload = {
    t: 'grp-invite', from: { id: me.id, nick: me.nick }, at: Date.now(),
    group: { id: g.id, name: g.name, token: g.token, ownerId: g.ownerId, ownerNick: g.ownerNick, members: g.members },
  };
  await sendRelay(social.inboxTopic(f.id), payload);
  const name = f.nick || friendId;
  // Инвайт мог уйти в историю, даже если друг был не в сети — он увидит его при следующем запуске
  return { ok: true, nick: name };
}

async function respondInvite(gid, accept) {
  const inv = state.invites.find((i) => i.gid === gid);
  if (!inv) throw new Error('Приглашение не найдено или уже обработано');
  state.invites = state.invites.filter((i) => i.gid !== gid);
  if (!accept) { save(); emit(); return false; }
  const me = meInfo();
  if (!state.groups[gid]) {
    const members = Array.isArray(inv.members) ? inv.members.slice(0, 120).map((m) => ({ id: String(m.id), nick: String(m.nick || '') })) : [];
    if (!members.some((m) => m.id === me.id)) members.push({ id: me.id, nick: me.nick });
    state.groups[gid] = normGroup({
      id: gid, name: inv.name || 'Группа', ownerId: inv.ownerId || inv.fromId, ownerNick: inv.ownerNick || inv.fromNick || '',
      token: inv.token, createdAt: inv.at || Date.now(), members, messages: [], worlds: [], hosts: {},
    });
    state.activeId = gid;
  }
  save();
  try { social.kickStream(80); } catch {}
  emit();
  const g = state.groups[gid];
  sendRelay(groupTopic(gid), { t: 'grp-join', gid, from: { id: me.id, nick: me.nick }, at: Date.now() }).catch(() => {});
  publishSync(g);
  try { social.accountSyncChanged(); } catch {}
  return true;
}

async function sendChat(gid, text) {
  const g = state.groups[gid];
  if (!g) throw new Error('Группа не найдена');
  const t = String(text || '').trim().slice(0, MAX_MSG);
  if (!t) throw new Error('Пустое сообщение');
  const me = meInfo();
  const mid = 'm' + crypto.randomBytes(6).toString('hex');
  const at = Date.now();
  const msg = { mid, fromId: me.id, nick: me.nick, text: t, at };
  g.messages.push(msg);
  if (g.messages.length > MAX_CHAT) g.messages = g.messages.slice(-MAX_CHAT);
  save();
  emit();
  try {
    await sendRelay(groupTopic(gid), { t: 'grp-msg', gid, mid, from: { id: me.id, nick: me.nick }, text: t, at });
  } catch (e) {
    msg.failed = true;
    save();
    emit();
    throw new Error(`Сообщение сохранено локально, но не отправлено: ${(e && e.message) || e}`);
  }
  return { mid, at };
}

function listLocalWorlds() {
  const s = settings.getSettings();
  const out = [];
  for (const v of settings.listVersions(s.mcDir)) {
    let info;
    try { info = settings.getInstanceInfo(v); } catch { continue; }
    if (!info || !info.exists) continue;
    const saves = path.join(info.instanceDir, 'saves');
    const worlds = [];
    let ents = [];
    try { ents = fs.readdirSync(saves, { withFileTypes: true }); } catch {}
    for (const d of ents) {
      if (!d.isDirectory()) continue;
      const lp = path.join(saves, d.name, 'level.dat');
      let st;
      try { st = fs.statSync(lp); } catch { continue; }
      if (!st.isFile()) continue;
      worlds.push({ name: d.name, mtime: st.mtimeMs });
    }
    if (!worlds.length) continue;
    out.push({
      versionId: v, buildName: v, mc: info.mcVersion || '', loader: normLoader(info.loader),
      loaderVersion: info.loaderVersion || '', worlds,
    });
  }
  return out;
}

async function shareWorld(gid, opts) {
  const g = state.groups[gid];
  if (!g) throw new Error('Группа не найдена');
  const o = opts && typeof opts === 'object' ? opts : {};
  const versionId = String(o.versionId || '');
  const worldName = String(o.worldName || '');
  if (!versionId || !worldName || worldName !== path.basename(worldName)) throw new Error('Не выбрана сборка или мир');
  const info = settings.getInstanceInfo(versionId);
  if (!info.exists) throw new Error('Сборка не найдена');
  const worldDir = path.join(info.instanceDir, 'saves', worldName);
  if (!worldName || !fs.existsSync(path.join(worldDir, 'level.dat'))) throw new Error('Мир не найден в выбранной сборке');
  const me = meInfo();
  const title = String(o.title || worldName).replace(/\s+/g, ' ').trim().slice(0, 80) || worldName;
  const build = { buildName: info.versionId, mc: info.mcVersion || '', loader: normLoader(info.loader), loaderVersion: info.loaderVersion || '' };

  const port = await ensureFileServer();
  let w = g.worlds.find((x) => x.ownerId === me.id && x.worldName === worldName && x.build.buildName === build.buildName);
  if (!w) {
    w = normWorld({ id: 'w' + crypto.randomBytes(4).toString('hex'), title, worldName, ownerId: me.id, ownerNick: me.nick, build, port, sharedAt: Date.now(), updatedAt: Date.now(), modsAdded: [] }, me.id, me.nick);
    g.worlds.push(w);
  }
  w.title = title;
  w.build = build;
  w.port = port;
  w.updatedAt = Date.now();
  w.local = { versionId: info.versionId, worldName, syncedAt: w.local && w.local.syncedAt ? w.local.syncedAt : 0, isHost: true, files: (w.local && w.local.files) || {} };
  servedWorlds.set(`${gid}|${w.id}`, { versionId: info.versionId, worldName });
  g.hosts[me.id] = { port, at: Date.now() };
  save();
  emit();
  try { social.accountSyncChanged(); } catch {}
  const meta = normWorld(w, me.id, me.nick);
  await sendRelay(groupTopic(gid), { t: 'grp-world', gid, from: { id: me.id, nick: me.nick }, at: Date.now(), world: { ...meta, port } });
  emit();
  return w.id;
}

function ensureLocalWorldForStart(gid, w) {
  const me = meInfo();
  if (w.ownerId === me.id) {
    if (w.local && w.local.versionId && worldDirExists(w.local.versionId, w.local.worldName)) return true;
    const nm = safeVersionName(w.build.buildName);
    if (nm && worldDirExists(nm, w.worldName)) {
      w.local = { versionId: nm, worldName: w.worldName, syncedAt: w.local && w.local.syncedAt || 0, isHost: true, files: (w.local && w.local.files) || {} };
      return true;
    }
    return false;
  }
  if (w.local && w.local.versionId && worldDirExists(w.local.versionId, w.local.worldName)) return true;
  return false;
}

async function startGroupServer(gid, wid, opts) {
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  const o = opts && typeof opts === 'object' ? opts : {};
  // Если мира ещё нет локально — сначала синхронизируем
  if (!ensureLocalWorldForStart(gid, w)) {
    if (w.ownerId === meInfo().id) throw new Error('Мир не найден на диске в этой сборке');
    const r = await syncWorld(gid, wid);
    if (!r || !r.ok) throw new Error(r && r.error ? r.error : 'Не удалось скачать мир');
  }
  if (!ensureLocalWorldForStart(gid, w)) throw new Error('Мир не найден локально после скачивания');
  const st = server.getStatus();
  if (st.active) {
    if (st.world === w.local.worldName && st.versionId === w.local.versionId) return st;
    throw new Error('Сервер уже запущен для другого мира. Остановите его на главной странице.');
  }
  const prev = settings.getSettings().versionId;
  const port = Number(o.port) || Number(settings.getSettings().serverPort) || 25565;
  settings.updateSettings({ versionId: w.local.versionId, serverPort: port, serverCheats: !!o.cheats });
  try {
    await server.start({ world: w.local.worldName, port, cheats: !!o.cheats });
  } catch (e) {
    try { settings.updateSettings({ versionId: prev }); } catch {}
    throw e;
  }
  const me = meInfo();
  let fport = 0;
  try {
    fport = await ensureFileServer();
    servedWorlds.set(`${gid}|${wid}`, { versionId: w.local.versionId, worldName: w.local.worldName });
    w.port = fport;
    g.hosts[me.id] = { port: fport, at: Date.now() };
  } catch {}
  w.play = { byId: me.id, byNick: me.nick, at: Date.now() };
  save();
  emit();
  sendRelay(groupTopic(gid), { t: 'grp-play', gid, wid, worldTitle: w.title, port: fport, from: { id: me.id, nick: me.nick }, at: Date.now() }).catch(() => {});
  return server.getStatus();
}

async function trashOrUnlink(full) {
  try {
    const { shell } = require('electron');
    if (shell && typeof shell.trashItem === 'function') { await shell.trashItem(full); return; }
  } catch {}
  await fs.promises.unlink(full);
}

function ownerVersionIdForWorld(w) {
  const me = meInfo();
  let versionId = (w.local && w.local.versionId) || '';
  if (!versionId && w.ownerId === me.id) {
    const nm = safeVersionName(w.build && w.build.buildName);
    try {
      if (nm && settings.getInstanceInfo(nm).exists) {
        versionId = nm;
        w.local = { ...(w.local || {}), versionId: nm, worldName: w.worldName, syncedAt: (w.local && w.local.syncedAt) || 0, isHost: true, files: (w.local && w.local.files) || {} };
      }
    } catch {}
  }
  return versionId;
}

function listWorldMods(gid, wid) {
  const me = meInfo();
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  let versionId = (w.local && w.local.versionId) || '';
  if (!versionId && w.ownerId === me.id) {
    const nm = safeVersionName(w.build && w.build.buildName);
    try { if (nm && settings.getInstanceInfo(nm).exists) versionId = nm; } catch {}
  }
  const metas = new Map((Array.isArray(w.modsAdded) ? w.modsAdded : []).filter((m) => m && m.fileName).map((m) => [m.fileName, m]));
  const out = [];
  const seen = new Set();
  if (versionId) {
    let info = null;
    try { info = settings.getInstanceInfo(versionId); } catch {}
    const mdir = info && info.exists ? path.join(info.instanceDir, 'mods') : '';
    let ents = [];
    try { ents = mdir ? fs.readdirSync(mdir, { withFileTypes: true }) : []; } catch {}
    for (const d of ents) {
      if (!d.isFile() || !/\.jar$/i.test(d.name)) continue;
      let st;
      try { st = fs.statSync(path.join(mdir, d.name)); } catch { continue; }
      const meta = metas.get(d.name) || null;
      seen.add(d.name);
      out.push({
        fileName: d.name,
        title: (meta && meta.title) || d.name.replace(/\.jar$/i, ''),
        size: st.size,
        projectId: (meta && meta.projectId) || '',
        addedByNick: (meta && meta.addedByNick) || '',
        added: !!meta,
      });
    }
    // Если сборка есть, но файл из modsAdded пропал с диска — показываем, чтобы можно было убрать запись
    for (const m of Array.isArray(w.modsAdded) ? w.modsAdded : []) {
      if (!m || !m.fileName || seen.has(m.fileName)) continue;
      seen.add(m.fileName);
      out.push({
        fileName: m.fileName, title: m.title || m.fileName, size: Number(m.size) || 0,
        projectId: m.projectId || '', addedByNick: m.addedByNick || '', added: true, missing: true,
      });
    }
  } else {
    for (const m of Array.isArray(w.modsAdded) ? w.modsAdded : []) {
      if (!m || !m.fileName) continue;
      out.push({
        fileName: m.fileName, title: m.title || m.fileName, size: Number(m.size) || 0,
        projectId: m.projectId || '', addedByNick: m.addedByNick || '', added: true, missing: true,
      });
    }
  }
  out.sort((a, b) => String(a.title).localeCompare(String(b.title), 'ru'));
  return { versionId, isMine: w.ownerId === me.id, mods: out };
}

async function removeModFromWorld(gid, wid, fileName) {
  const me = meInfo();
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  if (w.ownerId !== me.id) throw new Error('Удалять моды из мира может только его владелец');
  const fn = String(fileName || '');
  if (!fn || fn !== path.basename(fn) || !/\.jar(\.disabled)?$/i.test(fn)) throw new Error('Некорректное имя файла мода');
  const versionId = ownerVersionIdForWorld(w);
  let removedDisk = false;
  if (versionId) {
    let info = null;
    try { info = settings.getInstanceInfo(versionId); } catch {}
    if (info && info.exists) {
      const mdir = path.resolve(info.instanceDir, 'mods');
      const full = path.resolve(mdir, fn);
      if (!full.startsWith(mdir + path.sep)) throw new Error('Некорректный путь');
      if (fs.existsSync(full)) { await trashOrUnlink(full); removedDisk = true; }
    }
  }
  const meta = (Array.isArray(w.modsAdded) ? w.modsAdded : []).find((x) => x && x.fileName === fn) || null;
  if (!removedDisk && !meta) throw new Error('Мод не найден в мире');
  const title = (meta && meta.title) || fn;
  w.modsAdded = (Array.isArray(w.modsAdded) ? w.modsAdded : []).filter((x) => x && x.fileName !== fn);
  const now = Date.now();
  w.modsRemovedAt = Math.max(Number(w.modsRemovedAt) || 0, now);
  w.updatedAt = now;
  save();
  emit();
  let relayError = '';
  try {
    await sendRelay(groupTopic(gid), {
      t: 'grp-mod-del', gid, wid, from: { id: me.id, nick: me.nick }, at: now, fileNames: [fn],
    });
  } catch (e) { relayError = String((e && e.message) || e); }
  return { ok: true, fileName: fn, title, relayError };
}

async function removeAllModsFromWorld(gid, wid) {
  const me = meInfo();
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  if (w.ownerId !== me.id) throw new Error('Удалять моды из мира может только его владелец');
  const versionId = ownerVersionIdForWorld(w);
  const names = new Set();
  for (const m of Array.isArray(w.modsAdded) ? w.modsAdded : []) {
    if (m && m.fileName && m.fileName === path.basename(m.fileName) && /\.jar(\.disabled)?$/i.test(m.fileName)) names.add(m.fileName);
  }
  let info = null;
  if (versionId) {
    try { info = settings.getInstanceInfo(versionId); } catch {}
  }
  if (info && info.exists) {
    const mdir = path.resolve(info.instanceDir, 'mods');
    let ents = [];
    try { ents = fs.readdirSync(mdir, { withFileTypes: true }); } catch {}
    for (const d of ents) {
      if (!d.isFile() || !/\.jar(\.disabled)?$/i.test(d.name)) continue;
      names.add(d.name);
    }
  }
  if (!names.size) throw new Error('В мире нет модов для удаления');
  const failed = [];
  const removedNames = [];
  if (info && info.exists) {
    const mdir = path.resolve(info.instanceDir, 'mods');
    for (const n of names) {
      const full = path.resolve(mdir, n);
      if (!full.startsWith(mdir + path.sep)) continue;
      if (!fs.existsSync(full)) { removedNames.push(n); continue; }
      try { await trashOrUnlink(full); removedNames.push(n); } catch (e) { failed.push({ fileName: n, error: (e && e.message) || String(e) }); }
    }
  } else {
    for (const n of names) removedNames.push(n);
  }
  w.modsAdded = [];
  const now = Date.now();
  w.modsRemovedAt = Math.max(Number(w.modsRemovedAt) || 0, now);
  w.updatedAt = now;
  save();
  emit();
  let relayError = '';
  try {
    await sendRelay(groupTopic(gid), {
      t: 'grp-mod-del', gid, wid, from: { id: me.id, nick: me.nick }, at: now, fileNames: removedNames,
    });
  } catch (e) { relayError = String((e && e.message) || e); }
  return { ok: true, total: names.size, removed: removedNames.length, failed, relayError };
}

async function installModToWorld(gid, wid, opts) {
  const g = state.groups[gid];
  const w = g && g.worlds.find((x) => x.id === wid);
  if (!g || !w) throw new Error('Мир не найден в группе');
  const o = opts && typeof opts === 'object' ? opts : {};
  const me = meInfo();
  if (w.ownerId !== me.id) throw new Error('Добавлять моды в мир может только его владелец');
  // Нужна локальная сборка мира
  let versionId = w.local && w.local.versionId ? w.local.versionId : '';
  if (!versionId) {
    if (w.ownerId === me.id) {
      const nm = safeVersionName(w.build.buildName);
      if (settings.getInstanceInfo(nm).exists) { versionId = nm; w.local = { versionId: nm, worldName: w.worldName, syncedAt: 0, isHost: true, files: {} }; }
    } else {
      const r = await syncWorld(gid, wid);
      if (!r || !r.ok) throw new Error((r && r.error) || 'Сначала нужно скачать мир');
      versionId = (w.local && w.local.versionId) || '';
    }
  }
  if (!versionId) throw new Error('Сборка мира не найдена');
  const before = settings.getSettings().versionId;
  if (before !== versionId) settings.updateSettings({ versionId });
  let res;
  try {
    res = await catalog.installProject(o.projectId, o.slug || '', o.title || '', {
      kind: 'mod', source: o.source === 'curseforge' ? 'curseforge' : '',
      versionId: o.versionId ? String(o.versionId) : '', versionNumber: o.versionNumber ? String(o.versionNumber) : '',
      mc: w.build && w.build.mc ? w.build.mc : '', loader: w.build && w.build.loader ? w.build.loader : '',
    });
  } finally {
    if (before && before !== versionId) {
      try { settings.updateSettings({ versionId: before }); } catch {}
    }
  }
  // Находим установленный jar и рассылаем группе
  const listInstalled = res && Array.isArray(res.installed) ? res.installed : [];
  const listUnchanged = res && Array.isArray(res.unchanged) ? res.unchanged : [];
  const entry = listInstalled.find((x) => x && x.projectId === o.projectId)
    || listInstalled[0]
    || listUnchanged.find((x) => x && x.projectId === o.projectId)
    || null;
  let fileName = entry && entry.fileName ? String(entry.fileName) : '';
  let modInfo = null;
  try {
    const info = settings.getInstanceInfo(versionId);
    const mdir = path.join(info.instanceDir, 'mods');
    if (!fileName && o.projectId) {
      // ищем по имени файла из состояния каталога
      try {
        const st = catalog.loadState();
        const proj = st && st.projects ? st.projects[o.projectId] : null;
        if (proj && proj.fileName) fileName = String(proj.fileName);
      } catch {}
    }
    if (fileName) {
      const full = path.join(mdir, path.basename(fileName));
      if (fs.existsSync(full)) {
        const st = fs.statSync(full);
        const sha1 = hashFileSync(full);
        modInfo = {
          projectId: String(o.projectId || ''), title: String(o.title || fileName).slice(0, 120), fileName: path.basename(fileName),
          sha1, size: st.size, url: String((entry && entry.url) || '').slice(0, 600),
          addedAt: Date.now(), addedBy: me.id, addedByNick: me.nick,
        };
      }
    }
  } catch {}
  if (!modInfo) throw new Error('Мод установлен, но файл не найден в папке mods сборки');
  // Добавляем в мир (заменяя прежнюю запись с тем же файлом/хешем)
  w.modsAdded = (Array.isArray(w.modsAdded) ? w.modsAdded : [])
    .filter((x) => x && (x.fileName !== modInfo.fileName && (!modInfo.sha1 || x.sha1 !== modInfo.sha1)));
  w.modsAdded.push(modInfo);
  w.updatedAt = Date.now();
  save();
  emit();
  sendRelay(groupTopic(gid), {
    t: 'grp-mod', gid, wid, from: { id: me.id, nick: me.nick }, at: Date.now(),
    mod: { projectId: modInfo.projectId, title: modInfo.title, fileName: modInfo.fileName, sha1: modInfo.sha1, size: modInfo.size, url: modInfo.url },
  }).catch((e) => {
    throw new Error(`Мод установлен, но не отправлен группе: ${(e && e.message) || e}`);
  });
  return { fileName: modInfo.fileName, sha1: modInfo.sha1, installed: res };
}

/* ---------------- сервер/сеть ---------------- */

function onServerChanged(status) {
  try {
    if (!initialized || !status || !status.active || !status.world) { lastPlayKey = ''; return { type: 'server' }; }
    const me = meInfo();
    const key = `${status.versionId}|${status.world}`;
    for (const gid of Object.keys(state.groups)) {
      const g = state.groups[gid];
      const w = g.worlds.find((x) => x.ownerId === me.id && (x.worldName === status.world) && x.build.buildName === status.versionId);
      if (!w) continue;
      const pk = `${gid}|${w.id}`;
      if (lastPlayKey === pk) return { type: 'server' };
      lastPlayKey = pk;
      w.play = { byId: me.id, byNick: me.nick, at: Date.now() };
      save();
      ensureFileServer().then((port) => {
        if (port) { w.port = port; g.hosts[me.id] = { port, at: Date.now() }; servedWorlds.set(pk, { versionId: w.local.versionId, worldName: w.local.worldName }); }
        sendRelay(groupTopic(gid), { t: 'grp-play', gid, wid: w.id, worldTitle: w.title, port: w.port || 0, from: { id: me.id, nick: me.nick }, at: Date.now() }).catch(() => {});
      }).catch(() => {});
      emit();
      return { type: 'server' };
    }
  } catch {}
  return { type: 'server' };
}

async function restoreServing() {
  const myEpoch = epoch;
  const me = meInfo();
  const mine = [];
  for (const gid of Object.keys(state.groups)) {
    for (const w of state.groups[gid].worlds) if (w.ownerId === me.id) mine.push({ gid, w });
  }
  if (!mine.length) return;
  let port = 0;
  try { port = await ensureFileServer(); } catch { return; }
  if (myEpoch !== epoch) return;
  for (const { gid, w } of mine) {
    if (!w.local || !w.local.versionId) continue;
    if (!worldDirExists(w.local.versionId, w.local.worldName)) continue;
    servedWorlds.set(`${gid}|${w.id}`, { versionId: w.local.versionId, worldName: w.local.worldName });
    w.port = port;
    state.groups[gid].hosts[me.id] = { port, at: Date.now() };
  }
  save();
}

/* ---------------- служебное ---------------- */

function exportSyncGroups() {
  const out = [];
  for (const gid of Object.keys(state.groups)) {
    const g = state.groups[gid];
    if (!g) continue;
    out.push({
      id: g.id,
      name: g.name,
      ownerId: g.ownerId,
      ownerNick: g.ownerNick,
      token: g.token,
      createdAt: g.createdAt,
      members: (g.members || []).slice(0, 120).map((m) => ({ id: m.id, nick: m.nick || '' })),
      messages: (g.messages || []).slice(-80).map((m) => ({
        mid: m.mid || '', fromId: m.fromId || '', nick: m.nick || '', text: m.text || '', at: m.at || 0,
      })),
      worlds: (g.worlds || []).map((w) => ({
        id: w.id, title: w.title, worldName: w.worldName, ownerId: w.ownerId, ownerNick: w.ownerNick,
        build: w.build ? { buildName: w.build.buildName || '', mc: w.build.mc || '', loader: w.build.loader || '', loaderVersion: w.build.loaderVersion || '' } : null,
        port: Number(w.port) || 0, sharedAt: Number(w.sharedAt) || 0, updatedAt: Number(w.updatedAt) || 0,
        play: w.play || null,
      })),
    });
  }
  return out;
}

function mergeSyncGroups(list) {
  if (!Array.isArray(list) || !list.length) return false;
  let changed = false;
  const me = meInfo();
  const isKm = (v) => /^KM-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(String(v || ''));
  for (const raw of list.slice(0, 80)) {
    if (!raw || typeof raw !== 'object') continue;
    const gid = String(raw.id || '');
    if (!/^g[0-9a-f]{12}$/.test(gid)) continue;
    const token = String(raw.token || '');
    if (!/^[0-9a-f]{8,48}$/.test(token)) continue;
    const members = [];
    for (const m of Array.isArray(raw.members) ? raw.members.slice(0, 120) : []) {
      if (!m) continue;
      const id = String(m.id || '').toUpperCase();
      if (!isKm(id)) continue;
      members.push({ id, nick: String(m.nick || '').slice(0, 32) });
    }
    if (me.id && !members.some((m) => m.id === me.id)) members.push({ id: me.id, nick: me.nick || '' });
    const name = String(raw.name || 'Группа').slice(0, 50) || 'Группа';
    let g = state.groups[gid];
    if (!g) {
      g = normGroup({
        id: gid, name, ownerId: String(raw.ownerId || ''), ownerNick: String(raw.ownerNick || '').slice(0, 32),
        token, createdAt: Number(raw.createdAt) || Date.now(), members, messages: [], worlds: [], hosts: {},
      });
      for (const m of Array.isArray(raw.messages) ? raw.messages.slice(-80) : []) {
        if (!m || typeof m.text !== 'string' || !m.text) continue;
        const mid = String(m.mid || '');
        if (!mid || g.messages.some((x) => x.mid === mid)) continue;
        g.messages.push({ mid, fromId: String(m.fromId || ''), nick: String(m.nick || '').slice(0, 32), text: m.text.slice(0, MAX_MSG), at: Number(m.at) || Date.now() });
      }
      for (const w of Array.isArray(raw.worlds) ? raw.worlds : []) {
        if (!w || !/^w[0-9a-f]{8}$/.test(String(w.id || ''))) continue;
        g.worlds.push(normWorld({ ...w, id: String(w.id), ownerId: String(w.ownerId || raw.ownerId || '') }, String(w.ownerId || raw.ownerId || ''), String(w.ownerNick || raw.ownerNick || '')));
      }
      state.groups[gid] = g;
      if (!state.activeId) state.activeId = gid;
      changed = true;
      continue;
    }
    for (const m of members) {
      const cur = g.members.find((x) => x.id === m.id);
      if (!cur) { g.members.push({ id: m.id, nick: m.nick }); changed = true; }
      else if (m.nick && cur.nick !== m.nick) { cur.nick = m.nick; changed = true; }
    }
    if (raw.ownerId && g.ownerId && g.ownerId === raw.ownerId && raw.name && g.name !== name) { g.name = name; changed = true; }
    if (!g.ownerNick && raw.ownerNick) { g.ownerNick = String(raw.ownerNick).slice(0, 32); changed = true; }
    for (const m of Array.isArray(raw.messages) ? raw.messages.slice(-80) : []) {
      if (!m || typeof m.text !== 'string' || !m.text) continue;
      const mid = String(m.mid || '');
      if (!mid || g.messages.some((x) => x.mid === mid)) continue;
      g.messages.push({ mid, fromId: String(m.fromId || ''), nick: String(m.nick || '').slice(0, 32), text: m.text.slice(0, MAX_MSG), at: Number(m.at) || Date.now() });
      changed = true;
    }
    if (g.messages.length > MAX_CHAT) g.messages = g.messages.slice(-MAX_CHAT);
    for (const w of Array.isArray(raw.worlds) ? raw.worlds : []) {
      if (!w || !/^w[0-9a-f]{8}$/.test(String(w.id || ''))) continue;
      const wid = String(w.id);
      let cur = g.worlds.find((x) => x.id === wid);
      const ownerId = String(w.ownerId || raw.ownerId || '');
      const ownerNick = String(w.ownerNick || raw.ownerNick || '');
      if (!cur) {
        cur = normWorld({ ...w, id: wid, ownerId }, ownerId, ownerNick);
        g.worlds.push(cur);
        changed = true;
        continue;
      }
      if (cur.ownerId && ownerId && cur.ownerId !== ownerId) continue;
      const title = String(w.title || cur.title || 'Мир').slice(0, 80);
      const worldName = String(w.worldName || cur.worldName || '').slice(0, 120);
      const port = Number(w.port) || 0;
      const build = w.build && typeof w.build === 'object' ? {
        buildName: String(w.build.buildName || '').slice(0, 60), mc: String(w.build.mc || '').slice(0, 30),
        loader: normLoader(w.build.loader), loaderVersion: String(w.build.loaderVersion || '').slice(0, 40),
      } : cur.build;
      if (cur.title !== title) { cur.title = title; changed = true; }
      if (worldName && cur.worldName !== worldName) { cur.worldName = worldName; changed = true; }
      if (ownerNick && cur.ownerNick !== ownerNick) { cur.ownerNick = ownerNick; changed = true; }
      if (port && cur.port !== port) { cur.port = port; changed = true; }
      if (build && JSON.stringify(cur.build) !== JSON.stringify(build)) { cur.build = build; changed = true; }
      if (Number(w.sharedAt) && cur.sharedAt !== Number(w.sharedAt)) { cur.sharedAt = Number(w.sharedAt); changed = true; }
      if (Number(w.updatedAt) && cur.updatedAt !== Number(w.updatedAt)) { cur.updatedAt = Number(w.updatedAt); changed = true; }
      if (w.play && typeof w.play === 'object' && w.play.byId && (!cur.play || cur.play.at !== Number(w.play.at))) {
        cur.play = { byId: String(w.play.byId), byNick: String(w.play.byNick || '').slice(0, 32), at: Number(w.play.at) || 0 };
        changed = true;
      }
    }
  }
  if (changed) {
    save();
    emit();
  }
  return changed;
}

async function pollGroupTopics() {
  if (!initialized) return;
  const topics = activeTopics();
  if (!topics.length) return;
  const since = Math.floor((Date.now() - 3 * 3600 * 1000) / 1000);
  let list = [];
  try { list = await social.pollTopicList(topics.join(','), since); } catch { return; }
  for (const m of list) {
    try {
      let p;
      try { p = JSON.parse(m.message); } catch { continue; }
      if (!p || typeof p !== 'object') continue;
      await handleExtraMessage(String(m.topic || ''), p, m);
    } catch {}
  }
}

function init() {
  if (initialized) return;
  initialized = true;
  load();
  loadHashCache();
  social.setHooks({
    extraTopics: activeTopics,
    onExtraMessage: handleExtraMessage,
    onInboxExtra: handleInboxExtra,
    getSyncGroups: exportSyncGroups,
    mergeSyncGroups: mergeSyncGroups,
  });
  if (pollTimer) { try { clearInterval(pollTimer); } catch {} }
  pollTimer = setInterval(() => { pollGroupTopics().catch(() => {}); }, 45000);
  if (pollTimer.unref) pollTimer.unref();
  try { social.kickStream(150); } catch {}
  restoreServing().catch(() => {});
}

function reload() {
  epoch++;
  syncActiveKey = '';
  for (const [, j] of syncJobs) { try { if (j.resolve) j.resolve({ ok: false, error: 'Аккаунт переключён' }); } catch {} }
  syncJobs.clear();
  servedWorlds.clear();
  lastPlayKey = '';
  loadHashCache();
  state = defaultState();
  load();
  emit();
  try { social.kickStream(120); } catch {}
  restoreServing().catch(() => {});
}

function shutdown() {
  if (!initialized) return;
  initialized = false;
  if (pollTimer) { try { clearInterval(pollTimer); } catch {} pollTimer = null; }
  if (emitTimer) { try { clearTimeout(emitTimer); } catch {} emitTimer = null; }
  if (hashSaveTimer) { try { clearTimeout(hashSaveTimer); } catch {} hashSaveTimer = null; }
  saveHashCache();
  save();
  try { social.setHooks({ extraTopics: null, onExtraMessage: null, onInboxExtra: null, getSyncGroups: null, mergeSyncGroups: null }); } catch {}
  try { if (fileServer) fileServer.close(); } catch {}
  fileServer = null;
  try {
    for (const [, job] of syncJobs) { if (job.resolve) job.resolve({ ok: false, error: 'Лаунчер закрывается' }); }
    syncJobs.clear();
  } catch {}
  epoch++;
}

module.exports = {
  init, shutdown, reload, getState: viewState,
  createGroup, removeGroup, setActive, inviteFriend, respondInvite, sendChat,
  listLocalWorlds, shareWorld, syncWorld, startGroupServer, installModToWorld,
  listWorldMods, removeModFromWorld, removeAllModsFromWorld, onServerChanged,
  exportSyncGroups, mergeSyncGroups,
  _test: { groupTopic, safeRel, safeWorldName, normLoader, buildManifest, handleHttp, ensureFileServer, resolveLocalBuild, activeTopics, handleExtraMessage, exportSyncGroups, mergeSyncGroups },
};
