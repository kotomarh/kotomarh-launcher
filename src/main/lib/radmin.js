'use strict';

/**
 * Radmin VPN: обнаруживает установленное приложение, активное подключение
 * (виртуальный адаптер и его IP) и сети, которые пользователь уже открывал
 * в Radmin VPN. Помогает поднять сервер для друзей в обход CGNAT.
 *
 * Ничего не настраивает и не подключает сам: сети Radmin защищены паролями,
 * поэтому вход в сеть пользователь делает в окне Radmin VPN (кнопка «Открыть»).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const DOWNLOAD_URL = 'https://www.radmin-vpn.com/ru/';
const NETWORKS_REG_KEY = 'HKCU\\Software\\Famatech\\Radmin VPN\\ui\\networks';
const NETWORKS_REG_PREFIX = 'HKEY_CURRENT_USER\\Software\\Famatech\\Radmin VPN\\ui\\networks\\';

function candidateDirs() {
  const list = [];
  if (process.env['ProgramFiles(x86)']) list.push(path.join(process.env['ProgramFiles(x86)'], 'Radmin VPN'));
  if (process.env.ProgramFiles) list.push(path.join(process.env.ProgramFiles, 'Radmin VPN'));
  if (process.env.LOCALAPPDATA) {
    list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Radmin VPN'));
    list.push(path.join(process.env.LOCALAPPDATA, 'Radmin VPN'));
  }
  return [...new Set(list)];
}

function findInstall() {
  for (const dir of candidateDirs()) {
    try {
      if (!fs.existsSync(dir)) continue;
      const guiExe = path.join(dir, 'RvRvpnGui.exe');
      const legacyExe = path.join(dir, 'Radmin.exe');
      const gui = fs.existsSync(guiExe) ? guiExe : (fs.existsSync(legacyExe) ? legacyExe : '');
      if (!gui) continue;
      return { dir, guiExe: gui };
    } catch {}
  }
  return null;
}

/** Активный адаптер Radmin VPN и его IPv4-адрес. */
function adapterInfo() {
  let ifs;
  try { ifs = os.networkInterfaces(); } catch { return null; }
  const pickIpv4 = (name) => {
    for (const it of ifs[name] || []) {
      if (!it) continue;
      const fam = it.family === 'IPv4' || it.family === 4;
      if (fam && it.address && !it.internal) return { name, ip: it.address, mac: String(it.mac || '') };
    }
    return null;
  };
  // 1) По имени адаптера
  for (const name of Object.keys(ifs)) {
    if (/radmin/i.test(name)) {
      const hit = pickIpv4(name);
      if (hit) return hit;
    }
  }
  // 2) Запасной вариант: характерный MAC Radmin VPN (02:50:48:...) и адрес 26.x.x.x
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name] || []) {
      if (!it) continue;
      const fam = it.family === 'IPv4' || it.family === 4;
      if (!fam || it.internal || !it.address) continue;
      const mac = String(it.mac || '').toLowerCase();
      if (mac.startsWith('02:50:48') && /^26\./.test(it.address)) return { name, ip: it.address, mac };
    }
  }
  return null;
}

function processState() {
  const out = { guiRunning: false, serviceRunning: false };
  try {
    const txt = execFileSync('tasklist', ['/NH', '/FO', 'CSV'], {
      windowsHide: true, timeout: 4000, encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 8 * 1024 * 1024,
    }).toLowerCase();
    out.guiRunning = txt.includes('rvrvpngui.exe') || txt.includes('radmin.exe');
    out.serviceRunning = txt.includes('rvcontrolsvc.exe');
  } catch {}
  return out;
}

/**
 * Список сетей, которые пользователь открывал в Radmin VPN.
 * Хранятся в реестре как подразделы; читаем через `reg export` (UTF-16LE),
 * чтобы корректно получать русские названия.
 */
function listNetworks() {
  const tmp = path.join(os.tmpdir(), `kotomarh-rvpn-${process.pid}-${Date.now()}.reg`);
  try {
    execFileSync('reg', ['export', NETWORKS_REG_KEY, tmp, '/y'], {
      windowsHide: true, timeout: 4000, stdio: 'ignore',
    });
    const buf = fs.readFileSync(tmp);
    let text;
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
    else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) text = buf.subarray(3).toString('utf8');
    else text = buf.toString('utf8');
    const names = [];
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\[(.+)\]$/);
      if (!m) continue;
      const key = m[1];
      if (!key.startsWith(NETWORKS_REG_PREFIX)) continue;
      const name = key.slice(NETWORKS_REG_PREFIX.length).trim();
      if (!name || name.includes('\\')) continue;
      if (!names.includes(name)) names.push(name);
    }
    return names.slice(0, 40);
  } catch {
    return [];
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

/** Полное состояние Radmin VPN для интерфейса лаунчера. */
function scan() {
  const inst = findInstall();
  const ad = adapterInfo();
  return {
    installed: !!inst,
    dir: inst ? inst.dir : '',
    guiExe: inst ? inst.guiExe : '',
    // Адаптер Radmin VPN с IP появляется, когда программа запущена и подключена к сети
    running: !!ad,
    connected: !!ad,
    ip: ad ? ad.ip : '',
    adapterName: ad ? ad.name : '',
    networks: inst ? listNetworks() : [],
    downloadUrl: DOWNLOAD_URL,
    scannedAt: Date.now(),
  };
}

/** Открывает окно Radmin VPN (если установлен). */
function open() {
  const inst = findInstall();
  if (!inst) return { ok: false, error: 'Radmin VPN не установлен' };
  try {
    const guiRunning = processState().guiRunning;
    const child = spawn(inst.guiExe, guiRunning ? ['/show'] : [], {
      detached: true, stdio: 'ignore', windowsHide: false,
    });
    child.unref();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

module.exports = { scan, open, adapterInfo, listNetworks, findInstall, DOWNLOAD_URL };
