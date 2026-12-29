'use strict';

const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const game = require('./game');
const { fetchJson, downloadToFile, readJson, writeJson, ensureDir, hashFileSync, sleep, formatBytes } = require('./util');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const ASSET_BASE = 'https://resources.download.minecraft.net';
const MANIFEST_TTL_MS = 10 * 60 * 1000;
const ASSET_WORKERS = 8;

let manifestCache = null;
let manifestAt = 0;
let manifestPromise = null;
let installing = null;

function emit(onProgress, payload) {
  if (typeof onProgress !== 'function') return;
  try { onProgress(payload); } catch {}
}

function validateVersionName(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) throw new Error('Введите название версии.');
  if (name.length > 64) throw new Error('Слишком длинное название: максимум 64 символа.');
  if (/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(name)) {
    throw new Error('В названии нельзя использовать символы \\ / : * ? " < > | и управляющие символы.');
  }
  if (name === '.' || name === '..' || /[. ]$/.test(name)) {
    throw new Error('Название не может заканчиваться точкой или пробелом.');
  }
  const base = name.split('.')[0].toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(base)) {
    throw new Error('Это имя зарезервировано Windows — выберите другое название.');
  }
  return name;
}

async function getManifest(force) {
  if (!force && manifestCache && Date.now() - manifestAt < MANIFEST_TTL_MS) return manifestCache;
  if (manifestPromise) return manifestPromise;
  manifestPromise = (async () => {
    try {
      const m = await fetchJson(MANIFEST_URL);
      if (!m || !Array.isArray(m.versions)) throw new Error('Не удалось прочитать список версий Mojang');
      manifestCache = m;
      manifestAt = Date.now();
      return m;
    } catch (e) {
      if (manifestCache) return manifestCache;
      throw new Error('Не удалось получить список версий Minecraft: ' + e.message);
    } finally {
      manifestPromise = null;
    }
  })();
  return manifestPromise;
}

/** Список официальных релизов и снапшотов Mojang с отметкой, что уже установлено. */
async function listDownloadable(opts = {}) {
  const cur = settings.getSettings();
  const dir = cur.mcDir || '';
  const manifest = await getManifest(!!opts.force);
  const installed = new Set(dir ? settings.listVersions(dir) : []);
  const installedLower = new Set([...installed].map((v) => v.toLowerCase()));
  const typeFilter = opts.type === 'release' || opts.type === 'snapshot' ? opts.type : '';
  const q = String(opts.query || '').trim().toLowerCase();
  const items = [];
  for (const v of manifest.versions) {
    if (v.type !== 'release' && v.type !== 'snapshot') continue;
    if (typeFilter && v.type !== typeFilter) continue;
    if (q && !String(v.id || '').toLowerCase().includes(q)) continue;
    items.push({
      id: v.id,
      type: v.type,
      releaseTime: v.releaseTime || v.time || '',
      installed: installed.has(v.id),
      installedAs: installed.has(v.id) ? v.id : '',
      current: cur.versionId === v.id,
    });
  }
  return {
    versions: items,
    total: items.length,
    latest: manifest.latest || null,
    installed: [...installed],
    installedCount: installed.size,
  };
}

function assetUrl(hash) {
  return `${ASSET_BASE}/${hash.slice(0, 2)}/${hash}`;
}

function validExisting(file, sha1, size) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0) return false;
    if (size && st.size !== size) return false;
    if (sha1) return hashFileSync(file, 'sha1') === String(sha1).toLowerCase();
    return true;
  } catch {
    return false;
  }
}

function existingAssetOk(file, size) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0) return false;
    return !size || st.size === size;
  } catch {
    return false;
  }
}

/**
 * Скачивает и устанавливает официальную версию Minecraft (релиз или снапшот) Mojang:
 * client.jar, библиотеки, конфиг логов, индекс ассетов и все объекты ассетов.
 */
