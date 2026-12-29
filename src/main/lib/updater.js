'use strict';

/**
 * Обновления лаунчера через GitHub Releases.
 *
 * Нумерация сборок — число `kotomarhBuild` в package.json (Сборка #15, #16, …).
 * Каждый релиз называется `build-<N>` и содержит два ассета:
 *   - `Kotomarh Launcher <version>.exe` — portable EXE;
 *   - `update.json` — манифест { build, version, exeName, size, sha256, notes }.
 *
 * Обычные пользователи: проверка последнего релиза → скачивание EXE с проверкой
 * размера и SHA-256 → одноимённый EXE заменяется после выхода лаунчера (helper
 * PowerShell) → лаунчер запускается заново.
 *
 * Автор (в userData есть updater-auth.json с токеном GitHub): в настройках
 * выбирает собранный EXE и публикует релиз следующей сборки.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, dialog } = require('electron');
const settings = require('./settings');
const bus = require('./bus');

const REPO = 'kotomarh/kotomarh-launcher';
const USER_AGENT = 'Kotomarh-Launcher-Updater';
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 5000;

function apiBase() {
  return String(process.env.KOTOMARH_UPDATER_API || 'https://api.github.com').replace(/\/+$/, '');
}
function uploadBase() {
  return String(process.env.KOTOMARH_UPDATER_UPLOAD || 'https://uploads.github.com').replace(/\/+$/, '');
}
function repoApi() {
  return `${apiBase()}/repos/${REPO}`;
}

function readPkg() {
  try {
    const f = path.resolve(__dirname, '..', '..', '..', 'package.json');
    return JSON.parse(fs.readFileSync(f, 'utf8')) || {};
  } catch {
    return {};
  }
}

function appVersion() {
  const p = readPkg();
  return String(p.version || (app && typeof app.getVersion === 'function' ? app.getVersion() : '') || '0.0.0');
}

function currentBuild() {
  const env = Number(process.env.KOTOMARH_UPDATER_BUILD);
  if (Number.isFinite(env) && env > 0) return Math.round(env);
  const n = Number(readPkg().kotomarhBuild);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 1;
}

function updatesDir() {
  const d = path.join(settings.getPaths().userData, 'updates');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function statePath() {
  return path.join(updatesDir(), 'state.json');
}
function authPath() {
  return path.join(settings.getPaths().userData, 'updater-auth.json');
}

function loadPersisted() {
  let p = {};
  try { p = JSON.parse(fs.readFileSync(statePath(), 'utf8')) || {}; } catch {}
  return {
    lastCheckAt: Number(p.lastCheckAt) || 0,
    postponedBuild: Number(p.postponedBuild) || 0,
    downloadedBuild: Number(p.downloadedBuild) || 0,
    latest: p.latest && typeof p.latest === 'object' ? p.latest : null,
    lastExe: typeof p.lastExe === 'string' ? p.lastExe : '',
  };
}
function savePersisted() {
  try {
    const f = statePath();
    fs.writeFileSync(f + '.tmp', JSON.stringify(saved(), null, 2), 'utf8');
    fs.renameSync(f + '.tmp', f);
  } catch {}
}

let persisted = null;
// Ленивая загрузка: при require() модуль не должен обращаться к userData,
// пока main.js не применил --profile=<имя>.
function saved() {
  if (!persisted) persisted = loadPersisted();
  return persisted;
}
let latest = null;
let downloaded = null;
let phase = 'idle';
let progress = 0;
let error = '';
let publishStep = '';
let lastPublish = null;
let lastPublishError = '';
let checkPromise = null;
let downloadPromise = null;
let publishPromise = null;
let initTimer = null;
let initInterval = null;
let readyRestored = false;

function readAuth() {
  try {
    const a = JSON.parse(fs.readFileSync(authPath(), 'utf8')) || {};
    const token = typeof a.token === 'string' ? a.token.trim() : '';
    return { token, login: typeof a.login === 'string' ? a.login : '' };
  } catch {
    return { token: '', login: '' };
  }
}
function getToken() {
  return readAuth().token;
}

function isPortable() {
  return !!process.env.PORTABLE_EXECUTABLE_FILE;
}
function isDev() {
  return !process.env.KOTOMARH_UPDATER_TARGET && !!app && app.isPackaged === false;
}
function canSelfUpdate() {
  return !isDev();
}
function targetExe() {
  if (process.env.KOTOMARH_UPDATER_TARGET) return process.env.KOTOMARH_UPDATER_TARGET;
  if (process.env.PORTABLE_EXECUTABLE_FILE) return process.env.PORTABLE_EXECUTABLE_FILE;
  if (app && typeof app.getPath === 'function') {
    try { return process.execPath; } catch {}
  }
  return '';
}
function defaultExePath() {
  const name = `Kotomarh Launcher ${appVersion()}.exe`;
  const cands = [];
  if (process.env.KOTOMARH_UPDATE_EXE) cands.push(process.env.KOTOMARH_UPDATE_EXE);
  if (saved().lastExe) cands.push(saved().lastExe);
  if (!app || app.isPackaged === false) cands.push(path.resolve(__dirname, '..', '..', '..', 'dist', name));
  for (const c of cands) {
    try { if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c; } catch {}
  }
  return '';
}

function downloadedFileFor(build) {
  return path.join(updatesDir(), `Kotomarh-Launcher-build-${build}.exe`);
}

function notify() {
  try { bus.emit('updates:changed', getState()); } catch {}
}

function restoreDownloaded() {
  if (readyRestored) return;
  readyRestored = true;
  const lb = saved().latest ? Number(saved().latest.build) || 0 : 0;
  if (saved().downloadedBuild && lb && saved().downloadedBuild === lb) {
    const f = downloadedFileFor(lb);
    try {
      const st = fs.statSync(f);
      if (st.isFile() && st.size > 0) {
        downloaded = { build: lb, file: f, size: st.size, sha256: String(saved().latest.sha256 || '') };
      }
    } catch {}
  }
  if (saved().latest && typeof saved().latest === 'object') latest = saved().latest;
  if (!latest) phase = 'idle';
  else if (downloaded && latest && downloaded.build === Number(latest.build) && Number(latest.build) > currentBuild()) phase = 'ready';
  else phase = 'idle';
}

function getState() {
  restoreDownloaded();
  const cur = currentBuild();
  const hasNew = !!(latest && Number(latest.build) > cur);
  const ready = !!(hasNew && downloaded && downloaded.build === Number(latest.build) && downloaded.file
    && (() => { try { return fs.statSync(downloaded.file).size === downloaded.size; } catch { return false; } })());
  const auth = readAuth();
  return {
    currentBuild: cur,
    version: appVersion(),
    repo: REPO,
    repoUrl: `https://github.com/${REPO}`,
    releasesUrl: RELEASES_PAGE,
    mode: isPortable() ? 'portable' : (isDev() ? 'dev' : 'installed'),
    canSelfUpdate: canSelfUpdate(),
    autoUpdate: settings.getSettings().autoUpdate !== false,
    hasToken: !!auth.token,
    tokenLogin: auth.login,
    phase,
    checking: phase === 'checking',
    downloading: phase === 'downloading',
    publishing: phase === 'publishing',
    installing: phase === 'installing',
    busy: phase === 'checking' || phase === 'downloading' || phase === 'installing' || phase === 'publishing',
    latest: latest ? {
      build: Number(latest.build) || 0,
      version: String(latest.version || ''),
      tag: String(latest.tag || ''),
      notes: String(latest.notes || ''),
      exeName: String(latest.exeName || ''),
      size: Number(latest.size) || 0,
      sha256: String(latest.sha256 || ''),
      publishedAt: String(latest.publishedAt || ''),
      pageUrl: String(latest.pageUrl || RELEASES_PAGE),
    } : null,
    updateAvailable: hasNew,
    ready,
    progress: Math.max(0, Math.min(100, Math.round(progress * 10) / 10)),
    downloadedBuild: downloaded ? downloaded.build : 0,
    postponed: !!(latest && saved().postponedBuild === Number(latest.build)),
    error,
    lastCheckAt: saved().lastCheckAt || 0,
    defaultExe: defaultExePath(),
    lastExe: saved().lastExe || '',
    publishStep,
    lastPublish,
    lastPublishError,
  };
}

function authHeaders(token, extra) {
  const h = { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return Object.assign(h, extra || {});
}

async function ghError(res, prefix) {
  let detail = '';
  try {
    const j = await res.json();
    if (j && j.message) detail = j.message;
    if (j && Array.isArray(j.errors)) {
      const extra = j.errors.map((e) => (e && (e.message || e.code)) || (typeof e === 'string' ? e : '')).filter(Boolean).join('; ');
      if (extra) detail += (detail ? ': ' : '') + extra;
    }
  } catch {}
  return `${prefix}${res && res.status ? ` (HTTP ${res.status})` : ''}${detail ? ': ' + detail : ''}`;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function parseLatestManifest(m, rel, exeAsset) {
  const build = Number(m && m.build);
  const sha256 = String((m && m.sha256) || '').toLowerCase();
  const exeName = String((m && m.exeName) || (exeAsset && exeAsset.name) || '').trim();
  const exeUrl = String((m && m.exeUrl) || (exeAsset && exeAsset.browser_download_url) || '').trim();
  const size = Number((exeAsset && exeAsset.size) || (m && m.size) || 0);
  if (!Number.isFinite(build) || build <= 0 || !/^[a-f0-9]{64}$/.test(sha256) || !exeUrl || !/^https?:\/\//i.test(exeUrl)) {
    throw new Error('Некорректное описание обновления в релизе (update.json)');
  }
  return {
    build: Math.round(build),
    version: String((m && m.version) || appVersion()),
    tag: String((rel && rel.tag_name) || (m && m.tag) || `build-${Math.round(build)}`),
    notes: String((m && m.notes) || (rel && rel.body) || '').slice(0, 4000),
    exeName: exeName || `Kotomarh Launcher ${appVersion()}.exe`,
    size: size > 0 ? size : 0,
    sha256,
    exeUrl,
    pageUrl: String((rel && rel.html_url) || `${RELEASES_PAGE}/tag/${(rel && rel.tag_name) || `build-${Math.round(build)}`}`),
    publishedAt: String((rel && rel.published_at) || (m && m.publishedAt) || ''),
  };
}

async function check(opts = {}) {
  if (checkPromise) return checkPromise;
  const prevPhase = phase;
  phase = 'checking';
  error = '';
  notify();
  checkPromise = (async () => {
    try {
      const res = await fetch(`${repoApi()}/releases/latest`, {
        headers: authHeaders('', { Accept: 'application/vnd.github+json' }),
        redirect: 'follow',
      });
      if (res.status === 404) {
        latest = null;
        saved().latest = null;
        saved().lastCheckAt = Date.now();
        savePersisted();
        phase = 'idle';
        return getState();
      }
      if (!res.ok) throw new Error(await ghError(res, 'Не удалось проверить обновления на GitHub'));
      const rel = await res.json();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const mAsset = assets.find((a) => a && (a.name === 'update.json' || a.name === 'manifest.json'));
      if (!mAsset || !mAsset.browser_download_url) throw new Error('В последнем релизе нет описания обновления (update.json)');
      const mRes = await fetch(mAsset.browser_download_url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        redirect: 'follow',
      });
      if (!mRes.ok) throw new Error(await ghError(mRes, 'Не удалось скачать описание обновления'));
      const m = await mRes.json();
      const exeAsset = assets.find((a) => a && /\.exe$/i.test(String(a.name || '')));
      const next = parseLatestManifest(m, rel, exeAsset);
      latest = next;
      saved().latest = next;
      saved().lastCheckAt = Date.now();
      if (saved().postponedBuild && saved().postponedBuild !== next.build) saved().postponedBuild = 0;
      savePersisted();
      const cur = currentBuild();
      if (next.build > cur) {
        if (downloaded && downloaded.build === next.build) {
          let okFile = false;
          try { okFile = fs.statSync(downloaded.file).isFile() && fs.statSync(downloaded.file).size === downloaded.size; } catch {}
          if (okFile) { phase = 'ready'; return getState(); }
          downloaded = null;
        }
        phase = 'available';
        if (settings.getSettings().autoUpdate !== false && opts.auto !== false) {
          // скачивание стартует в фоне; phase сразу станет downloading
          download().catch(() => {});
        }
      } else {
        phase = 'idle';
        if (downloaded && downloaded.build !== next.build) downloaded = null;
      }
      return getState();
    } catch (e) {
      error = (e && e.message) || String(e);
      phase = prevPhase === 'ready' && downloaded ? 'ready' : 'error';
      notify();
      return getState();
    } finally {
      checkPromise = null;
    }
  })();
  return checkPromise;
}

function cleanPart(file) {
  try { fs.rmSync(file, { force: true }); } catch {}
}

async function download() {
  if (downloadPromise) return downloadPromise;
  if (!latest) throw new Error('Сначала проверьте обновления');
  const need = Number(latest.build) || 0;
  const cur = currentBuild();
  if (need <= cur) return getState();
  if (downloaded && downloaded.build === need) {
    try { if (fs.statSync(downloaded.file).isFile()) { phase = 'ready'; notify(); return getState(); } } catch {}
    downloaded = null;
  }
  phase = 'downloading';
  progress = 0;
  error = '';
  notify();
  downloadPromise = (async () => {
    const dest = downloadedFileFor(need);
    const part = dest + '.part';
    let fd = -1;
    try {
      cleanPart(part);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15 * 60 * 1000);
      let res;
      try {
        res = await fetch(latest.exeUrl, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal: ctl.signal });
      } catch (e) {
        clearTimeout(timer);
        throw new Error('Не удалось скачать обновление: ' + ((e && e.name === 'AbortError') ? 'превышено время ожидания' : ((e && e.message) || e)));
      }
      if (!res.ok || !res.body) {
        clearTimeout(timer);
        throw new Error(await ghError(res, 'Не удалось скачать обновление'));
      }
      const total = Number(res.headers.get('content-length')) || Number(latest.size) || 0;
      const hash = crypto.createHash('sha256');
      fd = fs.openSync(part, 'w');
      let loaded = 0;
      let lastEmit = 0;
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          loaded += buf.length;
          hash.update(buf);
          fs.writeSync(fd, buf);
          if (Date.now() - lastEmit > 150) {
            lastEmit = Date.now();
            progress = total > 0 ? Math.min(99, (loaded / total) * 100) : 0;
            notify();
          }
        }
      } catch (e) {
        throw new Error('Скачивание прервалось: ' + ((e && e.message) || e));
      } finally {
        clearTimeout(timer);
        if (fd >= 0) { try { fs.closeSync(fd); } catch {} fd = -1; }
      }
      const digest = hash.digest('hex').toLowerCase();
      if (latest.size && loaded !== latest.size) throw new Error(`Размер скачанного файла не совпадает (${loaded} вместо ${latest.size})`);
      if (digest !== String(latest.sha256 || '').toLowerCase()) throw new Error('Контрольная сумма скачанного обновления не совпала — файл повреждён');
      if (loaded < 1024) throw new Error('Скачанный файл обновления слишком маленький');
      try { fs.rmSync(dest, { force: true }); } catch {}
      fs.renameSync(part, dest);
      downloaded = { build: need, file: dest, size: loaded, sha256: digest };
      saved().downloadedBuild = need;
      savePersisted();
      progress = 100;
      phase = 'ready';
      return getState();
    } catch (e) {
      if (fd >= 0) { try { fs.closeSync(fd); } catch {} }
      cleanPart(part);
      downloaded = null;
      error = (e && e.message) || String(e);
      phase = 'error';
      return getState();
    } finally {
      downloadPromise = null;
      notify();
    }
  })();
  return downloadPromise;
}

const APPLY_SCRIPT = String.raw`param([int]$WaitPid,[string]$Source,[string]$Target,[string]$Backup,[int]$Restart)
$ErrorActionPreference = 'SilentlyContinue'
try { Wait-Process -Id $WaitPid -Timeout 40 -ErrorAction SilentlyContinue } catch {}
Start-Sleep -Milliseconds 700
$ok = $false
for ($i = 0; $i -lt 120; $i++) {
  if (Test-Path -LiteralPath $Source) {
    try {
      Copy-Item -LiteralPath $Source -Destination $Target -Force -ErrorAction Stop
      $ok = $true
      break
    } catch {
      try {
        if (Test-Path -LiteralPath $Target) {
          if (Test-Path -LiteralPath $Backup) { Remove-Item -LiteralPath $Backup -Force -ErrorAction SilentlyContinue }
          Move-Item -LiteralPath $Target -Destination $Backup -Force -ErrorAction Stop
        }
        Copy-Item -LiteralPath $Source -Destination $Target -Force -ErrorAction Stop
        $ok = $true
        break
      } catch {}
    }
  }
  Start-Sleep -Milliseconds 500
}
if (-not $ok) {
  if ((-not (Test-Path -LiteralPath $Target)) -and (Test-Path -LiteralPath $Backup)) {
    try { Move-Item -LiteralPath $Backup -Destination $Target -Force -ErrorAction Stop } catch {}
  }
} else {
  if (Test-Path -LiteralPath $Backup) { Remove-Item -LiteralPath $Backup -Force -ErrorAction SilentlyContinue }
  try { Remove-Item -LiteralPath $Source -Force -ErrorAction SilentlyContinue } catch {}
}
if (($Restart -eq 1) -and (Test-Path -LiteralPath $Target)) { Start-Process -FilePath $Target }
`;

function helperPath() {
  return path.join(updatesDir(), 'apply-update.ps1');
}
function writeHelper() {
  const f = helperPath();
  fs.writeFileSync(f, APPLY_SCRIPT, 'ascii');
  return f;
}

/** Готовит аргументы helper-скрипта (вынесено для тестов). */
function buildInstallArgs(target, source, restart) {
  return [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', helperPath(),
    '-WaitPid', String(process.pid), '-Source', source, '-Target', target, '-Backup', target + '.old',
    '-Restart', restart ? '1' : '0',
  ];
}

