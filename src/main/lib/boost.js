'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const bus = require('./bus');
const settings = require('./settings');
const mods = require('./mods');
const catalog = require('./catalog');
const { readJson, writeJson, ensureDir, nowStamp } = require('./util');

// Kotomarh Multithread — наш собственный мод многопоточности.
// Это универсальный Java-агент: лаунчер подключает его через -javaagent и не кладёт в mods/,
// поэтому он работает на любой версии Minecraft и с любым ядром (vanilla, Fabric, Forge, NeoForge).
// Агент настраивает рабочие потоки JVM (ForkJoinPool, планировщик виртуальных потоков Java 21+)
// и приоритеты потоков, а в экран F3 добавляет строку Kotomarh Multithread: сколько потоков JVM
// реально работает сейчас и сколько задач выполняется в пуле многопотока. Главный тик мира
// Minecraft остаётся однопоточным — для параллельной генерации чанков нужны отдельные
// mixin-моды под конкретную версию и маппинги.
const AGENT_VERSION = '1.3.0';
const AGENT_JAR = `KotomarhMultithread-${AGENT_VERSION}.jar`;
const AGENT_DEST = 'kotomarh-multithread.jar';
const agentJarSrc = path.join(__dirname, '..', 'assets', AGENT_JAR);

// Оптимизации, которые лаунчер подбирает сам под загрузчик и версию Minecraft.
// Только проверенные моды без обязательных внешних зависимостей (кроме указанных в списке).
// Порядок важен: Sodium идёт раньше Sodium Extra (ему нужен Sodium).
const RECOMMENDED = [
  { key: 'sodium', name: 'Sodium', projectId: 'AANobbMI', slug: 'sodium', title: 'Sodium', why: 'Быстрый рендер: больше FPS и плавности' },
  { key: 'sodium-extra', name: 'Sodium Extra', projectId: 'PtjYWJkn', slug: 'sodium-extra', title: 'Sodium Extra', why: 'Дополнительные настройки графики для Sodium' },
  { key: 'createbetterfps', name: 'Create: Better FPS', projectId: 'lMYIHZNH', slug: 'createbetterfps', title: 'Create: Better FPS', why: 'Оптимизация механизмов Create' },
  { key: 'lithium', name: 'Lithium', projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', why: 'Ускорение игровой логики: тики, физика, ИИ' },
  { key: 'ferrite-core', name: 'FerriteCore', projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', why: 'Меньше потребление оперативной памяти' },
  { key: 'modernfix', name: 'ModernFix', projectId: 'nmDcB62a', slug: 'modernfix', title: 'ModernFix', why: 'Быстрый запуск, меньше лагов и потребления памяти' },
  { key: 'immediatelyfast', name: 'ImmediatelyFast', projectId: '5ZwdcRci', slug: 'immediatelyfast', title: 'ImmediatelyFast', why: 'Ускорение отрисовки интерфейсов, текста и сущностей' },
  { key: 'entityculling', name: 'EntityCulling', projectId: 'NNAgCjsB', slug: 'entityculling', title: 'EntityCulling', why: 'Не рисует сущности и тайл-энтити, которые не видны' },
  { key: 'noisium', name: 'Noisium', projectId: 'KuNKN7d2', slug: 'noisium', title: 'Noisium', why: 'Ускорение генерации рельефа и биомов' },
  { key: 'badoptimizations', name: 'BadOptimizations', projectId: 'g96Z4WVZ', slug: 'badoptimizations', title: 'BadOptimizations', why: 'Мелкие оптимизации клиента и логики без потери качества' },
  // ScalableLux сюда не входит: Sable (часть Create Aeronautics) несовместим с ним в любой версии.
];

// Человекочитаемые имена зависимостей для сообщений «Нужна зависимость: …».
const DEP_NAMES = {
  AANobbMI: 'Sodium',
  P7dR8mSH: 'Fabric API',
  G1ckZuWK: 'CreativeCore',
};

let applying = false;

function emitProgress(p) {
  bus.emit('boost:progress', p);
}

function normVer(v) {
  // Отрезаем только хвост с версией Minecraft: "0.2.0+alpha.11.18+1.20.1" → "0.2.0+alpha.11.18"
  return String(v || '').replace(/[\s+][0-9][0-9A-Za-z.\-]*$/, '').trim();
}

function isNoVersionError(message) {
  return /^У мода нет версии/.test(String(message || ''));
}

function optLoaderSupported(loader) {
  const l = String(loader || '').toLowerCase();
  return l.includes('fabric') || l.includes('forge');
}

function normalizeLoaderKey(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('neoforge')) return 'neoforge';
  if (s.includes('fabric')) return 'fabric';
  if (s.includes('forge')) return 'forge';
  return '';
}

function instanceContext(info) {
  return {
    mc: info && info.mcVersion && info.mcVersion !== '?' ? String(info.mcVersion) : '',
    loader: normalizeLoaderKey(info && info.loader),
  };
}

function loaderLabel(key) {
  return key === 'neoforge' ? 'NeoForge' : key === 'fabric' ? 'Fabric' : key === 'forge' ? 'Forge' : 'Vanilla';
}

async function resolveLatestFor(rec, info) {
  if (!optLoaderSupported(info.loader)) {
    const mc = info.mcVersion && info.mcVersion !== '?' ? info.mcVersion : 'этой версии';
    return {
      latest: null,
      latestError: `Оптимизации требуют Fabric, NeoForge или Forge — на ванильной сборке (${mc}) работает только наш мод многопотока.`,
      noVersion: true,
    };
  }
  const { mc, loader } = instanceContext(info);
  try {
    // Передаём версию игры и загрузчик явно — без глобального контекста и без «чужого» кэша.
    const latest = await catalog.resolveVersion(rec.projectId, { mc, loader });
    const loaders = (latest.loaders || []).map((x) => String(x).toLowerCase());
    const gvs = latest.gameVersions || [];
    if (loader && !loaders.includes(loader)) {
      throw new Error(`У мода нет версии для ${loaderLabel(loader)}${mc ? ` (Minecraft ${mc})` : ''}`);
    }
    if (mc && gvs.length && !gvs.includes(mc)) {
      throw new Error(`У мода нет версии для Minecraft ${mc}`);
    }
    return { latest };
  } catch (e) {
    return { latest: null, latestError: e.message, noVersion: isNoVersionError(e.message) };
  }
}

function instanceDir() {
  const info = settings.getInstanceInfo();
  if (!info.instanceDir) throw new Error('Не выбрана сборка');
  return info.instanceDir;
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

// ---------- Наш мод многопотока (Java-агент) ----------

function agentPaths(instDir) {
  const dir = path.join(instDir, 'kotomarh');
  return { dir, jar: path.join(dir, AGENT_DEST), config: path.join(dir, 'multithread.json') };
}

function readAgentState(instDir) {
  const p = agentPaths(instDir);
  const cfg = readJson(p.config, null);
  const configExists = !!(cfg && typeof cfg === 'object' && !Array.isArray(cfg));
  const jarExists = fs.existsSync(p.jar);
  const enabled = configExists && jarExists && cfg.enabled === true;
  return {
    config: configExists ? cfg : null,
    configExists,
    jarExists,
    enabled,
    version: configExists ? String(cfg.version || '') : '',
    threads: configExists ? Number(cfg.threads) || 0 : 0,
  };
}

/**
 * Перед запуском игры заменяет установленный jar агента на актуальный из лаунчера.
 * Нужно, чтобы исправления агента (например, безопасная строка F3 без ссылок на классы
 * агента из изолированного загрузчика NeoForge) применялись сразу после обновления
 * лаунчера, даже если пользователь не нажимал «Включить многопоток» заново.
 */
function syncInstalledAgent(instDir) {
  try {
    const st = readAgentState(instDir);
    if (!st.configExists || !st.jarExists || !fs.existsSync(agentJarSrc)) return st;
    const ap = agentPaths(instDir);
    let jarChanged = false;
    try {
      const src = fs.readFileSync(agentJarSrc);
      const dst = fs.readFileSync(ap.jar);
      jarChanged = !src.equals(dst);
    } catch {
      jarChanged = true;
    }
    let cfgChanged = false;
    if (jarChanged) {
      fs.copyFileSync(agentJarSrc, ap.jar);
      cfgChanged = true;
    }
    if (String((st.config && st.config.version) || '') !== AGENT_VERSION) cfgChanged = true;
    if (!cfgChanged) return st;
    const cfg = {
      ...(st.config || {}),
      version: AGENT_VERSION,
      jar: AGENT_DEST,
      updatedAt: Date.now(),
    };
    // Строго UTF-8 без BOM.
    fs.writeFileSync(ap.config, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    bus.emit('mods:changed');
    return readAgentState(instDir);
  } catch {
    return readAgentState(instDir);
  }
}

// Вызывается при запуске игры: возвращает параметры -javaagent, если наш мод включён для сборки.
function agentLaunchOptions(instDir) {
  if (!instDir) return null;
  let st;
  try {
    st = readAgentState(instDir);
  } catch {
    return null;
  }
  if (!st.enabled) return null;
  st = syncInstalledAgent(instDir);
  let threads = st.threads > 0 ? Math.round(st.threads) : defaultThreads();
  threads = Math.max(1, Math.min(32, threads));
  return { jarPath: agentPaths(instDir).jar, threads };
}

// ---------- Подбор оптимизаций и зависимостей ----------

function depName(projectId) {
  if (DEP_NAMES[projectId]) return DEP_NAMES[projectId];
  const rec = RECOMMENDED.find((r) => r.projectId === projectId);
  return rec ? rec.name : projectId;
}

function dependencyProblems(latest, state) {
  const deps = Array.isArray(latest && latest.dependencies) ? latest.dependencies : [];
  const problems = [];
  for (const d of deps) {
    if (!d || !d.project_id) continue;
    const pid = d.project_id;
    const type = String(d.dependency_type || '').toLowerCase();
    if (type === 'required') {
      const ok = state.installedPids.has(pid) || (state.latestByProject.has(pid) && state.available.get(pid) === true);
      if (!ok) problems.push(`Нужна зависимость: ${depName(pid)}`);
    } else if (type === 'incompatible') {
      if (state.installedPids.has(pid) || state.latestByProject.has(pid)) problems.push(`Несовместим с: ${depName(pid)}`);
    }
  }
  return problems;
}

/** Совместим ли реально лежащий в mods/ файл с текущей сборкой (по метаданным JAR, а не по кэшу каталога). */
function fileCompat(meta, ctx) {
  if (!meta) return { compatible: true, loader: '', reason: '' };
  const compatOk = !meta.compat || meta.compat.ok !== false;
  if (!compatOk) return { compatible: false, loader: normalizeLoaderKey(meta.loader), reason: String((meta.compat && meta.compat.reason) || 'не подходит для этой сборки') };
  const loader = normalizeLoaderKey(meta.loader);
  if (loader && ctx.loader && loader !== ctx.loader) {
    return { compatible: false, loader, reason: `файл для ${loaderLabel(loader)}, а сборка на ${loaderLabel(ctx.loader)}` };
  }
  return { compatible: true, loader, reason: '' };
}

function findInstalled(rec, list, projects, ctx) {
  const p = projects[rec.projectId];
  if (!p || !p.fileName) return null;
  const abs = path.join(mods.modsDir(), p.fileName);
  if (!fs.existsSync(abs)) return null;
  let meta = null;
  try {
    meta = mods.getModByFile(p.fileName);
    if (!meta) meta = list instanceof Map ? (list.get(p.fileName) || null) : ((list || []).find((m) => m.fileName === p.fileName) || null);
  } catch {}
  const chk = fileCompat(meta, ctx);
  return {
    versionNumber: (meta && meta.version) || p.versionNumber,
    versionId: p.versionId,
    fileName: p.fileName,
    loader: chk.loader,
    compatible: chk.compatible,
    brokenReason: chk.reason,
    meta,
  };
}

function sameAsLatest(installed, latest) {
  if (!installed || !latest) return false;
  if (installed.versionId && latest.versionId && installed.versionId === latest.versionId) return true;
  return normVer(installed.versionNumber) === normVer(latest.versionNumber);
}

async function resolveCandidates(info, projects, list) {
  const ctx = instanceContext(info);
  const byFile = new Map((list || []).map((m) => [m.fileName, m]));
  const resolved = [];
  for (const rec of RECOMMENDED) {
    const installed = findInstalled(rec, byFile, projects, ctx);
    const r = await resolveLatestFor(rec, info);
    resolved.push({
      rec,
      installed,
      latest: r.latest || null,
      latestError: r.latestError || '',
      noVersion: !r.latest && !!r.noVersion,
    });
  }
  const latestByProject = new Map();
  for (const c of resolved) {
    if (c.latest) latestByProject.set(c.rec.projectId, c.latest);
  }
  // Установленные проекты берём из состояния каталога целиком: зависимости вроде Fabric API
  // или CreativeCore не входят в наш список рекомендаций, но могут быть уже установлены.
  // Несовместимые (чужой загрузчик / другой Minecraft) файлы зависимостью не считаем.
  const installedPids = new Set();
  for (const [pid, p] of Object.entries(projects || {})) {
    if (!p || !p.fileName) continue;
    if (!fs.existsSync(path.join(mods.modsDir(), p.fileName))) continue;
    let meta = byFile.get(p.fileName);
    if (!meta) {
      try { meta = mods.getModByFile(p.fileName); } catch {}
    }
    if (fileCompat(meta, ctx).compatible) installedPids.add(pid);
  }
  const available = new Map();
  const depReason = new Map();
  for (const c of resolved) available.set(c.rec.projectId, !!c.latest);
  // Сходимся до неподвижной точки: если у мода нет обязательной зависимости (или она сама
  // недоступна для этой сборки), мод тоже считается недоступным и пропускается.
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of resolved) {
      if (!c.latest || available.get(c.rec.projectId) !== true) continue;
      const problems = dependencyProblems(c.latest, { latestByProject, available, installedPids });
      if (problems.length) {
        available.set(c.rec.projectId, false);
        depReason.set(c.rec.projectId, problems[0]);
        changed = true;
      }
    }
  }
  return resolved.map((c) => {
    const ok = !!c.latest && available.get(c.rec.projectId) === true;
    return {
      ...c,
      available: ok,
      unavailableReason: ok ? '' : c.latest ? depReason.get(c.rec.projectId) || '' : c.latestError,
    };
  });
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
    const agentAdded = !!(m.agent && m.agent.added && m.agent.ok !== false);
    const agentUpdated = !!(m.agent && m.agent.updated && m.agent.ok !== false);
    out.push({
      id: name,
      createdAt: m.createdAt,
      createdLabel: m.createdLabel || name.replace('boost-', ''),
      threads: m.threads,
      added: [...(agentAdded ? ['Kotomarh Multithread'] : []), ...(m.added || []).map((a) => a.title || a.fileName)],
      updated: [...(agentUpdated ? ['Kotomarh Multithread'] : []), ...(m.replaced || []).map((a) => a.title || a.newFile || a.oldFile)],
      errors: m.errors || [],
      rolledBackAt: m.rolledBackAt || null,
      agent: m.agent || null,
    });
  }
  return out;
}

