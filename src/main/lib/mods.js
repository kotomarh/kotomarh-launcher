'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');
const toml = require('smol-toml');
const { shell } = require('electron');
const bus = require('./bus');
const settings = require('./settings');
const { satisfiesMavenRange, hashFileSync, nowStamp, ensureDir } = require('./util');

const metaCache = new Map(); // filePath -> { key, meta }

function modsDir(versionId) {
  const info = settings.getInstanceInfo(versionId ? String(versionId) : undefined);
  if (!info.instanceDir) throw new Error('Не выбрана папка сборки Minecraft');
  return path.join(info.instanceDir, 'mods');
}

function findEntry(zip, names) {
  const entries = zip.getEntries();
  for (const n of names) {
    const e = entries.find((x) => x.entryName === n);
    if (e) return e;
  }
  // Иногда регистр отличается
  for (const n of names) {
    const e = entries.find((x) => x.entryName.toLowerCase() === n.toLowerCase());
    if (e) return e;
  }
  return null;
}

function entryToText(entry) {
  const data = entry.getData();
  return data.toString('utf8').replace(/^\uFEFF/, '');
}

function stripColor(s) {
  return String(s || '').replace(/§./g, '').replace(/\r/g, '').trim();
}

function mimeByExt(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return '';
}

function readLogo(zip, logoFile) {
  if (!logoFile) return null;
  try {
    const entries = zip.getEntries();
    const clean = String(logoFile).replace(/^\/+/, '');
    const entry = entries.find((e) => e.entryName === clean) || entries.find((e) => e.entryName.endsWith('/' + clean));
    if (!entry) return null;
    const data = entry.getData();
    if (!data || data.length > 500 * 1024) return null;
    const mime = mimeByExt(clean);
    if (!mime) return null;
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch {
    return null;
  }
}

function extractMcRange(depsObj) {
  let range = '';
  const visit = (deps) => {
    if (!deps) return;
    const lists = Array.isArray(deps) ? deps : Object.values(deps).filter((v) => v && typeof v === 'object');
    for (const list of lists) {
      const arr = Array.isArray(list) ? list : [list];
      for (const d of arr) {
        if (d && typeof d === 'object' && d.modId === 'minecraft' && d.versionRange) range = range || String(d.versionRange);
      }
    }
  };
  visit(depsObj);
  return range;
}

function normalizeLoaderKey(loader) {
  const l = String(loader || '').trim().toLowerCase();
  if (!l || l === '?' || l === 'unknown') return '';
  if (l.includes('neoforge')) return 'neoforge';
  if (l.includes('fabric')) return 'fabric';
  if (l.includes('forge')) return 'forge';
  if (l.includes('vanilla')) return 'vanilla';
  return '';
}

function loaderLabelForReason(key) {
  if (key === 'neoforge') return 'NeoForge';
  if (key === 'fabric') return 'Fabric';
  if (key === 'forge') return 'Forge';
  if (key === 'vanilla') return 'ванильной сборке';
  return 'сборке без загрузчика модов';
}

function mcVersionParts(v) {
  const m = String(v || '').trim().match(/^[vV]?(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : null;
}

function cmpVersionParts(a, b) {
  const n = Math.max(a.length, b.length, 3);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Один терм Fabric-диапазона версий: >=1.20.1, <1.21, ~1.21.1, ^1.21, 1.21.x, 1.21.1. */
function fabricTermOk(mcParts, rawTerm) {
  const term = String(rawTerm || '').trim();
  if (!term || term === '*' || term === 'x' || term === 'X') return true;
  const opMatch = term.match(/^(>=|<=|>|<|=|~|\^)\s*(.+)$/);
  const op = opMatch ? opMatch[1] : '';
  let spec = (opMatch ? opMatch[2] : term).trim();
  const wild = spec.match(/^[vV]?(\d+(?:\.\d+)*)\.[xX*]$/);
  if (wild) spec = wild[1];
  // Нечисловые диапазоны (снапшоты и т.п.) не блокируем — лучше пропустить мод, чем ошибиться
  if (!/^[vV]?\d+(?:\.\d+)*$/.test(spec)) return true;
  const b = mcVersionParts(spec);
  if (!b) return true;
  if (!op || op === '=') {
    for (let i = 0; i < b.length; i++) {
      if ((mcParts[i] || 0) !== (b[i] || 0)) return false;
    }
    return true;
  }
  if (op === '>=') return cmpVersionParts(mcParts, b) >= 0;
  if (op === '>') return cmpVersionParts(mcParts, b) > 0;
  if (op === '<=') return cmpVersionParts(mcParts, b) <= 0;
  if (op === '<') return cmpVersionParts(mcParts, b) < 0;
  const base = [b[0] || 0, b[1] || 0, b[2] || 0];
  let upper;
  if (op === '~') upper = b.length >= 2 ? [base[0], base[1] + 1, 0] : [base[0] + 1, 0, 0];
  else if (base[0] > 0) upper = [base[0] + 1, 0, 0];
  else if (base[1] > 0) upper = [0, base[1] + 1, 0];
  else upper = [0, 0, base[2] + 1];
  return cmpVersionParts(mcParts, base) >= 0 && cmpVersionParts(mcParts, upper) < 0;
}

/** Проверка depends.minecraft из fabric.mod.json (строка или массив альтернатив). */
function satisfiesFabricRange(mcVersion, range) {
  if (range == null) return true;
  const mcParts = mcVersionParts(mcVersion);
  if (!mcParts) return true;
  const alts = Array.isArray(range) ? range : String(range).split('||');
  return alts.some((alt) => {
    const terms = String(alt == null ? '' : alt).trim().split(/\s+/).filter(Boolean);
    return terms.length === 0 || terms.every((t) => fabricTermOk(mcParts, t));
  });
}

function compatFor(loader, mcRange, modId = '') {
  const info = settings.getInstanceInfo();
  const current = normalizeLoaderKey(info.loader);
  const target = loader === 'fabric' || loader === 'forge' || loader === 'neoforge' ? loader : '';
  if (!target) return { ok: true, reason: '' };
  if (current !== target) {
    const modLabel = target === 'neoforge' ? 'NeoForge' : target === 'fabric' ? 'Fabric' : 'Forge';
    return { ok: false, reason: `Мод для ${modLabel} не будет работать на ${loaderLabelForReason(current)}` };
  }
  if (target === 'fabric') {
    if (mcRange && info.mcVersion && info.mcVersion !== '?' && !satisfiesFabricRange(info.mcVersion, mcRange)) {
      return { ok: false, reason: `Мод требует Minecraft ${mcRange}, а сборка на ${info.mcVersion}` };
    }
    return { ok: true, reason: '' };
  }
  // Iris по ошибке указывает в neoforge.mods.toml диапазон [1.21,1.21.1) для сборок под 1.21.1 —
  // это их известная опечатка, на 1.21.1 такие версии работают
  const irisQuirk =
    modId === 'iris' &&
    info.mcVersion === '1.21.1' &&
    /^\[\s*1\.21\s*,\s*1\.21\.1\s*\)$/.test(String(mcRange || '').trim());
  if (mcRange && !irisQuirk && info.mcVersion && info.mcVersion !== '?' && !satisfiesMavenRange(info.mcVersion, mcRange)) {
    return { ok: false, reason: `Мод требует Minecraft ${mcRange}, а сборка на ${info.mcVersion}` };
  }
  return { ok: true, reason: '' };
}

function fallbackName(fileName) {
  return fileName
    .replace(/\.jar(\.disabled)?$/i, '')
    .replace(/%20/g, ' ')
    .replace(/[_-]+/g, ' ')
    .trim();
}

/**
 * Универсальные jar'ы (например CustomSkinLoader) содержат только bootstrap и вложенные
 * META-INF/jar-jar/*.jar с настоящим neoforge.mods.toml. Достаём метаданные из вложенного jar.
 */
function readJarJarModsToml(zip) {
  const innerJars = zip.getEntries().filter((e) => /^META-INF\/jar-jar\/[^/]+\.jar$/i.test(e.entryName));
  for (const inner of innerJars) {
    try {
      const sub = new AdmZip(inner.getData());
      const t = findEntry(sub, ['META-INF/neoforge.mods.toml']) || findEntry(sub, ['META-INF/mods.toml']);
      if (t) return { entryName: t.entryName, text: entryToText(t) };
    } catch {}
  }
  return null;
}

function parseModFile(absPath, fileName) {
  const enabled = !fileName.endsWith('.disabled');
  const realName = enabled ? fileName : fileName.slice(0, -'.disabled'.length);
  const stat = fs.statSync(absPath);
  const meta = {
    fileName,
    realName,
    enabled,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    modId: '',
    name: fallbackName(realName),
    version: '',
    description: '',
    authors: '',
    loader: 'unknown',
    mcRange: '',
    logo: null,
    iconUrl: null,
    compat: { ok: true, reason: '' },
  };
  try {
    const zip = new AdmZip(absPath);
    let tomlEntry =
      findEntry(zip, ['META-INF/neoforge.mods.toml']) ||
      findEntry(zip, ['META-INF/mods.toml']);
    let tomlText = tomlEntry ? entryToText(tomlEntry) : '';
    let nestedToml = false;
    const fabEntry = findEntry(zip, ['fabric.mod.json']);

    if (!tomlEntry) {
      const nested = readJarJarModsToml(zip);
      if (nested) {
        tomlEntry = { entryName: nested.entryName };
        tomlText = nested.text;
        nestedToml = true;
      }
    }

    if (tomlEntry) {
      const isNeo = /neoforge\.mods\.toml$/i.test(tomlEntry.entryName);
      let p;
      try {
        p = toml.parse(tomlText);
      } catch (e) {
        p = null;
      }
      if (p) {
        const mods = Array.isArray(p.mods) ? p.mods : [];
        const m = mods[0] || {};
        meta.modId = m.modId || '';
        meta.name = stripColor(m.displayName || m.modId || meta.name);
        meta.version = String(m.version || '');
        if (/\$\{/.test(meta.version)) {
          // Некоторые моды пишут в toml плейсхолдер вроде ${file.jarVersion}
          const cleaned = meta.version.replace(/\$\{[^}]+\}/g, '').trim();
          let fromManifest = '';
          try {
            const mf = findEntry(zip, ['META-INF/MANIFEST.MF']);
            const txt = mf ? mf.getData().toString('utf8') : '';
            const im = txt.match(/^Implementation-Version:\s*(.+)$/mi);
            if (im) fromManifest = im[1].trim();
          } catch {}
          meta.version = cleaned || fromManifest || '';
        }
        meta.description = stripColor(m.description || '').slice(0, 700);
        const au = m.authors;
        meta.authors = Array.isArray(au) ? au.join(', ') : String(au || '');
        meta.loader = isNeo ? 'neoforge' : 'forge';
        meta.mcRange = extractMcRange(p.dependencies) || extractMcRange(m.dependencies);
        meta.logo = nestedToml ? null : readLogo(zip, m.logoFile);
        if (meta.logo == null && m.logoFile) {
          // Логотип может лежать внутри вложенного jar
          try {
            const innerJars = zip.getEntries().filter((e) => /^META-INF\/jar-jar\/[^/]+\.jar$/i.test(e.entryName));
            for (const ij of innerJars) {
              const sub = new AdmZip(ij.getData());
              const logo = readLogo(sub, m.logoFile);
              if (logo) { meta.logo = logo; break; }
            }
          } catch {}
        }
        meta.compat = compatFor(meta.loader, meta.mcRange, meta.modId);
      } else {
        meta.loader = isNeo ? 'neoforge' : 'forge';
        meta.compat = compatFor(meta.loader, '');
        meta.description = 'Не удалось прочитать описание мода';
      }
    } else if (fabEntry) {
      const j = JSON.parse(entryToText(fabEntry));
      meta.modId = j.id || '';
      meta.name = stripColor(j.name || j.id || meta.name);
      meta.version = String(j.version || '');
      meta.description = stripColor(j.description || '').slice(0, 700);
      meta.authors = Array.isArray(j.authors) ? j.authors.map((a) => (typeof a === 'string' ? a : a.name)).join(', ') : '';
      meta.loader = 'fabric';
      meta.iconUrl = typeof j.icon === 'string' && /^https?:\/\//.test(j.icon) ? j.icon : null;
      const depMc = j.depends && j.depends.minecraft;
      meta.mcRange = Array.isArray(depMc) ? depMc.join(' || ') : (depMc != null ? String(depMc) : '');
      meta.compat = compatFor('fabric', meta.mcRange);
    } else {
      // Библиотечные моды (например, KotlinForForge) могут не иметь mods.toml
      meta.name = fallbackName(realName);
      meta.description = '';
      meta.loader = 'unknown';
    }
  } catch (e) {
    meta.compat = { ok: false, reason: 'Файл повреждён или не является JAR-архивом' };
    meta.error = e.message;
  }
  return meta;
}

function readModMeta(absPath, fileName) {
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return null;
  }
  const key = `${stat.size}:${stat.mtimeMs}`;
  const cached = metaCache.get(absPath);
  if (cached && cached.key === key) return cached.meta;
  const meta = parseModFile(absPath, fileName);
  metaCache.set(absPath, { key, meta });
  return meta;
}

function listMods(versionId) {
  const dir = modsDir(versionId);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => /\.jar(\.disabled)?$/i.test(f));
  const alive = new Set(files.map((f) => path.join(dir, f)));
  for (const k of metaCache.keys()) if (k.startsWith(dir) && !alive.has(k)) metaCache.delete(k);
  const mods = [];
  for (const f of files) {
    const meta = readModMeta(path.join(dir, f), f);
    if (meta) mods.push(meta);
  }
  mods.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return mods;
}

function invalidate(absPath) {
  if (absPath) metaCache.delete(absPath);
}

/**
 * Количество модов, которое реально видит игра: в логе после «Mod List:»
 * перечислены и обычные моды из mods, и встроенные (jar-in-jar) модули Sodium, Iris, C2ME и т.д.
 */
function readInGameModCount() {
  let info;
  try { info = settings.getInstanceInfo(); } catch { return null; }
  if (!info || !info.instanceDir) return null;
  const logFile = path.join(info.instanceDir, 'logs', 'latest.log');
  let stat;
  try { stat = fs.statSync(logFile); } catch { return null; }
  let text;
  try { text = fs.readFileSync(logFile, 'utf8'); } catch { return null; }
  const lines = text.split(/\r?\n/);
  // Берём последний запуск игры в логе
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/Mod List:\s*$/.test(lines[i])) { start = i; break; }
  }
  if (start < 0) return null;
  let count = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      if (count === 0) continue;
      break;
    }
    if (/\(Mod Id\)\s*$/i.test(line)) continue;
    if (/^\s{2,}\S.*\s\([^()]+\)\s*$/.test(line)) { count++; continue; }
    if (count > 0) break;
  }
  if (!count) return null;
  return { count, logAt: stat.mtimeMs };
}

