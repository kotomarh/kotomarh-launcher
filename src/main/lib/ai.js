'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const readline = require('readline');
const AdmZip = require('adm-zip');
const bus = require('./bus');
const settings = require('./settings');
const helper = require('./helper');
const { readJson, writeJson, ensureDir, nowStamp, hashBuffer, formatBytes } = require('./util');

const AI_BACKUP_KEEP = 5;
const PACK_BACKUP_MAX = 64 * 1024 * 1024;
// Версия инструкции для ИИ: при изменении старые сессии перезапускаются с новой инструкцией
const PREAMBLE_VERSION = 4;

let history = null;
let aiState = null;
let child = null;
let busy = false;
let current = null;
let stopped = false;

function historyFile() { return settings.getPaths().aiHistoryFile; }
function aiStateFile() { return settings.getPaths().aiStateFile; }

function instanceDir() {
  const info = settings.getInstanceInfo();
  if (!info.instanceDir) throw new Error('Не выбрана сборка Minecraft');
  return info.instanceDir;
}

function backupsRoot() {
  return path.join(instanceDir(), 'launcher-backups');
}

function loadHistory() {
  if (history) return history;
  history = readJson(historyFile(), null) || { sessionId: '', messages: [] };
  if (!Array.isArray(history.messages)) history.messages = [];
  return history;
}

function saveHistory() {
  if (history) writeJson(historyFile(), history);
}

function loadAiState() {
  if (aiState) return aiState;
  aiState = readJson(aiStateFile(), {}) || {};
  return aiState;
}

function saveAiState() {
  if (aiState) writeJson(aiStateFile(), aiState);
}

function getHistory() {
  const h = loadHistory();
  return { messages: h.messages.slice(-100), busy, sessionId: settings.getSettings().aiSessionId || '' };
}

function newChat() {
  if (busy) stop();
  history = { sessionId: '', messages: [] };
  saveHistory();
  settings.updateSettings({ aiSessionId: '' });
  return getHistory();
}

/** Ищет opencode-cli.exe: настройки → env → установленный OpenCode → PATH. */
function findCli() {
  const s = settings.getSettings();
  const candidates = [];
  if (s.opencodeCli) candidates.push(s.opencodeCli);
  if (process.env.OPENCODE_CLI) candidates.push(process.env.OPENCODE_CLI);
  const appData = process.env.APPDATA;
  if (appData) {
    const root = path.join(appData, 'rune-opencode.stable', 'cli');
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
      for (const d of dirs) candidates.push(path.join(root, d, 'opencode-cli.exe'));
    } catch {}
    candidates.push(path.join(appData, 'npm', 'opencode-cli.cmd'));
  }
  const local = process.env.LOCALAPPDATA;
  if (local) {
    candidates.push(path.join(local, 'Programs', 'opencode', 'opencode-cli.exe'));
    candidates.push(path.join(local, 'Programs', 'opencode', 'opencode.exe'));
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, 'opencode-cli.exe'));
    candidates.push(path.join(dir, 'opencode.exe'));
  }
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {}
  }
  return '';
}

// ---------- Резервные копии ----------

function collectConfigFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.isFile()) {
        try {
          const st = fs.statSync(abs);
          if (st.size <= 50 * 1024 * 1024) out.push({ abs, rel: path.relative(root, abs).replace(/\\/g, '/'), size: st.size, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  }
  return out;
}

function computeSig() {
  const inst = instanceDir();
  const parts = [];
  const addDir = (prefix, dir, re) => {
    try {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isFile() || !re.test(f.name)) continue;
        try {
          const st = fs.statSync(path.join(dir, f.name));
          parts.push(`${prefix}:${f.name}:${st.size}:${Math.round(st.mtimeMs)}`);
        } catch {}
      }
    } catch {}
  };
  addDir('m', path.join(inst, 'mods'), /\.jar(\.disabled)?$/i);
  addDir('s', path.join(inst, 'shaderpacks'), /\.zip(\.disabled)?$/i);
  addDir('r', path.join(inst, 'resourcepacks'), /\.zip(\.disabled)?$/i);
  for (const f of ['options.txt', 'optionsshaders.txt']) {
    try {
      const st = fs.statSync(path.join(inst, f));
      parts.push(`o:${f}:${st.size}:${Math.round(st.mtimeMs)}`);
    } catch {}
  }
  try {
    for (const f of collectConfigFiles(path.join(inst, 'config')).sort((a, b) => a.rel.localeCompare(b.rel))) {
      parts.push(`c:${f.rel}:${f.size}:${Math.round(f.mtimeMs)}`);
    }
  } catch {}
  return hashBuffer(Buffer.from(parts.join('\n'), 'utf8'), 'sha1');
}

