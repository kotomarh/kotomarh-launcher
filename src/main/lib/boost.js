'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const bus = require('./bus');
const settings = require('./settings');
const mods = require('./mods');
const catalog = require('./catalog');
const { readJson, writeJson, ensureDir, nowStamp, downloadToFile, formatBytes } = require('./util');

const C2ME = {
  key: 'c2me',
  name: 'C2ME',
  title: 'C2ME (параллельные чанки)',
  slug: 'c2me',
  projectId: 'c2me',
  why: 'Главное: генерация, загрузка и освещение чанков в несколько потоков',
  special: {
    projectId: 'c2me',
    versionId: 'cf-9344813',
    versionNumber: '0.4.0-alpha.0.124',
    fileName: 'c2me-neoforge-mc1.21.1-0.4.0-alpha.0.124.jar',
    url: 'https://mediafilez.forgecdn.net/files/9344/813/c2me-neoforge-mc1.21.1-0.4.0-alpha.0.124.jar',
    sha1: '469497c209e77742a85020845a361851f14d99e2',
    sha512: 'ad5675893a856663659b4d73285d154615e6c1924fef0f52513e3f07895ba474e3629778087aa8ec0edcfd802c21ee773f6483397bde858ff30a2b62887b208b',
    size: 3717706,
    dependencies: [],
  },
};

