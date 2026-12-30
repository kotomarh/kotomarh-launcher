'use strict';

/**
 * Автономный процесс сервера: живёт отдельно от окна лаунчера.
 * Запускает Java, пишет лог, следит за готовностью/игроками/UPnP и отдаёт
 * состояние через именованный канал. Останавливается только по команде stop
 * (кнопка «Остановить сервер» в лаунчере) или если сервер завершился сам.
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const upnp = require('./upnp');

const cfgFile = process.argv[2];
let cfg = null;
try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { process.exit(2); }

const START_TIMEOUT_MS = Number(cfg.startTimeoutMs) || 5 * 60 * 1000;
const STOP_WAIT_MS = 15000;
const MAX_PLAYERS = 20;

const state = {
  phase: 'starting',
  done: false,
  pid: 0,
  daemonPid: process.pid,
  world: cfg.world || '',
  port: Number(cfg.port) || 25565,
  cheats: !!cfg.cheats,
  players: [],
  maxPlayers: MAX_PLAYERS,
  startedAt: 0,
  lastLine: '',
  progress: 'Запускаю сервер…',
  error: '',
  logFile: cfg.logFile || '',
  build: cfg.build || null,
  upnp: { ok: false, mapped: false, pending: false, externalIp: '', localIp: '', port: 0, error: '' },
  lastExit: null,
  srvDir: cfg.srvDir || '',
  lanIp: '',
  versionId: (cfg.build && cfg.build.buildName) || '',
  mcVersion: (cfg.build && cfg.build.mc) || '',
  loader: (cfg.build && cfg.build.loader) || '',
  loaderVersion: (cfg.build && cfg.build.loaderVersion) || '',
  java: cfg.java || null,
};

let logFd = null;
let saveTimer = null;
let lastSave = 0;
let javaProc = null;
let stopping = false;
let readyTimer = null;
let forceTimer = null;
let finished = false;

function openLog() {
  try { logFd = fs.openSync(state.logFile, 'a'); } catch { logFd = null; }
}
function writeLog(text) {
  if (logFd === null) return;
  try { fs.writeSync(logFd, text + '\n'); } catch {}
}
function logLine(line) {
  const text = `[${new Date().toLocaleTimeString('ru-RU')}] ${line}`;
  state.lastLine = String(line).slice(0, 260);
  writeLog(text);
  persist(false);
}
function persist(force) {
  const write = () => {
    saveTimer = null;
    lastSave = Date.now();
    try {
      const tmp = cfg.stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      try { fs.renameSync(tmp, cfg.stateFile); } catch { try { fs.unlinkSync(cfg.stateFile); } catch {} fs.renameSync(tmp, cfg.stateFile); }
    } catch {}
  };
  if (force) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    write();
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(write, 150);
  if (saveTimer.unref) saveTimer.unref();
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
}

function statusPayload() {
  const running = state.phase === 'running';
  const u = state.upnp || {};
  return {
    ...state,
    active: ['installing', 'starting', 'running', 'stopping'].includes(state.phase),
    starting: state.phase === 'starting' || state.phase === 'installing',
    running,
    players: state.players.slice(),
    upnp: {
      ok: !!u.ok, mapped: !!u.mapped, pending: !!u.pending,
      externalIp: running ? (u.externalIp || '') : '',
      localIp: running ? (u.localIp || '') : '',
      port: running ? (u.port || 0) : 0,
      error: running ? (u.error || '') : '',
    },
    lanIp: running ? upnp.localIp() : '',
  };
}

function onServerLine(line) {
  if (!line) return;
  logLine(line);
  // Ванильный сервер печатает время с точкой или запятой: Done (1.319s)! / Done (1,319s)!
  if (/Done \([\d.,]+s\)!\s*For help/i.test(line)) { onReady(); return; }
  if (/FAILED TO BIND TO PORT|Address already in use|Perhaps a server is already running/i.test(line)) {
    state.error = `Не удалось занять порт ${state.port}. Возможно, он уже используется другой программой или сервером — укажите другой порт.`;
    persist(false);
    return;
  }
  const jm = line.match(/([A-Za-z0-9_]{1,32}) joined the game\s*$/);
  if (jm) {
    if (!state.players.includes(jm[1])) state.players.push(jm[1]);
    logLine(`Игрок ${jm[1]} зашёл на сервер.`);
    persist(true);
    if (cfg.cheats) grantCheats(jm[1]);
    return;
  }
  const lm = line.match(/([A-Za-z0-9_]{1,32}) left the game\s*$/);
  if (lm) {
    state.players = state.players.filter((p) => p !== lm[1]);
    logLine(`Игрок ${lm[1]} вышел с сервера.`);
    persist(true);
    return;
  }
  if (/Stopping server/i.test(line) && state.phase === 'running') {
    state.phase = 'stopping';
    state.progress = 'Останавливаю сервер…';
    persist(true);
  }
}

/** Читы включены: выдаём зашедшему игроку права оператора (команды, /gamemode, /give и т.д.). */
function grantCheats(name) {
  if (!/^[A-Za-z0-9_]{1,32}$/.test(String(name || ''))) return;
  // Небольшая задержка: игрок уже в игре, но сервер успевает добавить его в список игроков.
  const t = setTimeout(() => {
    if (finished || !javaProc || !javaProc.stdin || javaProc.stdin.destroyed) return;
    try {
      javaProc.stdin.write(`op ${name}\n`);
      logLine(`Читы включены: игроку ${name} выданы права оператора.`);
    } catch {}
  }, 500);
  if (t.unref) t.unref();
}