function pruneBackups(prefix, keep) {
  const root = backupsRoot();
  try {
    const files = fs.readdirSync(root).filter((f) => f.startsWith(prefix + '-') && f.endsWith('.zip')).sort().reverse();
    for (const old of files.slice(keep)) {
      try { fs.unlinkSync(path.join(root, old)); } catch {}
    }
  } catch {}
}

/**
 * Создаёт zip-бэкап модов и конфигов в <сборка>/launcher-backups.
 * @param {'ai'|'backup'} prefix
 */
async function createBackup(prefix, { reason = '' } = {}) {
  const inst = instanceDir();
  const root = ensureDir(backupsRoot());
  const stamp = nowStamp();
  const name = `${prefix}-${stamp}.zip`;
  const outFile = path.join(root, name);
  emit({ type: 'status', text: 'Создаю резервную копию модов, паков и конфигов…' });
  const zip = new AdmZip();
  const addDirFiles = (dirName, re, maxSize) => {
    const dir = path.join(inst, dirName);
    let count = 0;
    let skipped = 0;
    if (!fs.existsSync(dir)) return { count, skipped };
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !re.test(e.name)) continue;
      try {
        const abs = path.join(dir, e.name);
        if (fs.statSync(abs).size > maxSize) { skipped++; continue; }
        zip.addLocalFile(abs, dirName, e.name);
        count++;
      } catch {}
    }
    return { count, skipped };
  };
  const modsRes = addDirFiles('mods', /\.jar(\.disabled)?$/i, 200 * 1024 * 1024);
  const modsCount = modsRes.count;
  // Шейдеры и ресурс-паки (файлы крупнее 64 МБ пропускаем, чтобы бэкап не разрастался)
  const shadersRes = addDirFiles('shaderpacks', /\.zip(\.disabled)?$/i, PACK_BACKUP_MAX);
  const packsRes = addDirFiles('resourcepacks', /\.zip(\.disabled)?$/i, PACK_BACKUP_MAX);
  let optionsFiles = 0;
  for (const f of ['options.txt', 'optionsshaders.txt']) {
    try {
      const abs = path.join(inst, f);
      const st = fs.statSync(abs);
      if (st.isFile() && st.size <= 4 * 1024 * 1024) {
        zip.addFile(f, fs.readFileSync(abs));
        optionsFiles++;
      }
    } catch {}
  }
  const cfgDir = path.join(inst, 'config');
  const cfgFiles = fs.existsSync(cfgDir) ? collectConfigFiles(cfgDir) : [];
  for (const f of cfgFiles) {
    try {
      const dir = path.posix.dirname(f.rel);
      zip.addLocalFile(f.abs, dir === '.' ? 'config' : `config/${dir}`, path.posix.basename(f.rel));
    } catch {}
  }
  const skippedBig = shadersRes.skipped + packsRes.skipped;
  zip.addFile(
    'manifest.json',
    Buffer.from(JSON.stringify({
      createdAt: new Date().toISOString(),
      reason,
      instanceDir: inst,
      modsCount,
      shadersCount: shadersRes.count,
      resourcepacksCount: packsRes.count,
      optionsFiles,
      configFiles: cfgFiles.length,
      skippedBigFiles: skippedBig,
      note: 'Чтобы восстановить: распакуйте mods/, config/, shaderpacks/, resourcepacks/ и options.txt из этого архива в папку сборки (с заменой файлов).',
    }, null, 2), 'utf8')
  );
  await new Promise((resolve, reject) => {
    zip.writeZip(outFile, (err) => (err ? reject(err) : resolve()));
  });
  pruneBackups(prefix, prefix === 'ai' ? AI_BACKUP_KEEP : 8);
  const size = fs.statSync(outFile).size;
  emit({ type: 'status', text: `Резервная копия готова (${formatBytes(size)})` });
  return {
    name,
    path: outFile,
    size,
    modsCount,
    configFiles: cfgFiles.length,
    shadersCount: shadersRes.count,
    packsCount: packsRes.count,
    optionsFiles,
    skippedBig,
  };
}