/** Сводка по количеству: файлы в mods и общее число модов, которое показывает игра. */
function modCounts() {
  const list = listMods();
  const files = list.length;
  const enabled = list.filter((m) => m.enabled).length;
  const log = readInGameModCount();
  const inGame = log ? Math.max(log.count, files) : files;
  return {
    files,
    enabled,
    inGame,
    embedded: Math.max(0, inGame - files),
    fromLog: !!log,
    logAt: log ? log.logAt : 0,
  };
}

function looksLikeModZip(zip) {
  const entries = zip.getEntries();
  const hasMeta = entries.some((e) =>
    /^META-INF\/(neoforge\.)?mods\.toml$/i.test(e.entryName) || e.entryName === 'fabric.mod.json'
  );
  if (hasMeta) return true;
  const manifest = entries.find((e) => e.entryName === 'META-INF/MANIFEST.MF');
  if (manifest) {
    try {
      const txt = manifest.getData().toString('utf8');
      if (/FMLModType|MixinConfigs|Automatic-Module-Name/i.test(txt)) return true;
    } catch {}
  }
  // Некоторые библиотечные моды (KotlinForForge) — просто набор классов и вложенных jar'ов
  return entries.some((e) => e.entryName.endsWith('.class') || /^META-INF\/jarjar\//.test(e.entryName));
}

function uniqueName(dir, desired, ignoreName) {
  const ext = '.jar';
  const base = desired.replace(/\.jar$/i, '');
  let candidate = base + ext;
  let i = 1;
  while (fs.existsSync(path.join(dir, candidate)) && candidate !== ignoreName) {
    candidate = `${base} (${i})${ext}`;
    i++;
  }
  return candidate;
}

async function importFile(srcPath, opts = {}) {
  const src = path.resolve(srcPath);
  let st;
  try {
    st = fs.statSync(src);
  } catch {
    return { status: 'error', source: path.basename(src), reason: 'Файл не найден' };
  }
  if (!st.isFile()) return { status: 'error', source: path.basename(src), reason: 'Это не файл' };
  let fileName = (opts.fileName ? String(opts.fileName) : path.basename(src))
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/\.jar$/i.test(fileName)) {
    return { status: 'skipped', source: fileName, reason: 'Можно добавлять только .jar файлы модов' };
  }
  const dir = modsDir();
  ensureDir(dir);
  const targetPath = path.join(dir, fileName);

  // 1. Проверяем, что это вообще мод
  let zip;
  try {
    zip = new AdmZip(src);
    if (!zip.getEntries().length) throw new Error('пустой архив');
  } catch (e) {
    return { status: 'skipped', source: fileName, reason: 'Файл повреждён или не является JAR-архивом' };
  }
  if (!looksLikeModZip(zip)) {
    return { status: 'skipped', source: fileName, reason: 'Внутри нет описания мода — это не похоже на мод для Minecraft' };
  }
  zip = null;

  // 2. Метаданные и совместимость
  const meta = parseModFile(src, fileName);
  // Несовместимый мод по умолчанию не ставим, но если пользователь сам выбрал
  // конкретную версию в списке (opts.ignoreCompat), ставим с предупреждением.
  const compatWarning = meta.compat && !meta.compat.ok ? String(meta.compat.reason || '') : '';
  if (compatWarning && !opts.ignoreCompat) {
    return {
      status: 'skipped',
      source: fileName,
      name: meta.name,
      modId: meta.modId,
      reason: meta.compat.reason,
    };
  }

  const srcHash = hashFileSync(src);
  const existing = listMods();
  const sameMod = meta.modId ? existing.find((m) => m.modId === meta.modId) : null;

  // Файл уже лежит в папке модов
  if (src === targetPath || path.resolve(src) === path.resolve(dir, (sameMod && sameMod.fileName) || '')) {
    if (sameMod) {
      return { status: 'unchanged', source: fileName, file: sameMod.fileName, name: sameMod.name, modId: sameMod.modId, version: sameMod.version, reason: 'Этот мод уже установлен' };
    }
  }

  if (sameMod) {
    const oldPath = path.join(dir, sameMod.fileName);
    const oldHash = hashFileSync(oldPath);
    if (oldHash === srcHash) {
      return { status: 'unchanged', source: fileName, file: sameMod.fileName, name: sameMod.name, modId: sameMod.modId, version: sameMod.version, reason: 'Этот мод уже установлен' };
    }
  }

  // 3. Копируем
  let finalName = fileName;
  if (sameMod) {
    // Обновление мода: убираем старый файл (в т.ч. выключенный) и кладём новый под исходным именем
    const oldPath = path.join(dir, sameMod.fileName);
    try { await fsp.unlink(oldPath); } catch {}
    invalidate(oldPath);
    finalName = sameMod.fileName.endsWith('.disabled') ? fileName + '.disabled' : fileName;
  } else if (fs.existsSync(targetPath)) {
    const oldHash = hashFileSync(targetPath);
    if (oldHash === srcHash) {
      return { status: 'unchanged', source: fileName, file: fileName, name: meta.name, modId: meta.modId, version: meta.version, reason: 'Этот файл уже лежит в mods' };
    }
    finalName = uniqueName(dir, fileName);
  }
  const finalPath = path.join(dir, finalName);
  const tmp = finalPath + '.part';
  await fsp.copyFile(src, tmp);
  try {
    await fsp.rename(tmp, finalPath);
  } catch {
    await fsp.copyFile(tmp, finalPath);
    await fsp.unlink(tmp).catch(() => {});
  }
  invalidate(finalPath);

  return {
    status: sameMod ? 'replaced' : 'added',
    source: fileName,
    file: finalName,
    name: meta.name,
    modId: meta.modId,
    version: meta.version,
    replaced: sameMod ? sameMod.fileName : (finalName !== fileName ? fileName : undefined),
    reason: sameMod ? `Обновлён: ${sameMod.version || '?'} → ${meta.version || '?'}` : '',
    compatWarning,
  };
}

