'use strict';

/**
 * Сервер Minecraft из лаунчера.
 *
 * Пользователь выбирает мир своей сборки, лаунчер поднимает выделенный сервер
 * (NeoForge / Forge / Fabric / Vanilla), шарит нужные моды без клиентских,
 * открывает порт на роутере (UPnP) и сообщает друзьям через presence, что сервер работает.
 * Друзья подключаются к нему отдельной кнопкой в списке друзей.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const bus = require('./bus');
const settings = require('./settings');
const upnp = require('./upnp');
const { readJson, writeJson, ensureDir, nowStamp, downloadToFile, fetchJson } = require('./util');

const SRV_DIR_NAME = 'kotomarh-server';
const MARKER_NAME = '.kotomarh-server.json';
const DEFAULT_PORT = 25565;
const MAX_PLAYERS = 20;
const START_TIMEOUT_MS = 5 * 60 * 1000;
const STOP_WAIT_MS = 15000;

// Клиентские моды: на выделенном сервере не нужны и могут мешать запуску.
const CLIENT_ONLY_RE = /^(sodium|sodium_extra|sodium-extra|iris|immediatelyfast|inventory_particles|appleskin|freecam|justzoom|entityculling|mousetweaks|inventoryprofilesnext|libipn|createbetterfps|oculus|embeddium|rubidium|distanthorizons|optifine|optifabric)|customskinloader/i;

const RESERVED_NAMES = new Set(['mods', 'config', 'defaultconfigs', 'kubejs', 'libraries', 'logs', 'cache', 'versions']);

const SERVER_ONLY_URLS = {
  vanillaManifest: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  forgeBase: 'https://maven.minecraftforge.net/net/minecraftforge/forge/',
  neoForgeBase: 'https://maven.neoforged.net/releases/net/neoforged/',
  fabricInstaller: 'https://maven.fabricmc.net/net/fabricmc/fabric-installer/1.0.1/fabric-installer-1.0.1.jar',
};

const state = {
  phase: 'idle', // idle | installing | starting | running | stopping | error
  pid: 0,
  daemonPid: 0,
  pipeName: '',
  token: '',
  stateFile: '',
  configFile: '',
  activeInfo: null,
  localStarting: false,
  spawnedAt: 0,
  pipeSeen: false,
  restored: false,
  restoredAt: 0,
  lanIp: '',
  pollActive: false,
  pollTimer: null,
  world: '',
  port: DEFAULT_PORT,
  cheats: false, // разрешены ли читы (команды/оператор) всем игрокам сервера
  players: [],
  maxPlayers: MAX_PLAYERS,
  startedAt: 0,
  lastLine: '',
  progress: '',
  error: '',
  logFile: '',
  logFd: null,
  build: null,
  upnp: { ok: false, mapped: false, externalIp: '', localIp: '', port: 0, error: '' },
  upnpWanted: true,
  lastExit: null,
  lastEmitAt: 0,
  emitTimer: null,
};

/* ---------------- утилиты ---------------- */

function srvDirFor(info) {
  return info && info.instanceDir ? path.join(info.instanceDir, SRV_DIR_NAME) : '';
}

function isActivePhase(phase) {
  return phase === 'installing' || phase === 'starting' || phase === 'running' || phase === 'stopping';
}