async function ensureAiBackup() {
  const inst = instanceDir();
  const sig = computeSig();
  const st = loadAiState();
  const last = st.lastBackupFile ? path.join(backupsRoot(), st.lastBackupFile) : '';
  if (st.lastBackupSig === sig && last && fs.existsSync(last)) {
    return { skipped: true, name: st.lastBackupFile };
  }
  const backup = await createBackup('ai', { reason: 'Перед сообщением ИИ-помощнику' });
  st.lastBackupSig = sig;
  st.lastBackupFile = backup.name;
  saveAiState();
  return backup;
}

function listBackupsAll() {
  // На чистом первом запуске сборка ещё не выбрана — резервных копий просто нет.
  let root = '';
  try { root = backupsRoot(); } catch { return []; }
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((f) => /^(ai|backup)-.*\.zip$/.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(root, f));
      return { name: f, size: st.size, mtimeMs: st.mtimeMs, kind: f.startsWith('ai-') ? 'ai' : 'manual' };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 20);
}

// ---------- Общение с OpenCode ----------

function emit(evt) {
  bus.emit('ai:event', evt);
}

function failMessage(msg) {
  const m = String(msg || 'Неизвестная ошибка');
  if (/free-limit|Free usage limit|usage limit|quota|429|rate.?limit|too many requests|model.*(not found|unavailable)|no (providers|endpoints)/i.test(m)) {
    return `Бесплатные модели ИИ сейчас недоступны: похоже, они упёрлись в лимит или временно не отвечают. Подождите пару минут и попробуйте снова — лаунчер сам перебирает несколько бесплатных моделей. При желании можно подключить своего провайдера в OpenCode.\n\nТехнический ответ: ${m}`;
  }
  return m;
}

// Бесплатные модели OpenCode Zen, доступные без регистрации и ключей.
// Лаунчер сам передаёт модель в CLI (иначе на чистой установке выбирается
// big-pickle, который у многих сразу упирается в лимит) и перебирает
// следующие, если текущая недоступна.
const AI_FREE_MODELS = [
  'opencode/deepseek-v4.1-flash-free',
  'opencode/mimo-v2.6-flash-free',
  'opencode/nemotron-3.5-lightning-free',
  'opencode/hy4-flash-free',
];

function modelCandidates() {
  let custom = '';
  try { custom = String(settings.getSettings().aiModel || '').trim(); } catch {}
  const envModel = String(process.env.KOTOMARH_AI_MODEL || '').trim();
  const list = [];
  for (const m of [custom, envModel, ...AI_FREE_MODELS]) {
    const s = String(m || '').trim();
    if (s && !list.includes(s)) list.push(s);
  }
  return list.slice(0, 4);
}

function shortModelName(model) {
  const s = String(model || '').split('/').pop() || String(model || '');
  return s.replace(/-free$/i, '');
}