function onReady() {
  if (state.phase !== 'starting') return;
  if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
  state.phase = 'running';
  state.startedAt = Date.now();
  state.progress = '';
  persist(true);
  startUpnp();
}

function startUpnp() {
  if (cfg.upnpWanted === false) return;
  const port = state.port;
  state.upnp = { ok: false, mapped: false, externalIp: '', localIp: upnp.localIp(), port, error: '', pending: true };
  persist(true);
  upnp.mapPort({ port, lanIp: upnp.localIp() }).then((res) => {
    if (!javaProc || state.port !== port || state.phase !== 'running') {
      try { upnp.unmapPort({ port, controlURL: res.controlURL, serviceType: res.serviceType }).catch(() => {}); } catch {}
      return;
    }
    state.upnp = {
      ok: true, mapped: true, port, externalIp: res.externalIp || '', localIp: res.localIp || '', error: '',
      controlURL: res.controlURL, serviceType: res.serviceType, pending: false,
    };
    if (res.externalIp) logLine(`UPnP: порт ${port} открыт на роутере (внешний IP ${res.externalIp}).`);
    persist(true);
  }).catch((e) => {
    if (state.port !== port || state.phase !== 'running') return;
    state.upnp = { ok: false, mapped: false, port, externalIp: '', localIp: upnp.localIp(), error: (e && e.message) || String(e), pending: false };
    logLine(`UPnP: не удалось открыть порт на роутере — ${state.upnp.error}`);
    persist(true);
  });
}

function removeUpnpMapping() {
  const u = state.upnp || {};
  if (!u.mapped) return;
  const port = u.port || state.port;
  const controlURL = u.controlURL, serviceType = u.serviceType;
  state.upnp = { ok: false, mapped: false, externalIp: '', localIp: '', port: 0, error: '' };
  try { upnp.unmapPort({ port, controlURL, serviceType }).catch(() => {}); } catch {}
}

function finish(code, signal) {
  if (finished) return;
  finished = true;
  if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
  if (forceTimer) { clearTimeout(forceTimer); forceTimer = null; }
  const wasStopping = stopping || state.phase === 'stopping';
  state.pid = 0;
  state.players = [];
  removeUpnpMapping();
  try { if (logFd !== null) fs.closeSync(logFd); } catch {}
  logFd = null;
  state.lastExit = { code: typeof code === 'number' ? code : -1, signal: signal || '', at: Date.now() };
  state.progress = '';
  if (state.error) {
    state.phase = 'error';
  } else if (wasStopping || state.phase === 'idle' || code === 0) {
    state.phase = 'idle';
    if (wasStopping) state.lastLine = 'Сервер остановлен';
  } else {
    state.phase = 'error';
    state.error = `Сервер неожиданно завершился (код ${code}). Подробности — в логе сервера.`;
  }
  state.done = true;
  persist(true);
  // Даём лаунчеру время забрать финальный статус, затем выходим
  setTimeout(() => { try { control.close(); } catch {} process.exit(0); }, 2500);
}