async function install(id, { onProgress, name } = {}) {
  const officialId = validateVersionName(id);
  if (officialId !== String(id || '').trim()) throw new Error('Некорректный ID версии.');
  // Необязательное своё название сборки: позволяет ставить одну и ту же версию
  // несколько раз — каждая сборка живёт в своей папке versions/<название>.
  const customName = name != null && String(name).trim() !== '' ? validateVersionName(name) : '';
  const versionId = customName || officialId;
  if (installing) throw new Error(`Уже идёт установка версии «${installing}». Дождитесь её окончания.`);
  installing = versionId;
  const progress = (payload) => emit(onProgress, { versionId, ...payload });
  let instDir = '';
  let created = false;
  try {
    const s = settings.getSettings();
    const mcDir = s.mcDir || '';
    if (!mcDir || !fs.existsSync(mcDir)) {
      throw new Error('Папка .minecraft не найдена. Укажите её в настройках.');
    }
    const versionsDir = path.join(mcDir, 'versions');
    ensureDir(versionsDir);
    try { sweepTrash(mcDir); } catch {}
    instDir = path.join(versionsDir, versionId);
    if (fs.existsSync(instDir)) {
      // Остатки удалённой сборки (папка с маркером корзины или пустая папка без JSON) — убираем.
      const leftJson = fs.existsSync(path.join(instDir, `${versionId}.json`));
      if (!leftJson && (fs.existsSync(path.join(instDir, TRASH_MARKER)) || dirIsEmpty(instDir))) {
        removeDirForce(instDir);
      }
    }
    if (fs.existsSync(instDir)) {
      if (customName) throw new Error(`Сборка с названием «${versionId}» уже есть в «Моих сборках». Выберите другое название.`);
      throw new Error(`Версия «${versionId}» уже есть в папке versions. Если это остатки старой загрузки, удалите папку versions\\${versionId} вручную.`);
    }

    progress({ phase: 'prepare', message: `Получаю описание версии ${officialId}…`, done: 0, total: 0, bytesDone: 0, bytesTotal: 0, percent: 0 });
    const manifest = await getManifest(false);
    const entry = (manifest.versions || []).find((v) => v.id === officialId);
    if (!entry) throw new Error(`Версия «${officialId}» не найдена в списке официальных релизов и снапшотов Mojang.`);
    created = true;
    if (entry.type !== 'release' && entry.type !== 'snapshot') throw new Error('Можно скачать только официальные релизы и снапшоты.');

    let detail;
    try {
      detail = await fetchJson(entry.url);
    } catch (e) {
      throw new Error('Не удалось скачать описание версии с серверов Mojang: ' + e.message);
    }
    if (!detail || typeof detail !== 'object') throw new Error('Сервер Mojang вернул некорректное описание версии.');
    detail.id = versionId;
    // Метка, чтобы лаунчер показывал настоящую версию Minecraft и ядро даже у копии с своим названием
    detail.kotomarh = { mcVersion: officialId, loader: 'vanilla', loaderVersion: officialId };

    const assetsDir = ensureDir(path.join(mcDir, 'assets'));
    const tasks = [];
    const warnings = [];
    const clientDl = detail.downloads?.client;
    if (!clientDl || !clientDl.url) throw new Error('В описании версии нет ссылки на client.jar.');
    const clientDest = path.join(instDir, `${versionId}.jar`);
    if (!validExisting(clientDest, clientDl.sha1, Number(clientDl.size) || 0)) {
      tasks.push({ kind: 'client', label: 'Клиентский jar', url: clientDl.url, dest: clientDest, sha1: clientDl.sha1 || '', size: Number(clientDl.size) || 0 });
    }

    // Библиотеки (включая legacy-нативы из downloads.classifiers)
    const libs = game.collectLibraries(mcDir, detail);
    for (const lib of libs) {
      const size = Number(lib.size) || 0;
      if (validExisting(lib.abs, lib.sha1, size)) continue;
      const urls = Array.isArray(lib.urls) ? lib.urls.filter(Boolean) : [];
      if (!urls.length) continue;
      tasks.push({ kind: 'lib', label: lib.name, urls, dest: lib.abs, sha1: lib.sha1 || '', size, phase: 'libraries' });
    }

    // Конфиг логов (не критичен для запуска)
    const logFile = detail.logging?.client?.file;
    if (logFile && logFile.url) {
      const logDest = path.join(assetsDir, 'log_configs', logFile.id || path.basename(String(logFile.url)));
      if (!validExisting(logDest, logFile.sha1, Number(logFile.size) || 0)) {
        tasks.push({ kind: 'log', label: 'Конфиг логов', urls: [logFile.url], dest: logDest, sha1: logFile.sha1 || '', size: Number(logFile.size) || 0, optional: true });
      }
    }

    // Индекс ассетов
    let assetIndex = null;
    const ai = detail.assetIndex;
    if (ai && ai.url) {
      const idxId = ai.id || detail.assets || 'legacy';
      const idxDest = path.join(assetsDir, 'indexes', `${idxId}.json`);
      if (!validExisting(idxDest, ai.sha1, Number(ai.size) || 0)) {
        try {
          await downloadToFile(ai.url, idxDest, { sha1: ai.sha1 || undefined });
        } catch (e) {
          throw new Error('Не удалось скачать индекс ассетов: ' + e.message);
        }
      }
      assetIndex = { id: idxId, data: readJson(idxDest, null) };
      if (!assetIndex.data || !assetIndex.data.objects) throw new Error('Не удалось прочитать индекс ассетов.');
    }

    // Объекты ассетов
    let assetCount = 0;
    if (assetIndex) {
      const seen = new Set();
      for (const name of Object.keys(assetIndex.data.objects)) {
        const obj = assetIndex.data.objects[name];
        const hash = obj && obj.hash ? String(obj.hash).toLowerCase() : '';
        if (!hash || seen.has(hash)) continue;
        seen.add(hash);
        const size = Number(obj.size) || 0;
        const dest = path.join(assetsDir, 'objects', hash.slice(0, 2), hash);
        if (existingAssetOk(dest, size)) continue;
        tasks.push({ kind: 'asset', label: name, urls: [assetUrl(hash)], dest, sha1: hash, size, phase: 'assets' });
        assetCount++;
      }
    }

    // Фазы для прогресса: сначала клиент и библиотеки, потом ассеты
    const phaseOf = (t) => (t.kind === 'asset' ? 'assets' : t.kind === 'lib' ? 'libraries' : t.kind === 'client' ? 'client' : t.kind === 'log' ? 'log' : 'assets');
    const phaseTitle = {
      client: 'Скачиваю клиентский jar',
      libraries: 'Скачиваю библиотеки',
      assets: 'Скачиваю ассеты',
      log: 'Скачиваю конфиг логов',
    };
    tasks.sort((a, b) => {
      const rank = { client: 0, lib: 1, log: 2, asset: 3 };
      return (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9);
    });
    const total = tasks.length;
    let totalBytes = 0;
    for (const t of tasks) totalBytes += t.size || 0;

    progress({
      phase: 'client',
      message: total ? `Начинаю загрузку: файлов ${total}, ${formatBytes(totalBytes)}` : 'Все файлы уже есть — сохраняю описание версии…',
      done: 0,
      total,
      bytesDone: 0,
      bytesTotal: totalBytes,
      percent: 0,
    });

    let next = 0;
    let done = 0;
    let completedBytes = 0;
    let lastLiveEmit = 0;
    let abort = false;
    const errors = [];
    const live = new Map();
    let lastPercent = -1;

    const sendLive = (force) => {
      const now = Date.now();
      if (!force && now - lastLiveEmit < 140) return;
      lastLiveEmit = now;
      let liveBytes = 0;
      for (const v of live.values()) liveBytes += v;
      const bytesDone = completedBytes + liveBytes;
      const percent = totalBytes > 0
        ? Math.max(0, Math.min(100, Math.round((bytesDone / totalBytes) * 100)))
        : total > 0 ? Math.round((done / total) * 100) : 0;
      if (!force && percent === lastPercent) return;
      lastPercent = percent;
      const activePhase = [...live.keys()].length ? 'libraries' : 'client';
      progress({
        phase: activePhase,
        message: `Загрузка версии ${versionId}: ${done} из ${total} файлов` + (totalBytes ? ` · ${formatBytes(bytesDone)} из ${formatBytes(totalBytes)}` : ''),
        done,
        total,
        bytesDone,
        bytesTotal: totalBytes,
        percent,
      });
    };

    const runTask = async (t, idx) => {
      const urls = t.urls || (t.url ? [t.url] : []);
      let lastErr = null;
      for (let attempt = 0; attempt < 3 && !abort; attempt++) {
        for (const url of urls) {
          if (abort) break;
          try {
            live.set(idx, 0);
            await downloadToFile(url, t.dest, {
              sha1: t.sha1 || undefined,
              onProgress: (received) => {
                live.set(idx, t.size ? Math.min(received, t.size) : received);
                sendLive(false);
              },
            });
            live.delete(idx);
            return true;
          } catch (e) {
            live.delete(idx);
            lastErr = e;
          }
        }
        if (attempt < 2 && !abort) await sleep(350 * (attempt + 1));
      }
      const msg = `${t.label}: ${lastErr ? lastErr.message : 'не удалось скачать'}`;
      if (t.optional) warnings.push(msg);
      else { errors.push(msg); abort = true; }
      return false;
    };

    const worker = async () => {
      while (!abort) {
        const idx = next++;
        if (idx >= total) break;
        const t = tasks[idx];
        const kind = phaseOf(t);
        const titleKey = kind === 'lib' ? 'libraries' : kind;
        progress({ phase: kind, message: `${phaseTitle[titleKey] || 'Скачивание'} · ${done + 1} из ${total}`, done, total, bytesDone: completedBytes, bytesTotal: totalBytes, percent: lastPercent < 0 ? 0 : lastPercent });
        const ok = await runTask(t, idx);
        done++;
        if (ok) completedBytes += t.size || 0;
        else if (t.optional) completedBytes += t.size || 0;
        if (errors.length) break;
        sendLive(true);
      }
    };

    // Контролируемая параллельность: несколько файлов одновременно
    const workerCount = Math.min(ASSET_WORKERS, Math.max(1, total));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (errors.length) {
      const first = errors[0];
      throw new Error(`Не удалось скачать файлы версии ${versionId}: ${first}` + (errors.length > 1 ? ` (и ещё ${errors.length - 1})` : ''));
    }

    // Старые версии с virtual-индексом ассетов: копируем объекты в assets/virtual/<index>/ по именам
    if (assetIndex && assetIndex.data.virtual === true) {
      progress({ phase: 'assets', message: 'Раскладываю виртуальные ассеты…', done, total, bytesDone: completedBytes, bytesTotal: totalBytes, percent: 100 });
      const vdir = path.join(assetsDir, 'virtual', assetIndex.id);
      for (const name of Object.keys(assetIndex.data.objects)) {
        const obj = assetIndex.data.objects[name];
        const hash = obj && obj.hash ? String(obj.hash).toLowerCase() : '';
        if (!hash) continue;
        const src = path.join(assetsDir, 'objects', hash.slice(0, 2), hash);
        const dest = path.join(vdir, ...name.split('/'));
        if (!fs.existsSync(dest) && fs.existsSync(src)) {
          try {
            ensureDir(path.dirname(dest));
            fs.copyFileSync(src, dest);
          } catch {}
        }
      }
    }

    // Описание версии пишем последним: папка версии появляется только после успешной загрузки
    writeJson(path.join(instDir, `${versionId}.json`), detail);
    progress({
      phase: 'done',
      message: warnings.length
        ? `Версия ${versionId} установлена (с замечаниями: ${warnings.length})`
        : `Версия ${versionId} установлена`,
      done,
      total,
      bytesDone: completedBytes,
      bytesTotal: totalBytes,
      percent: 100,
      warnings,
      assetsAdded: assetCount,
    });
    return { id: versionId, sourceId: officialId, installed: true, totalFiles: total, warnings };
  } catch (e) {
    if (instDir && created) {
      try { fs.rmSync(instDir, { recursive: true, force: true }); } catch {}
    }
    throw e;
  } finally {
    installing = null;
  }
}