async function boostStatus() {
  const info = settings.getInstanceInfo();
  const projects = await catalog.identifyInstalled().catch(() => catalog.loadState().projects);
  const list = mods.listMods();
  const candidates = await resolveCandidates(info, projects, list);
  const agentState = readAgentState(info.instanceDir);
  const threads = targetThreads();
  let jarSize = 0;
  try { jarSize = fs.statSync(agentJarSrc).size; } catch {}

  const ownInstalled = agentState.configExists && agentState.jarExists;
  const ownItem = {
    key: 'kotomarh-multithread',
    kind: 'multithread',
    isOwn: true,
    name: 'Kotomarh Multithread',
    title: 'Kotomarh Multithread (наш мод)',
    slug: 'kotomarh-multithread',
    projectId: 'kotomarh-multithread',
    why: 'Наш мод: рабочие потоки JVM и приоритеты потоков — для любой версии Minecraft и любого ядра',
    available: true,
    installed: ownInstalled ? { version: String(agentState.config.version || AGENT_VERSION), fileName: AGENT_DEST } : null,
    latest: { version: AGENT_VERSION, fileName: AGENT_DEST, size: jarSize, type: 'release' },
    latestError: '',
    unavailableReason: '',
    state: ownInstalled ? ((String(agentState.config.version || '') === AGENT_VERSION && agentState.config.enabled === true) ? 'installed' : 'update') : 'missing',
  };

  const items = [ownItem];
  for (const c of candidates) {
    const { rec, installed, latest } = c;
    let state;
    if (installed) {
      if (!installed.compatible) state = c.available ? 'repair' : 'broken';
      else state = 'installed'; // подобранную вручную совместимую версию не обновляем
    } else {
      state = c.available ? 'missing' : 'unavailable';
    }
    items.push({
      key: rec.key,
      kind: 'optimization',
      name: rec.name,
      title: rec.title,
      slug: rec.slug,
      projectId: rec.projectId,
      why: rec.why,
      available: c.available,
      installed: installed ? {
        version: installed.versionNumber,
        fileName: installed.fileName,
        compatible: installed.compatible !== false,
        brokenReason: installed.brokenReason || '',
      } : null,
      pinned: !!(installed && installed.compatible),
      latest: c.available && latest ? { version: latest.versionNumber, fileName: latest.fileName, size: latest.size, type: latest.versionType || 'release' } : null,
      latestError: c.latest ? '' : c.latestError,
      unavailableReason: c.unavailableReason,
      state,
    });
  }

  const total = items.filter((it) => it.available || it.installed).length;
  const installedCount = items.filter((it) => it.installed).length;
  const unavailableCount = items.filter((it) => !it.available && !it.installed).length;
  const cpus = os.cpus();
  const cpuModel = (cpus[0]?.model || 'Процессор').replace(/\s+/g, ' ').trim();
  return {
    enabled: agentState.enabled,
    agent: {
      installed: ownInstalled,
      enabled: agentState.enabled,
      version: agentState.version || '',
      threads: agentState.threads || 0,
      jarExists: agentState.jarExists,
      configExists: agentState.configExists,
      path: 'kotomarh/' + AGENT_DEST,
      sourceVersion: AGENT_VERSION,
    },
    threads,
    cpu: { model: cpuModel, logical: cpus.length, physical: Math.max(1, Math.round(cpus.length / 2)) },
    items,
    installedCount,
    total,
    unavailableCount,
    target: { loader: info.loader || '?', mcVersion: info.mcVersion || '?' },
    canApply: true,
    legacyC2me: list.some((m) => m.modId === 'c2me'),
    backups: listBackups(),
  };
}