function spawnJava() {
  const args = cfg.args || [];
  const cwd = cfg.srvDir;
  let lineBuf = '';
  try {
    javaProc = spawn(cfg.javaExe, args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
  } catch (e) {
    state.error = 'Не удалось запустить сервер: ' + (e && e.message ? e.message : String(e));
    state.phase = 'error';
    state.progress = '';
    state.done = true;
    persist(true);
    setTimeout(() => process.exit(0), 500);
    return;
  }
  state.pid = javaProc.pid || 0;
  persist(true);
  const onData = (chunk) => {
    lineBuf += chunk.toString('utf8');
    const parts = lineBuf.split(/\r?\n/);
    lineBuf = parts.pop() || '';
    for (const raw of parts) {
      const line = stripAnsi(raw).trim();
      if (line) onServerLine(line);
    }
    if (lineBuf.length > 8192) { onServerLine(stripAnsi(lineBuf).trim()); lineBuf = ''; }
  };
  javaProc.stdout.on('data', onData);
  javaProc.stderr.on('data', onData);
  javaProc.on('error', (e) => {
    if (finished) return;
    finished = true;
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
    if (forceTimer) { clearTimeout(forceTimer); forceTimer = null; }
    state.error = 'Не удалось запустить сервер: ' + (e && e.message ? e.message : String(e));
    state.phase = 'error';
    state.progress = '';
    state.pid = 0;
    state.players = [];
    state.done = true;
    persist(true);
    setTimeout(() => { try { control.close(); } catch {} process.exit(0); }, 2500);
  });
  javaProc.on('exit', (code, signal) => {
    if (lineBuf.trim()) { onServerLine(stripAnsi(lineBuf).trim()); lineBuf = ''; }
    finish(code, signal);
  });
}

function requestStop(fromLauncher) {
  if (finished) return;
  if (!javaProc) { return; }
  if (state.phase !== 'stopping') {
    stopping = true;
    state.phase = 'stopping';
    state.progress = 'Останавливаю сервер…';
    state.error = '';
    persist(true);
  }
  try { if (javaProc.stdin && !javaProc.stdin.destroyed) javaProc.stdin.write('stop\n'); } catch {}
  if (!forceTimer) {
    forceTimer = setTimeout(() => {
      forceTimer = null;
      if (!javaProc || finished) return;
      try { spawnSync('taskkill', ['/pid', String(javaProc.pid), '/T', '/F'], { windowsHide: true }); } catch {}
      try { javaProc.stdin.write('stop\n'); } catch {}
    }, STOP_WAIT_MS);
    if (forceTimer.unref) forceTimer.unref();
  }
}

/* ---------- управление через именованный канал ---------- */

function sendJson(sock, obj) {
  try { sock.write(JSON.stringify(obj) + '\n'); } catch {}
}

const control = net.createServer((sock) => {
  sock.setEncoding('utf8');
  let buf = '';
  sock.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let msg = null;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!msg || msg.token !== cfg.token) { sendJson(sock, { error: 'forbidden' }); continue; }
      if (msg.cmd === 'status') { sendJson(sock, { ok: true, status: statusPayload() }); continue; }
      if (msg.cmd === 'stop') {
        sendJson(sock, { ok: true, status: statusPayload() });
        requestStop(true);
        continue;
      }
      sendJson(sock, { error: 'unknown' });
    }
  });
  sock.on('error', () => {});
});

control.on('error', () => {
  state.error = 'Не удалось создать канал управления сервером.';
  state.phase = 'error';
  state.done = true;
  persist(true);
  setTimeout(() => process.exit(1), 300);
});

openLog();
writeLog(`\n=== ${new Date().toISOString()} ${cfg.javaExe} ${(cfg.args || []).join(' ')} (cwd ${cfg.srvDir}) ===`);
persist(true);
control.listen(cfg.pipeName, () => {
  spawnJava();
  if (javaProc) {
    readyTimer = setTimeout(() => {
      readyTimer = null;
      if (state.phase !== 'starting' || !javaProc || finished) return;
      state.error = 'Сервер не запустился за 5 минут. Откройте лог сервера — там должна быть причина (например, несовместимый мод или нехватка памяти).';
      persist(true);
      requestStop(false);
    }, START_TIMEOUT_MS);
    if (readyTimer.unref) readyTimer.unref();
  }
});

// Если лаунчер закрылся, сервер продолжает работать: никаких обработчиков SIGTERM/exit не ставим.