const RECOMMENDED = [
  C2ME,
  { key: 'sodium', name: 'Sodium', projectId: 'AANobbMI', slug: 'sodium', title: 'Sodium', why: 'Быстрый рендер: больше FPS и плавности' },
  { key: 'sodium-extra', name: 'Sodium Extra', projectId: 'PtjYWJkn', slug: 'sodium-extra', title: 'Sodium Extra', why: 'Дополнительные настройки графики для Sodium' },
  { key: 'createbetterfps', name: 'Create: Better FPS', projectId: 'lMYIHZNH', slug: 'createbetterfps', title: 'Create: Better FPS', why: 'Оптимизация механизмов Create' },
  { key: 'lithium', name: 'Lithium', projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', why: 'Ускорение игровой логики: тики, физика, ИИ' },
  { key: 'ferrite-core', name: 'FerriteCore', projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', why: 'Меньше потребление оперативной памяти' },
  { key: 'modernfix', name: 'ModernFix', projectId: 'nmDcB62a', slug: 'modernfix', title: 'ModernFix', why: 'Быстрый запуск, меньше лагов и потребления памяти' },
  { key: 'immediatelyfast', name: 'ImmediatelyFast', projectId: '5ZwdcRci', slug: 'immediatelyfast', title: 'ImmediatelyFast', why: 'Ускорение отрисовки интерфейсов, текста и сущностей' },
  { key: 'entityculling', name: 'EntityCulling', projectId: 'NNAgCjsB', slug: 'entityculling', title: 'EntityCulling', why: 'Не рисует сущности и тайл-энтити, которые не видны' },
  { key: 'noisium', name: 'Noisium', projectId: 'KuNKN7d2', slug: 'noisium', title: 'Noisium', why: 'Ускорение генерации рельефа и биомов' },
  // ScalableLux сюда не входит: Sable (часть Create Aeronautics) несовместим с ним в любой версии.
];

let applying = false;

function emitProgress(p) {
  bus.emit('boost:progress', p);
}

function normVer(v) {
  return String(v || '').replace(/\+.*$/, '').trim();
}

function instanceDir() {
  const info = settings.getInstanceInfo();
  if (!info.instanceDir) throw new Error('Не выбрана сборка');
  return info.instanceDir;
}

function c2meConfigPath() {
  return path.join(instanceDir(), 'config', 'c2me.toml');
}

function backupsRoot() {
  return path.join(instanceDir(), 'launcher-backups');
}

function defaultThreads() {
  const logical = os.cpus().length || 4;
  // Авто: половина логических потоков процессора (не меньше 2 и не больше 8)
  return Math.max(2, Math.min(8, Math.round(logical / 2)));
}

function targetThreads() {
  const custom = settings.getSettings().boostThreads;
  return custom > 0 ? custom : defaultThreads();
}

function readC2meConfigThreads() {
  try {
    const txt = fs.readFileSync(c2meConfigPath(), 'utf8');
    const m = txt.match(/^[ \t]*globalExecutorParallelism[ \t]*=[ \t]*(\d+)/m);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function patchC2meConfig(existing, threads) {
  const header =
    `# C2ME — параллельная генерация и загрузка чанков (настроено Kotomarh Launcher)\n` +
    `# Рабочих потоков: ${threads}. Главный тик мира Minecraft по-прежнему идёт в одном потоке.\n`;
  if (!existing || !existing.trim()) {
    return header + `globalExecutorParallelism = ${threads}\n`;
  }
  const re = /^[ \t]*globalExecutorParallelism[ \t]*=[ \t]*.*$/m;
  if (re.test(existing)) return existing.replace(re, `globalExecutorParallelism = ${threads}`);
  const lines = existing.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (/^\s*#/.test(lines[i]) || /^\s*$/.test(lines[i]))) i++;
  lines.splice(i, 0, `globalExecutorParallelism = ${threads}`);
  return lines.join('\n');
}

function findInstalled(rec, list, projects) {
  if (rec.key === 'c2me') {
    const meta = list.find((m) => m.modId === 'c2me');
    if (!meta) return null;
    const p = projects.c2me;
    const fileExists = p && p.fileName && fs.existsSync(path.join(mods.modsDir(), p.fileName));
    return {
      versionNumber: fileExists ? p.versionNumber : normVer(meta.version),
      versionId: fileExists ? p.versionId : 'cf-installed',
      fileName: meta.fileName,
      metaVersion: meta.version,
    };
  }
  const p = projects[rec.projectId];
  if (!p || !p.fileName) return null;
  if (!fs.existsSync(path.join(mods.modsDir(), p.fileName))) return null;
  return { versionNumber: p.versionNumber, versionId: p.versionId, fileName: p.fileName };
}

function sameAsLatest(rec, installed, latest) {
  if (!installed || !latest) return false;
  if (rec.key === 'c2me') return normVer(installed.versionNumber) === normVer(latest.versionNumber);
  if (installed.versionId && latest.versionId && installed.versionId === latest.versionId) return true;
  return installed.versionNumber === latest.versionNumber;
}

function listBackups() {
  const root = backupsRoot();
  if (!fs.existsSync(root)) return [];
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('boost-'))
    .map((d) => d.name)
    .sort()
    .reverse();
  const out = [];
  for (const name of dirs) {
    const m = readJson(path.join(root, name, 'manifest.json'), null);
    if (!m) continue;
    out.push({
      id: name,
      createdAt: m.createdAt,
      createdLabel: m.createdLabel || name.replace('boost-', ''),
      threads: m.threads,
      added: (m.added || []).map((a) => a.title || a.fileName),
      updated: (m.replaced || []).map((a) => a.title || a.newFile || a.oldFile),
      errors: m.errors || [],
      rolledBackAt: m.rolledBackAt || null,
    });
  }
  return out;
}

async function boostStatus() {
  const projects = await catalog.identifyInstalled().catch(() => catalog.loadState().projects);
  const list = mods.listMods();
  const c2meMeta = list.find((m) => m.modId === 'c2me');
  const threads = targetThreads();
  const configThreads = readC2meConfigThreads();
  const items = [];
  let installedCount = 0;
  for (const rec of RECOMMENDED) {
    const installed = findInstalled(rec, list, projects);
    let latest = null;
    let latestError = '';
    if (rec.special) {
      latest = rec.special;
    } else {
      try {
        latest = await catalog.resolveVersion(rec.projectId);
      } catch (e) {
        latestError = e.message;
      }
    }
    let state = 'missing';
    if (installed) {
      installedCount++;
      state = latest ? (sameAsLatest(rec, installed, latest) ? 'installed' : 'update') : 'installed';
    }
    items.push({
      key: rec.key,
      name: rec.name,
      title: rec.title,
      slug: rec.slug,
      projectId: rec.projectId,
      why: rec.why,
      installed: installed ? { version: installed.versionNumber, fileName: installed.fileName } : null,
      latest: latest ? { version: latest.versionNumber, fileName: latest.fileName, size: latest.size, type: latest.versionType || 'release' } : null,
      latestError,
      state,
    });
  }
  const cpus = os.cpus();
  const cpuModel = (cpus[0]?.model || 'Процессор').replace(/\s+/g, ' ').trim();
  const enabled = !!c2meMeta && configThreads !== null && !!c2meMeta.enabled;
  return {
    enabled,
    c2meInstalled: !!c2meMeta,
    c2meEnabled: !!c2meMeta && c2meMeta.enabled,
    configThreads,
    threads,
    cpu: { model: cpuModel, logical: cpus.length, physical: Math.max(1, Math.round(cpus.length / 2)) },
    items,
    installedCount,
    total: RECOMMENDED.length,
    backups: listBackups(),
  };
}

async function applyBoost() {
  if (applying) throw new Error('Многопоток уже настраивается, подождите…');
  applying = true;
  try {
    const instDir = instanceDir();
    const projects = await catalog.identifyInstalled(true).catch(() => catalog.loadState().projects);
    const list = mods.listMods();
    const threads = targetThreads();
    const stamp = nowStamp();
    const backupId = `boost-${stamp}`;
    const backupDir = path.join(backupsRoot(), backupId);
    const manifest = {
      id: backupId,
      type: 'boost',
      createdAt: Date.now(),
      createdLabel: stamp.replace('_', ' ').replace(/-/g, (m, i) => m),
      threads,
      added: [],
      replaced: [],
      skipped: [],
      errors: [],
      config: null,
    };
    ensureDir(backupDir);
    // Сразу сохраняем манифест, чтобы даже при сбое можно было откатиться
    const saveManifest = () => writeJson(path.join(backupDir, 'manifest.json'), manifest);
    saveManifest();

    emitProgress({ stage: 'start', text: 'Резервная копия и подготовка…', percent: 0 });
    await fsp.mkdir(path.join(backupDir, 'mods'), { recursive: true });

    const planned = [];
    for (const rec of RECOMMENDED) {
      let latest;
      if (rec.special) latest = rec.special;
      else {
        try {
          latest = await catalog.resolveVersion(rec.projectId);
        } catch (e) {
          manifest.errors.push(`${rec.name}: ${e.message}`);
          emitProgress({ stage: 'item', key: rec.key, status: 'error', text: `${rec.name}: ${e.message}` });
          continue;
        }
      }
      const installed = findInstalled(rec, list, projects);
      if (installed && sameAsLatest(rec, installed, latest)) {
        manifest.skipped.push({ projectId: rec.projectId, title: rec.title, versionNumber: installed.versionNumber });
        emitProgress({ stage: 'item', key: rec.key, status: 'ok', text: `${rec.name} ${installed.versionNumber} — уже установлен`, skip: true });
        continue;
      }
      planned.push({ rec, latest, installed });
    }
    saveManifest();

    let idx = 0;
    for (const { rec, latest, installed } of planned) {
      idx++;
      const isUpdate = !!installed;
      emitProgress({
        stage: 'item',
        key: rec.key,
        status: 'working',
        text: `${isUpdate ? 'Обновление' : 'Установка'}: ${rec.name} ${latest.versionNumber}`,
        percent: Math.round(((idx - 1) / Math.max(1, planned.length)) * 90),
      });
      try {
        let oldFile = isUpdate ? installed.fileName : '';
        // Бэкап старого файла до замены
        if (isUpdate && oldFile) {
          const oldAbs = path.join(instDir, 'mods', oldFile);
          if (fs.existsSync(oldAbs)) {
            await fsp.copyFile(oldAbs, path.join(backupDir, 'mods', oldFile));
          }
        }
        let report;
        if (rec.special) {
          const tmp = path.join(catalog.tmpDir(), `${Date.now()}-${latest.fileName}`);
          await downloadToFile(latest.url, tmp, { sha1: latest.sha1 || undefined, sha512: latest.sha512 || undefined });
          try {
            report = await mods.importFile(tmp, { fileName: latest.fileName });
          } finally {
            fsp.unlink(tmp).catch(() => {});
          }
          if (report.status === 'skipped' || report.status === 'error') throw new Error(report.reason || 'Не удалось установить мод');
          const st = catalog.loadState();
          st.projects.c2me = {
            projectId: 'c2me', slug: 'c2me', title: 'C2ME',
            versionId: latest.versionId, versionNumber: latest.versionNumber,
            fileName: report.file || latest.fileName,
            source: 'curseforge', installedAt: Date.now(),
          };
          catalog.saveState();
        } else {
          report = await catalog.downloadVersion(latest, { projectId: rec.projectId, slug: rec.slug, title: rec.title });
        }
        const newFile = report.file || latest.fileName;
        if (isUpdate) {
          manifest.replaced.push({
            projectId: rec.projectId, key: rec.key, title: rec.title,
            oldFile, newFile, oldVersionNumber: installed.versionNumber, oldVersionId: installed.versionId,
            newVersionNumber: latest.versionNumber, newVersionId: latest.versionId,
            slug: rec.slug, source: rec.special ? 'curseforge' : 'modrinth',
          });
        } else {
          manifest.added.push({
            projectId: rec.projectId, key: rec.key, title: rec.title,
            fileName: newFile, versionNumber: latest.versionNumber, versionId: latest.versionId,
            slug: rec.slug, source: rec.special ? 'curseforge' : 'modrinth',
          });
        }
        saveManifest();
        emitProgress({ stage: 'item', key: rec.key, status: 'ok', text: `${rec.name} ${latest.versionNumber} — готово`, percent: Math.round((idx / Math.max(1, planned.length)) * 90) });
      } catch (e) {
        manifest.errors.push(`${rec.name}: ${e.message}`);
        saveManifest();
        emitProgress({ stage: 'item', key: rec.key, status: 'error', text: `${rec.name}: ${e.message}` });
      }
    }

    // Настраиваем c2me.toml
    emitProgress({ stage: 'config', text: 'Настройка c2me.toml под процессор…', percent: 94 });
    const cfgPath = c2meConfigPath();
    ensureDir(path.dirname(cfgPath));
    const existed = fs.existsSync(cfgPath);
    const oldContent = existed ? await fsp.readFile(cfgPath, 'utf8') : '';
    if (existed) await fsp.writeFile(path.join(backupDir, 'c2me.toml'), oldContent, 'utf8');
    const newContent = patchC2meConfig(oldContent, threads);
    await fsp.writeFile(cfgPath, newContent, 'utf8');
    manifest.config = { file: 'config/c2me.toml', existed, threads };
    saveManifest();

    emitProgress({ stage: 'done', text: 'Многопоток включён', percent: 100 });
    bus.emit('mods:changed');
    return {
      ok: true,
      backupId,
      threads,
      added: manifest.added,
      updated: manifest.replaced,
      skipped: manifest.skipped,
      errors: manifest.errors,
      configThreads: readC2meConfigThreads(),
    };
  } finally {
    applying = false;
  }
}

async function rollbackBoost(backupId) {
  const root = backupsRoot();
  let id = backupId;
  if (!id) {
    // последний бэкап, который ещё не откатывали
    const dirs = fs.existsSync(root)
      ? fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('boost-')).map((d) => d.name).sort().reverse()
      : [];
    for (const name of dirs) {
      const m = readJson(path.join(root, name, 'manifest.json'), null);
      if (m && !m.rolledBackAt) { id = name; break; }
    }
  }
  if (!id) throw new Error('Нет активного бэкапа для отката');
  const backupDir = path.join(root, id);
  const manifest = readJson(path.join(backupDir, 'manifest.json'), null);
  if (!manifest) throw new Error('Бэкап повреждён: нет manifest.json');
  if (manifest.rolledBackAt) throw new Error('Этот бэкап уже был откатан');

  emitProgress({ stage: 'rollback', text: 'Откат изменений…', percent: 10 });
  const instDir = instanceDir();
  const modsDir = path.join(instDir, 'mods');
  const st = catalog.loadState();

  for (const a of manifest.added || []) {
    const abs = path.join(modsDir, a.fileName);
    if (fs.existsSync(abs)) await fsp.unlink(abs).catch(() => {});
    mods.invalidate(abs);
    if (st.projects[a.projectId] && (st.projects[a.projectId].fileName === a.fileName || st.projects[a.projectId].versionId === a.versionId)) {
      delete st.projects[a.projectId];
    }
  }
  for (const r of manifest.replaced || []) {
    const newAbs = path.join(modsDir, r.newFile);
    if (newAbs !== path.join(modsDir, r.oldFile) && fs.existsSync(newAbs)) await fsp.unlink(newAbs).catch(() => {});
    mods.invalidate(newAbs);
    const oldAbs = path.join(modsDir, r.oldFile);
    const bak = path.join(backupDir, 'mods', r.oldFile);
    if (fs.existsSync(bak)) {
      await fsp.copyFile(bak, oldAbs);
      mods.invalidate(oldAbs);
    }
    st.projects[r.projectId] = {
      projectId: r.projectId, slug: r.slug || '', title: r.title || '',
      versionId: r.oldVersionId, versionNumber: r.oldVersionNumber,
      fileName: r.oldFile, source: r.source || 'modrinth',
    };
  }
  if (manifest.config) {
    const cfgPath = path.join(instDir, 'config', 'c2me.toml');
    const bakCfg = path.join(backupDir, 'c2me.toml');
    if (manifest.config.existed && fs.existsSync(bakCfg)) {
      await fsp.writeFile(cfgPath, await fsp.readFile(bakCfg));
    } else if (!manifest.config.existed && fs.existsSync(cfgPath)) {
      await fsp.unlink(cfgPath).catch(() => {});
    }
  }
  manifest.rolledBackAt = Date.now();
  writeJson(path.join(backupDir, 'manifest.json'), manifest);
  catalog.saveState();
  bus.emit('mods:changed');
  emitProgress({ stage: 'done', text: 'Изменения отменены', percent: 100 });
  return {
    ok: true,
    backupId: id,
    removed: (manifest.added || []).map((a) => a.title || a.fileName),
    restored: (manifest.replaced || []).map((a) => a.title || a.oldFile),
  };
}

// ---------- Пресет FPS под частоту монитора ----------
// Игра упирается в главный поток процессора. Пресет снимает лишние ограничители
// кадров (цель = частота основного монитора) и снижает нагрузку на тик мира,
// сохраняя дальность прорисовки. Все изменения обратимы: перед записью делается бэкап.

/** Целевой FPS пресета: частота основного монитора (динамически, без жёсткой цифры). */
function fpsTarget() {
  let hz = 0;
  try {
    const electron = require('electron');
    const display = electron && electron.screen && electron.screen.getPrimaryDisplay();
    hz = Number(display && display.displayFrequency);
  } catch {}
  if (!Number.isFinite(hz) || hz < 30 || hz > 480) return 60;
  return Math.max(30, Math.min(480, Math.round(hz)));
}

function optionsPath() { return path.join(instanceDir(), 'options.txt'); }
function fpsOptimizerPath() { return path.join(instanceDir(), 'config', 'createfpsoptimizer-client.toml'); }

function parseOptions(text) {
  const map = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 1);
  }
  return map;
}

function setOptionLine(lines, key, value) {
  const re = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':');
  const line = `${key}:${value}`;
  const idx = lines.findIndex((l) => re.test(l));
  if (idx >= 0) lines[idx] = line;
  else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(line);
  }
}