async function applyBoost() {
  if (applying) throw new Error('Многопоток уже настраивается, подождите…');
  applying = true;
  try {
    const instDir = instanceDir();
    if (!fs.existsSync(agentJarSrc)) throw new Error('В составе лаунчера нет файла мода многопотока — переустановите лаунчер.');
    const info = settings.getInstanceInfo();
    const projects = await catalog.identifyInstalled(true).catch(() => catalog.loadState().projects);
    const list = mods.listMods();
    const threads = targetThreads();

    emitProgress({ stage: 'start', text: 'Подбор оптимизаций под сборку…', percent: 0 });

    const candidates = await resolveCandidates(info, projects, list);
    const planned = [];
    const skipped = [];
    const unavailable = [];
    const errors = [];
    const preRows = [];
    for (const c of candidates) {
      const rec = c.rec;
      if (!c.available) {
        if (c.latest) {
          unavailable.push({ projectId: rec.projectId, key: rec.key, title: rec.title, reason: c.unavailableReason });
          preRows.push({ stage: 'item', key: rec.key, status: 'skip', text: `${rec.name}: ${c.unavailableReason} — пропущено` });
        } else if (c.noVersion) {
          unavailable.push({ projectId: rec.projectId, key: rec.key, title: rec.title, reason: c.latestError });
          preRows.push({ stage: 'item', key: rec.key, status: 'skip', text: `${rec.name}: нет версии для этой сборки — пропущено` });
        } else {
          errors.push(`${rec.name}: ${c.latestError}`);
          preRows.push({ stage: 'item', key: rec.key, status: 'error', text: `${rec.name}: ${c.latestError}` });
        }
        continue;
      }
      if (c.installed && c.installed.compatible) {
        // Совместимую установленную версию не трогаем: она могла быть подобрана вручную
        // под конкретную сборку, и её обновление способно сломать запуск.
        skipped.push({ projectId: rec.projectId, title: rec.title, versionNumber: c.installed.versionNumber, pinned: true });
        preRows.push({ stage: 'item', key: rec.key, status: 'ok', text: `${rec.name} ${c.installed.versionNumber} — оставляю выбранную версию`, skip: true });
        continue;
      }
      if (c.installed && !c.installed.compatible) {
        preRows.push({ stage: 'item', key: rec.key, status: 'skip', text: `${rec.name}: ${c.installed.brokenReason || 'несовместимая версия'} — заменяю на ${c.latest.versionNumber}` });
      }
      planned.push({ rec, latest: c.latest, installed: c.installed });
    }

    const stamp = nowStamp();
    let backupId = `boost-${stamp}`;
    // Если два применения попали в одну секунду — не перезаписываем предыдущий бэкап
    for (let n = 2; fs.existsSync(path.join(backupsRoot(), backupId)); n++) backupId = `boost-${stamp}-${n}`;
    const backupDir = path.join(backupsRoot(), backupId);
    const manifest = {
      id: backupId,
      type: 'boost',
      createdAt: Date.now(),
      createdLabel: stamp.replace('_', ' '),
      threads,
      added: [],
      replaced: [],
      skipped,
      unavailable,
      errors,
      config: null,
      agent: null,
    };
    ensureDir(backupDir);
    // Сразу сохраняем манифест, чтобы даже при сбое можно было откатиться
    const saveManifest = () => writeJson(path.join(backupDir, 'manifest.json'), manifest);
    saveManifest();

    emitProgress({ stage: 'start', text: 'Резервная копия и установка…', percent: 0 });
    for (const row of preRows) emitProgress(row);
    await fsp.mkdir(path.join(backupDir, 'mods'), { recursive: true });

    let idx = 0;
    for (const { rec, latest, installed } of planned) {
      idx++;
      const isUpdate = !!installed;
      emitProgress({
        stage: 'item',
        key: rec.key,
        status: 'working',
        text: `${isUpdate ? 'Замена несовместимой версии' : 'Установка'}: ${rec.name} ${latest.versionNumber}`,
        percent: Math.round(((idx - 1) / Math.max(1, planned.length)) * 85),
      });
      try {
        const oldFile = isUpdate ? installed.fileName : '';
        // Бэкап старого файла до замены
        if (isUpdate && oldFile) {
          const oldAbs = path.join(instDir, 'mods', oldFile);
          if (fs.existsSync(oldAbs)) {
            await fsp.copyFile(oldAbs, path.join(backupDir, 'mods', oldFile));
          }
        }
        const report = await catalog.downloadVersion(latest, { projectId: rec.projectId, slug: rec.slug, title: rec.title });
        const newFile = report.file || latest.fileName;
        if (isUpdate) {
          manifest.replaced.push({
            projectId: rec.projectId, key: rec.key, title: rec.title,
            oldFile, newFile, oldVersionNumber: installed.versionNumber, oldVersionId: installed.versionId,
            newVersionNumber: latest.versionNumber, newVersionId: latest.versionId,
            slug: rec.slug, source: 'modrinth',
          });
        } else {
          manifest.added.push({
            projectId: rec.projectId, key: rec.key, title: rec.title,
            fileName: newFile, versionNumber: latest.versionNumber, versionId: latest.versionId,
            slug: rec.slug, source: 'modrinth',
          });
        }
        saveManifest();
        emitProgress({ stage: 'item', key: rec.key, status: 'ok', text: `${rec.name} ${latest.versionNumber} — готово`, percent: Math.round((idx / Math.max(1, planned.length)) * 85) });
      } catch (e) {
        manifest.errors.push(`${rec.name}: ${e.message}`);
        saveManifest();
        emitProgress({ stage: 'item', key: rec.key, status: 'error', text: `${rec.name}: ${e.message}` });
      }
    }

    // Наш мод многопотока: всегда доступен и ставится для любой сборки.
    emitProgress({ stage: 'config', text: 'Установка Kotomarh Multithread…', percent: 92 });
    const ap = agentPaths(instDir);
    let agentOk = false;
    try {
      const prev = readAgentState(instDir);
      const agentBakDir = path.join(backupDir, 'agent');
      if (prev.configExists || prev.jarExists) ensureDir(agentBakDir);
      if (prev.configExists) await fsp.copyFile(ap.config, path.join(agentBakDir, 'multithread.json'));
      if (prev.jarExists) await fsp.copyFile(ap.jar, path.join(agentBakDir, AGENT_DEST));
      manifest.agent = {
        version: AGENT_VERSION,
        threads,
        added: !prev.configExists,
        updated: !!prev.configExists,
        jarRel: 'kotomarh/' + AGENT_DEST,
        configRel: 'kotomarh/multithread.json',
        prevConfigExists: !!prev.configExists,
        prevJarExists: !!prev.jarExists,
        prevVersion: prev.config ? String(prev.config.version || '') : '',
        prevThreads: prev.config ? Number(prev.config.threads) || 0 : 0,
        prevEnabled: !!(prev.config && prev.config.enabled === true),
        ok: false,
      };
      ensureDir(ap.dir);
      await fsp.copyFile(agentJarSrc, ap.jar);
      const now = Date.now();
      const cfg = {
        enabled: true,
        threads,
        version: AGENT_VERSION,
        jar: AGENT_DEST,
        installedAt: prev.config && prev.config.installedAt ? prev.config.installedAt : now,
        updatedAt: now,
      };
      await fsp.writeFile(ap.config, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      manifest.agent.ok = true;
      agentOk = true;
      saveManifest();
      emitProgress({
        stage: 'item',
        key: 'kotomarh-multithread',
        status: 'ok',
        text: `Kotomarh Multithread ${AGENT_VERSION} — ${manifest.agent.updated ? 'обновлён' : 'установлен'} · ${threads} потоков`,
        percent: 98,
      });
    } catch (e) {
      manifest.errors.push(`Kotomarh Multithread: ${e.message}`);
      saveManifest();
      emitProgress({ stage: 'item', key: 'kotomarh-multithread', status: 'error', text: `Kotomarh Multithread: ${e.message}` });
    }

    // Тихая проверка запуска: игра стартует без окна, лаунчер читает лог и сам закрывает процесс.
    // Если моды конфликтуют или не загрузились — изменения автоматически откатываются.
    let verify = null;
    let rolledBack = false;
    try {
      const game = require('./game');
      emitProgress({ stage: 'verify', text: 'Тихо проверяю запуск игры с новыми модами…', percent: 99 });
      verify = await game.verifyLaunchSilently({
        timeoutMs: 150000,
        onProgress: (text) => emitProgress({ stage: 'verify', text, percent: 99 }),
      });
    } catch (e) {
      verify = { attempted: false, skipped: true, ok: false, reason: e.message };
    }
    if (verify && verify.attempted && verify.ok === false) {
      emitProgress({ stage: 'rollback', text: 'Игра не запустилась — откатываю изменения…', percent: 99 });
      try {
        await rollbackBoost(backupId);
        rolledBack = true;
      } catch (e) {
        manifest.errors.push('Не удалось откатить изменения: ' + e.message);
        saveManifest();
      }
      emitProgress({ stage: 'done', text: rolledBack ? 'Запуск не удался — изменения откачены' : 'Запуск не удался', percent: 100 });
      bus.emit('mods:changed');
      return {
        ok: false,
        rolledBack,
        verify,
        backupId,
        threads,
        agent: {
          ok: agentOk,
          added: !!(agentOk && manifest.agent && manifest.agent.added),
          updated: !!(agentOk && manifest.agent && manifest.agent.updated),
          version: AGENT_VERSION,
          threads,
          path: 'kotomarh/' + AGENT_DEST,
        },
        added: manifest.added,
        updated: manifest.replaced,
        skipped: manifest.skipped,
        unavailable: manifest.unavailable,
        errors: manifest.errors,
      };
    }

    emitProgress({ stage: 'done', text: 'Многопоток включён', percent: 100 });
    bus.emit('mods:changed');
    return {
      ok: true,
      backupId,
      threads,
      verify,
      agent: {
        ok: agentOk,
        added: !!(agentOk && manifest.agent && manifest.agent.added),
        updated: !!(agentOk && manifest.agent && manifest.agent.updated),
        version: AGENT_VERSION,
        threads,
        path: 'kotomarh/' + AGENT_DEST,
      },
      added: manifest.added,
      updated: manifest.replaced,
      skipped: manifest.skipped,
      unavailable: manifest.unavailable,
      errors: manifest.errors,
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
  // Совместимость со старыми бэкапами времён C2ME: возвращаем c2me.toml как было.
  if (manifest.config) {
    const cfgPath = path.join(instDir, 'config', 'c2me.toml');
    const bakCfg = path.join(backupDir, 'c2me.toml');
    if (manifest.config.existed && fs.existsSync(bakCfg)) {
      ensureDir(path.dirname(cfgPath));
      await fsp.writeFile(cfgPath, await fsp.readFile(bakCfg));
    } else if (!manifest.config.existed && fs.existsSync(cfgPath)) {
      await fsp.unlink(cfgPath).catch(() => {});
    }
  }
  let agentRestored = false;
  if (manifest.agent) {
    const ap = agentPaths(instDir);
    const agentBakDir = path.join(backupDir, 'agent');
    const bakCfg = path.join(agentBakDir, 'multithread.json');
    const bakJar = path.join(agentBakDir, AGENT_DEST);
    if (manifest.agent.prevConfigExists && fs.existsSync(bakCfg)) {
      ensureDir(ap.dir);
      await fsp.copyFile(bakCfg, ap.config);
    } else if (!manifest.agent.prevConfigExists && fs.existsSync(ap.config)) {
      await fsp.unlink(ap.config).catch(() => {});
    }
    if (manifest.agent.prevJarExists && fs.existsSync(bakJar)) {
      ensureDir(ap.dir);
      await fsp.copyFile(bakJar, ap.jar);
    } else if (!manifest.agent.prevJarExists && fs.existsSync(ap.jar)) {
      await fsp.unlink(ap.jar).catch(() => {});
    }
    try {
      if (fs.existsSync(ap.dir) && fs.readdirSync(ap.dir).length === 0) fs.rmdirSync(ap.dir);
    } catch {}
    agentRestored = true;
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
    agentRestored,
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

// ---------- Наш мод многопотока: установка/включение без остальных оптимизаций ----------
// Используется ИИ-помощником (команда multithread) и не зависит от подбора модов.

function installOwnMod({ threads: threadsArg } = {}) {
  const instDir = instanceDir();
  if (!fs.existsSync(agentJarSrc)) throw new Error('В составе лаунчера нет файла мода многопотока — переустановите лаунчер.');
  const ap = agentPaths(instDir);
  const prev = readAgentState(instDir);
  const rawThreads = Number(threadsArg);
  const threads = Math.max(1, Math.min(32, Math.round(Number.isFinite(rawThreads) && rawThreads > 0 ? rawThreads : targetThreads())));
  ensureDir(ap.dir);
  fs.copyFileSync(agentJarSrc, ap.jar);
  const now = Date.now();
  const cfg = {
    enabled: true,
    threads,
    version: AGENT_VERSION,
    jar: AGENT_DEST,
    installedAt: prev.config && prev.config.installedAt ? prev.config.installedAt : now,
    updatedAt: now,
  };
  // Пишем строго UTF-8 без BOM: конфиг читают и лаунчер, и Java-агент.
  fs.writeFileSync(ap.config, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  bus.emit('mods:changed');
  return readAgentState(instDir);
}

function setOwnModEnabled(enabled) {
  const instDir = instanceDir();
  const ap = agentPaths(instDir);
  const st = readAgentState(instDir);
  if (enabled && !st.jarExists) return installOwnMod();
  if (!st.configExists && !enabled) return st;
  const now = Date.now();
  const cfg = st.config ? { ...st.config } : {
    threads: targetThreads(),
    version: AGENT_VERSION,
    jar: AGENT_DEST,
    installedAt: now,
  };
  cfg.enabled = !!enabled;
  cfg.updatedAt = now;
  ensureDir(ap.dir);
  fs.writeFileSync(ap.config, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  bus.emit('mods:changed');
  return readAgentState(instDir);
}

module.exports = {
  RECOMMENDED,
  AGENT_VERSION,
  AGENT_JAR,
  AGENT_DEST,
  boostStatus,
  applyBoost,
  rollbackBoost,
  listBackups,
  defaultThreads,
  targetThreads,
  agentPaths,
  agentJarSrc,
  readAgentState,
  agentLaunchOptions,
  installOwnMod,
  setOwnModEnabled,
  readFpsStatus,
  applyFpsPreset,
  rollbackFpsPreset,
};