function buildPreamble() {
  let h = { node: '', script: '' };
  try { h = helper.info(); } catch {}
  const node = h.node || 'node';
  const helperCmd = `"${node}" "${h.script}"`;
  let buildLabel = 'Minecraft';
  let mcLabel = 'выбранной версии';
  let modTarget = 'Minecraft';
  try {
    const info = settings.getInstanceInfo();
    const mc = info.mcVersion && info.mcVersion !== '?' ? info.mcVersion : '';
    const loader = info.loader && info.loader !== '?' && info.loader !== 'Vanilla' ? info.loader : '';
    const lv = loader && info.loaderVersion ? ` ${info.loaderVersion}` : '';
    if (mc) mcLabel = mc;
    buildLabel = `Minecraft${mc ? ' ' + mc : ''}${loader ? ` (${loader}${lv})` : ''}`;
    modTarget = `Minecraft${mc ? ' ' + mc : ''}${loader ? ' ' + loader : ''}`;
  } catch {}
  return `[Kotomarh Launcher · встроенный ИИ-помощник]
Ты — ИИ-помощник внутри лаунчера Minecraft. Текущая рабочая папка — папка сборки ${buildLabel}:
- mods/ — моды (.jar; выключенные — .jar.disabled)
- kotomarh/ — наш мод Kotomarh Multithread (Java-агент: kotomarh-multithread.jar и multithread.json). Это НЕ обычный мод: лаунчер сам подключает его через -javaagent, в mods/ его класть нельзя.
- config/ — конфиги модов (включая config/iris.properties — настройки шейдеров Iris: enableShaders, shaderPack)
- shaderpacks/ — шейдер-паки (.zip; выключенные — .zip.disabled)
- resourcepacks/ — ресурс-паки (.zip; выключенные — .zip.disabled)
- options.txt — настройки игры (строки resourcePacks и incompatibleResourcePacks — списки включённых ресурс-паков)
- logs/ и crash-reports/ — логи и отчёты о крашах
- saves/ — миры игрока (не трогай без явной просьбы)
- launcher-backups/ — резервные копии лаунчера

Правила:
- Отвечай по-русски, коротко и по делу.
- Если просят изменить сборку — реально вноси изменения в файлы (правь конфиги, клади/убирай/выключай моды в mods/, читай логи).
- Новые моды для ${modTarget} скачивай с Modrinth (https://api.modrinth.com/v2/...) или прямыми ссылками; проверяй, что мод подходит для ${modTarget}.
- Перед удалением или заменой модов предупреждай в ответе, что именно сделал.
- Не выдумывай факты о файлах: сначала смотри их.

Шейдеры и ресурс-паки (для них есть готовый помощник — он работает, пока открыт лаунчер):
- Запускай помощника из папки сборки обычной командой (bash не нужен, это обычный exe/cmd):
  ${helperCmd} state
  ${helperCmd} search shader "<запрос>" [--category low,potato] [--limit 8] [--sort downloads]
  ${helperCmd} search resourcepack "<запрос>" [--category 16x,vanilla-like] [--limit 8]
  ${helperCmd} install shader <slug|projectId>
  ${helperCmd} install resourcepack <slug|projectId>
  ${helperCmd} list [shader|resourcepack]
  ${helperCmd} activate shader "<файл|slug>"      (или: activate shader none — выключить шейдеры)
  ${helperCmd} activate resourcepack "<файл|slug>"
  ${helperCmd} deactivate resourcepack "<файл|slug>"
  ${helperCmd} remove shader|resourcepack "<файл|slug>"
- state показывает активный шейдер, ресурс-паки в игре и установленные паки; search ищет по каталогу Modrinth для Minecraft ${mcLabel} и показывает slug, автора, скачивания, категории.
- install shader сам ставит Iris, если его нет, и в строке «Дальше:» возвращает готовую команду activate с именем файла. install resourcepack тоже возвращает имя файла.
- После установки обязательно включи установленное: activate shader "<файл>" или activate resourcepack "<файл>".
- Если помощник не отвечает (лаунчер закрыт) — можно вручную: скачай .zip с Modrinth в shaderpacks/ или resourcepacks/, а для активации пропиши shaderPack=<имя файла> и enableShaders=true в config/iris.properties (шейдеры) или добавь "file/<имя файла>" в JSON-массив строки resourcePacks в options.txt (ресурс-паки; имя кодируй как URL: пробел → %20, + → %2B).

Наш мод Kotomarh Multithread (многопоточность JVM и строка в F3):
- Это Java-агент в папке kotomarh/, а НЕ мод в mods/. Не ищи его на Modrinth и не копируй его jar в mods/. Если в mods/ лежит старый kotomarh-multithread*.jar — он там не нужен (работает только агент из kotomarh/), такой файл можно удалить, но сам агент в kotomarh/ не трогай.
- Для установки/включения/проверки используй готовые команды помощника:
  ${helperCmd} multithread status
  ${helperCmd} multithread install [--threads N]   (кладёт jar и multithread.json без BOM, включает агент)
  ${helperCmd} multithread enable
  ${helperCmd} multithread disable
- Если просят «скачать/включить наш мод», «Kotomarh Multithread», «многопоточность» — вызывай multithread install (или enable) и проверь выводом multithread status. После этого скажи перезапустить игру: строка «Kotomarh Multithread» в F3 появляется только при следующем запуске.
- Если правишь kotomarh/multithread.json вручную — сохраняй его в UTF-8 БЕЗ BOM (в PowerShell не используй Set-Content -Encoding UTF8 на старых версиях: там появляется BOM), с полями enabled:true, threads, version и jar:"kotomarh-multithread.jar". Файл с BOM лаунчер теперь читает, но лучше писать без него.

Как подбирать:
- «Шейдеры, которые не шибко жрут / для слабого ПК / больше FPS» → ищи шейдеры с категориями low или potato (--category low,potato; при необходимости medium), сортировка downloads; выбирай 1–2 самых популярных и скажи, что они лёгкие. Категории high/realistic/path-tracing для слабого ПК не бери.
- «Красивые / реалистичные / атмосферные шейдеры» → категории realistic, atmosphere, semi-realistic, shadows, colored-lighting.
- Стиль (средневековье, фэнтези, ванильный, уютный, 16x и т.п.) → ищи поисковым запросом (например: search resourcepack medieval). Категории "medieval" на Modrinth нет — не передавай её в --category.
- Шейдеры и ресурс-паки — разные вещи. Если просят только шейдеры — не устанавливай, не включай и не выключай ресурс-паки; если только ресурс-паки — не трогай шейдеры. Не удаляй и не отключай существующие паки без явной просьбы.
- Если просят и шейдеры, и ресурс-паки (например «подбери шейдеры и ресурс-пак под стиль») — можно поставить оба и активировать оба.
- Ресурс-пак другого pack_format всё равно ставится и включается, но Minecraft покажет предупреждение о несовместимости — коротко предупреди пользователя.
- Автора, скачивания и категории бери из вывода search/install, не выдумывай.

Запрос пользователя:
`;
}

