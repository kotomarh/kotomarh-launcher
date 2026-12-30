'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const UA = 'KotomarhLauncher/0.1.0 (local Minecraft launcher)';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback) {
  try {
    // Некоторые редакторы (и ИИ-помощник через PowerShell) сохраняют JSON с UTF-8 BOM —
    // JSON.parse такой файл не читает, поэтому BOM отрезаем.
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function hashBuffer(buf, algo) {
  return crypto.createHash(algo).update(buf).digest('hex');
}

function hashFileSync(file, algo = 'sha1') {
  return hashBuffer(fs.readFileSync(file), algo);
}

function proxyLib() {
  // Ленивое подключение: settings.js сам требует util.js при загрузке.
  try { return require('./proxy'); } catch { return null; }
}

async function fetchJson(url, opts = {}) {
  const { proxy: proxyFlag, ...rest } = opts || {};
  const init = {
    ...rest,
    headers: { 'User-Agent': UA, Accept: 'application/json', ...(rest.headers || {}) },
  };
  const pl = proxyFlag !== false ? proxyLib() : null;
  const res = pl && pl.isEnabled() ? await pl.request(url, init) : await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${res.statusText} — ${url}${text ? ' — ' + text.slice(0, 200) : ''}`);
  }
  return res.json();
}

/**
 * Скачивает файл, проверяет контрольную сумму (если задана) и атомарно сохраняет.
 * При включённом в настройках прокси скачивание идёт через него.
 */
async function downloadToFile(url, dest, { sha1, sha512, onProgress, proxy: proxyFlag } = {}) {
  let res;
  try {
    const pl = proxyFlag !== false ? proxyLib() : null;
    if (pl && pl.isEnabled()) {
      res = await pl.request(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    } else {
      res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    }
  } catch (e) {
    throw new Error(`Не удалось подключиться к ${new URL(url).host}: ${e.cause?.code || e.message}`);
  }
  if (!res.ok) throw new Error(`Сервер вернул HTTP ${res.status} для ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  const chunks = [];
  let received = 0;
  for await (const chunk of res.body) {
    chunks.push(Buffer.from(chunk));
    received += chunk.length;
    if (onProgress) onProgress(received, total);
  }
  const buf = Buffer.concat(chunks);
  if (sha512 && hashBuffer(buf, 'sha512') !== sha512.toLowerCase()) {
    throw new Error('Файл повреждён при скачивании (не совпала контрольная сумма SHA-512)');
  }
  if (sha1 && hashBuffer(buf, 'sha1') !== sha1.toLowerCase()) {
    throw new Error('Файл повреждён при скачивании (не совпала контрольная сумма SHA-1)');
  }
  ensureDir(path.dirname(dest));
  const tmp = dest + '.part';
  await fsp.writeFile(tmp, buf);
  try {
    await fsp.rename(tmp, dest);
  } catch {
    await fsp.copyFile(tmp, dest);
    await fsp.unlink(tmp).catch(() => {});
  }
  return buf;
}

// ---------- Версии (Maven-диапазоны) ----------

function parseVer(v) {
  return String(v).split(/[^0-9]+/).filter(Boolean).slice(0, 4).map(Number);
}

function compareVer(a, b) {
  const A = parseVer(a);
  const B = parseVer(b);
  const n = Math.max(A.length, B.length, 3);
  for (let i = 0; i < n; i++) {
    const x = A[i] || 0;
    const y = B[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function checkSingleRange(v, expr) {
  expr = expr.trim();
  if (!expr || expr === '*' || expr === 'any') return true;
  const m = expr.match(/^([\[\(])([^\]\)]*)([\]\)])$/);
  if (!m) {
    if (expr.startsWith('>=')) return compareVer(v, expr.slice(2)) >= 0;
    if (expr.startsWith('>')) return compareVer(v, expr.slice(1)) > 0;
    if (expr.startsWith('<=')) return compareVer(v, expr.slice(2)) <= 0;
    if (expr.startsWith('<')) return compareVer(v, expr.slice(1)) < 0;
    // Мягкая версия: "1.21.1" подходит для 1.21.1, а "1.21" — для 1.21.1
    const clean = expr.replace(/^[xX*]+/, '') || expr;
    if (String(v) === clean) return true;
    if (String(v).startsWith(clean + '.') || clean.startsWith(String(v) + '.')) return true;
    return compareVer(v, clean) >= 0;
  }
  const [, open, inner, close] = m;
  const bounds = inner.split(',').map((s) => s.trim());
  if (bounds.length === 1) {
    const b = bounds[0];
    if (!b) return true;
    if (open === '[' && compareVer(v, b) < 0) return false;
    if (open === '(' && compareVer(v, b) <= 0) return false;
    // с одной границей и закрытой скобкой подразумевается "от и выше"
    return true;
  }
  const lo = bounds[0];
  const hi = bounds[bounds.length - 1];
  if (lo) {
    const c = compareVer(v, lo);
    if (open === '[' && c < 0) return false;
    if (open === '(' && c <= 0) return false;
  }
  if (hi) {
    const c = compareVer(v, hi);
    if (close === ']' && c > 0) return false;
    if (close === ')' && c >= 0) return false;
  }
  return true;
}

function satisfiesMavenRange(version, range) {
  if (!range) return true;
  const r = String(range).trim();
  if (!r || r === '*' || r === 'any') return true;
  return r.split(/\s*\|\|\s*/).some((part) => {
    // Несколько ограничений подряд: "[1.21,1.22),[1.22,)" и т.п.
    const pieces = part.match(/[\[\(][^\]\)]*[\]\)]|[^\s\[\(]+/g) || [part];
    return pieces.every((p) => checkSingleRange(version, p));
  });
}

function formatBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} МБ`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} ГБ`;
}

function formatNumber(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.', ',') + ' млн';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace('.', ',') + ' тыс.';
  return String(n);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = {
  UA,
  ensureDir,
  readJson,
  writeJson,
  nowStamp,
  hashBuffer,
  hashFileSync,
  fetchJson,
  downloadToFile,
  compareVer,
  satisfiesMavenRange,
  formatBytes,
  formatNumber,
  sleep,
};