async function install() {
  if (phase === 'installing') return getState();
  if (!latest) throw new Error('Обновление ещё не проверено');
  const need = Number(latest.build) || 0;
  if (need <= currentBuild()) throw new Error('У вас уже установлена последняя сборка');
  if (!canSelfUpdate()) throw new Error('Обновление EXE доступно только в установленном или portable лаунчере');
  if (!downloaded || downloaded.build !== need || !fs.existsSync(downloaded.file)) {
    const st = await download();
    if (!downloaded || downloaded.build !== need) throw new Error(st.error || 'Обновление не скачано');
  }
  const digest = (await sha256File(downloaded.file)).toLowerCase();
  if (digest !== String(latest.sha256 || '').toLowerCase() || (latest.size && fs.statSync(downloaded.file).size !== latest.size)) {
    try { fs.rmSync(downloaded.file, { force: true }); } catch {}
    downloaded = null;
    phase = 'available';
    error = 'Файл обновления повреждён — скачайте заново';
    notify();
    throw new Error('Файл обновления повреждён — нажмите «Скачать обновление» ещё раз');
  }
  const target = targetExe();
  if (!target) throw new Error('Не удалось определить путь к EXE лаунчера');
  const restart = !process.env.KOTOMARH_UPDATER_NO_RESTART;
  writeHelper();
  phase = 'installing';
  error = '';
  notify();
  try {
    const child = spawn('powershell.exe', buildInstallArgs(target, downloaded.file, restart), { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch (e) {
    phase = 'ready';
    error = 'Не удалось запустить замену EXE: ' + ((e && e.message) || e);
    notify();
    throw new Error(error);
  }
  if (restart) {
    setTimeout(() => {
      try { if (app && typeof app.quit === 'function') app.quit(); } catch {}
    }, 400);
  } else {
    // тестовый режим: helper отработает без закрытия лаунчера
    phase = 'ready';
    notify();
  }
  return getState();
}

function postpone() {
  if (latest && Number(latest.build) > currentBuild()) {
    saved().postponedBuild = Number(latest.build);
    savePersisted();
  }
  notify();
  return getState();
}

function cleanupDownload(need) {
  try { fs.rmSync(downloadedFileFor(need), { force: true }); } catch {}
  cleanPart(downloadedFileFor(need) + '.part');
}

async function uploadAsset(uploadUrl, token, name, buf, mime) {
  const url = `${uploadUrl}?name=${encodeURIComponent(name)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20 * 60 * 1000);
  try {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(token, {
          'Content-Type': mime || 'application/octet-stream',
          'Content-Length': String(buf.length),
        }),
        body: buf,
        redirect: 'follow',
        signal: ctl.signal,
      });
    } catch (e) {
      throw new Error(`Загрузка «${name}» прервалась: ` + ((e && e.name === 'AbortError') ? 'превышено время ожидания' : ((e && e.message) || e)));
    }
    if (!res.ok) throw new Error(await ghError(res, `GitHub не принял файл «${name}»`));
    try { return await res.json(); } catch { return {}; }
  } finally {
    clearTimeout(timer);
  }
}

async function publish(opts = {}) {
  if (publishPromise) throw new Error('Публикация уже идёт — дождитесь завершения');
  const token = getToken();
  if (!token) throw new Error('Сначала введите токен GitHub с доступом к репозиторию (кнопка «Ввести токен GitHub»)');
  const build = opts.build !== undefined && opts.build !== '' ? Number(opts.build) : currentBuild();
  if (!Number.isFinite(build) || build < 1 || build > 99999 || Math.round(build) !== build) throw new Error('Номер сборки должен быть целым числом больше нуля');
  if (build < currentBuild()) throw new Error(`Нельзя опубликовать сборку #${build}: установленный лаунчер уже новее (сборка #${currentBuild()})`);
  const exePath = String(opts.exePath || defaultExePath() || '').trim();
  if (!exePath) throw new Error('Не выбран EXE для публикации — нажмите «Выбрать EXE…»');
  let st;
  try { st = fs.statSync(exePath); } catch { throw new Error('Файл EXE не найден: ' + exePath); }
  if (!st.isFile() || !/\.exe$/i.test(exePath)) throw new Error('Выберите файл .exe');
  if (st.size < 1024 || st.size > 400 * 1024 * 1024) throw new Error('Размер EXE выглядит подозрительно: ' + st.size + ' байт');
  const prevPhase = phase;
  phase = 'publishing';
  error = '';
  lastPublishError = '';
  lastPublish = null;
  let createdRel = null;
  publishPromise = (async () => {
    try {
      publishStep = 'Проверяю GitHub и считаю SHA-256 EXE…';
      notify();
      const tag = `build-${build}`;
      const tagRes = await fetch(`${repoApi()}/releases/tags/${encodeURIComponent(tag)}`, { headers: authHeaders(token), redirect: 'follow' });
      if (tagRes.ok) throw new Error(`Релиз ${tag} уже опубликован на GitHub — увеличьте номер сборки в package.json и соберите новый EXE`);
      if (tagRes.status !== 404) throw new Error(await ghError(tagRes, 'Не удалось проверить существующие релизы'));
      const sha256 = (await sha256File(exePath)).toLowerCase();
      const exeName = path.basename(exePath);
      const notes = String(opts.notes || '').trim().slice(0, 1000);
      const body = notes || `Сборка #${build} Kotomarh Launcher ${appVersion()}.`;
      publishStep = `Создаю релиз ${tag} на GitHub…`;
      notify();
      const relRes = await fetch(`${repoApi()}/releases`, {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ tag_name: tag, target_commitish: String(opts.commitish || 'main'), name: `Сборка #${build}`, body, draft: false, prerelease: false }),
        redirect: 'follow',
      });
      if (!relRes.ok) throw new Error(await ghError(relRes, 'GitHub не создал релиз'));
      createdRel = await relRes.json();
      const relId = createdRel.id;
      const uploadUrl = (createdRel.upload_url && String(createdRel.upload_url).replace(/\{[^}]*\}$/, ''))
        || `${uploadBase()}/repos/${REPO}/releases/${relId}/assets`;
      let exeBuf = fs.readFileSync(exePath);
      publishStep = `Загружаю EXE (${(st.size / 1048576).toFixed(1)} МБ) на GitHub…`;
      notify();
      let exeAsset;
      try {
        exeAsset = await uploadAsset(uploadUrl, token, exeName, exeBuf, 'application/octet-stream');
      } finally {
        exeBuf = null;
      }
      const exeUrl = (exeAsset && exeAsset.browser_download_url)
        || `https://github.com/${REPO}/releases/download/${tag}/${encodeURIComponent(exeName)}`;
      const publishedAt = new Date().toISOString();
      const manifest = {
        schema: 1,
        build,
        version: appVersion(),
        tag,
        exeName,
        size: st.size,
        sha256,
        notes,
        publishedAt,
      };
      publishStep = 'Загружаю описание обновления (update.json)…';
      notify();
      await uploadAsset(uploadUrl, token, 'update.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'application/json');
      const next = {
        build,
        version: manifest.version,
        tag,
        notes,
        exeName,
        size: st.size,
        sha256,
        exeUrl,
        pageUrl: String(createdRel.html_url || `https://github.com/${REPO}/releases/tag/${tag}`),
        publishedAt,
      };
      latest = next;
      saved().latest = next;
      saved().lastCheckAt = Date.now();
      saved().postponedBuild = 0;
      saved().lastExe = exePath;
      savePersisted();
      lastPublish = { build, tag, version: manifest.version, url: next.pageUrl, at: Date.now() };
      publishStep = '';
      phase = 'idle';
      return getState();
    } catch (e) {
      error = (e && e.message) || String(e);
      lastPublishError = error;
      publishStep = '';
      if (createdRel && createdRel.id) {
        try {
          await fetch(`${repoApi()}/releases/${createdRel.id}`, { method: 'DELETE', headers: authHeaders(token), redirect: 'follow' });
        } catch {}
      }
      phase = prevPhase === 'publishing' ? 'idle' : prevPhase;
      throw new Error(error);
    } finally {
      publishPromise = null;
      notify();
    }
  })();
  return publishPromise;
}

async function pickExe() {
  const def = defaultExePath();
  let res;
  try {
    res = await dialog.showOpenDialog({
      title: 'Выберите EXE лаунчера для публикации',
      defaultPath: def || undefined,
      properties: ['openFile'],
      filters: [{ name: 'Kotomarh Launcher (*.exe)', extensions: ['exe'] }],
    });
  } catch {
    return { canceled: true, path: '' };
  }
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true, path: '' };
  const p = res.filePaths[0];
  let size = 0;
  try { size = fs.statSync(p).size; } catch {}
  saved().lastExe = p;
  savePersisted();
  notify();
  return { canceled: false, path: p, size };
}