function sameLower(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

/** Переименование пути с поддержкой смены только регистра на Windows. */
function movePathSync(from, to) {
  if (from === to) return;
  if (sameLower(from, to)) {
    const tmp = `${to}.renametmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    fs.renameSync(from, tmp);
    try {
      fs.renameSync(tmp, to);
    } catch (e) {
      try { fs.renameSync(tmp, from); } catch {}
      throw e;
    }
  } else {
    fs.renameSync(from, to);
  }
}

/**
 * Переименовывает установленную версию (папку, JSON и client.jar) и, если она активная,
 * обновляет выбранную сборку в настройках. Моды и конфиги остаются внутри папки версии.
 */
function renameVersion(oldId, newNameRaw) {
  if (installing) throw new Error(`Дождитесь окончания установки версии «${installing}» — потом переименовывайте.`);
  const oldName = String(oldId == null ? '' : oldId).trim();
  if (!oldName) throw new Error('Не указана версия для переименования.');
  const newName = validateVersionName(newNameRaw);
  const s = settings.getSettings();
  const mcDir = s.mcDir || '';
  if (!mcDir || !fs.existsSync(mcDir)) throw new Error('Папка .minecraft не найдена. Укажите её в настройках.');
  const versionsDir = path.join(mcDir, 'versions');
  const oldDir = path.join(versionsDir, oldName);
  const oldJson = path.join(oldDir, `${oldName}.json`);
  if (!fs.existsSync(oldDir) || !fs.existsSync(oldJson)) {
    throw new Error(`Версия «${oldName}» не найдена в папке .minecraft/versions.`);
  }
  if (newName === oldName) return { oldId: oldName, newId: newName, active: s.versionId === oldName, unchanged: true };

  // Проверка занятости имени и зависимостей (inheritsFrom / jar) у других сборок
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch {}
  for (const ent of entries) {
    if (ent.name === oldName) continue;
    if (ent.name.toLowerCase() === newName.toLowerCase()) {
      throw new Error(`Версия с названием «${newName}» уже есть в .minecraft/versions. Выберите другое название.`);
    }
    if (!ent.isDirectory()) continue;
    const vj = readJson(path.join(versionsDir, ent.name, `${ent.name}.json`), null);
    if (!vj) continue;
    if (vj.inheritsFrom === oldName || vj.jar === oldName) {
      throw new Error(`Версию «${oldName}» использует сборка «${ent.name}» (наследуется от неё). Сначала переименуйте или удалите зависимую сборку.`);
    }
  }

  const active = s.versionId === oldName;
  if (active) {
    const st = game.getStatus();
    if (st.launching || st.running || Number(st.count) > 0) {
      throw new Error('Нельзя переименовать активную сборку, пока запущен Minecraft. Закройте все окна игры и повторите.');
    }
  }

  const newDir = path.join(versionsDir, newName);
  const oldJar = path.join(oldDir, `${oldName}.jar`);
  const hasJar = fs.existsSync(oldJar);
  if (hasJar) {
    try { fs.accessSync(oldJar, fs.constants.R_OK | fs.constants.W_OK); } catch {}
  }
  const vj = readJson(oldJson, null);
  if (!vj || typeof vj !== 'object') throw new Error('Не удалось прочитать JSON версии — переименование отменено.');
  vj.id = newName;
  if (vj.jar === oldName) vj.jar = newName;

  const dirChanged = !sameLower(oldDir, newDir) || oldDir !== newDir;
  let movedDir = false;
  let movedJson = false;
  let movedJar = false;
  let newJson = path.join(newDir, `${newName}.json`);
  let newJar = path.join(newDir, `${newName}.jar`);
  try {
    if (oldDir !== newDir) {
      // На Windows коллизия регистра: oldDir и newDir могут считаться одной папкой — movePathSync умеет это обходить
      if (path.resolve(oldDir).toLowerCase() === path.resolve(newDir).toLowerCase() && oldName === newName) {
        // невозможно: имена равны — уже вышли выше
      }
      try {
        movePathSync(oldDir, newDir);
      } catch (e) {
        throw new Error(`Не удалось переименовать папку версии (возможно, файлы заняты): ${e.message}`);
      }
      movedDir = true;
    }
    const jsonInDir = path.join(newDir, `${oldName}.json`);
    newJson = path.join(newDir, `${newName}.json`);
    if (jsonInDir !== newJson) {
      movePathSync(jsonInDir, newJson);
    }
    movedJson = true;
    const jarInDir = path.join(newDir, `${oldName}.jar`);
    newJar = path.join(newDir, `${newName}.jar`);
    if (hasJar) {
      if (jarInDir !== newJar) movePathSync(jarInDir, newJar);
      movedJar = true;
    }
    writeJson(newJson, vj);
  } catch (e) {
    // Откат: возвращаем файлы и папку на место, насколько это возможно
    try { if (movedJar && fs.existsSync(newJar) && !fs.existsSync(oldJar)) movePathSync(newJar, oldJar); } catch {}
    try {
      const curJson = path.join(newDir, `${newName}.json`);
      const origJson = path.join(newDir, `${oldName}.json`);
      if (movedJson && fs.existsSync(curJson) && oldName !== newName) movePathSync(curJson, origJson);
    } catch {}
    if (movedDir) {
      try {
        if (fs.existsSync(newDir)) movePathSync(newDir, oldDir);
      } catch {}
    } else if (movedJson || movedJar) {
      // папка не менялась (например, менялся только файл) — уже вернули выше
    }
    throw e instanceof Error ? e : new Error(String(e));
  }

  if (active) {
    try {
      settings.updateSettings({ versionId: newName });
    } catch (e) {
      // Настройки не сохранились — откатываем переименование, чтобы не остаться со ссылкой на старую папку
      try {
        vj.id = oldName;
        if (vj.jar === newName) vj.jar = oldName;
        writeJson(path.join(newDir, `${newName}.json`), vj);
        if (fs.existsSync(newJar)) movePathSync(newJar, oldJar);
        movePathSync(newJson, path.join(newDir, `${oldName}.json`));
        movePathSync(newDir, oldDir);
      } catch {}
      throw new Error('Не удалось сохранить настройки после переименования: ' + e.message);
    }
  }
  return { oldId: oldName, newId: newName, active, unchanged: false, dirChanged };
}

const TRASH_PREFIX = '.kotomarh-trash-';
const TRASH_MARKER = '.kotomarh-trash';

/** Снимает атрибут «только для чтения» у файлов внутри папки (на Windows мешает удалению модов). */
function unlockTree(root) {
  try {
    const st = fs.lstatSync(root);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(root)) unlockTree(path.join(root, name));
    } else if (!st.isSymbolicLink()) {
      try { fs.chmodSync(root, 0o666); } catch {}
    }
  } catch {}
}

/** Полностью удаляет папку (с повторами и снятием read-only). true — папки больше нет. */
function removeDirForce(dir) {
  if (!fs.existsSync(dir)) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 140 }); } catch {}
    if (!fs.existsSync(dir)) return true;
    if (attempt === 0) unlockTree(dir);
  }
  return !fs.existsSync(dir);
}

function dirIsEmpty(dir) {
  try { return fs.readdirSync(dir).length === 0; } catch { return false; }
}

/**
 * Подчищает «корзину» удалённых сборок: скрытые папки .kotomarh-trash-* и папки с маркером
 * .kotomarh-trash, которые не удалось стереть сразу (файлы были заняты другой программой).
 * Возвращает число папок, которые всё ещё заняты.
 */
function sweepTrash(mcDirRaw) {
  const mcDir = mcDirRaw || settings.getSettings().mcDir || '';
  if (!mcDir) return 0;
  const versionsDir = path.join(mcDir, 'versions');
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch { return 0; }
  let left = 0;
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(versionsDir, ent.name);
    const isTrash = ent.name.startsWith(TRASH_PREFIX);
    const hasMarker = !isTrash && fs.existsSync(path.join(dir, TRASH_MARKER));
    if (!isTrash && !hasMarker) continue;
    if (!removeDirForce(dir)) left++;
  }
  return left;
}

/** Несколько отложенных попыток подчистить корзину, когда занятые файлы освободятся. */
function scheduleTrashSweep(mcDir) {
  for (const ms of [2500, 10000, 30000]) {
    try {
      const t = setTimeout(() => { try { sweepTrash(mcDir); } catch {} }, ms);
      if (t && typeof t.unref === 'function') t.unref();
    } catch {}
  }
}

/**
 * Удаляет установленную сборку из .minecraft/versions вместе с её папкой (моды, конфиги, миры).
 * Активную сборку удалить можно только при закрытом Minecraft; тогда выбирается другая доступная.
 */
function deleteVersion(idRaw) {
  const id = String(idRaw == null ? '' : idRaw).trim();
  if (!id) throw new Error('Не указана версия для удаления.');
  if (installing) throw new Error(`Дождитесь окончания установки версии «${installing}» — потом удаляйте.`);
  const s = settings.getSettings();
  const mcDir = s.mcDir || '';
  if (!mcDir || !fs.existsSync(mcDir)) throw new Error('Папка .minecraft не найдена. Укажите её в настройках.');
  const versionsDir = path.join(mcDir, 'versions');
  try { sweepTrash(mcDir); } catch {}
  const dir = path.join(versionsDir, id);
  // Защита от выхода за пределы папки versions через имя версии.
  if (path.dirname(path.resolve(dir)) !== path.resolve(versionsDir)) throw new Error('Некорректное имя версии.');
  const jsonPath = path.join(dir, `${id}.json`);
  if (!fs.existsSync(dir) || !fs.existsSync(jsonPath)) {
    throw new Error(`Версия «${id}» не найдена в папке .minecraft/versions.`);
  }
  // Сборки, которые наследуются от этой версии или используют её client.jar, сломаются без неё.
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch {}
  for (const ent of entries) {
    if (ent.name === id) continue;
    if (!ent.isDirectory()) continue;
    const vj = readJson(path.join(versionsDir, ent.name, `${ent.name}.json`), null);
    if (!vj) continue;
    if (vj.inheritsFrom === id || vj.jar === id) {
      throw new Error(`Версию «${id}» использует сборка «${ent.name}» (наследуется от неё). Сначала удалите зависимую сборку.`);
    }
  }
  const active = s.versionId === id;
  if (active) {
    const st = game.getStatus();
    if (st.launching || st.running || Number(st.count) > 0) {
      throw new Error('Нельзя удалить активную сборку, пока запущен Minecraft. Закройте все окна игры и повторите.');
    }
  }
  if (sameLower(process.cwd(), dir)) throw new Error('Нельзя удалить папку, из которой сейчас запущен лаунчер.');
  let nextVersionId = '';
  if (active) {
    const rest = settings.listVersions(mcDir).filter((v) => v !== id);
    nextVersionId = rest.includes('kotomarh') ? 'kotomarh' : (rest[0] || '');
  }
  const applyActive = () => {
    if (!active) return;
    try {
      settings.updateSettings({ versionId: nextVersionId });
    } catch (e) {
      throw new Error('Не удалось сохранить настройки перед удалением: ' + (e && e.message ? e.message : String(e)));
    }
  };

  // Способ 1: мгновенно убираем папку сборки из versions, переименовав её в скрытую «корзину».
  // Сборка исчезает из списка целиком и не может «появиться снова», даже если часть файлов
  // внутри занята другой программой — корзину подчистим сразу или позже.
  const trashDir = path.join(versionsDir, `${TRASH_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  let moved = false;
  try {
    fs.renameSync(dir, trashDir);
    moved = true;
  } catch {}

  if (moved) {
    try {
      applyActive();
    } catch (e) {
      // Настройки не сохранились — возвращаем папку на место, ничего не удаляем.
      try { fs.renameSync(trashDir, dir); } catch {}
      throw e;
    }
    const cleaned = removeDirForce(trashDir);
    if (!cleaned) scheduleTrashSweep(mcDir);
    return { id, active, removed: true, nextVersionId, leftover: !cleaned };
  }

  // Способ 2: папку нельзя переименовать (например, внутри открыт файл). Сначала убираем
  // JSON версии — сборка сразу исчезает из лаунчера — и удаляем всё, что не занято.
  let jsonBackup = null;
  try { jsonBackup = fs.readFileSync(jsonPath); } catch {}
  try {
    fs.unlinkSync(jsonPath);
  } catch (e) {
    throw new Error(`Не удалось удалить сборку «${id}»: файл ${id}.json занят другой программой (${(e && e.code) || (e && e.message) || 'ошибка'}). Закройте игру и программы, которые используют эту сборку, и повторите.`);
  }
  try {
    applyActive();
  } catch (e) {
    if (jsonBackup) { try { fs.writeFileSync(jsonPath, jsonBackup); } catch {} }
    throw e;
  }
  const cleaned = removeDirForce(dir);
  if (!cleaned && fs.existsSync(dir)) {
    try { fs.writeFileSync(path.join(dir, TRASH_MARKER), '1'); } catch {}
    scheduleTrashSweep(mcDir);
  }
  return { id, active, removed: true, nextVersionId, leftover: !cleaned };
}

module.exports = { listDownloadable, install, renameVersion, deleteVersion, validateVersionName, getManifest, sweepTrash };
