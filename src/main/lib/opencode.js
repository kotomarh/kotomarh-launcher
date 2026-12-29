'use strict';

/**
 * Загрузчик OpenCode для ИИ-помощника лаунчера.
 *
 * Лаунчер не тащит в себе 270 МБ бинарник: по желанию пользователя он
 * скачивает последний официальный релиз с GitHub (anomalyco/opencode),
 * проверяет SHA-256 по SHA256SUMS и кладёт opencode.exe в
 * %LOCALAPPDATA%\Programs\opencode — туда, где его находит ai.findCli().
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const AdmZip = require('adm-zip');
const settings = require('./settings');
const ai = require('./ai');
const { ensureDir, UA, sleep } = require('./util');

const RELEASES_API = 'https://api.github.com/repos/anomalyco/opencode/releases/latest';
const LATEST_DOWNLOAD = 'https://github.com/anomalyco/opencode/releases/latest/download/';
const ZIP_NAME = 'opencode-windows-x64.zip';

let busy = false;

function installDir() {
  const local = process.env.LOCALAPPDATA
    || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '')
    || (os.homedir() ? path.join(os.homedir(), 'AppData', 'Local') : '');
  if (!local) throw new Error('Не удалось определить папку для установки OpenCode (LOCALAPPDATA не задана).');
  return path.join(local, 'Programs', 'opencode');
}

function status() {
  let cli = '';
  try { cli = ai.findCli(); } catch {}
  let dir = '';
  try { dir = installDir(); } catch {}
  let promptDone = false;
  try { promptDone = !!settings.getSettings().opencodePromptDone; } catch {}
  return {
    installed: !!cli,
    path: cli,
    busy,
    dir,
    promptDone,
  };
}

function fetchTimed(url, opts = {}, ms = 25000) {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      opts.signal = AbortSignal.timeout(ms);
    }
  } catch {}
  return fetch(url, opts);
}

/** Последний релиз OpenCode: ссылки на zip и SHA256SUMS. При сбое GitHub API — прямые ссылки latest. */
async function resolveRelease() {
  try {
    const r = await fetchTimed(RELEASES_API, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
    });
    if (r.ok) {
      const j = await r.json();
      const assets = Array.isArray(j && j.assets) ? j.assets : [];
      const zip = assets.find((a) => a && a.name === ZIP_NAME)
        || assets.find((a) => a && /^opencode-windows-x64.*\.zip$/i.test(a.name || ''));
      const sums = assets.find((a) => a && /^SHA256SUMS$/i.test(a.name || ''));
      if (zip && zip.browser_download_url) {
        return {
          version: j.tag_name || '',
          zipUrl: zip.browser_download_url,
          zipName: zip.name || ZIP_NAME,
          size: Number(zip.size) || 0,
          sumsUrl: (sums && sums.browser_download_url) || (LATEST_DOWNLOAD + 'SHA256SUMS'),
        };
      }
    }
  } catch {}
  return {
    version: '',
    zipUrl: LATEST_DOWNLOAD + ZIP_NAME,
    zipName: ZIP_NAME,
    size: 0,
    sumsUrl: LATEST_DOWNLOAD + 'SHA256SUMS',
  };
}

async function fetchSums(url) {
  let r;
  try {
    r = await fetchTimed(url, { headers: { 'User-Agent': UA } });
  } catch (e) {
    throw new Error('не удалось получить контрольную сумму с GitHub: ' + (e && e.message ? e.message : String(e)));
  }
  if (!r.ok) throw new Error(`не удалось получить контрольную сумму с GitHub (HTTP ${r.status})`);
  const text = await r.text();
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (m) map.set(m[2].replace(/^\.\//, ''), m[1].toLowerCase());
  }
  return map;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const st = fs.createReadStream(file);
    st.on('data', (c) => h.update(c));
    st.on('end', () => resolve(h.digest('hex')));
    st.on('error', reject);
  });
}

/** Потоково скачивает файл на диск (без буферизации всего архива в памяти). */
async function downloadZip(url, dest, { onProgress } = {}) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  } catch (e) {
    const code = (e && e.cause && e.cause.code) || (e && e.message) || 'ошибка сети';
    throw new Error(`нет связи с GitHub (${code})`);
  }
  if (!res.ok) throw new Error(`GitHub ответил HTTP ${res.status}`);
  if (!res.body) throw new Error('GitHub вернул пустой ответ');

  const total = Number(res.headers.get('content-length') || 0);
  const part = dest + '.part';
  let received = 0;
  let lastTick = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (chunk) => {
    received += chunk.length;
    const now = Date.now();
    if (onProgress && now - lastTick >= 120) {
      lastTick = now;
      try { onProgress(received, total); } catch {}
    }
  });
  try {
    await pipeline(body, fs.createWriteStream(part));
  } catch (e) {
    try { await fsp.unlink(part); } catch {}
    throw new Error('загрузка прервалась: ' + (e && e.message ? e.message : String(e)));
  }
  if (total > 0 && received !== total) {
    try { await fsp.unlink(part); } catch {}
    throw new Error(`загрузка прервалась: получено ${received} из ${total} байт`);
  }
  await fsp.rename(part, dest);
  if (onProgress) {
    try { onProgress(received, total || received); } catch {}
  }
  return received;
}