function textFromEvent(evt) {
  const part = evt.part;
  if (evt.type === 'text' && part && typeof part.text === 'string') return part;
  return null;
}

function toolFromEvent(evt) {
  const part = evt.part;
  if (part && (part.type === 'tool' || part.tool)) {
    return { id: part.callID || part.id || part.tool, name: part.tool || part.name || 'tool', status: part.state?.status || part.status || 'running' };
  }
  if (typeof evt.type === 'string' && /^tool/i.test(evt.type)) {
    const st = evt.state?.status || evt.status || evt.type;
    return { id: evt.callID || evt.id || evt.tool || 'tool', name: evt.tool || evt.name || 'tool', status: st };
  }
  return null;
}

function getErrorFromEvent(evt) {
  const e = evt.error || evt;
  if (typeof e === 'string') return e;
  const parts = [];
  if (e.name && e.name !== 'Error') parts.push(e.name);
  const msg = e.data?.message || e.message;
  if (msg) parts.push(msg);
  if (!parts.length) {
    try { parts.push(JSON.stringify(e).slice(0, 500)); } catch { parts.push('Ошибка ИИ'); }
  }
  return parts.join(': ');
}

async function send(text) {
  if (busy) throw new Error('ИИ ещё отвечает — дождитесь ответа или нажмите «Стоп»');
  const msg = String(text || '').trim();
  if (!msg) throw new Error('Пустое сообщение');
  const cli = findCli();
  if (!cli) {
    throw new Error('OpenCode не установлен. Нажмите «Скачать OpenCode» на этой странице — лаунчер установит его сам.');
  }
  const h = loadHistory();
  const inst = instanceDir();
  const st0 = loadAiState();
  let isNewSession = h.messages.length === 0 || !settings.getSettings().aiSessionId;
  let sessionId = settings.getSettings().aiSessionId || '';
  // Старые сессии не знают про помощника по шейдерам/ресурс-пакам — начнём новую с актуальной инструкцией
  if (!isNewSession && st0.preambleVersion !== PREAMBLE_VERSION) {
    isNewSession = true;
    sessionId = '';
  }
  // --session передаём только с ID, который вернул сам OpenCode: на выдуманный
  // ID чистый OpenCode отвечает ложным «Free usage limit reached».
  if (sessionId && st0.sessionReal !== true) {
    isNewSession = true;
    sessionId = '';
  }
  if (isNewSession) sessionId = '';
  h.sessionId = sessionId;

  busy = true;
  stopped = false;
  current = { userText: msg, text: '', blocks: new Map(), tools: [], errors: [], backup: null, sessionId };

  // Бэкап до отправки
  try {
    const backup = await ensureAiBackup();
    current.backup = backup;
    emit({ type: 'status', text: backup.skipped ? 'Резервная копия уже актуальна' : `Бэкап: ${backup.name}` });
  } catch (e) {
    emit({ type: 'status', text: `Не удалось сделать бэкап: ${e.message}` });
  }

  const prompt = isNewSession ? buildPreamble() + msg : msg;
  const models = modelCandidates();

  emit({ type: 'start' });
  await new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      busy = false;
      child = null;
      const cur = current;
      current = null;
      const textOut = payload.text != null ? payload.text : cur.text;
      const assistant = {
        id: 'a' + Date.now(),
        role: 'assistant',
        text: textOut || (payload.error ? failMessage(payload.error) : 'Готово.'),
        ts: Date.now(),
        error: payload.error || null,
        backup: cur.backup && !cur.backup.skipped ? cur.backup.name : null,
      };
      h.messages.push({ id: 'u' + (Date.now() - 1), role: 'user', text: msg, ts: Date.now() }, assistant);
      if (h.messages.length > 120) h.messages = h.messages.slice(-120);
      saveHistory();
      if (isNewSession && !payload.error) {
        try {
          const st = loadAiState();
          st.preambleVersion = PREAMBLE_VERSION;
          saveAiState();
        } catch {}
      }
      emit({ type: 'done', text: assistant.text, error: assistant.error, messageId: assistant.id });
      // ИИ мог изменить моды/конфиги
      bus.emit('mods:changed');
      resolve();
    };

    const runAttempt = (model, modelIndex, sess) => new Promise((attemptDone) => {
      if (!current) { attemptDone({ code: -1, launchError: 'Запрос отменён' }); return; }
      current.text = '';
      current.blocks = new Map();
      current.tools = [];
      current.errors = [];
      let stderrTail = '';
      let done = false;
      const finishAttempt = (res) => {
        if (done) return;
        done = true;
        attemptDone({ ...res, stderrTail });
      };
      const args = [
        'run', '--format', 'json', '--auto', '--standalone',
        '--model', model,
        ...(sess ? ['--session', sess] : []),
        '--title', 'Kotomarh Launcher',
        prompt,
      ];

      let proc;
      try {
        proc = spawn(cli, args, { cwd: inst, windowsHide: true, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        finishAttempt({ code: -1, launchError: e.message });
        return;
      }
      child = proc;

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const s = line.trim();
        if (!s || s[0] !== '{') return;
        let evt;
        try { evt = JSON.parse(s); } catch { return; }
        if (!current) return;
        try {
          if (evt.sessionID) {
            current.sessionId = evt.sessionID;
            const st = loadAiState();
            if (st.sessionReal !== true) { st.sessionReal = true; saveAiState(); }
            if (settings.getSettings().aiSessionId !== evt.sessionID) {
              settings.updateSettings({ aiSessionId: evt.sessionID });
              h.sessionId = evt.sessionID;
            }
          }
          const p = textFromEvent(evt);
          if (p) {
            const id = p.id || 'main';
            current.blocks.set(id, p.text);
            current.text = [...current.blocks.values()].join('\n\n').trim();
            emit({ type: 'text', id, text: p.text });
            return;
          }
          const tool = toolFromEvent(evt);
          if (tool) {
            const prev = current.tools.find((t) => t.id === tool.id);
            if (prev) Object.assign(prev, tool);
            else current.tools.push(tool);
            emit({ type: 'tool', ...tool });
            return;
          }
          if (evt.type === 'error') {
            const m = getErrorFromEvent(evt);
            current.errors.push(m);
          }
        } catch {}
      });

      proc.stderr.on('data', (d) => {
        const chunk = d.toString('utf8');
        stderrTail = (stderrTail + chunk).slice(-4000);
      });

      proc.on('error', (err) => {
        finishAttempt({ code: -1, launchError: `Не удалось запустить ИИ (${cli}): ${err.message}` });
      });

      proc.on('close', (code) => {
        finishAttempt({ code });
      });
    });

    (async () => {
      let lastError = '';
      let payload = null;
      let retriedFresh = false;
      const runModel = async (model, i, sess) => {
        const res = await runAttempt(model, i, sess);
        if (!current) return null;
        const err = current.errors.length
          ? current.errors.join('\n')
          : (res.stderrTail.trim().split(/\r?\n/).slice(-3).join('\n') || (res.code !== 0 ? `ИИ завершился с кодом ${res.code}` : ''));
        return { res, err };
      };
      for (let i = 0; i < models.length; i++) {
        if (stopped) break;
        const model = models[i];
        if (i > 0) {
          emit({ type: 'status', text: `Модель ${shortModelName(models[i - 1])} недоступна — пробую ${shortModelName(model)}…` });
        } else {
          emit({ type: 'status', text: `Запрос к ${shortModelName(model)}…` });
        }
        let sess = sessionId;
        let out = await runModel(model, i, sess);
        if (!out) return;
        let { res, err } = out;
        if (current.sessionId) sessionId = current.sessionId;
        if (res.launchError) {
          payload = { error: res.launchError };
          break;
        }
        if (stopped) {
          payload = { text: current.text ? current.text + '\n\n⏹ Остановлено.' : '⏹ Остановлено.' };
          break;
        }
        // Сохранённая сессия могла пропасть (OpenCode ответит ложным лимитом) —
        // один раз пробуем ту же модель в новой сессии без --session.
        if (!current.text && sess && !retriedFresh && /free-limit|Free usage limit/i.test(err)) {
          retriedFresh = true;
          emit({ type: 'status', text: 'Сессия не найдена — начинаю новую…' });
          out = await runModel(model, i, '');
          if (!out) return;
          ({ res, err } = out);
          if (current.sessionId) sessionId = current.sessionId;
          if (res.launchError) {
            payload = { error: res.launchError };
            break;
          }
          if (stopped) {
            payload = { text: current.text ? current.text + '\n\n⏹ Остановлено.' : '⏹ Остановлено.' };
            break;
          }
        }
        if (current.text) {
          if (res.code !== 0 && err) current.text += `\n\n⚠️ ${failMessage(err)}`;
          payload = {};
          break;
        }
        if (res.code === 0 && !err) {
          payload = {};
          break;
        }
        lastError = err || `ИИ завершился с кодом ${res.code}`;
        // Перед следующей моделью проверяем, не остановил ли пользователь запрос
        if (stopped) {
          payload = { text: '⏹ Остановлено.' };
          break;
        }
      }
      if (!payload) payload = stopped ? { text: '⏹ Остановлено.' } : { error: lastError || 'Не удалось получить ответ ИИ' };
      if (!current) return;
      finish(payload);
    })().catch((e) => {
      if (current) finish({ error: e && e.message ? e.message : String(e) });
    });
  });
  return { ok: true };
}

function stop() {
  if (!busy || !child) return { ok: true };
  stopped = true;
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } catch {
    try { child.kill(); } catch {}
  }
  return { ok: true };
}

function isBusy() {
  return busy;
}

module.exports = {
  getHistory,
  newChat,
  send,
  stop,
  isBusy,
  findCli,
  createBackup,
  listBackupsAll,
  computeSig,
};