async function importPaths(paths) {
  const files = [];
  for (const p of paths || []) {
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) {
      const stack = [{ dir: p, depth: 0 }];
      while (stack.length) {
        const cur = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(cur.dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          const full = path.join(cur.dir, e.name);
          if (e.isFile() && /\.jar$/i.test(e.name)) files.push(full);
          else if (e.isDirectory() && cur.depth < 3) stack.push({ dir: full, depth: cur.depth + 1 });
        }
      }
    } else if (st.isFile()) {
      files.push(p);
    }
  }
  const seen = new Set();
  const reports = [];
  for (const f of files) {
    const key = path.resolve(f).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      reports.push(await importFile(f));
    } catch (e) {
      reports.push({ status: 'error', source: path.basename(f), reason: e.message });
    }
  }
  if (reports.some((r) => r.status === 'added' || r.status === 'replaced')) {
    bus.emit('mods:changed');
  }
  return reports;
}

async function deleteMod(fileName) {
  if (!fileName || path.basename(fileName) !== fileName) throw new Error('Некорректное имя файла');
  const dir = modsDir();
  if (!/\.jar(\.disabled)?$/i.test(fileName)) throw new Error('Некорректное имя файла');
  const abs = path.join(dir, fileName);
  if (!fs.existsSync(abs)) throw new Error('Файл уже удалён');
  try {
    await shell.trashItem(abs);
  } catch {
    await fsp.unlink(abs);
  }
  invalidate(abs);
  bus.emit('mods:changed');
  return { ok: true };
}