function isActive() {
  return isActivePhase(state.phase);
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function resolveMemMb(requested) {
  const totalMb = Math.floor(os.totalmem() / 1048576);
  const s = settings.getSettings();
  const gameRam = Number(s.ramMb) || 4096;
  const freeForServer = Math.max(1024, totalMb - gameRam - 1536);
  const auto = Math.max(1024, Math.min(4096, freeForServer, Math.round(totalMb / 4 / 512) * 512 || 2048));
  const wanted = Number(requested) > 0 ? Number(requested) : auto;
  return clampInt(wanted, 512, Math.max(1024, totalMb - 2048), auto);
}

function javaForServer(info) {
  let p = (info && info.java && info.java.path) || '';
  if (!p) return '';
  if (/javaw\.exe$/i.test(p)) {
    const alt = path.join(path.dirname(p), 'java.exe');
    try { if (fs.existsSync(alt)) return alt; } catch {}
  }
  return p;
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
}

function forgeCoord(mc, lv) {
  if (!lv) return String(mc || '');
  return String(lv).startsWith(mc + '-') ? String(lv) : `${mc}-${lv}`;
}

function fileExists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

/* ---------------- свойства server.properties ---------------- */

function propEscape(v, isKey) {
  let s = String(v == null ? '' : v);
  s = s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  if (isKey) s = s.replace(/([=:#! ])/g, '\\$1');
  else s = s.replace(/([=:#!])/g, '\\$1').replace(/^ /, '\\ ');
  s = s.replace(/[\u0000-\u001f\u007f-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  return s;
}

function readProperties(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const m = line.match(/^((?:\\.|[^=:])+?)\s*[=:]\s*(.*)$/);
    if (!m) continue;
    const key = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1');
    const val = m[2].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1');
    out[key] = val;
  }
  return out;
}

function writeProperties(file, map) {
  const lines = [];
  for (const [k, v] of Object.entries(map)) lines.push(`${propEscape(k, true)}=${propEscape(v, false)}`);
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

function writeServerProperties(srvDir, { port, world, motd, cheats }) {
  const file = path.join(srvDir, 'server.properties');
  const cur = readProperties(file);
  const cheatOn = cheats === undefined ? (cur['enable-command-block'] === 'true') : !!cheats;
  const next = {
    ...cur,
    'server-port': String(port),
    'server-ip': '',
    'level-name': String(world),
    'online-mode': 'false',
    'enforce-secure-profile': 'false',
    'motd': motd,
    'max-players': String(MAX_PLAYERS),
    'enable-status': 'true',
    'allow-flight': 'true',
    'white-list': 'false',
    'pause-when-empty-seconds': '0',
    'spawn-protection': cur['spawn-protection'] !== undefined ? cur['spawn-protection'] : '0',
    'view-distance': cur['view-distance'] || '10',
    'simulation-distance': cur['simulation-distance'] || '8',
    'difficulty': cur['difficulty'] || 'normal',
    'gamemode': cur['gamemode'] || 'survival',
    'allow-nether': cur['allow-nether'] !== undefined ? cur['allow-nether'] : 'true',
    'enable-command-block': cheatOn ? 'true' : 'false',
    'require-resource-pack': 'false',
  };
  writeProperties(file, next);
}

/**
 * Читы на сервере: в ванильном выделенном сервере «читы» — это права оператора
 * (команды /gamemode, /give, /tp и т.п.) и командные блоки. При включённых читах
 * демон выдаёт op каждому зашедшему игроку; при выключенных — список операторов
 * очищается, а командные блоки отключаются.
 */
function writeOps(srvDir, cheats) {
  if (cheats) return;
  const file = path.join(srvDir, 'ops.json');
  try { fs.writeFileSync(file, '[]\n', 'utf8'); } catch {}
}

function writeEula(srvDir) {
  const file = path.join(srvDir, 'eula.txt');
  const text = '#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\neula=true\n';
  try {
    const cur = fs.readFileSync(file, 'utf8');
    if (/^\s*eula\s*=\s*true\s*$/im.test(cur)) return;
  } catch {}
  fs.writeFileSync(file, text, 'utf8');
}

/* ---------------- миры ---------------- */

function listWorlds() {
  // Пока сервер работает, показываем миры его сборки, даже если в лаунчере выбрана другая
  const info = (isActivePhase(state.phase) && state.activeInfo && state.activeInfo.instanceDir)
    ? state.activeInfo
    : settings.getInstanceInfo();
  const savesDir = info.instanceDir ? path.join(info.instanceDir, 'saves') : '';
  const out = [];
  if (!savesDir || !fileExists(savesDir)) return out;
  let names = [];
  try { names = fs.readdirSync(savesDir); } catch { return out; }
  for (const name of names) {
    const dir = path.join(savesDir, name);
    try {
      const st = fs.statSync(dir);
      if (!st.isDirectory()) continue;
      const lvl = path.join(dir, 'level.dat');
      if (!fileExists(lvl)) continue;
      let mtime = st.mtimeMs;
      try { mtime = fs.statSync(lvl).mtimeMs; } catch {}
      out.push({ name, mtime, reserved: RESERVED_NAMES.has(name.toLowerCase()) });
    } catch {}
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

/* ---------------- ссылки и синхронизация ---------------- */

function ensureJunction(target, link) {
  ensureDir(path.dirname(link));
  let st = null;
  try { st = fs.lstatSync(link); } catch {}
  if (st) {
    if (st.isSymbolicLink()) {
      let cur = '';
      try { cur = String(fs.readlinkSync(link)).replace(/^\\\\\?\\/, ''); } catch {}
      if (path.resolve(cur).toLowerCase() === path.resolve(target).toLowerCase()) return;
      try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch {} }
    } else {
      try { fs.rmSync(link, { recursive: true, force: true }); } catch {}
    }
  }
  fs.symlinkSync(target, link, 'junction');
}

function syncMods(info, srvDir, log) {
  const srcDir = path.join(info.instanceDir, 'mods');
  const dstDir = ensureDir(path.join(srvDir, 'mods'));
  const wanted = new Map();
  let excluded = 0;
  if (fileExists(srcDir)) {
    let files = [];
    try { files = fs.readdirSync(srcDir); } catch {}
    for (const f of files) {
      if (!/\.jar$/i.test(f)) continue;
      if (CLIENT_ONLY_RE.test(f)) { excluded++; continue; }
      const full = path.join(srcDir, f);
      let st;
      try { st = fs.statSync(full); if (!st.isFile()) continue; } catch { continue; }
      wanted.set(f.toLowerCase(), { f, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  let removed = 0;
  let existing = [];
  try { existing = fs.readdirSync(dstDir); } catch {}
  for (const f of existing) {
    if (!wanted.has(f.toLowerCase())) {
      try { fs.rmSync(path.join(dstDir, f), { recursive: true, force: true }); removed++; } catch {}
    }
  }
  let copied = 0;
  for (const ent of wanted.values()) {
    const src = path.join(srcDir, ent.f);
    const dst = path.join(dstDir, ent.f);
    let same = false;
    try {
      const d = fs.statSync(dst);
      same = d.size === ent.size && Math.abs(d.mtimeMs - ent.mtimeMs) < 2000;
    } catch {}
    if (same) continue;
    try {
      fs.copyFileSync(src, dst);
      try { const st = fs.statSync(src); fs.utimesSync(dst, st.atime, st.mtime); } catch {}
      copied++;
    } catch (e) {
      log(`Не удалось подготовить мод ${ent.f}: ${e.message}`);
    }
  }
  log(`Моды для сервера: ${wanted.size} шт. (скопировано ${copied}, лишних удалено ${removed}, клиентских пропущено ${excluded})`);
  return { total: wanted.size, copied, removed, excluded };
}

function linkInstanceDirs(info, srvDir, world) {
  const inst = info.instanceDir;
  for (const name of ['config', 'defaultconfigs', 'kubejs']) {
    const target = path.join(inst, name);
    if (fileExists(target)) ensureJunction(target, path.join(srvDir, name));
  }
  const worldTarget = path.join(inst, 'saves', world);
  ensureJunction(worldTarget, path.join(srvDir, world));
}

/* ---------------- установка серверной части ---------------- */

function detectLaunch(srvDir, info) {
  const mc = info.mcVersion;
  const lv = info.loaderVersion || '';
  const loader = info.loader;
  if (loader === 'NeoForge') {
    const cands = [
      `libraries/net/neoforged/neoforge/${lv}/win_args.txt`,
      `libraries/net/neoforged/forge/${lv}/win_args.txt`,
    ];
    for (const rel of cands) if (lv && fileExists(path.join(srvDir, rel))) return { kind: 'args', argsFile: rel };
    // Запасной поиск: любой установленный NeoForge с win_args.txt
    try {
      const base = path.join(srvDir, 'libraries', 'net', 'neoforged');
      for (const art of fs.readdirSync(base)) {
        const artDir = path.join(base, art);
        let vers = [];
        try { vers = fs.readdirSync(artDir); } catch { continue; }
        for (const v of vers) {
          const rel = `libraries/net/neoforged/${art}/${v}/win_args.txt`;
          if (fileExists(path.join(srvDir, rel))) return { kind: 'args', argsFile: rel };
        }
      }
    } catch {}
    return null;
  }
  if (loader === 'Forge') {
    const coord = forgeCoord(mc, lv);
    const rel = `libraries/net/minecraftforge/forge/${coord}/win_args.txt`;
    if (fileExists(path.join(srvDir, rel))) return { kind: 'args', argsFile: rel };
    for (const name of [`forge-${coord}.jar`, `forge-${coord}-universal.jar`]) {
      if (fileExists(path.join(srvDir, name))) return { kind: 'jar', jar: name };
    }
    let files = [];
    try { files = fs.readdirSync(srvDir); } catch {}
    const jars = files.filter((f) => /^forge-.*\.jar$/i.test(f) && !/(installer|sources|javadoc|shim)/i.test(f));
    if (jars.length) return { kind: 'jar', jar: jars.sort().pop() };
    return null;
  }
  if (loader === 'Fabric') {
    if (fileExists(path.join(srvDir, 'fabric-server-launch.jar')) && fileExists(path.join(srvDir, 'server.jar'))) {
      return { kind: 'jar', jar: 'fabric-server-launch.jar' };
    }
    return null;
  }
  if (fileExists(path.join(srvDir, 'server.jar'))) return { kind: 'jar', jar: 'server.jar' };
  return null;
}

async function downloadVanillaServer(mc, dest, log) {
  log(`Скачиваю сервер Minecraft ${mc} с сайта Mojang…`);
  const manifest = await fetchJson(SERVER_ONLY_URLS.vanillaManifest);
  const entry = (manifest.versions || []).find((v) => v.id === mc);
  if (!entry) throw new Error(`Версия Minecraft ${mc} не найдена в каталоге Mojang — серверную часть для неё скачать нельзя.`);
  const vj = await fetchJson(entry.url);
  const srv = vj && vj.downloads && vj.downloads.server;
  if (!srv || !srv.url) throw new Error(`Для Minecraft ${mc} Mojang не публикует отдельный серверный jar.`);
  ensureDir(path.dirname(dest));
  await downloadToFile(srv.url, dest, { sha1: srv.sha1 || undefined });
  log(`Серверный jar Minecraft ${mc} готов.`);
}

function runJava(javaExe, args, { cwd, log, timeoutMs = 15 * 60 * 1000, what = 'Установщик сервера' }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(javaExe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      reject(new Error(`Не удалось запустить Java: ${e.message}`));
      return;
    }
    const tail = [];
    let buf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch {}
      reject(new Error(`${what} не завершился за ${Math.round(timeoutMs / 60000)} мин. Проверьте интернет и попробуйте ещё раз.`));
    }, timeoutMs);
    const onText = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const raw of lines) {
        const line = stripAnsi(raw).trim();
        if (!line) continue;
        tail.push(line);
        if (tail.length > 30) tail.shift();
        log(line.slice(0, 220));
      }
    };
    child.stdout.on('data', onText);
    child.stderr.on('data', onText);
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Не удалось запустить Java: ' + e.message));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (buf.trim()) { tail.push(stripAnsi(buf).trim()); log(stripAnsi(buf).trim().slice(0, 220)); }
      if (code === 0) resolve({ code, tail });
      else {
        const text = tail.slice(-6).join('\n');
        const hint = /UnsupportedClassVersion|class file version|Could not find or load main class/i.test(text)
          ? '\nПохоже, установщику сервера нужна другая версия Java.'
          : '';
        reject(new Error(`${what} завершился с ошибкой (код ${code}).${text ? '\n' + text : ''}${hint}`));
      }
    });
  });
}

async function installServer(info, srvDir, log) {
  const mc = info.mcVersion;
  const lv = info.loaderVersion || '';
  const loader = info.loader;
  const javaExe = javaForServer(info);
  if (!javaExe) throw new Error('Не найдена Java для установки сервера.');
  if (loader === 'NeoForge' || loader === 'Forge') {
    if (!lv) throw new Error(`Не удалось определить версию ${loader} у сборки «${info.versionId}».`);
    let url;
    if (loader === 'Forge') {
      const coord = forgeCoord(mc, lv);
      url = `${SERVER_ONLY_URLS.forgeBase}${encodeURIComponent(coord)}/forge-${encodeURIComponent(coord)}-installer.jar`;
    } else {
      url = `${SERVER_ONLY_URLS.neoForgeBase}neoforge/${encodeURIComponent(lv)}/neoforge-${encodeURIComponent(lv)}-installer.jar`;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kotomarh-srv-'));
    try {
      const installer = path.join(tmp, `${loader.toLowerCase()}-installer.jar`);
      log(`Скачиваю установщик ${loader} ${lv}…`);
      try {
        await downloadToFile(url, installer, {});
      } catch (e) {
        throw new Error(`Не удалось скачать установщик сервера ${loader} ${lv}: ${e.message}`);
      }
      ensureDir(srvDir);
      log(`Устанавливаю сервер ${loader} ${lv} (обычно занимает 20–60 секунд)…`);
      await runJava(javaExe, ['-jar', installer, '--installServer', srvDir], { cwd: tmp, log, what: `Установщик ${loader}` });
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
    if (loader === 'Forge' && mc === '1.12.2') {
      // Старому Forge для запуска нужен ванильный серверный jar рядом с forge-*.jar
      const legacy = `minecraft_server.${mc}.jar`;
      if (!fileExists(path.join(srvDir, legacy)) && !fileExists(path.join(srvDir, 'server.jar'))) {
        try { await downloadVanillaServer(mc, path.join(srvDir, legacy), log); } catch (e) { log('Не удалось скачать ванильный сервер: ' + e.message); }
      }
    }
    if (!detectLaunch(srvDir, info)) throw new Error(`Установщик ${loader} завершился, но файлы запуска сервера не найдены.`);
    return;
  }
  if (loader === 'Fabric') {
    if (!lv) throw new Error('Не удалось определить версию Fabric у сборки.');
    await downloadVanillaServer(mc, path.join(srvDir, 'server.jar'), log);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kotomarh-srv-'));
    try {
      const installer = path.join(tmp, 'fabric-installer.jar');
      log('Скачиваю установщик Fabric…');
      await downloadToFile(SERVER_ONLY_URLS.fabricInstaller, installer, {});
      log('Устанавливаю сервер Fabric…');
      await runJava(javaExe, ['-jar', installer, 'server', '-dir', srvDir, '-mcversion', mc, '-loader', lv], { cwd: tmp, log, what: 'Установщик Fabric' });
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
    if (!detectLaunch(srvDir, info)) throw new Error('Установщик Fabric завершился, но fabric-server-launch.jar не найден.');
    return;
  }
  // Vanilla
  await downloadVanillaServer(mc, path.join(srvDir, 'server.jar'), log);
}

async function prepareServer(info, { world, port, log, cheats }) {
  const srvDir = ensureDir(srvDirFor(info));
  const markerFile = path.join(srvDir, MARKER_NAME);
  const marker = readJson(markerFile, null);
  const sameVersion = !!(marker && marker.v === 1 && marker.mc === info.mcVersion && marker.loader === info.loader && marker.loaderVersion === (info.loaderVersion || ''));
  const needInstall = !sameVersion || !detectLaunch(srvDir, info);
  if (needInstall) {
    log(`Готовлю серверную часть: ${info.loader} ${info.loaderVersion || ''} для Minecraft ${info.mcVersion}…`);
    await installServer(info, srvDir, log);
    writeJson(markerFile, { v: 1, mc: info.mcVersion, loader: info.loader, loaderVersion: info.loaderVersion || '', at: Date.now() });
  }
  syncMods(info, srvDir, log);
  linkInstanceDirs(info, srvDir, world);
  writeEula(srvDir);
  const motd = `Kotomarh · ${String(world).replace(/[\r\n]/g, ' ').slice(0, 50)}`;
  writeServerProperties(srvDir, { port, world, motd, cheats });
  writeOps(srvDir, !!cheats);
  return srvDir;
}

/* ---------------- процесс сервера (автономный демон) ---------------- */

const DAEMON_DIR_NAME = 'server-daemon';
const POLL_MS = 700;
const ACTIVE_PHASES = new Set(['installing', 'starting', 'running', 'stopping']);

let logWriteFail = false;
let pollInFlight = false;

function pointerFile() {
  return path.join(settings.getPaths().userData, 'server-active.json');
}

function copyDaemonFiles() {
  const dir = ensureDir(path.join(settings.getPaths().userData, DAEMON_DIR_NAME));
  fs.copyFileSync(path.join(__dirname, 'server-daemon.js'), path.join(dir, 'server-daemon.js'));
  fs.copyFileSync(path.join(__dirname, 'upnp.js'), path.join(dir, 'upnp.js'));
  return path.join(dir, 'server-daemon.js');
}

function buildFingerprint(info) {
  try {
    const social = require('./social');
    if (social && typeof social.buildInfoFor === 'function') {
      const bi = social.buildInfoFor(info, false);
      return { modsCount: Number(bi.modsCount) || 0, modsHash: String(bi.modsHash || '') };
    }
  } catch {}
  return { modsCount: 0, modsHash: '' };
}

function logLine(line) {
  const text = `[${new Date().toLocaleTimeString('ru-RU')}] ${line}`;
  state.lastLine = line.slice(0, 260);
  if (state.logFd !== null) {
    try { fs.writeSync(state.logFd, text + '\n'); } catch { logWriteFail = true; }
  }
  emitChanged(false);
}

function emitChanged(force) {
  const fire = () => {
    state.emitTimer = null;
    state.lastEmitAt = Date.now();
    try { bus.emit('server:changed', getStatus()); } catch {}
  };
  if (force) {
    if (state.emitTimer) { clearTimeout(state.emitTimer); state.emitTimer = null; }
    fire();
    return;
  }
  if (state.emitTimer) return;
  const wait = Math.max(0, 250 - (Date.now() - state.lastEmitAt));
  state.emitTimer = setTimeout(fire, wait);
  if (state.emitTimer.unref) state.emitTimer.unref();
}

function jvmArgs(memMb) {
  return [
    `-Xms${Math.min(memMb, 1024)}M`,
    `-Xmx${memMb}M`,
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    '-XX:+AlwaysPreTouch',
    '-XX:G1NewSizePercent=30',
    '-XX:G1MaxNewSizePercent=40',
    '-XX:G1HeapRegionSize=8M',
    '-XX:G1ReservePercent=20',
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    '-XX:InitiatingHeapOccupancyPercent=15',
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dfile.encoding=UTF-8',
  ];
}

/** Команда и аргументы Java для запуска сервера (без самого запуска). */
function serverLaunch(info, { memMb, srvDir }) {
  const launch = detectLaunch(srvDir, info);
  if (!launch) throw new Error('Файлы запуска сервера не найдены. Попробуйте запустить сервер ещё раз — он переустановится автоматически.');
  const javaExe = javaForServer(info);
  if (!javaExe) throw new Error('Не найдена Java для запуска сервера.');
  const args = [...jvmArgs(memMb)];
  if (launch.kind === 'args') {
    const uj = path.join(srvDir, 'user_jvm_args.txt');
    if (!fileExists(uj)) fs.writeFileSync(uj, '# Параметры Java для сервера добавляются лаунчером автоматически\n', 'utf8');
    args.push('@user_jvm_args.txt', '@' + launch.argsFile.replace(/\\/g, '/'), 'nogui');
  } else {
    args.push('-jar', launch.jar, 'nogui');
  }
  return { javaExe, args };
}

function closeLogFd() {
  if (state.logFd !== null) {
    try { fs.closeSync(state.logFd); } catch {}
    state.logFd = null;
  }
}

function readPointer() {
  const ptr = readJson(pointerFile(), null);
  return ptr && typeof ptr === 'object' && ptr.pipeName ? ptr : null;
}

function writePointer(ptr) {
  try { writeJson(pointerFile(), ptr); } catch {}
}

function clearPointer() {
  try { fs.unlinkSync(pointerFile()); } catch {}
}

/** Запрос к демону по именованному каналу. */
function requestDaemon(cmd, timeoutMs) {
  return new Promise((resolve) => {
    const pipeName = state.pipeName;
    const token = state.token;
    if (!pipeName || !token) { resolve(null); return; }
    let done = false;
    let buf = '';
    let timer = null;
    let sock = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { if (sock) sock.destroy(); } catch {}
      resolve(v);
    };
    timer = setTimeout(() => finish(null), Number(timeoutMs) || 1500);
    if (timer.unref) timer.unref();
    try {
      sock = net.connect(pipeName);
    } catch { finish(null); return; }
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      try { sock.write(JSON.stringify({ token, cmd }) + '\n'); } catch { finish(null); }
    });
    sock.on('data', (chunk) => {
      buf += chunk;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      try { finish(JSON.parse(buf.slice(0, i))); } catch { finish(null); }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => { if (!done) finish(null); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function statusSig() {
  return [
    state.phase, state.world, state.port, state.cheats ? 1 : 0, state.error, state.progress, state.lastLine,
    state.running, state.players.join(','), state.startedAt, state.pid, state.logFile,
    state.upnp && state.upnp.ok ? 1 : 0, state.upnp && state.upnp.mapped ? 1 : 0,
    state.upnp && state.upnp.pending ? 1 : 0, state.upnp && state.upnp.error || '',
    state.upnp && state.upnp.externalIp || '', state.lastExit ? state.lastExit.at : 0,
  ].join('|');
}

function applyDaemonStatus(p) {
  if (!p || typeof p !== 'object') return false;
  const before = statusSig();
  state.phase = p.phase || state.phase;
  state.world = p.world || state.world;
  state.port = Number(p.port) || state.port;
  if (p.cheats !== undefined) state.cheats = !!p.cheats;
  state.players = Array.isArray(p.players) ? p.players.slice() : [];
  state.maxPlayers = Number(p.maxPlayers) || MAX_PLAYERS;
  state.startedAt = Number(p.startedAt) || 0;
  state.lastLine = p.lastLine || '';
  state.progress = p.progress || '';
  state.error = p.error || '';
  state.logFile = p.logFile || state.logFile;
  state.build = p.build || state.build;
  state.lastExit = p.lastExit || null;
  state.pid = Number(p.pid) || 0;
  const u = p.upnp || {};
  state.upnp = {
    ok: !!u.ok, mapped: !!u.mapped, pending: !!u.pending,
    externalIp: u.externalIp || '', localIp: u.localIp || '', port: Number(u.port) || 0,
    error: u.error || '', controlURL: state.upnp.controlURL, serviceType: state.upnp.serviceType,
  };
  if (p.lanIp) state.lanIp = p.lanIp;
  if (p.daemonPid) state.daemonPid = Number(p.daemonPid) || state.daemonPid;
  if (before !== statusSig()) emitChanged(false);
  return true;
}

function daemonAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

function onDaemonFinished(p) {
  // Сервер завершился (штатно или с ошибкой) — фиксируем финальное состояние
  stopPolling();
  const wasStopping = state.phase === 'stopping';
  state.phase = (p && p.phase) || (wasStopping ? 'idle' : 'error');
  if (ACTIVE_PHASES.has(state.phase)) state.phase = 'idle';
  if (p) {
    state.error = p.error || '';
    state.lastLine = p.lastLine || state.lastLine;
    state.lastExit = p.lastExit || state.lastExit;
    state.build = p.build || state.build;
    state.logFile = p.logFile || state.logFile;
  }
  state.players = [];
  state.progress = '';
  state.pid = 0;
  state.startedAt = 0;
  state.daemonPid = 0;
  state.activeInfo = null;
  state.upnp = { ok: false, mapped: false, pending: false, externalIp: '', localIp: '', port: 0, error: '' };
  clearPointer();
  closeLogFd();
  emitChanged(true);
}

function stopPolling() {
  state.pollActive = false;
  if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = null; }
}

function startPolling(delay) {
  stopPolling();
  state.pollActive = true;
  const tick = async () => {
    if (!state.pollActive) return;
    await pollOnce();
    if (!state.pollActive) return;
    state.pollTimer = setTimeout(tick, POLL_MS);
    if (state.pollTimer.unref) state.pollTimer.unref();
  };
  state.pollTimer = setTimeout(tick, typeof delay === 'number' ? delay : POLL_MS);
  if (state.pollTimer.unref) state.pollTimer.unref();
}

async function pollOnce() {
  if (pollInFlight) return;
  if (!ACTIVE_PHASES.has(state.phase) || state.localStarting) return;
  pollInFlight = true;
  try {
    const res = await requestDaemon('status', 1500);
    let p = res && res.ok ? res.status : null;
    if (!p) {
      const sp = state.stateFile ? readJson(state.stateFile, null) : null;
      if (sp && (sp.done || !ACTIVE_PHASES.has(sp.phase))) {
        p = sp;
      } else if (sp && sp.daemonPid && !daemonAlive(sp.daemonPid)) {
        // Демон пропал, не успев записать финальное состояние
        state.error = sp.error || 'Сервер неожиданно завершился. Подробности — в логе сервера.';
        onDaemonFinished({ ...sp, phase: 'error', done: true });
        return;
      } else if (!state.pipeSeen && Date.now() - (state.spawnedAt || 0) > 12000) {
        state.error = 'Не удалось запустить процесс сервера. Попробуйте ещё раз.';
        onDaemonFinished({ phase: 'error', done: true });
        return;
      } else if (state.restored && Date.now() - (state.restoredAt || 0) > 6000) {
        state.error = 'Связь с запущенным сервером потеряна. Откройте лог сервера или запустите его заново.';
        onDaemonFinished({ phase: 'error', done: true });
        return;
      } else {
        return;
      }
    } else {
      state.pipeSeen = true;
    }
    applyDaemonStatus(p);
    if (p.done || !ACTIVE_PHASES.has(p.phase)) onDaemonFinished(p);
  } finally {
    pollInFlight = false;
  }
}

/* ---------------- публичное API ---------------- */

async function start(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  if (isActivePhase(state.phase)) throw new Error('Сервер уже запущен или запускается. Дождитесь запуска или остановите его.');
  const info = settings.getInstanceInfo();
  if (!info.exists || !info.instanceDir) throw new Error('Сборка не найдена. Проверьте папку .minecraft и выбранную сборку.');
  if (info.loader === 'Fabric' && !info.loaderVersion) throw new Error('Не удалось определить версию Fabric у сборки.');
  if ((info.loader === 'Forge' || info.loader === 'NeoForge') && !info.loaderVersion) throw new Error(`Не удалось определить версию ${info.loader} у сборки.`);
  if (!['Vanilla', 'Fabric', 'Forge', 'NeoForge'].includes(info.loader)) throw new Error(`Ядро «${info.loader}» не поддерживается для сервера.`);

  const worlds = listWorlds();
  if (!worlds.length) throw new Error('В этой сборке нет миров. Создайте мир в одиночной игре и попробуйте снова.');
  const s = settings.getSettings();
  const world = String(o.world || s.serverWorld || '');
  if (!world) throw new Error('Выберите мир, который нужно поднять как сервер.');
  const w = worlds.find((x) => x.name === world);
  if (!w) throw new Error(`Мир «${world}» не найден в этой сборке. Выберите другой мир.`);
  if (w.reserved) throw new Error(`Мир «${world}» нельзя поднять как сервер: его название совпадает со служебной папкой сервера. Переименуйте мир в игре.`);

  const portRaw = o.port !== undefined && o.port !== null && o.port !== '' ? Number(o.port) : (Number(s.serverPort) || DEFAULT_PORT);
  if (!Number.isInteger(portRaw) || portRaw < 1024 || portRaw > 65535) throw new Error('Порт должен быть целым числом от 1024 до 65535 (например, 25565).');
  const port = portRaw;
  const memMb = resolveMemMb(o.memMb !== undefined ? o.memMb : s.serverMemMb);
  const cheats = o.cheats !== undefined ? !!o.cheats : s.serverCheats === true;

  if (!info.java || !info.java.ok || !javaForServer(info)) {
    throw new Error(`Не найдена подходящая Java для Minecraft ${info.mcVersion}. Укажите java.exe в настройках или установите Java ${info.java && info.java.required ? (info.java.required.major || '') : ''}.`.replace(/\s+/g, ' '));
  }

  // Сбрасываем прошлое состояние
  state.error = '';
  state.world = world;
  state.port = port;
  state.cheats = cheats;
  state.players = [];
  state.maxPlayers = MAX_PLAYERS;
  state.startedAt = 0;
  state.lastExit = null;
  state.lastLine = '';
  state.progress = 'Проверяю файлы сервера…';
  state.upnp = { ok: false, mapped: false, externalIp: '', localIp: '', port: 0, error: '' };
  state.upnpWanted = o.upnp !== false;
  const fp = buildFingerprint(info);
  state.build = {
    buildName: info.versionId, mc: info.mcVersion, loader: info.loader, loaderVersion: info.loaderVersion || '',
    modsCount: fp.modsCount, modsHash: fp.modsHash,
  };
  state.activeInfo = {
    versionId: info.versionId, mcVersion: info.mcVersion, loader: info.loader, loaderVersion: info.loaderVersion || '',
    instanceDir: info.instanceDir, mcDir: s.mcDir || '', srvDir: srvDirFor(info),
    java: info.java ? { ok: !!info.java.ok, version: info.java.version || '' } : null,
  };
  state.localStarting = true;
  state.pipeSeen = false;
  state.restored = false;
  state.daemonPid = 0;
  state.pid = 0;
  state.pipeName = '';
  state.token = '';
  state.stateFile = '';
  state.configFile = '';
  state.lanIp = '';
  clearPointer();
  closeLogFd();
  try {
    state.logFile = path.join(ensureDir(path.join(info.instanceDir, 'logs')), `server-launcher-${nowStamp()}.log`);
    state.logFd = fs.openSync(state.logFile, 'a');
  } catch { state.logFile = ''; state.logFd = null; }

  try {
    settings.updateSettings({ serverWorld: world, serverPort: port, serverMemMb: o.memMb !== undefined ? (Number(o.memMb) || 0) : (Number(s.serverMemMb) || 0), serverCheats: cheats });
  } catch {}

  state.phase = 'installing';
  emitChanged(true);
  const log = (text) => logLine(String(text));

  try {
    log(`${info.loader} ${info.loaderVersion || ''} · Minecraft ${info.mcVersion} · мир «${world}» · порт ${port} · память ${memMb} МБ · читы ${cheats ? 'включены' : 'выключены'}`);
    const srvDir = await prepareServer(info, { world, port, log, cheats });
    if (!isActivePhase(state.phase)) return getStatus();
    log('Запускаю автономный процесс сервера…');
    closeLogFd();

    const { javaExe, args } = serverLaunch(info, { memMb, srvDir });
    const pipeName = `\\\\.\\pipe\\kotomarh-srv-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(16).toString('hex');
    const stateFile = path.join(srvDir, '.state.json');
    const configFile = path.join(srvDir, '.daemon-config.json');
    try { fs.unlinkSync(stateFile); } catch {}
    const daemonScript = copyDaemonFiles();
    const cfg = {
      srvDir, javaExe, args, logFile: state.logFile, stateFile, pipeName, token,
      world, port, cheats, build: state.build,
      java: info.java ? { ok: !!info.java.ok, version: info.java.version || '' } : null,
      upnpWanted: o.upnp !== false, startTimeoutMs: START_TIMEOUT_MS,
    };
    writeJson(configFile, cfg);
    const child = spawn(process.execPath, [daemonScript, configFile], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.unref();
    state.daemonPid = child.pid || 0;
    state.pipeName = pipeName;
    state.token = token;
    state.stateFile = stateFile;
    state.configFile = configFile;
    state.spawnedAt = Date.now();
    state.localStarting = false;
    state.phase = 'starting';
    state.progress = 'Запускаю сервер…';
    writePointer({
      v: 1, pipeName, token, stateFile, configFile, logFile: state.logFile, srvDir, world, port, cheats,
      build: state.build, activeInfo: state.activeInfo, daemonPid: state.daemonPid, at: Date.now(),
    });
    emitChanged(true);
    startPolling(120);
  } catch (e) {
    stopPolling();
    state.localStarting = false;
    state.activeInfo = null;
    state.pipeName = '';
    state.token = '';
    state.stateFile = '';
    state.error = (e && e.message) || String(e);
    state.phase = 'error';
    state.progress = '';
    clearPointer();
    closeLogFd();
    emitChanged(true);
    throw e;
  }
  return getStatus();
}

async function stop() {
  const wasActive = isActivePhase(state.phase);
  if (!wasActive) {
    if (state.phase !== 'idle' && state.phase !== 'error') {
      state.phase = 'idle';
      state.progress = '';
      state.error = '';
      emitChanged(true);
    }
    return getStatus();
  }
  if (state.localStarting) {
    // Установка ещё идёт в этом же процессе — дождёмся её завершения и попробуем снова
    const deadline = Date.now() + 60000;
    while (state.localStarting && Date.now() < deadline) await sleep(250);
    if (!isActivePhase(state.phase)) return getStatus();
    if (state.localStarting) throw new Error('Сервер ещё готовится к запуску. Повторите через несколько секунд.');
  }
  if (state.phase !== 'stopping') {
    state.phase = 'stopping';
    state.progress = 'Останавливаю сервер…';
    state.error = '';
    emitChanged(true);
  }
  const res = await requestDaemon('stop', 2500);
  if (!res || !res.ok) {
    // Демон недоступен — завершаем процесс сервера принудительно по PID
    let sp = state.stateFile ? readJson(state.stateFile, null) : null;
    const pid = (sp && Number(sp.pid)) || state.pid;
    if (pid) { try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }); } catch {} }
    const dpid = state.daemonPid || (sp && Number(sp.daemonPid));
    if (dpid) { try { spawnSync('taskkill', ['/pid', String(dpid), '/T', '/F'], { windowsHide: true }); } catch {} }
    await sleep(900);
    sp = state.stateFile ? readJson(state.stateFile, null) : null;
    if (sp && !ACTIVE_PHASES.has(sp.phase)) { onDaemonFinished(sp); }
    else if (isActivePhase(state.phase)) {
      // Не дождались корректного завершения — помечаем остановленным
      onDaemonFinished({ ...(sp || {}), phase: 'idle', error: '', lastLine: 'Сервер остановлен', lastExit: state.lastExit || { code: 0, signal: '', at: Date.now() } });
    }
    return getStatus();
  }
  // Ждём, пока сервер сохранит мир и завершится (опрос идёт в фоне)
  const deadline = Date.now() + STOP_WAIT_MS + 10000;
  while (isActivePhase(state.phase) && Date.now() < deadline) await sleep(200);
  if (isActivePhase(state.phase)) {
    const sp = state.stateFile ? readJson(state.stateFile, null) : null;
    const pid = (sp && Number(sp.pid)) || state.pid;
    if (pid) { try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }); } catch {} }
    await sleep(700);
    if (isActivePhase(state.phase)) onDaemonFinished({ ...(sp || {}), phase: 'idle', error: '', lastLine: 'Сервер остановлен', lastExit: state.lastExit || { code: 0, signal: '', at: Date.now() } });
  }
  return getStatus();
}

/**
 * Вызывается при выходе из лаунчера. Сервер НЕ останавливается: он работает
 * в отдельном процессе и продолжает жить, пока пользователь сам не нажмёт
 * «Остановить сервер» (или сервер не завершится сам).
 */
function shutdown() {
  stopPolling();
  if (state.emitTimer) { try { clearTimeout(state.emitTimer); } catch {} state.emitTimer = null; }
  closeLogFd();
}

function getStatus() {
  const cur = settings.getInstanceInfo();
  const act = state.activeInfo;
  const info = act || cur;
  const u = state.upnp || {};
  const running = state.phase === 'running';
  const active = isActivePhase(state.phase);
  const selectedVersionId = cur.versionId || '';
  return {
    phase: state.phase,
    active,
    starting: state.phase === 'installing' || state.phase === 'starting',
    running,
    world: state.world,
    port: state.port,
    cheats: !!state.cheats,
    players: state.players.slice(),
    maxPlayers: state.maxPlayers,
    startedAt: state.startedAt,
    lastLine: state.lastLine,
    progress: state.progress,
    error: state.error || '',
    logFile: state.logFile,
    build: state.build,
    upnp: {
      ok: !!u.ok, mapped: !!u.mapped, pending: !!u.pending,
      externalIp: running ? (u.externalIp || '') : '',
      localIp: running ? (u.localIp || '') : '',
      port: running ? (u.port || 0) : 0,
      error: running ? (u.error || '') : '',
    },
    lastExit: state.lastExit,
    srvDir: srvDirFor(info),
    lanIp: running ? (state.lanIp || upnp.localIp()) : '',
    interfaces: running ? upnp.localInterfaces() : [],
    versionId: info.versionId || '',
    mcVersion: info.mcVersion || '',
    loader: info.loader || '',
    loaderVersion: info.loaderVersion || '',
    selectedVersionId,
    activeVersionId: act ? (act.versionId || '') : '',
    activeBuildName: act ? (act.versionId || '') : '',
    pid: state.pid || 0,
    java: cur.java ? { ok: !!cur.java.ok, version: cur.java.version || '' } : null,
  };
}

function init() {
  // Прибираем прошлое состояние в памяти
  stopPolling();
  state.phase = 'idle';
  state.pid = 0;
  state.daemonPid = 0;
  state.error = '';
  state.players = [];
  state.progress = '';
  state.startedAt = 0;
  state.lastLine = '';
  state.lastExit = null;
  state.upnp = { ok: false, mapped: false, externalIp: '', localIp: '', port: 0, error: '' };
  state.activeInfo = null;
  state.pipeName = '';
  state.token = '';
  state.stateFile = '';
  state.configFile = '';
  state.localStarting = false;
  state.pipeSeen = false;
  state.restored = false;

  // Если сервер был запущен прошлым окном лаунчера — подхватываем его
  const ptr = readPointer();
  if (!ptr) return;
  const sp = ptr.stateFile ? readJson(ptr.stateFile, null) : null;
  if (!sp || !ACTIVE_PHASES.has(sp.phase)) { clearPointer(); return; }
  state.pipeName = ptr.pipeName;
  state.token = ptr.token || '';
  state.stateFile = ptr.stateFile || '';
  state.configFile = ptr.configFile || '';
  state.activeInfo = ptr.activeInfo || null;
  state.logFile = ptr.logFile || sp.logFile || '';
  state.world = ptr.world || sp.world || '';
  state.port = Number(ptr.port || sp.port) || DEFAULT_PORT;
  state.cheats = ptr.cheats !== undefined ? !!ptr.cheats : !!sp.cheats;
  state.build = ptr.build || sp.build || null;
  state.daemonPid = Number(ptr.daemonPid) || Number(sp.daemonPid) || 0;
  state.restored = true;
  state.restoredAt = Date.now();
  applyDaemonStatus(sp);
  startPolling(50);
}

function readLog(maxBytes = 12000) {
  const file = state.logFile;
  if (!file || !fileExists(file)) return '';
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

module.exports = {
  init, start, stop, shutdown, isActive, getStatus, listWorlds, readLog,
  // для тестов
  _test: { CLIENT_ONLY_RE, propEscape, readProperties, writeProperties, writeServerProperties, writeOps, detectLaunch, resolveMemMb, srvDirFor, SERVER_ONLY_URLS, forgeCoord, serverLaunch },
};