function listFpsBackups(instDir) {
  const root = path.join(instDir || instanceDir(), 'launcher-backups');
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !d.name.startsWith('fps-')) continue;
    const meta = readJson(path.join(root, d.name, 'meta.json'), null);
    if (!meta) continue;
    out.push({ id: d.name, ...meta });
  }
  out.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return out;
}

function readFpsStatus() {
  let inst;
  try { inst = instanceDir(); } catch { return null; }
  const optFile = optionsPath();
  const exists = fs.existsSync(optFile);
  let opts = {};
  if (exists) {
    try { opts = parseOptions(fs.readFileSync(optFile, 'utf8')); } catch {}
  }
  const tomlFile = fpsOptimizerPath();
  let targetFps = null;
  let optimizerEnabled = null;
  if (fs.existsSync(tomlFile)) {
    try {
      const t = fs.readFileSync(tomlFile, 'utf8');
      const m = t.match(/^[ \t]*targetFps[ \t]*=[ \t]*(\d+)/m);
      if (m) targetFps = Number(m[1]);
      const e = t.match(/^[ \t]*enabled[ \t]*=[ \t]*(true|false)/m);
      if (e) optimizerEnabled = e[1] === 'true';
    } catch {}
  }
  const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const maxFps = num(opts.maxFps);
  const vsync = opts.enableVsync === 'true';
  const renderDistance = num(opts.renderDistance);
  const simulationDistance = num(opts.simulationDistance);
  const entityDistanceScaling = num(opts.entityDistanceScaling);
  const backups = listFpsBackups(inst);
  const target = fpsTarget();
  const presetActive =
    vsync === false &&
    maxFps === target &&
    (simulationDistance == null || simulationDistance <= 6) &&
    (targetFps == null || targetFps >= target);
  return {
    exists,
    target,
    maxFps,
    vsync,
    renderDistance,
    simulationDistance,
    entityDistanceScaling,
    targetFps,
    optimizerEnabled,
    presetActive,
    backups: backups.slice(0, 5),
    canRollback: backups.some((b) => !b.rolledBackAt),
  };
}

