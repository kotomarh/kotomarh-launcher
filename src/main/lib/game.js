'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const AdmZip = require('adm-zip');
const { app } = require('electron');
const bus = require('./bus');
const settings = require('./settings');
const auth = require('./auth');
const boost = require('./boost');
const { readJson, ensureDir, downloadToFile, nowStamp, hashFileSync, sleep } = require('./util');

// Сколько окон Minecraft можно держать открытыми одновременно.
// Второе окно нужно, чтобы подключаться к другу, не закрывая текущую игру.
const MAX_INSTANCES = 2;

const state = {
  instances: [], // активные процессы Minecraft
  pending: 0, // запуски, которые ещё готовятся (процесс ещё не создан)
  seq: 0,
  lastExit: null, // { code, crashFile, error, logFile, at } — для показа статуса после выхода
  verifying: false, // идёт тихая проверка запуска (блокирует обычный запуск)
};

function emit(evt) {
  bus.emit('launch:event', evt);
}

function osName() {
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
}

function archAliases() {
  if (process.arch === 'x64') return ['x86_64', 'x64', 'amd64'];
  if (process.arch === 'ia32') return ['x86', 'i386', 'i686'];
  if (process.arch === 'arm64') return ['arm64', 'aarch64'];
  return [process.arch];
}

function ruleMatches(rule, features = {}) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== osName()) return false;
    if (rule.os.arch && !archAliases().includes(rule.os.arch)) return false;
    if (rule.os.version) {
      try {
        if (!new RegExp(rule.os.version).test(os.release())) return false;
      } catch {}
    }
  }
  if (rule.features) {
    for (const k of Object.keys(rule.features)) {
      if (!!features[k] !== !!rule.features[k]) return false;
    }
  }
  return true;
}

function rulesAllow(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let allowed = false;
  for (const r of rules) {
    if (ruleMatches(r, features)) allowed = r.action === 'allow';
  }
  return allowed;
}

/** Отсекает native-библиотеки для чужих архитектур (в JSON TLauncher они все разрешены по ОС). */
function nativeArchAllowed(name) {
  const m = /:natives-windows(?:-(x86|arm64))?$/.exec(name);
  if (!m) return true;
  const target = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x64';
  const libArch = m[1] === 'arm64' ? 'arm64' : m[1] === 'x86' ? 'x86' : 'x64';
  return target === libArch;
}