async function writeWithRetry(src, dest) {
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try {
      await fsp.copyFile(src, dest);
      return;
    } catch (e) {
      lastErr = e;
      await sleep(600);
    }
  }
  throw lastErr || new Error('не удалось записать файл');
}

/**
 * Скачать и установить OpenCode. Если opencode уже найден в системе — ничего не качает.
 * @returns {Promise<{installed:boolean, already:boolean, path:string, version:string, bytes?:number}>}
 */
async function downloadAndInstall({ onProgress } = {}) {
  const emit = (p) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress(p); } catch {}
  };

  const existing = ai.findCli();
  if (existing) return { installed: true, already: true, path: existing, version: '' };
  if (busy) throw new Error('OpenCode уже скачивается. Дождитесь окончания загрузки.');

  busy = true;
  let tmpRoot = '';
  let lastEmitAt = 0;
  let lastPct = -1;
  try {
    const destDir = installDir();
    ensureDir(destDir);

    emit({ stage: 'prepare', text: 'Получаю информацию о последней версии OpenCode…', percent: 0 });
    const rel = await resolveRelease();
    const tag = rel.version ? ` ${rel.version}` : '';
    const zipName = rel.zipName || ZIP_NAME;

    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'kotomarh-opencode-'));
    const zipPath = path.join(tmpRoot, zipName);

    const dlText = `Скачиваю OpenCode${tag}…`;
    lastEmitAt = Date.now();
    emit({ stage: 'download', text: dlText, percent: 1, downloaded: 0, total: rel.size || 0 });
    try {
      await downloadZip(rel.zipUrl, zipPath, {
        onProgress: (received, total) => {
          const tot = Number(total) || rel.size || 0;
          const pct = tot
            ? Math.min(86, Math.max(1, Math.round((received / tot) * 86)))
            : 5;
          const now = Date.now();
          // Не чаще ~2 раз в секунду: прогресс-бар плавный, а IPC и DOM не захлёбываются.
          if (pct === lastPct && now - lastEmitAt < 450) return;
          if (pct !== lastPct && now - lastEmitAt < 320) return;
          lastEmitAt = now;
          lastPct = pct;
          emit({ stage: 'download', text: dlText, percent: pct, downloaded: received, total: tot });
        },
      });
    } catch (e) {
      throw new Error('не удалось скачать OpenCode с GitHub: ' + (e && e.message ? e.message : String(e)));
    }

    emit({ stage: 'verify', text: 'Проверяю контрольную сумму…', percent: 89 });
    const sums = await fetchSums(rel.sumsUrl);
    const want = sums.get(zipName) || sums.get(ZIP_NAME);
    if (!want) throw new Error(`в контрольных суммах OpenCode нет записи для ${zipName}`);
    const got = await sha256File(zipPath);
    if (got !== want) {
      throw new Error('скачанный архив OpenCode не прошёл проверку контрольной суммы — файл повреждён. Попробуйте ещё раз.');
    }

    emit({ stage: 'extract', text: 'Распаковываю OpenCode…', percent: 93 });
    let zip;
    try {
      zip = new AdmZip(zipPath);
    } catch {
      throw new Error('не удалось открыть скачанный архив OpenCode');
    }
    const entries = zip.getEntries().filter((e) => !e.isDirectory);
    let entry = entries.find((e) => e.entryName.replace(/\\/g, '/').toLowerCase() === 'opencode.exe')
      || entries.find((e) => /(^|\/)opencode\.exe$/i.test(e.entryName));
    let targetName = 'opencode.exe';
    if (!entry) {
      entry = entries.find((e) => /(^|\/)opencode-cli\.exe$/i.test(e.entryName));
      if (entry) targetName = 'opencode-cli.exe';
    }
    if (!entry) throw new Error('в архиве OpenCode не найден opencode.exe');

    const stageDir = path.join(tmpRoot, 'unpacked');
    ensureDir(stageDir);
    zip.extractEntryTo(entry.entryName, stageDir, false, true);
    const extracted = path.join(stageDir, path.basename(entry.entryName));
    if (!fs.existsSync(extracted)) throw new Error('не удалось распаковать opencode.exe из архива');

    emit({ stage: 'extract', text: 'Устанавливаю OpenCode…', percent: 96 });
    const target = path.join(destDir, targetName);
    try {
      await writeWithRetry(extracted, target);
    } catch (e) {
      throw new Error(`не удалось записать ${targetName} в ${destDir}${e && e.code ? ` (${e.code})` : ''}. Возможно, файл занят другой программой.`);
    }
    settings.updateSettings({ opencodeCli: target });
    const stat = await fsp.stat(target);
    emit({ stage: 'done', text: 'OpenCode установлен', percent: 100 });
    return { installed: true, already: false, path: target, version: rel.version || '', bytes: stat.size };
  } finally {
    busy = false;
    if (tmpRoot) {
      try { await fsp.rm(tmpRoot, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = { status, downloadAndInstall, installDir };