async function applyFpsPreset() {
  const inst = instanceDir();
  const target = fpsTarget();
  const optFile = optionsPath();
  if (!fs.existsSync(optFile)) throw new Error('Файл options.txt не найден — запустите игру хотя бы один раз, чтобы она создала настройки.');
  const tomlFile = fpsOptimizerPath();
  const backupId = `fps-${nowStamp()}`;
  const backupDir = path.join(inst, 'launcher-backups', backupId);
  ensureDir(backupDir);

  const rawOpt = await fsp.readFile(optFile, 'utf8');
  const oldOpts = parseOptions(rawOpt);
  await fsp.writeFile(path.join(backupDir, 'options.txt'), rawOpt, 'utf8');

  const hadToml = fs.existsSync(tomlFile);
  const oldToml = hadToml ? await fsp.readFile(tomlFile, 'utf8') : '';
  if (hadToml) await fsp.writeFile(path.join(backupDir, 'createfpsoptimizer-client.toml'), oldToml, 'utf8');

  const eol = rawOpt.includes('\r\n') ? '\r\n' : '\n';
  const lines = rawOpt.split(/\r?\n/);
  const changes = [];
  const set = (key, value, label) => {
    const before = oldOpts[key];
    if (before === String(value)) return;
    setOptionLine(lines, key, value);
    changes.push({ key, label, from: before == null ? '—' : String(before), to: String(value) });
  };
  set('enableVsync', 'false', 'Вертикальная синхронизация');
  set('maxFps', String(target), 'Лимит FPS');
  set('simulationDistance', '6', 'Дальность симуляции');
  set('entityDistanceScaling', '0.75', 'Дальность сущностей');
  if (oldOpts.renderDistance != null && Number(oldOpts.renderDistance) > 12) set('renderDistance', '12', 'Дальность прорисовки');
  await fsp.writeFile(optFile, lines.join(eol), 'utf8');

  // Create: FPS Optimizer — целевой FPS должен совпадать с лимитом игры
  const tomlChanges = [];
  let newToml = hadToml ? oldToml : '#Create: FPS Optimizer client settings\n';
  const beforeTarget = (newToml.match(/^[ \t]*targetFps[ \t]*=[ \t]*.*$/m) || [''])[0].trim();
  if (/^[ \t]*targetFps[ \t]*=/m.test(newToml)) {
    newToml = newToml.replace(/^([ \t]*targetFps[ \t]*=[ \t]*).*$/m, `$1${target}`);
  } else if (/^\[optimization\][ \t]*$/m.test(newToml)) {
    newToml = newToml.replace(/^(\[optimization\][ \t]*)$/m, `$1\n\ttargetFps = ${target}`);
  } else {
    newToml = (newToml.trimEnd() + `\n\n[optimization]\n\tenabled = true\n\ttargetFps = ${target}\n`).replace(/^\n+/, '');
  }
  if (!/^[ \t]*enabled[ \t]*=/m.test(newToml)) {
    newToml = newToml.replace(/^(\[optimization\][ \t]*)$/m, '$1\n\tenabled = true');
  } else if (/^[ \t]*enabled[ \t]*=[ \t]*false/m.test(newToml)) {
    newToml = newToml.replace(/^([ \t]*enabled[ \t]*=[ \t]*)false/m, '$1true');
    tomlChanges.push({ key: 'enabled', from: 'false', to: 'true' });
  }
  const afterTarget = (newToml.match(/^[ \t]*targetFps[ \t]*=[ \t]*.*$/m) || [''])[0].trim();
  if (beforeTarget !== afterTarget) {
    tomlChanges.push({ key: 'targetFps', from: beforeTarget ? beforeTarget.split('=')[1].trim() : '—', to: String(target) });
  }
  ensureDir(path.dirname(tomlFile));
  await fsp.writeFile(tomlFile, newToml.endsWith('\n') ? newToml : newToml + '\n', 'utf8');

  writeJson(path.join(backupDir, 'meta.json'), {
    id: backupId,
    createdAt: Date.now(),
    target,
    hadToml,
    changes,
    tomlChanges,
  });
  return { status: readFpsStatus(), changes, tomlChanges, backupId };
}