async function setToken(token) {
  const t = String(token || '').trim();
  if (!t) throw new Error('Вставьте токен GitHub');
  if (t.length < 20 || /\s/.test(t)) throw new Error('Некорректный токен GitHub');
  let res;
  try {
    res = await fetch(`${apiBase()}/user`, { headers: authHeaders(t), redirect: 'follow' });
  } catch (e) {
    throw new Error('Не удалось связаться с GitHub: ' + ((e && e.message) || e));
  }
  if (!res.ok) throw new Error(res.status === 401 ? 'GitHub не принял токен (401). Нужен токен с доступом к репозиторию.' : await ghError(res, 'Не удалось проверить токен'));
  const u = await res.json();
  const login = u && u.login ? String(u.login) : '';
  const f = authPath();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ token: t, login, savedAt: Date.now() }, null, 2), 'utf8');
  notify();
  return { ok: true, login };
}

function clearToken() {
  try { fs.rmSync(authPath(), { force: true }); } catch {}
  notify();
  return { ok: true };
}

function onSettingsChanged() {
  if (settings.getSettings().autoUpdate !== false && !checkPromise && !latest) {
    if (initTimer) clearTimeout(initTimer);
    initTimer = setTimeout(() => { check({ auto: true }).catch(() => {}); }, 1200);
    if (initTimer.unref) initTimer.unref();
  }
}

function init() {
  restoreDownloaded();
  if (process.env.KOTOMARH_UPDATER_NO_AUTO === '1') return;
  if (settings.getSettings().autoUpdate !== false) {
    initTimer = setTimeout(() => {
      initTimer = null;
      check({ auto: true }).catch(() => {});
    }, FIRST_CHECK_DELAY_MS);
    if (initTimer.unref) initTimer.unref();
    initInterval = setInterval(() => { check({ auto: true }).catch(() => {}); }, CHECK_INTERVAL_MS);
    if (initInterval.unref) initInterval.unref();
  }
}

function shutdown() {
  if (initTimer) { clearTimeout(initTimer); initTimer = null; }
  if (initInterval) { clearInterval(initInterval); initInterval = null; }
}

module.exports = {
  REPO,
  currentBuild,
  getState,
  init,
  shutdown,
  check,
  download,
  install,
  postpone,
  publish,
  pickExe,
  setToken,
  clearToken,
  onSettingsChanged,
  // для тестов
  _test: {
    parseLatestManifest,
    buildInstallArgs,
    writeHelper,
    helperPath,
    downloadedFileFor,
    targetExe,
    defaultExePath,
    APPLY_SCRIPT,
  },
};