async function deleteAllMods() {
  const dir = modsDir();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.jar(\.disabled)?$/i.test(f)); } catch { files = []; }
  let removed = 0;
  const failed = [];
  for (const fileName of files) {
    if (!fileName || path.basename(fileName) !== fileName) continue;
    const abs = path.join(dir, fileName);
    try {
      if (!fs.existsSync(abs)) continue;
      let trashed = false;
      try {
        const { shell } = require('electron');
        if (shell && typeof shell.trashItem === 'function') { await shell.trashItem(abs); trashed = true; }
      } catch {}
      if (!trashed) await fsp.unlink(abs);
      invalidate(abs);
      removed++;
    } catch (e) {
      failed.push({ fileName, error: (e && e.message) || String(e) });
    }
  }
  if (removed) bus.emit('mods:changed');
  return { ok: true, removed, failed };
}

async function toggleMod(fileName, versionId) {
  if (!fileName || path.basename(fileName) !== fileName || !/\.jar(\.disabled)?$/i.test(fileName)) {
    throw new Error('Некорректное имя файла');
  }
  const dir = modsDir(versionId);
  const from = path.join(dir, fileName);
  if (!fs.existsSync(from)) throw new Error('Файл не найден');
  const toName = fileName.endsWith('.disabled') ? fileName.slice(0, -'.disabled'.length) : fileName + '.disabled';
  const to = path.join(dir, toName);
  if (fs.existsSync(to)) throw new Error('Файл с таким именем уже существует');
  await fsp.rename(from, to);
  invalidate(from);
  invalidate(to);
  bus.emit('mods:changed');
  return { ok: true, fileName: toName, enabled: !toName.endsWith('.disabled') };
}

/** Метаданные конкретного файла (для boost/rollback). */
function getModByFile(fileName, versionId) {
  const abs = path.join(modsDir(versionId), fileName);
  return readModMeta(abs, fileName);
}

module.exports = {
  modsDir,
  listMods,
  modCounts,
  readModMeta,
  getModByFile,
  importFile,
  importPaths,
  deleteMod,
  deleteAllMods,
  toggleMod,
  invalidate,
};
