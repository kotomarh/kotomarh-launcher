'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const settings = require('./settings');
const versions = require('./versions');
const loaders = require('./loaders');
const { fetchJson, downloadToFile, readJson, writeJson, formatBytes } = require('./util');

const API = 'https://api.modrinth.com/v2';
const SUPPORTED_LOADERS = ['fabric', 'forge', 'neoforge'];
const RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const BAD_CHARS = /[\u0000-\u001f\u007f<>:"|?*]/;

let installing = null;

function errText(e) {
  return e && e.message ? e.message : String(e);
}

function pickMrpackFile(files) {
  const list = (Array.isArray(files) ? files : []).filter((f) => f && typeof f.url === 'string' && /\.mrpack$/i.test(String(f.filename || '')));
  return list.find((f) => f.primary) || list[0] || null;
}

function safeRelPath(raw) {
  let p = String(raw == null ? '' : raw).replace(/\\/g, '/');
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p)) {
    throw new Error('В сборке найден недопустимый путь к файлу.');
  }
  const parts = p.split('/').filter((seg) => seg.length > 0);
  if (!parts.length) throw new Error('В сборке найден пустой путь к файлу.');
  for (const seg of parts) {
    if (seg === '.' || seg === '..') throw new Error('В сборке найден недопустимый путь к файлу.');
    if (BAD_CHARS.test(seg) || /[. ]$/.test(seg)) throw new Error(`В сборке найден недопустимый путь к файлу: ${p}`);
    if (RESERVED_NAME.test(seg.split('.')[0])) throw new Error(`В сборке найден недопустимый путь к файлу: ${p}`);
  }
  return parts.join(path.sep);
}

function resolveInside(rootDir, rel) {
  const root = path.resolve(rootDir);
  const dest = path.resolve(root, rel);
  if (dest !== root && !dest.startsWith(root + path.sep)) {
    throw new Error('В сборке найден путь за пределами папки сборки.');
  }
  return dest;
}

/** Сканирует versions/*.json и собирает установленные сборки по projectId. */
function installedMap() {
  const mcDir = String((settings.getSettings() || {}).mcDir || '');
  const map = {};
  if (!mcDir) return map;
  const versionsDir = path.join(mcDir, 'versions');
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch { return map; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const id = ent.name;
    const vj = readJson(path.join(versionsDir, id, id + '.json'), null);
    const mp = vj && vj.kotomarh && vj.kotomarh.modpack;
    if (!mp || typeof mp !== 'object') continue;
    const projectId = String(mp.projectId || '');
    if (!projectId) continue;
    const item = {
      id,
      versionId: String(mp.versionId || ''),
      versionNumber: String(mp.versionNumber || ''),
      versionType: String(mp.versionType || ''),
      title: String(mp.title || ''),
      installedAt: String(mp.installedAt || ''),
    };
    if (!Array.isArray(map[projectId])) map[projectId] = [];
    map[projectId].push(item);
  }
  for (const key of Object.keys(map)) {
    map[key].sort((a, b) => String(b.installedAt).localeCompare(String(a.installedAt)));
  }
  return map;
}

function existingBuildNames(mcDir) {
  const set = new Set();
  const versionsDir = path.join(mcDir, 'versions');
  try {
    for (const ent of fs.readdirSync(versionsDir, { withFileTypes: true })) {
      if (ent.isDirectory()) set.add(ent.name.toLowerCase());
    }
  } catch {}
  return set;
}

function trimBuildName(s) {
  let name = String(s || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name) name = 'Modpack';
  if (name.length > 64) name = name.slice(0, 64).trim().replace(/[. ]+$/g, '');
  if (!name) name = 'Modpack';
  if (RESERVED_NAME.test(name.split('.')[0])) {
    const suffix = ' Pack';
    name = (name.slice(0, 64 - suffix.length).trim().replace(/[. ]+$/g, '') + suffix).trim();
  }
  return name;
}

function defaultBuildName(title, versionNumber) {
  const base = trimBuildName(`${title || 'Сборка'} ${versionNumber || ''}`);
  return base;
}