async function rollbackFpsPreset(backupId) {
  const inst = instanceDir();
  const backups = listFpsBackups(inst);
  let bak = backupId ? backups.find((b) => b.id === backupId) : backups.find((b) => !b.rolledBackAt);
  if (!bak) throw new Error('Нет сохранённой копии настроек для отката');
  if (bak.rolledBackAt) throw new Error('Эти настройки уже откатывали');
  const dir = path.join(inst, 'launcher-backups', bak.id);
  const bakOpt = path.join(dir, 'options.txt');
  if (!fs.existsSync(bakOpt)) throw new Error('Резервная копия options.txt повреждена');
  await fsp.copyFile(bakOpt, optionsPath());
  const tomlFile = fpsOptimizerPath();
  const bakToml = path.join(dir, 'createfpsoptimizer-client.toml');
  if (bak.hadToml && fs.existsSync(bakToml)) {
    ensureDir(path.dirname(tomlFile));
    await fsp.copyFile(bakToml, tomlFile);
  } else if (!bak.hadToml && fs.existsSync(tomlFile)) {
    await fsp.unlink(tomlFile).catch(() => {});
  }
  bak.rolledBackAt = Date.now();
  writeJson(path.join(dir, 'meta.json'), bak);
  return { status: readFpsStatus(), backupId: bak.id };
}

module.exports = {
  RECOMMENDED,
  C2ME,
  boostStatus,
  applyBoost,
  rollbackBoost,
  listBackups,
  defaultThreads,
  targetThreads,
  c2meConfigPath,
  readFpsStatus,
  applyFpsPreset,
  rollbackFpsPreset,
};