function mavenPathFromName(name) {
  const parts = String(name || '').split(':');
  const [group, artifact, version, classifier] = parts;
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.jar`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

/** Путь из манифеста: TLauncher пишет "libraries/net/..." — убираем лишний префикс. */
function normalizeRel(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '')
    .replace(/^libraries\//, '');
}

function libraryUrls(rel, preferred) {
  const urls = [];
  const add = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  const onNeo = /^(net\/neoforged|cpw\/mods|net\/minecraftforge)/.test(rel);
  const onFabric = /^(net\/fabricmc|net\/minecrell)/.test(rel);
  const onCentral = /^(org\/|com\/google|com\/electronwill|com\/machinezoo|com\/mojang|commons-|io\/|net\/jodah|net\/sf|net\/minecraftforge|ca\/)/.test(rel);
  if (onNeo) add(`https://maven.neoforged.net/releases/${rel}`);
  if (onFabric) add(`https://maven.fabricmc.net/${rel}`);
  if (onCentral || !onNeo) add(`https://libraries.minecraft.net/${rel}`);
  if (onNeo || !onCentral) add(`https://maven.neoforged.net/releases/${rel}`);
  add(`https://repo1.maven.org/maven2/${rel}`);
  if (preferred) add(String(preferred).replace(/^http:\/\//i, 'https://'));
  return urls;
}

function libArtifact(lib) {
  const a = lib.artifact || lib.downloads?.artifact || null;
  if (a && a.path) return { path: normalizeRel(a.path), url: a.url || '', sha1: a.sha1 || '', size: Number(a.size) || 0 };
  const rel = mavenPathFromName(lib.name);
  // На случай старых манифестов с downloads.artifact
  return { path: rel, url: lib.url || '', sha1: lib.sha1 || '', size: 0 };
}

/** Ключ классификатора нативов из lib.natives (например, natives-windows или natives-windows-${arch}). */
function nativeClassifierKey(lib) {
  const n = lib.natives && lib.natives[osName()];
  if (!n) return '';
  const arch = process.arch === 'ia32' ? '32' : process.arch === 'arm64' ? 'arm64' : '64';
  return String(n).replace(/\$\{arch\}/g, arch);
}

/**
 * net.java.jinput:jinput-platform публикуется только как нативные классификаторы
 * (natives-windows и т. п.); основного jar с таким именем в Maven не существует.
 * Некоторые манифесты ошибочно требуют его как обычную библиотеку — пропускаем.
 */
function isClassifierOnlyPlatform(lib) {
  const p = String((lib && lib.name) || '').split(':');
  return p[0] === 'net.java.jinput' && p[1] === 'jinput-platform';
}

function defaultNativeClassifier() {
  return osName() === 'windows' ? 'natives-windows' : osName() === 'osx' ? 'natives-osx' : 'natives-linux';
}

function collectLibraries(mcDir, vj) {
  const libDir = path.join(mcDir, 'libraries');
  const libs = [];
  for (const lib of vj.libraries || []) {
    if (!rulesAllow(lib.rules, {})) continue;
    if (!nativeArchAllowed(lib.name || '')) continue;
    const explicit = !!(lib.artifact || lib.downloads?.artifact);
    const classifiers = (lib.downloads && lib.downloads.classifiers) || null;
    const hasClassifiers = !!(classifiers && Object.keys(classifiers).length);
    const forceNativeOnly = isClassifierOnlyPlatform(lib);
    let key = nativeClassifierKey(lib);
    if (forceNativeOnly && !key) key = defaultNativeClassifier();
    // Библиотека только с нативами (например, jinput-platform): основного jar у неё нет,
    // даже если в манифесте указан url или ошибочный artifact.
    const nativesOnly = forceNativeOnly || (!explicit && !!key);
    if (!nativesOnly && (explicit || !hasClassifiers || lib.url)) {
      const art = libArtifact(lib);
      const rel = normalizeRel(art.path) || mavenPathFromName(lib.name);
      libs.push({
        name: lib.name,
        rel,
        abs: path.join(libDir, rel),
        urls: libraryUrls(rel, art.url),
        sha1: art.sha1,
        size: art.size || 0,
        native: /:natives-windows(?:-(x86|arm64))?$/.test(lib.name || ''),
      });
    }
    // Legacy-нативы (1.7–1.18): отдельный jar в downloads.classifiers[natives-windows...]
    const cls = key && classifiers ? classifiers[key] : null;
    const clsUrl = cls && cls.url ? cls.url : '';
    let clsRel = cls && (cls.path || cls.url) ? normalizeRel(cls.path) || mavenPathFromName(`${lib.name}:${key}`) : '';
    // В некоторых манифестах (старые сборки/сторонние лаунчеры) нет downloads.classifiers,
    // но есть natives — путь нативного jar собираем по Maven-координатам.
    if (!clsRel && key && (nativesOnly || !hasClassifiers)) {
      clsRel = mavenPathFromName(`${lib.name}:${key}`);
    }
    if (clsRel && !libs.some((l) => l.rel === clsRel)) {
      libs.push({
        name: `${lib.name}:${key}`,
        rel: clsRel,
        abs: path.join(libDir, clsRel),
        urls: libraryUrls(clsRel, clsUrl),
        sha1: (cls && cls.sha1) || '',
        size: Number(cls && cls.size) || 0,
        native: true,
        nativeOnly: true,
      });
    }
  }
  return libs;
}

async function ensureLibraries(mcDir, vj, { onDownload } = {}) {
  const libs = collectLibraries(mcDir, vj);
  const missing = [];
  const downloaded = [];
  for (const lib of libs) {
    if (fs.existsSync(lib.abs) && fs.statSync(lib.abs).size > 0) continue;
    let ok = false;
    let lastErr = '';
    for (const url of lib.urls) {
      try {
        if (onDownload) onDownload(lib.name);
        ensureDir(path.dirname(lib.abs));
        await downloadToFile(url, lib.abs, { sha1: lib.sha1 || undefined });
        ok = true;
        downloaded.push(lib.rel);
        break;
      } catch (e) {
        lastErr = e.message;
      }
    }
    if (!ok) missing.push(`${lib.name} (${lastErr || 'файл отсутствует'})`);
  }
  return { libs, missing, downloaded };
}

async function ensureClientJar(mcDir, info, vj) {
  const dest = info.versionJar;
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return { ok: true, downloaded: false };
  const dl = vj.downloads?.client;
  if (!dl?.url) throw new Error('В JSON версии нет ссылки на client.jar');
  ensureDir(path.dirname(dest));
  await downloadToFile(dl.url, dest, { sha1: dl.sha1 || undefined });
  return { ok: true, downloaded: true };
}

async function ensureLogConfig(mcDir, vj) {
  const c = vj.logging?.client;
  if (!c || !c.file) return null;
  const dest = path.join(mcDir, 'assets', 'log_configs', c.file.id || path.basename(c.argument || 'log.xml'));
  if (!fs.existsSync(dest) && c.file.url) {
    ensureDir(path.dirname(dest));
    try { await downloadToFile(c.file.url, dest, { sha1: c.file.sha1 || undefined }); } catch {}
  }
  return fs.existsSync(dest) ? dest : null;
}

function extractNatives(libs, nativesDir) {
  ensureDir(nativesDir);
  // Удаляем старые dll/so/dylib, чтобы не осталось файлов от других версий
  for (const f of fs.readdirSync(nativesDir)) {
    if (/\.(dll|so|dylib)$/i.test(f)) {
      try { fs.unlinkSync(path.join(nativesDir, f)); } catch {}
    }
  }
  for (const lib of libs.filter((l) => l.native)) {
    try {
      const zip = new AdmZip(lib.abs);
      for (const e of zip.getEntries()) {
        if (e.isDirectory) continue;
        const base = path.basename(e.entryName);
        if (!/\.(dll|so|dylib)$/i.test(base)) continue;
        fs.writeFileSync(path.join(nativesDir, base), e.getData());
      }
    } catch (e) {
      throw new Error(`Не удалось распаковать natives из ${path.basename(lib.abs)}: ${e.message}`);
    }
  }
}

function substitute(str, vars) {
  return String(str).replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
}

const GC_FLAGS = [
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
];

function cleanupOldNativesRuns(instanceDir) {
  const root = path.join(instanceDir, 'natives-runs');
  let names = [];
  try { names = fs.readdirSync(root); } catch { return; }
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const name of names) {
    const p = path.join(root, name);
    try {
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

function cleanupNativesDir(dir) {
  if (!dir) return;
  setTimeout(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }, 900).unref?.();
}

async function prepareLaunch({ onProgress, quickPlayMultiplayer, versionId } = {}) {
  const s = settings.getSettings();
  // versionId позволяет запустить конкретную сборку (например, сборку работающего сервера), не меняя выбранную
  const info = settings.getInstanceInfo(versionId ? String(versionId) : undefined);
  const say = (text) => { if (onProgress) onProgress(text); };
  if (!info.mcDir || !fs.existsSync(info.mcDir)) throw new Error('Папка .minecraft не найдена. Укажите её в настройках.');
  if (!info.exists) throw new Error(`Сборка «${info.versionId || '?'}» не найдена. Выберите версию в настройках.`);
  const vj = readJson(info.jsonPath, null);
  if (!vj) throw new Error('Не удалось прочитать JSON версии');
  const java = info.java;
  if (!java.ok || !java.path) throw new Error('Java не найдена. Укажите java.exe в настройках.');
  if (java.compatible === false) {
    const need = java.required ? `Java ${java.required}` : 'другая версия Java';
    const have = java.major ? `Java ${java.major}` : 'неподходящая Java';
    throw new Error(`Для Minecraft ${info.mcVersion} нужна ${need}, а найдена ${have} (${java.path}). Установите ${need} или выберите подходящий java.exe в настройках.`);
  }

  say('Проверка библиотек…');
  const { libs, missing } = await ensureLibraries(info.mcDir, vj, { onDownload: (n) => say(`Скачивание библиотеки: ${n}`) });
  if (missing.length) throw new Error('Не хватает библиотек (нет соединения?):\n' + missing.slice(0, 6).join('\n'));

  say('Проверка client.jar…');
  await ensureClientJar(info.mcDir, info, vj);
  const logConfig = await ensureLogConfig(info.mcDir, vj);

  say('Распаковка natives…');
  // У каждого запуска свой каталог natives: иначе второе окно Minecraft не сможет
  // перезаписать glfw.dll и другие библиотеки, занятые первым (и наоборот).
  cleanupOldNativesRuns(info.instanceDir);
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const nativesDir = path.join(info.instanceDir, 'natives-runs', runId);
  extractNatives(libs, nativesDir);

  const classpath = [...libs.filter((l) => !l.nativeOnly).map((l) => l.abs), info.versionJar].join(';');
  const assetsIndexId = vj.assetIndex?.id || String(vj.assets || '17');
  const assetsRoot = path.join(info.mcDir, 'assets');
  const virtualAssets = path.join(assetsRoot, 'virtual', assetsIndexId);

  // Авторизация для входа в игру: офлайн-аккаунт (ник → offline UUID) или официальный
  // аккаунт Майкрософт (реальный профиль, токен Minecraft и при необходимости его обновление).
  say('Проверка аккаунта…');
  const launchAuth = await auth.getLaunchAuth({ onProgress: (text) => say(text) });
  let nickname;
  let authUuid;
  let accessToken;
  let authXuid;
  let userType;
  if (launchAuth && launchAuth.type === 'microsoft') {
    nickname = launchAuth.nickname;
    authUuid = launchAuth.uuid;
    accessToken = launchAuth.accessToken;
    authXuid = launchAuth.xuid || '';
    userType = 'msa';
  } else {
    nickname = (launchAuth && launchAuth.nickname) || s.nickname || 'Player';
    authUuid = settings.offlineUuid(nickname);
    accessToken = '0';
    authXuid = '';
    userType = 'legacy';
  }
  const vars = {
    auth_player_name: nickname,
    version_name: info.versionId,
    game_directory: info.instanceDir,
    assets_root: assetsRoot,
    game_assets: fs.existsSync(virtualAssets) ? virtualAssets : assetsRoot,
    assets_index_name: assetsIndexId,
    auth_uuid: authUuid,
    auth_access_token: accessToken,
    auth_session: `token:${accessToken}:${authUuid}`,
    user_properties: '{}',
    profile_name: nickname,
    clientid: '',
    auth_xuid: authXuid,
    user_type: userType,
    version_type: vj.type || 'release',
    natives_directory: nativesDir,
    launcher_name: 'kotomarh-launcher',
    launcher_version: app.getVersion(),
    classpath,
    classpath_separator: ';',
    library_directory: path.join(info.mcDir, 'libraries'),
    resolution_width: '1280',
    resolution_height: '720',
    quickPlayPath: '',
    quickPlaySingleplayer: '',
    quickPlayMultiplayer: quickPlayMultiplayer || '',
    quickPlayRealms: '',
  };
  // Minecraft включает --quickPlayMultiplayer в аргументы только при включённой фиче is_quick_play_multiplayer
  const features = {};
  if (quickPlayMultiplayer) {
    features.is_quick_play_multiplayer = true;
  }
  const jvmArgs = [];
  const ramMb = s.ramMb || 8192;
  const xms = Math.min(ramMb, 2048);
  jvmArgs.push(`-Xms${xms}M`, `-Xmx${ramMb}M`, ...GC_FLAGS);

  const jvmSpec = vj.arguments?.jvm || [];
  if (!jvmSpec.length) {
    // Старый формат (minecraftArguments): classpath и natives задавались только через JVM-опции
    jvmArgs.push(`-Djava.library.path=${nativesDir}`, '-cp', classpath);
  }
  for (const a of jvmSpec) {
    if (typeof a === 'string') jvmArgs.push(substitute(a, vars));
    else if (a && rulesAllow(a.rules, features)) {
      // Официальный манифест Mojang использует "value", TLauncher/старые JSON — "values"
      const vals = Array.isArray(a.values) ? a.values : Array.isArray(a.value) ? a.value : typeof a.value === 'string' ? [a.value] : null;
      if (vals) for (const v of vals) jvmArgs.push(substitute(v, vars));
    }
  }
  if (logConfig && vj.logging?.client?.argument) {
    jvmArgs.push(substitute(vj.logging.client.argument, { ...vars, path: logConfig }));
  }

  // Наш мод многопотока Kotomarh Multithread — универсальный Java-агент.
  // Подключается только если он включён для этой сборки; в mods/ его не кладём.
  const agentOpts = boost.agentLaunchOptions(info.instanceDir);
  if (agentOpts) {
    jvmArgs.push(
      `-javaagent:${agentOpts.jarPath}`,
      `-Dkotomarh.multithread.threads=${agentOpts.threads}`,
      `-Dkotomarh.multithread.logDir=${info.instanceDir}`
    );
  }

  const gameArgs = [];
  const gameSpec = vj.arguments?.game || [];
  if (gameSpec.length) {
    for (const a of gameSpec) {
      if (typeof a === 'string') gameArgs.push(substitute(a, vars));
      else if (a && rulesAllow(a.rules, features)) {
        const vals = Array.isArray(a.values) ? a.values : Array.isArray(a.value) ? a.value : typeof a.value === 'string' ? [a.value] : null;
        if (vals) for (const v of vals) gameArgs.push(substitute(v, vars));
      }
    }
  } else if (vj.minecraftArguments) {
    for (const part of String(vj.minecraftArguments).split(/\s+/)) gameArgs.push(substitute(part, vars));
  }

  const args = [...jvmArgs, vj.mainClass, ...gameArgs];
  return { info, vj, javaPath: java.path, args, cwd: info.instanceDir, ramMb, nativesDir };
}

function activeInstances() {
  return state.instances.filter((i) => !i.exited);
}

function getStatus() {
  const list = activeInstances();
  const last = list[list.length - 1] || null;
  const launching = state.pending > 0 || list.some((i) => i.state === 'launching');
  const lanInst = [...list].reverse().find((i) => i.lanPort) || null;
  const launchingInst = list.find((i) => i.state === 'launching') || null;
  const le = state.lastExit;
  let phase = 'idle';
  if (launching) phase = 'launching';
  else if (list.length) phase = 'running';
  else if (le) phase = 'exited';
  return {
    running: list.length > 0,
    state: phase,
    pid: last ? last.pid : null,
    lastLine: launchingInst ? launchingInst.lastLine : (last ? last.lastLine : ''),
    startedAt: last ? last.startedAt : 0,
    exitCode: list.length ? null : (le ? le.code : null),
    crashFile: list.length ? '' : (le ? le.crashFile : ''),
    logFile: last ? last.logFile : (le ? le.logFile : ''),
    lanPort: lanInst ? lanInst.lanPort : 0,
    count: list.length,
    max: MAX_INSTANCES,
    instances: list.map((i) => ({ id: i.id, pid: i.pid, state: i.state, startedAt: i.startedAt, lanPort: i.lanPort, quickPlay: i.quickPlay || '' })),
  };
}

async function launch(opts = {}) {
  if (state.verifying) throw new Error('Идёт тихая проверка запуска игры — подождите несколько секунд.');
  const active = activeInstances();
  if (active.length + state.pending >= MAX_INSTANCES) {
    throw new Error(active.length >= MAX_INSTANCES
      ? `Уже открыто ${MAX_INSTANCES} окна Minecraft — закройте одно из них, чтобы открыть ещё одно.`
      : 'Окно Minecraft уже запускается — подождите немного.');
  }
  const qp = opts && typeof opts.quickPlayMultiplayer === 'string' ? opts.quickPlayMultiplayer.trim() : '';
  if (qp && !/^[A-Za-z0-9._\-]+:\d{1,5}$/.test(qp)) throw new Error('Некорректный адрес сервера для подключения');
  const versionId = opts && typeof opts.versionId === 'string' ? opts.versionId.trim() : '';

  state.pending++;
  const id = ++state.seq;
  let prepared;
  try {
    prepared = await prepareLaunch({
      onProgress: (t) => emit({ type: 'progress', text: t, instanceId: id, status: getStatus() }),
      quickPlayMultiplayer: qp,
      versionId,
    });
  } catch (e) {
    state.pending--;
    emit({ type: 'launch-failed', error: e.message, instanceId: id, status: getStatus() });
    bus.emit('launch:changed');
    throw e;
  }
  state.pending--;

  const instDir = prepared.cwd;
  const logsDir = ensureDir(path.join(instDir, 'logs'));
  let logFile = path.join(logsDir, `launcher-${nowStamp()}.log`);
  if (fs.existsSync(logFile)) logFile = path.join(logsDir, `launcher-${nowStamp()}-${id}.log`);
  // Игру запускаем через javaw.exe (GUI-подсистема Windows): консоль не появляется,
  // а окно Minecraft (особенно старое LWJGL 2 в 1.12.2 и раньше) остаётся видимым.
  // С windowsHide: true старый LWJGL создаёт окно скрытым — звук есть, а окна нет.
  let launchExe = prepared.javaPath;
  if (/java\.exe$/i.test(launchExe)) {
    const javaw = path.join(path.dirname(launchExe), 'javaw.exe');
    try { if (fs.existsSync(javaw)) launchExe = javaw; } catch {}
  }
  const stream = fs.createWriteStream(logFile, { flags: 'a' });
  stream.write(`[Kotomarh Launcher] Запуск ${prepared.info.versionId}: ${launchExe}${qp ? ` (подключение к ${qp})` : ''}\n[args] ${prepared.args.join(' ')}\n\n`);

  emit({ type: 'progress', text: 'Запуск Java…', instanceId: id, status: getStatus() });
  let proc;
  try {
    proc = spawn(launchExe, prepared.args, {
      cwd: prepared.cwd,
      windowsHide: false,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    stream.end();
    cleanupNativesDir(prepared.nativesDir);
    emit({ type: 'launch-failed', error: 'Не удалось запустить Java: ' + e.message, instanceId: id, status: getStatus() });
    bus.emit('launch:changed');
    throw new Error('Не удалось запустить Java: ' + e.message);
  }

  const slot = {
    id,
    proc,
    pid: proc.pid,
    state: 'launching',
    startedAt: Date.now(),
    lastLine: '',
    logFile,
    lanPort: 0,
    nativesDir: prepared.nativesDir || '',
    quickPlay: qp,
    exited: false,
    stream,
  };
  state.instances.push(slot);
  state.lastExit = null;
  emit({ type: 'state', state: 'launching', pid: proc.pid, startedAt: slot.startedAt, logFile, instanceId: id, status: getStatus() });
  bus.emit('launch:changed');

  let sentRunning = false;
  let lastSent = 0;
  let pendingLine = '';
  const onData = (buf) => {
    stream.write(buf);
    pendingLine += buf.toString('utf8');
    const lines = pendingLine.split(/\r?\n/);
    pendingLine = lines.pop() || '';
    for (const raw of lines) {
      const line = raw.replace(/^\[[^\]]+\]\s*\[[^\]]+\]\s*/, '').trim() || raw.trim();
      if (!line) continue;
      slot.lastLine = line.slice(0, 220);
      // 1.13+ пишет «Started serving on <порт>», а 1.8–1.12.2 — «Started on <порт>»
      const mLan = raw.match(/Started (?:serving )?on (\d+)/i);
      if (mLan) {
        const port = Number(mLan[1]) || 0;
        if (port && port !== slot.lanPort) {
          slot.lanPort = port;
          bus.emit('game:lan', { port, instanceId: id });
        }
      }
      if (!sentRunning && /Created: |LWJGL version|Sound engine started|Reloading ResourceManager|Started serving on|OpenAL initialized|Narrator library/i.test(raw)) {
        sentRunning = true;
        slot.state = 'running';
        emit({ type: 'state', state: 'running', pid: proc.pid, startedAt: slot.startedAt, logFile, instanceId: id, status: getStatus() });
      }
      const now = Date.now();
      if (now - lastSent > 350) {
        lastSent = now;
        emit({ type: 'log', line: slot.lastLine, instanceId: id });
      }
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  let finished = false;
  const finish = (code, signal, err) => {
    if (finished) return;
    finished = true;
    slot.exited = true;
    slot.state = 'exited';
    slot.lanPort = 0;
    slot.lastLine = '';
    const idx = state.instances.indexOf(slot);
    if (idx >= 0) state.instances.splice(idx, 1);
    let crashFile = '';
    if (!err && code && code !== 0) {
      const crashDir = path.join(instDir, 'crash-reports');
      try {
        const files = fs.readdirSync(crashDir).filter((f) => f.endsWith('.txt')).map((f) => ({ f, t: fs.statSync(path.join(crashDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
        if (files.length && Date.now() - files[0].t < 10 * 60 * 1000) crashFile = files[0].f;
      } catch {}
    }
    state.lastExit = { code: err ? -1 : code, crashFile, error: err ? err.message : '', logFile, at: Date.now() };
    if (err) stream.write(`\n[Kotomarh Launcher] Ошибка процесса: ${err.message}\n`);
    else stream.write(`\n[Kotomarh Launcher] Игра завершилась: код ${code}${signal ? ', сигнал ' + signal : ''}\n`);
    stream.end();
    cleanupNativesDir(slot.nativesDir);
    emit({
      type: 'exit',
      code: err ? -1 : code,
      signal,
      crashFile,
      error: err ? err.message : '',
      instanceId: id,
      status: getStatus(),
    });
    bus.emit('launch:changed');
  };
  proc.on('error', (err) => finish(-1, null, err));
  proc.on('close', (code, signal) => finish(code, signal, null));

  return { ok: true, pid: proc.pid, instanceId: id, count: activeInstances().length };
}

function stopGame(pid) {
  const list = activeInstances();
  const targets = pid ? list.filter((i) => i.pid === Number(pid)) : list;
  for (const inst of targets) {
    try {
      spawn('taskkill', ['/pid', String(inst.pid), '/T', '/F'], { windowsHide: true });
    } catch {
      try { inst.proc.kill(); } catch {}
    }
  }
  return { ok: true, stopped: targets.length };
}

/** Проверка целостности сборки с автодокачкой недостающего. */
async function integrityCheck() {
  const info = settings.getInstanceInfo();
  if (!info.exists) throw new Error('Сборка не найдена');
  const vj = readJson(info.jsonPath, null);
  const steps = [];
  const { libs, missing, downloaded } = await ensureLibraries(info.mcDir, vj, { onDownload: (n) => steps.push('Скачано: ' + n) });
  const client = await ensureClientJar(info.mcDir, info, vj);
  const logCfg = await ensureLogConfig(info.mcDir, vj);
  const assetsIndex = vj.assetIndex?.id ? path.join(info.mcDir, 'assets', 'indexes', vj.assetIndex.id + '.json') : '';
  const assetsOk = assetsIndex ? fs.existsSync(assetsIndex) : true;
  return {
    ok: missing.length === 0 && assetsOk,
    libsTotal: libs.length,
    downloaded,
    missing,
    clientJar: client.downloaded ? 'скачан' : 'на месте',
    logConfig: logCfg ? 'на месте' : 'нет',
    assetsIndex: assetsOk ? 'на месте' : 'отсутствует',
    java: info.java.version || 'не найдена',
    steps,
  };
}

// ---------- Тихая проверка запуска (для подбора оптимизаций) ----------
// Запускает игру скрытым процессом с теми же аргументами и javaagent, читает logs/latest.log,
// ждёт главное меню (или ошибку загрузки модов) и сразу закрывает процесс.
// Возвращает { attempted, ok, reason, logFile, elapsedMs }. attempted:false — проверка пропущена.

const VERIFY_FAIL_RE = /Mod loading has failed|Incompatible mods found|Missing or unsupported mandatory dependencies|Mixin apply failed|Mixin transformation .*failed|Critical injection failure|The game crashed whilst|Failed to start Minecraft|Fatal error|A potential solution has been determined|Exception in thread "main"|java\.lang\.NoSuchMethodError|java\.lang\.IncompatibleClassChangeError/i;
const VERIFY_OK_RE = /Sound engine started|Narrator library for .* successfully loaded|TextureAtlas.*Created: \d+x\d+/i;

function extendVerifyReason(text, fallback) {
  const lines = String(text || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const specific = lines.filter((l) => /Caused by:|requires|depends on|incompatible with|is missing|Mixin apply failed|Mixin transformation|NoSuchMethodError|NoClassDefFoundError|ClassNotFoundException|Mod loading has failed|Critical injection failure|Exception in thread "main"/i.test(l) && !/^Incompatible mods found!?$/i.test(l));
  const pick = (specific.length ? specific.slice(0, 3) : lines.filter((l) => VERIFY_FAIL_RE.test(l)).slice(0, 2)).join(' · ');
  const tail = lines.slice(-3).join(' · ');
  const out = (pick || tail || fallback || 'Игра завершилась при запуске').replace(/\s+/g, ' ');
  return out.length > 420 ? out.slice(0, 417) + '…' : out;
}

async function verifyLaunchSilently({ versionId, timeoutMs = 150000, onProgress } = {}) {
  const say = (text) => { try { if (onProgress) onProgress(text); } catch {} };
  if (activeInstances().length || state.pending > 0 || state.verifying) {
    return { attempted: false, skipped: true, ok: false, reason: 'Игра уже запущена — тихая проверка пропущена.', logFile: '', elapsedMs: 0 };
  }
  state.verifying = true;
  let prepared;
  try {
    prepared = await prepareLaunch({ versionId: versionId ? String(versionId) : undefined, onProgress: say });
  } catch (e) {
    state.verifying = false;
    return { attempted: false, skipped: true, ok: false, reason: 'Не удалось подготовить проверочный запуск: ' + ((e && e.message) || String(e)), logFile: '', elapsedMs: 0 };
  }
  try {
  const instDir = prepared.cwd;
  const logsDir = ensureDir(path.join(instDir, 'logs'));
  const latestLog = path.join(logsDir, 'latest.log');
  let baseStat = null;
  try { baseStat = fs.statSync(latestLog); } catch {}
  let launchExe = prepared.javaPath;
  if (/java\.exe$/i.test(launchExe)) {
    const javaw = path.join(path.dirname(launchExe), 'javaw.exe');
    try { if (fs.existsSync(javaw)) launchExe = javaw; } catch {}
  }
  // Прячем раннее окно загрузки NeoForge/Forge и передаём те же аргументы, что и при обычном запуске.
  const args = prepared.args.slice();
  const mainIdx = args.indexOf(prepared.vj.mainClass);
  const quietProps = ['-Dfml.earlyprogresswindow=false', '-Dfml.skipEarlyLoadingScreen=true'];
  if (mainIdx >= 0) args.splice(mainIdx, 0, ...quietProps);
  else args.unshift(...quietProps);

  let logFile = path.join(logsDir, `quickcheck-${nowStamp()}.log`);
  if (fs.existsSync(logFile)) logFile = path.join(logsDir, `quickcheck-${nowStamp()}-${Math.random().toString(36).slice(2, 6)}.log`);
  const stream = fs.createWriteStream(logFile, { flags: 'a' });
  stream.write(`[Kotomarh Launcher] Тихая проверка запуска ${prepared.info.versionId}\n[args] ${args.join(' ')}\n\n`);
  say('Запускаю игру в фоне для проверки модов…');
  let proc;
  try {
    proc = spawn(launchExe, args, {
      cwd: instDir,
      windowsHide: true,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    stream.end();
    state.verifying = false;
    try { cleanupNativesDir(prepared.nativesDir); } catch {}
    return { attempted: false, skipped: true, ok: false, reason: 'Не удалось запустить Java для проверки: ' + e.message, logFile, elapsedMs: 0 };
  }
  let output = '';
  let exited = false;
  let exitCode = null;
  let spawnError = null;
  const onData = (buf) => {
    try { stream.write(buf); } catch {}
    output = (output + buf.toString('utf8')).slice(-30000);
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('error', (e) => { spawnError = e; exited = true; });
  proc.on('exit', (code) => { exited = true; exitCode = code; });

  const startedAt = Date.now();
  let result = null;
  const readLatest = () => {
    try {
      const st = fs.statSync(latestLog);
      const changed = !baseStat || st.mtimeMs > baseStat.mtimeMs + 5 || st.size !== baseStat.size;
      if (!changed) return '';
      const fd = fs.openSync(latestLog, 'r');
      try {
        const size = Math.min(st.size, 300 * 1024);
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, Math.max(0, st.size - size));
        return buf.toString('utf8');
      } finally {
        try { fs.closeSync(fd); } catch {}
      }
    } catch {
      return '';
    }
  };

  say('Жду загрузку модов и главное меню…');
  while (Date.now() - startedAt < timeoutMs) {
    await sleep(800);
    const combined = readLatest() + '\n' + output;
    const failMatch = combined.match(VERIFY_FAIL_RE);
    if (failMatch) {
      result = { attempted: true, ok: false, reason: extendVerifyReason(combined, failMatch[0]) };
      break;
    }
    if (VERIFY_OK_RE.test(combined)) {
      result = { attempted: true, ok: true, reason: '' };
      break;
    }
    if (exited) {
      // Даём игре дописать лог после выхода процесса
      await sleep(500);
      const after = readLatest() + '\n' + output;
      const fm = after.match(VERIFY_FAIL_RE);
      if (fm) result = { attempted: true, ok: false, reason: extendVerifyReason(after, fm[0]) };
      else if (spawnError) result = { attempted: false, skipped: true, ok: false, reason: 'Не удалось запустить Java для проверки: ' + spawnError.message };
      else if (VERIFY_OK_RE.test(after)) result = { attempted: true, ok: true, reason: '' };
      else result = { attempted: true, ok: false, reason: extendVerifyReason(after, `Игра завершилась при запуске (код ${exitCode})`) };
      break;
    }
  }
  if (!result) result = { attempted: true, ok: false, reason: 'Игра не дошла до главного меню за отведённое время' };

  // Закрываем проверочный процесс вместе с дочерними процессами
  if (!exited) {
    try { spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch {}
    const until = Date.now() + 2500;
    while (!exited && Date.now() < until) await sleep(150);
    if (!exited) { try { proc.kill(); } catch {} }
  }
  stream.end();
  state.verifying = false;
  try { cleanupNativesDir(prepared.nativesDir); } catch {}
  return { ...result, logFile, elapsedMs: Date.now() - startedAt };
  } finally {
    state.verifying = false;
  }
}

module.exports = { launch, stopGame, getStatus, integrityCheck, prepareLaunch, rulesAllow, collectLibraries, verifyLaunchSilently };