function uniqueBuildName(base, existingLower) {
  let name = trimBuildName(base);
  if (!existingLower.has(name.toLowerCase())) return name;
  for (let n = 2; n < 10000; n++) {
    const suffix = ` (${n})`;
    const cut = nameBaseSlice(name, 64 - suffix.length);
    const candidate = (cut + suffix).trim();
    if (!existingLower.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error('Не удалось подобрать свободное название для сборки. Введите название вручную.');
}

function nameBaseSlice(name, maxLen) {
  return String(name || '').slice(0, Math.max(1, maxLen)).trim().replace(/[. ]+$/g, '');
}

function searchError(e) {
  return new Error('Не удалось получить список сборок с Modrinth: ' + errText(e));
}

async function search({ query = '', offset = 0, limit = 12, sort = 'relevance' } = {}) {
  const q = String(query || '').trim().slice(0, 120);
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.min(30, Math.max(1, Number(limit) || 12));
  let index = 'downloads';
  if (sort === 'newest') index = 'newest';
  else if (sort === 'updated') index = 'updated';
  else if (sort === 'downloads') index = 'downloads';
  else index = q ? 'relevance' : 'downloads';

  const params = new URLSearchParams({
    query: q,
    facets: JSON.stringify([['project_type:modpack']]),
    index,
    limit: String(lim),
    offset: String(off),
  });
  let data;
  try {
    data = await fetchJson(`${API}/search?${params.toString()}`);
  } catch (e) {
    throw searchError(e);
  }
  const installed = installedMap();
  const hits = (data.hits || []).map((h) => {
    const builds = installed[h.project_id] || [];
    return {
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description || '',
      iconUrl: h.icon_url || null,
      downloads: Number(h.downloads) || 0,
      follows: Number(h.follows) || 0,
      author: h.author || '',
      categories: Array.isArray(h.categories) ? h.categories : [],
      gameVersions: Array.isArray(h.versions) ? h.versions : [],
      installed: builds.length ? builds[0].versionNumber : null,
      installedBuilds: builds,
    };
  });
  return { hits, total: Number(data.total_hits) || 0, offset: off, limit: lim, query: q, sort: index };
}

async function versionsList(idOrSlug) {
  const id = String(idOrSlug || '').trim();
  if (!id) throw new Error('Не указана сборка.');
  let raw;
  try {
    raw = await fetchJson(`${API}/project/${encodeURIComponent(id)}/version`);
  } catch (e) {
    throw new Error('Не удалось получить версии сборки: ' + errText(e));
  }
  const items = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    if (!v || !v.id) continue;
    const file = pickMrpackFile(v.files);
    if (!file) continue;
    const lds = (Array.isArray(v.loaders) ? v.loaders : []).map((x) => String(x || '').toLowerCase()).filter(Boolean);
    const supported = !lds.length || lds.some((l) => SUPPORTED_LOADERS.includes(l));
    items.push({
      versionId: String(v.id),
      versionNumber: String(v.version_number || v.name || ''),
      versionName: String(v.name || ''),
      versionType: String(v.version_type || 'release'),
      loaders: lds,
      gameVersions: Array.isArray(v.game_versions) ? v.game_versions : [],
      datePublished: String(v.date_published || ''),
      downloads: Number(v.downloads) || 0,
      fileName: String(file.filename || ''),
      fileSize: Number(file.size) || 0,
      supported,
      unsupportedReason: supported ? '' : 'Эта версия использует ядро, которое лаунчер пока не устанавливает.',
    });
  }
  items.sort((a, b) => String(b.datePublished).localeCompare(String(a.datePublished)));
  return { items, total: items.length };
}

function parseMrpackIndex(zip) {
  const entry = zip.getEntry('modrinth.index.json');
  if (!entry) {
    throw new Error('Архив не похож на сборку Modrinth (.mrpack): внутри нет modrinth.index.json.');
  }
  let index;
  try {
    index = JSON.parse(zip.readAsText(entry));
  } catch (e) {
    throw new Error('Не удалось прочитать описание сборки (modrinth.index.json): ' + errText(e));
  }
  if (!index || typeof index !== 'object') throw new Error('Повреждённое описание сборки.');
  if (Number(index.formatVersion) !== 1) {
    throw new Error(`Неподдерживаемая версия формата сборки: ${index.formatVersion == null ? '?' : index.formatVersion}.`);
  }
  if (index.game && String(index.game).toLowerCase() !== 'minecraft') {
    throw new Error('Эта сборка не для Minecraft.');
  }
  const deps = index.dependencies && typeof index.dependencies === 'object' ? index.dependencies : {};
  const mcRaw = String(deps.minecraft || '').trim();
  if (!mcRaw) throw new Error('В описании сборки не указана версия Minecraft.');
  let mc;
  try { mc = versions.validateVersionName(mcRaw); } catch {
    throw new Error(`В описании сборки указана некорректная версия Minecraft: ${mcRaw}`);
  }
  if (deps['quilt-loader']) {
    throw new Error('Сборка использует Quilt, а лаунчер пока поддерживает только Fabric, Forge и NeoForge.');
  }
  let loader = 'vanilla';
  let loaderVersion = '';
  if (deps['fabric-loader']) {
    loader = 'fabric';
    loaderVersion = String(deps['fabric-loader']).trim();
  } else if (deps.forge) {
    loader = 'forge';
    loaderVersion = String(deps.forge).trim();
  } else if (deps.neoforge) {
    loader = 'neoforge';
    loaderVersion = String(deps.neoforge).trim();
  } else if (deps['quilt-loader']) {
    loader = 'quilt';
  }
  if (loader !== 'vanilla' && loader !== 'quilt' && !loaderVersion) {
    throw new Error('В описании сборки не указана версия ядра.');
  }
  return { index, mc, loader, loaderVersion };
}

async function resolveLoaderVersion(mc, loader, rawVersion) {
  if (loader === 'vanilla') return mc;
  const raw = String(rawVersion || '').trim();
  if (!raw) throw new Error('В сборке не указана версия ядра.');
  let info;
  try {
    info = await loaders.listLoaderVersions(mc, loader);
  } catch (e) {
    throw new Error(`Не удалось получить список версий ядра ${loader}: ${errText(e)}`);
  }
  const items = Array.isArray(info && info.items) ? info.items : [];
  const candidates = [raw];
  if (loader === 'forge') {
    if (!raw.startsWith(mc + '-')) candidates.push(mc + '-' + raw);
  } else if (loader === 'neoforge') {
    if (!raw.startsWith(mc + '-')) candidates.push(mc + '-' + raw);
    const spec = loaders.neoforgeSpec(mc);
    if (spec && !raw.startsWith(spec.prefix)) candidates.push(spec.prefix + raw);
  }
  for (const c of candidates) {
    if (items.some((x) => x && x.version === c)) return c;
  }
  throw new Error(`Ядро ${loader} ${raw} для Minecraft ${mc} не найдено для этой сборки.`);
}

function progressReporter(onProgress, base) {
  let last = 0;
  return (payload, force = false) => {
    const now = Date.now();
    if (!force && now - last < 100) return;
    last = now;
    if (typeof onProgress !== 'function') return;
    try {
      onProgress({
        ...base,
        ...payload,
        percent: Math.max(0, Math.min(100, Number(payload && payload.percent) || 0)),
      });
    } catch {}
  };
}

/**
 * Скачивает и устанавливает сборку Modrinth в новую отдельную сборку:
 * нужная версия Minecraft + ядро + моды/конфиги из .mrpack.
 */
async function install(args = {}, opts = {}) {
  if (installing) {
    const label = installing.label ? ` «${installing.label}»` : '';
    throw new Error(`Уже идёт установка сборки${label}. Дождитесь её окончания.`);
  }
  const a = args && typeof args === 'object' ? args : {};
  const projectId = String(a.projectId || '').trim();
  const versionId = String(a.versionId || '').trim();
  if (!projectId) throw new Error('Не указана сборка для установки.');
  if (!versionId) throw new Error('Не выбрана версия сборки.');

  const taskId = String(a.taskId || ('modpack-' + Date.now()));
  installing = { label: '' };
  const onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
  let send = progressReporter(onProgress, { taskId, projectId, versionId, buildName: '' });

  let tmpDir = '';
  let mcDir = '';
  let versionsDir = '';
  let buildName = '';
  let createdDir = '';
  let hadBuildDir = false;

  try {
    const mcDirRaw = String((settings.getSettings() || {}).mcDir || '');
    if (!mcDirRaw || !fs.existsSync(mcDirRaw)) {
      throw new Error('Папка .minecraft не найдена. Укажите её в настройках лаунчера.');
    }
    mcDir = mcDirRaw;
    versionsDir = path.join(mcDir, 'versions');
    fs.mkdirSync(versionsDir, { recursive: true });

    send({ phase: 'prepare', message: 'Получаю информацию о сборке…', percent: 1 }, true);

    let project;
    let version;
    try {
      const results = await Promise.all([
        fetchJson(`${API}/project/${encodeURIComponent(projectId)}`),
        fetchJson(`${API}/version/${encodeURIComponent(versionId)}`),
      ]);
      project = results[0];
      version = results[1];
    } catch (e) {
      throw new Error('Не удалось получить данные сборки с Modrinth: ' + errText(e));
    }
    if (!project || !project.id || !project.title) throw new Error('Modrinth вернул неполные данные сборки.');
    if (!version || !version.id) throw new Error('Modrinth вернул неполные данные версии сборки.');
    if (version.project_id && project.id && String(version.project_id) !== String(project.id)) {
      throw new Error('Выбранная версия не относится к этой сборке.');
    }
    installing = { label: String(project.title) };
    const versionNumber = String(version.version_number || version.name || '');
    const projectTitle = String(project.title);

    const packFile = pickMrpackFile(version.files);
    if (!packFile) throw new Error('У выбранной версии сборки нет файла .mrpack для скачивания.');

    const existingLower = existingBuildNames(mcDir);
    if (a.name != null && String(a.name).trim() !== '') {
      buildName = versions.validateVersionName(String(a.name));
      if (existingLower.has(buildName.toLowerCase())) {
        throw new Error(`Сборка с названием «${buildName}» уже существует. Выберите другое название.`);
      }
    } else {
      buildName = uniqueBuildName(defaultBuildName(projectTitle, versionNumber), existingLower);
    }
    createdDir = path.join(versionsDir, buildName);
    hadBuildDir = fs.existsSync(createdDir);
    send = progressReporter(onProgress, { taskId, projectId: project.id, versionId: version.id, buildName });

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kotomarh-modpack-'));
    const archivePath = path.join(tmpDir, 'pack.mrpack');
    const packSize = Number(packFile.size) || 0;
    send({
      phase: 'pack', message: `Скачиваю архив сборки «${projectTitle}»…`,
      percent: 2, bytesDone: 0, bytesTotal: packSize,
    }, true);
    try {
      await downloadToFile(packFile.url, archivePath, {
        sha1: packFile.hashes && packFile.hashes.sha1,
        sha512: packFile.hashes && packFile.hashes.sha512,
        onProgress: (received, total) => {
          const size = Number(total) || packSize || 0;
          const frac = size > 0 ? Math.min(1, received / size) : 0;
          send({
            phase: 'pack',
            message: `Скачиваю архив сборки «${projectTitle}»: ${formatBytes(received)}${size ? ' из ' + formatBytes(size) : ''}…`,
            percent: 2 + frac * 6,
            bytesDone: received,
            bytesTotal: size,
          });
        },
      });
    } catch (e) {
      throw new Error('Не удалось скачать архив сборки: ' + errText(e));
    }

    let zip;
    try {
      zip = new AdmZip(archivePath);
    } catch (e) {
      throw new Error('Не удалось открыть архив сборки: ' + errText(e));
    }

    const parsed = parseMrpackIndex(zip);
    const index = parsed.index;
    const mc = parsed.mc;
    const loader = parsed.loader || 'vanilla';
    const loaderVersion = await resolveLoaderVersion(mc, loader, parsed.loaderVersion);

    // Проверяем файлы и overrides заранее, до долгой установки Minecraft.
    const rawFiles = Array.isArray(index.files) ? index.files : [];
    const clientFiles = [];
    for (const f of rawFiles) {
      if (!f || typeof f !== 'object') continue;
      const env = f.env && typeof f.env === 'object' ? f.env : {};
      if (String(env.client || '').toLowerCase() === 'unsupported') continue;
      if (typeof f.path !== 'string' || !f.path.trim()) throw new Error('В описании сборки найден файл без пути.');
      const rel = safeRelPath(f.path);
      const downloads = (Array.isArray(f.downloads) ? f.downloads : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
      if (!downloads.length) throw new Error(`В сборке не указана ссылка для скачивания файла ${f.path}.`);
      clientFiles.push({
        rel,
        dest: resolveInside(path.join(versionsDir, buildName), rel),
        downloads,
        sha1: f.hashes && f.hashes.sha1 ? String(f.hashes.sha1) : undefined,
        sha512: f.hashes && f.hashes.sha512 ? String(f.hashes.sha512) : undefined,
        fileSize: Math.max(0, Number(f.fileSize) || 0),
      });
    }

    const overrideEntries = [];
    const allEntries = [];
    try { allEntries.push(...zip.getEntries()); } catch (e) { throw new Error('Не удалось прочитать содержимое архива сборки: ' + errText(e)); }
    const addOverride = (entry, prefix, kind) => {
      let name = String(entry.entryName || '').replace(/\\/g, '/');
      if (!name.startsWith(prefix)) return;
      if (name.endsWith('/') || entry.isDirectory) return;
      const rest = name.slice(prefix.length);
      if (!rest) return;
      const rel = safeRelPath(rest);
      const dest = resolveInside(path.join(versionsDir, buildName), rel);
      overrideEntries.push({ entry, rel, dest, kind });
    };
    for (const entry of allEntries) addOverride(entry, 'overrides/', 'overrides');
    for (const entry of allEntries) addOverride(entry, 'client-overrides/', 'client');
    // client-overrides должны перекрывать overrides; при этом порядок внутри каждой группы сохраняем.
    const orderedOverrides = [
      ...overrideEntries.filter((x) => x.kind === 'overrides'),
      ...overrideEntries.filter((x) => x.kind === 'client'),
    ];

    // ---- Установка Minecraft + ядра в новую сборку ----
    send({
      phase: 'loader', message: `Устанавливаю Minecraft ${mc}${loader !== 'vanilla' ? ' и ядро ' + loaders.labelOf(loader) : ''}…`,
      percent: 8,
    }, true);
    let loaderRes;
    try {
      loaderRes = await loaders.installLoader(mc, loader, loaderVersion, {
        name: buildName,
        taskId,
        onProgress: (p) => {
          const pct = Number(p && p.percent) || 0;
          const msg = (p && p.message) ? String(p.message) : 'Устанавливаю Minecraft и ядро…';
          send({
            phase: 'loader',
            message: msg,
            percent: 8 + Math.max(0, Math.min(100, pct)) * 0.47,
            done: Number(p && p.done) || 0,
            total: Number(p && p.total) || 0,
            bytesDone: Number(p && p.bytesDone) || 0,
            bytesTotal: Number(p && p.bytesTotal) || 0,
          });
        },
      });
    } catch (e) {
      throw new Error(`Не удалось установить Minecraft ${mc} и ядро: ` + errText(e));
    }
    const finalId = String((loaderRes && loaderRes.id) || buildName);
    if (finalId !== buildName) {
      const namedDir = path.join(versionsDir, buildName);
      if (fs.existsSync(namedDir)) createdDir = namedDir;
    }
    const instanceDir = path.join(versionsDir, finalId);
    createdDir = instanceDir;
    if (!fs.existsSync(instanceDir)) throw new Error('После установки Minecraft папка сборки не появилась.');
    fs.mkdirSync(path.join(instanceDir, 'mods'), { recursive: true });

    // ---- Файлы сборки (моды, ресурсы и т.п.) ----
    const totalFiles = clientFiles.length;
    const totalBytes = clientFiles.reduce((sum, f) => sum + f.fileSize, 0);
    let bytesBefore = 0;
    for (let i = 0; i < totalFiles; i++) {
      const f = clientFiles[i];
      // Защищаем файлы версии от перезаписи overrides/файлами сборки
      const relNorm = f.rel.replace(/\\/g, '/').toLowerCase();
      if (relNorm === `${finalId}.json`.toLowerCase() || relNorm === `${finalId}.jar`.toLowerCase() || relNorm === 'modpack.json') {
        bytesBefore += f.fileSize;
        continue;
      }
      fs.mkdirSync(path.dirname(f.dest), { recursive: true });
      const baseFile = path.basename(f.rel);
      let lastErr = null;
      let done = false;
      for (const url of f.downloads) {
        try {
          await downloadToFile(url, f.dest, {
            sha1: f.sha1,
            sha512: f.sha512,
            onProgress: (received, total) => {
              const expected = f.fileSize || Number(total) || 0;
              const frac = expected > 0 ? Math.min(1, received / expected) : 0;
              const doneBytes = bytesBefore + Math.min(f.fileSize || received, received);
              send({
                phase: 'files',
                message: `Скачиваю файлы сборки (${i + 1}/${totalFiles}): ${baseFile} · ${formatBytes(doneBytes)}${totalBytes ? ' из ' + formatBytes(totalBytes) : ''}`,
                percent: 55 + ((i + frac) / Math.max(1, totalFiles)) * 40,
                done: i + frac,
                total: totalFiles,
                bytesDone: doneBytes,
                bytesTotal: totalBytes,
              });
            },
          });
          lastErr = null;
          done = true;
          break;
        } catch (e) {
          lastErr = e;
          try { fs.rmSync(f.dest, { force: true }); } catch {}
        }
      }
      if (!done && lastErr) {
        throw new Error(`Не удалось скачать файл сборки ${f.rel}: ` + errText(lastErr));
      }
      bytesBefore += f.fileSize;
      send({
        phase: 'files',
        message: `Скачиваю файлы сборки (${i + 1}/${totalFiles}): ${baseFile}`,
        percent: 55 + ((i + 1) / Math.max(1, totalFiles)) * 40,
        done: i + 1,
        total: totalFiles,
        bytesDone: totalBytes ? Math.min(totalBytes, bytesBefore) : 0,
        bytesTotal: totalBytes,
      }, true);
    }

    // ---- Overrides и client-overrides ----
    const totalOverrides = orderedOverrides.length;
    if (totalOverrides) {
      send({ phase: 'overrides', message: `Распаковываю настройки сборки (${totalOverrides} файлов)…`, percent: 95, done: 0, total: totalOverrides }, true);
    }
    let packed = 0;
    for (const o of orderedOverrides) {
      const relNorm = o.rel.replace(/\\/g, '/').toLowerCase();
      if (relNorm === `${finalId}.json`.toLowerCase() || relNorm === `${finalId}.jar`.toLowerCase() || relNorm === 'modpack.json') continue;
      let data;
      try { data = o.entry.getData(); } catch (e) { throw new Error(`Не удалось распаковать файл сборки ${o.rel}: ` + errText(e)); }
      fs.mkdirSync(path.dirname(o.dest), { recursive: true });
      fs.writeFileSync(o.dest, data);
      packed++;
      send({
        phase: 'overrides',
        message: `Распаковываю настройки сборки (${packed}/${totalOverrides})…`,
        percent: 95 + (packed / Math.max(1, totalOverrides)) * 4,
        done: packed,
        total: totalOverrides,
      }, packed === totalOverrides);
    }

    // ---- Метка сборки в JSON версии и modpack.json ----
    const nowIso = new Date().toISOString();
    const packMeta = {
      projectId: String(project.id),
      slug: String(project.slug || ''),
      title: projectTitle,
      versionId: String(version.id),
      versionNumber,
      versionType: String(version.version_type || 'release'),
      mcVersion: mc,
      loader,
      loaderVersion,
      installedAt: nowIso,
    };
    const jsonPath = path.join(instanceDir, finalId + '.json');
    const vj = readJson(jsonPath, null);
    if (!vj || typeof vj !== 'object') throw new Error('Не найден JSON установленной версии Minecraft.');
    vj.kotomarh = {
      ...(vj.kotomarh && typeof vj.kotomarh === 'object' ? vj.kotomarh : {}),
      mcVersion: mc,
      loader,
      loaderVersion,
      modpack: packMeta,
    };
    writeJson(jsonPath, vj);
    writeJson(path.join(instanceDir, 'modpack.json'), {
      format: 1,
      ...packMeta,
      iconUrl: project.icon_url || '',
      description: project.description || '',
      filesCount: clientFiles.length,
    });

    send({ phase: 'done', message: `Сборка «${projectTitle}» готова`, percent: 100 }, true);
    return {
      id: finalId,
      buildName: finalId,
      projectId: String(project.id),
      slug: String(project.slug || ''),
      title: projectTitle,
      versionId: String(version.id),
      versionNumber,
      versionType: String(version.version_type || 'release'),
      mcVersion: mc,
      loader,
      loaderVersion,
      filesCount: clientFiles.length,
    };
  } catch (e) {
    // Убираем только что созданную папку сборки, если установка не удалась.
    if (createdDir && !hadBuildDir) {
      try { fs.rmSync(createdDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
    } else if (buildName && versionsDir) {
      // installLoader мог успеть создать папку до того, как мы запомнили createdDir
      const candidate = path.join(versionsDir, buildName);
      if (!hadBuildDir && fs.existsSync(candidate)) {
        try { fs.rmSync(candidate, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
      }
    }
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
    }
    installing = null;
  }
}

module.exports = {
  search,
  versionsList,
  install,
  installedMap,
  // для тестов и переиспользования
  safeRelPath,
  defaultBuildName,
  trimBuildName,
};
