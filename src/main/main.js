'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');

// Отдельный профиль лаунчера: --profile=<имя> (свои настройки, аккаунты и социальный ID).
// Нужен, чтобы запустить второе окно рядом и проверить дружбу/чат между разными аккаунтами.
// Важно: применяем ДО require локальных модулей, иначе они успеют закэшировать реальный userData.
const profileArg = process.argv.find((a) => /^--profile=/i.test(a));
if (profileArg) {
  try {
    const name = (profileArg.split('=').slice(1).join('=') || 'second').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'second';
    const dir = path.join(app.getPath('appData'), 'kotomarh-launcher-' + name);
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    app.setPath('userData', dir);
    try { app.setPath('sessionData', dir); } catch {}
  } catch (e) { console.error('[profile]', e && e.message); }
}

const bus = require('./lib/bus');
const settings = require('./lib/settings');
const proxy = require('./lib/proxy');
const vpn = require('./lib/vpn');
const mods = require('./lib/mods');
const packs = require('./lib/packs');
const catalog = require('./lib/catalog');
const modpacks = require('./lib/modpacks');
const helper = require('./lib/helper');
const boost = require('./lib/boost');
const ai = require('./lib/ai');
const game = require('./lib/game');
const perf = require('./lib/perf');
const translate = require('./lib/translate');
const skins = require('./lib/skins');
const skinsCatalog = require('./lib/skins-catalog');
const friends = require('./lib/friends');
const social = require('./lib/social');
const groups = require('./lib/groups');
const server = require('./lib/server');
const radmin = require('./lib/radmin');
const profile = require('./lib/profile');
const versions = require('./lib/versions');
const loaders = require('./lib/loaders');
const auth = require('./lib/auth');
const migrate = require('./lib/migrate');
const opencode = require('./lib/opencode');
const updater = require('./lib/updater');

let win = null;
let overlayWin = null;
let perfAutoRecording = false;

function wrap(fn) {
  // Первый аргумент ipcMain.handle — это IpcMainInvokeEvent, его в обработчик не передаём
  return async (event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  };
}

function send(channel, payload) {
  for (const w of [win, overlayWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send(channel, payload); } catch {}
    }
  }
}

function safeSettingsForUi() {
  const s = settings.getSettings();
  return {
    ...s,
    // Без паролей и токенов: только безопасные поля (тип, ник, флаги).
    accounts: (Array.isArray(s.accounts) ? s.accounts : []).map((a) => settings.publicAccount(a)),
  };
}

function appInfo() {
  const info = settings.getInstanceInfo();
  return {
    version: app.getVersion(),
    build: updater.currentBuild(),
    settings: safeSettingsForUi(),
    info,
    launch: game.getStatus(),
    server: server.getStatus(),
    backups: ai.listBackupsAll(),
    userData: settings.getPaths().userData,
    totalRamMb: Math.floor(os.totalmem() / 1048576),
    logicalCpus: os.cpus().length,
    cpuModel: (os.cpus()[0]?.model || '').replace(/\s+/g, ' ').trim(),
    ai: { busy: ai.isBusy(), cli: ai.findCli(), setup: opencode.status() },
    helper: helper.info(),
    profile: profile.getProfileSync(),
  };
}

function openTarget(kind) {
  const info = settings.getInstanceInfo();
  const map = {
    instance: info.instanceDir,
    mc: info.mcDir,
    mods: path.join(info.instanceDir, 'mods'),
    shaders: path.join(info.instanceDir, 'shaderpacks'),
    resourcepacks: path.join(info.instanceDir, 'resourcepacks'),
    logs: path.join(info.instanceDir, 'logs'),
    crashes: path.join(info.instanceDir, 'crash-reports'),
    config: path.join(info.instanceDir, 'config'),
    backups: path.join(info.instanceDir, 'launcher-backups'),
    saves: path.join(info.instanceDir, 'saves'),
    perf: perf.recordingsDir(),
  };
  const target = map[kind];
  if (!target) throw new Error('Неизвестный путь: ' + kind);
  if (!fs.existsSync(target)) {
    if (kind === 'backups' || kind === 'shaders' || kind === 'resourcepacks' || kind === 'perf') fs.mkdirSync(target, { recursive: true });
    else throw new Error('Папка ещё не создана: ' + target);
  }
  return shell.openPath(target);
}

/** Установлен ли Iris (мод, нужный для шейдеров). */
function irisStatus() {
  try {
    const list = mods.listMods().filter((x) => x && (x.modId === 'iris' || /^iris([-_.]|$)/i.test(x.realName || '')));
    const m = list.find((x) => x.enabled) || list[0];
    if (m) {
      return {
        installed: !!m.enabled,
        disabled: !m.enabled,
        fileName: m.fileName,
        version: m.version || '',
      };
    }
  } catch {}
  return { installed: false, disabled: false, fileName: '', version: '' };
}

/**
 * Реакция на смену аккаунта/ника.
 * mode === 'account' — сменился сам аккаунт (добавление/переключение/удаление): социальный профиль
 * (ID, друзья, чаты, статистика) переключается на данные нового аккаунта.
 * Иначе — просто обновился ник активного аккаунта: сообщаем друзьям новый профиль.
 */
function notifyAccountChanged(mode) {
  try {
    if (!(social.isInitialized && social.isInitialized())) return;
    if (mode === 'account' && typeof social.reloadAccount === 'function') {
      social.reloadAccount();
      try { if (typeof groups.reload === 'function') groups.reload(); } catch {}
      try { if (win && !win.isDestroyed()) win.webContents.send('social:event', { type: 'account' }); } catch {}
    } else if (typeof social.accountChanged === 'function') {
      social.accountChanged();
    }
  } catch (e) { console.error('[social] account:', e && e.message); }
}

function registerIpc() {
  // ---------- Приложение и настройки ----------
  ipcMain.handle('app:info', wrap(async () => appInfo()));

  // Цвета системной полосы окна под выбранную тему оформления
  ipcMain.handle('ui:titlebar', wrap(async (opts) => {
    const o = opts || {};
    const color = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : '#0d1219';
    const symbolColor = /^#[0-9a-f]{6}$/i.test(o.symbolColor || '') ? o.symbolColor : '#cbd5e1';
    if (win && !win.isDestroyed() && process.platform === 'win32') {
      try { win.setTitleBarOverlay({ color, symbolColor, height: 46 }); } catch {}
    }
    return true;
  }));

  ipcMain.handle('settings:update', wrap(async (patch) => {
    // Путь к OpenCode задаёт только загрузчик в main-процессе, не интерфейс
    if (patch && typeof patch === 'object') delete patch.opencodeCli;
    const before = settings.getSettings();
    // Сервер живёт в отдельном процессе на своей сборке: смена выбранной сборки или папки его не останавливает
    const next = settings.updateSettings(patch || {});
    if (patch && patch.nickname !== undefined && before.nickname !== next.nickname && before.activeAccountId === next.activeAccountId) notifyAccountChanged('nick');
    const changedInstance = (patch.mcDir !== undefined && patch.mcDir !== before.mcDir) || (patch.versionId !== undefined && patch.versionId !== before.versionId);
    if (changedInstance) {
      // При смене папки/версии переопределяем ник из TLauncher, если пользователь не задал свой
      if (patch.mcDir !== undefined) {
        const nick = settings.detectNickname(next.mcDir);
        const vid = settings.detectVersionId(next.mcDir);
        settings.updateSettings({ nickname: patch.nickname || nick, versionId: patch.versionId || vid });
      }
      catalog.loadState().projects = {};
      catalog.loadState().hashLookup = {};
      catalog.saveState();
      packs.resetState();
      bus.emit('mods:changed');
    }
    try { updater.onSettingsChanged(); } catch {}
    return appInfo();
  }));

  ipcMain.handle('settings:testProxy', wrap(async (rawUrl) => {
    const url = rawUrl !== undefined && rawUrl !== null && String(rawUrl).trim()
      ? String(rawUrl).trim()
      : settings.getSettings().proxyUrl;
    return proxy.test(url);
  }));

  ipcMain.handle('vpn:state', wrap(async () => vpn.state()));
  ipcMain.handle('vpn:power', wrap(async (on) => vpn.power(!!on)));
  ipcMain.handle('vpn:signinStart', wrap(async (args) => {
    const a = args && typeof args === 'object' ? args : {};
    return vpn.signinStart(a.email, a.password);
  }));
  ipcMain.handle('vpn:signinAnswer', wrap(async (args) => {
    const a = args && typeof args === 'object' ? args : {};
    return vpn.signinAnswer(a.id, a.value);
  }));
  ipcMain.handle('vpn:signinCancel', wrap(async (id) => vpn.signinCancel(id)));
  ipcMain.handle('vpn:removeAccount', wrap(async (id) => vpn.removeAccount(id)));
  ipcMain.handle('vpn:retry', wrap(async () => vpn.retry()));

  // ---------- Скачивание и переименование версий Minecraft ----------
  ipcMain.handle('versions:list', wrap(async (opts) => versions.listDownloadable(opts || {})));
  ipcMain.handle('versions:install', wrap(async (id, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const res = await versions.install(String(id || ''), {
      name: o.name != null ? String(o.name) : undefined,
      onProgress: (p) => send('versions:progress', p),
    });
    send('versions:changed');
    return res;
  }));
  ipcMain.handle('versions:loaderVersions', wrap(async (args) => {
    const a = args || {};
    return loaders.listLoaderVersions(a.mc, a.loader);
  }));
  ipcMain.handle('versions:installLoader', wrap(async (args) => {
    const a = args || {};
    const taskId = String(a.taskId || '');
    const res = await loaders.installLoader(a.mc, a.loader, a.version, {
      taskId,
      name: a.name != null ? String(a.name) : undefined,
      onProgress: (p) => send('versions:progress', p),
    });
    send('versions:changed');
    return res;
  }));
  ipcMain.handle('versions:rename', wrap(async (args) => {
    const a = args || {};
    if (server.isActive() && server.getStatus().activeVersionId === a.oldId) {
      throw new Error('На этой сборке работает сервер. Остановите сервер, чтобы переименовать её.');
    }
    const res = versions.renameVersion(a.oldId, a.newName);
    if (!res.unchanged && res.active) {
      // Активная версия сменила папку: сбрасываем кэши, привязанные к старому пути
      catalog.loadState().projects = {};
      catalog.loadState().hashLookup = {};
      catalog.saveState();
      packs.resetState();
      bus.emit('mods:changed');
    }
    if (!res.unchanged) send('versions:changed');
    return res;
  }));
  ipcMain.handle('versions:delete', wrap(async (id) => {
    if (server.isActive() && server.getStatus().activeVersionId === String(id || '')) {
      throw new Error('На этой сборке работает сервер. Остановите сервер, чтобы удалить её.');
    }
    const res = versions.deleteVersion(String(id || ''));
    if (res.active) {
      // Активная сборка удалена и выбор переключился: сбрасываем кэши и перечитываем моды/паки новой сборки.
      catalog.loadState().projects = {};
      catalog.loadState().hashLookup = {};
      catalog.saveState();
      packs.resetState();
      bus.emit('mods:changed');
    }
    send('versions:changed');
    return res;
  }));

  // ---------- Аккаунты игрока (офлайн и официальные Майкрософт) ----------
  ipcMain.handle('accounts:list', wrap(async () => settings.listAccounts()));
  ipcMain.handle('accounts:add', wrap(async (args) => {
    if (typeof args === 'string') {
      settings.addAccount(args);
    } else {
      const a = args || {};
      settings.addAccount(a.nick || '', { login: a.login || '', password: a.password || '' });
    }
    notifyAccountChanged('account');
    return appInfo();
  }));
  ipcMain.handle('accounts:loginMicrosoft', wrap(async () => {
    // Полный вход: окно Майкрософт → токены → профиль → сохранение аккаунта.
    // Статусы этапов уходят в интерфейс отдельным событием, токены в рендерер не попадают.
    const res = await auth.loginMicrosoft(win, { onStatus: (text) => send('auth:status', { text }) });
    notifyAccountChanged('account');
    return { ...appInfo(), login: { nick: res.nick, created: !!res.created } };
  }));
  ipcMain.handle('accounts:cancelMicrosoft', wrap(async () => auth.cancelLogin()));
  ipcMain.handle('accounts:switch', wrap(async (id) => {
    settings.switchAccount(String(id || ''));
    notifyAccountChanged('account');
    return appInfo();
  }));
  ipcMain.handle('accounts:remove', wrap(async (id) => {
    const rid = String(id || '');
    settings.removeAccount(rid);
    notifyAccountChanged('account');
    try { if (typeof social.forgetAccount === 'function') social.forgetAccount(rid); } catch {}
    return appInfo();
  }));

  // Второе окно лаунчера с отдельным профилем (свой ID и настройки) — для проверки друзей и чата.
  ipcMain.handle('app:openSecond', wrap(async () => {
    const args = [];
    if (!app.isPackaged) args.push(app.getAppPath());
    args.push('--profile=second');
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
    });
    child.unref();
    return { pid: child.pid || 0 };
  }));

  ipcMain.handle('settings:pickJava', wrap(async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите java.exe',
      properties: ['openFile'],
      filters: [{ name: 'Java', extensions: ['exe'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    settings.updateSettings({ javaPath: res.filePaths[0] });
    return { canceled: false, info: appInfo() };
  }));

  ipcMain.handle('settings:pickMcDir', wrap(async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите папку .minecraft',
      properties: ['openDirectory'],
      defaultPath: settings.getSettings().mcDir || undefined,
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const dir = res.filePaths[0];
    if (!fs.existsSync(path.join(dir, 'versions'))) throw new Error('В выбранной папке нет подпапки versions — это не .minecraft');
    const versionId = settings.detectVersionId(dir);
    settings.updateSettings({ mcDir: dir, versionId, nickname: settings.detectNickname(dir), javaPath: '' });
    catalog.loadState().projects = {};
    catalog.loadState().hashLookup = {};
    catalog.saveState();
    packs.resetState();
    bus.emit('mods:changed');
    return { canceled: false, info: appInfo() };
  }));

  // ---------- Перенос из другого лаунчера ----------
  ipcMain.handle('migration:detect', wrap(async () => migrate.detect()));
  ipcMain.handle('migration:transfer', wrap(async (args) => {
    const a = args || {};
    return migrate.transfer(a.sourceId, {
      onProgress: (p) => send('migration:progress', p),
    });
  }));
  ipcMain.handle('migration:delete', wrap(async (args) => {
    const a = args || {};
    return migrate.deleteLauncher(a.sourceId);
  }));

  ipcMain.handle('shell:open', wrap(async (kind) => {
    if (!kind) throw new Error('Не указано, что открыть');
    return openTarget(kind);
  }));

  ipcMain.handle('shell:openExternal', wrap(async (url) => {
    if (!/^https?:\/\//i.test(String(url))) throw new Error('Некорректная ссылка');
    await shell.openExternal(url);
    return true;
  }));

  // ---------- Моды ----------
  ipcMain.handle('mods:list', wrap(async () => mods.listMods()));
  ipcMain.handle('mods:counts', wrap(async () => mods.modCounts()));

  ipcMain.handle('mods:pickFiles', wrap(async () => {
    const info = settings.getInstanceInfo();
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите моды (.jar)',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Моды Minecraft (.jar)', extensions: ['jar'] }],
      defaultPath: info.instanceDir ? path.join(info.instanceDir, 'mods') : undefined,
    });
    return res.canceled ? [] : res.filePaths;
  }));

  ipcMain.handle('mods:pickFolder', wrap(async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите папку с модами',
      properties: ['openDirectory'],
    });
    return res.canceled || !res.filePaths[0] ? [] : [res.filePaths[0]];
  }));

  ipcMain.handle('mods:importPaths', wrap(async (paths) => {
    if (!Array.isArray(paths) || !paths.length) return [];
    const reports = await mods.importPaths(paths);
    catalog.identifyInstalled(true).catch(() => {});
    return reports;
  }));

  ipcMain.handle('mods:importUrls', wrap(async (urls) => {
    const list = Array.isArray(urls) ? urls : [urls];
    const reports = [];
    for (const u of list) {
      if (!u || !String(u).trim()) continue;
      try {
        const r = await catalog.importFromUrl(u);
        reports.push(r);
      } catch (e) {
        reports.push({ status: 'error', source: String(u), reason: e.message });
      }
    }
    catalog.identifyInstalled(true).catch(() => {});
    return reports;
  }));

  ipcMain.handle('mods:toggle', wrap(async (fileName) => mods.toggleMod(fileName)));
  ipcMain.handle('mods:delete', wrap(async (fileName) => {
    const r = await mods.deleteMod(fileName);
    catalog.identifyInstalled(true).catch(() => {});
    return r;
  }));
  ipcMain.handle('mods:deleteAll', wrap(async () => {
    const r = await mods.deleteAllMods();
    catalog.identifyInstalled(true).catch(() => {});
    return r;
  }));

  // ---------- Каталог Modrinth ----------
  // ---------- Готовые сборки (модпаки Modrinth) ----------
  ipcMain.handle('modpacks:search', wrap(async (args) => modpacks.search(args || {})));
  ipcMain.handle('modpacks:versions', wrap(async (id) => modpacks.versionsList(String(id || ''))));
  ipcMain.handle('modpacks:install', wrap(async (args) => {
    const a = args && typeof args === 'object' ? args : {};
    const res = await modpacks.install(a, { onProgress: (p) => send('modpacks:progress', p) });
    send('versions:changed');
    return res;
  }));

  ipcMain.handle('catalog:search', wrap(async (args) => catalog.search(args || {})));
  ipcMain.handle('catalog:details', wrap(async (args) => catalog.itemDetails(args || {})));
  ipcMain.handle('catalog:versions', wrap(async (args) => {
    const a = args || {};
    const id = a.idOrSlug || a.projectId || a.slug || '';
    return catalog.listVersions(id, { kind: a.kind || 'mod', gameVersion: a.gameVersion || '', loader: a.loader || '', source: a.source || '' });
  }));
  ipcMain.handle('catalog:translate', wrap(async (texts) => translate.translateMany(Array.isArray(texts) ? texts : [])));
  ipcMain.handle('catalog:install', wrap(async (args) => {
    const { projectId, slug, title } = args || {};
    const kind = args && args.kind && args.kind !== 'mod' ? packs.normKind(args.kind) : 'mod';
    const source = args && args.source === 'curseforge' ? 'curseforge' : '';
    const picked = { kind: 'mod', source, versionId: args && args.versionId ? String(args.versionId) : '', versionNumber: args && args.versionNumber ? String(args.versionNumber) : '', mc: args && args.mc ? String(args.mc) : '', loader: args && args.loader ? String(args.loader) : '' };
    if (kind === 'mod') return catalog.installProject(projectId, slug || '', title || '', picked);
    let iris = null;
    if (kind === 'shader') {
      try {
        iris = await catalog.ensureIris();
      } catch (e) {
        iris = { installed: false, already: false, error: e.message };
      }
    }
    const res = await catalog.installProject(projectId, slug || '', title || '', { ...picked, kind });
    return { ...res, iris };
  }));

  // ---------- Шейдеры и ресурс-паки ----------
  ipcMain.handle('packs:list', wrap(async (kind) => {
    const k = packs.normKind(kind);
    const data = packs.listPacks(k);
    if (k === 'shader') data.iris = irisStatus();
    return data;
  }));

  ipcMain.handle('packs:pickFiles', wrap(async (kind) => {
    const k = packs.normKind(kind);
    const info = settings.getInstanceInfo();
    const dir = info.instanceDir ? path.join(info.instanceDir, packs.DIRS[k]) : '';
    const res = await dialog.showOpenDialog(win, {
      title: k === 'shader' ? 'Выберите шейдер-паки (.zip)' : 'Выберите ресурс-паки (.zip)',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: k === 'shader' ? 'Шейдер-паки (.zip)' : 'Ресурс-паки (.zip)', extensions: ['zip'] }],
      defaultPath: dir && fs.existsSync(dir) ? dir : undefined,
    });
    return res.canceled ? [] : res.filePaths;
  }));

  ipcMain.handle('packs:importPaths', wrap(async (args) => {
    const paths = Array.isArray(args && args.paths) ? args.paths : [];
    const kind = (args && args.kind) || 'auto';
    if (!paths.length) return { reports: [], iris: null };
    const reports = await packs.importPaths(paths, kind);
    let iris = null;
    if (reports.some((r) => r && r.kind === 'shader' && (r.status === 'added' || r.status === 'replaced'))) {
      try { iris = await catalog.ensureIris(); } catch (e) { iris = { installed: false, already: false, error: e.message }; }
    }
    packs.identify(true).catch(() => {});
    return { reports, iris };
  }));

  ipcMain.handle('packs:importUrls', wrap(async (args) => {
    const list = Array.isArray(args && args.urls) ? args.urls : [args && args.urls];
    const kind = (args && args.kind) || 'auto';
    const reports = [];
    for (const u of list) {
      if (!u || !String(u).trim()) continue;
      try {
        const r = await catalog.importPackFromUrl(kind === 'auto' ? 'auto' : kind, u);
        reports.push(r);
      } catch (e) {
        reports.push({ status: 'error', source: String(u), kind: kind === 'auto' ? undefined : kind, reason: e.message });
      }
    }
    let iris = null;
    if (reports.some((r) => r && r.kind === 'shader' && (r.status === 'added' || r.status === 'replaced'))) {
      try { iris = await catalog.ensureIris(); } catch (e) { iris = { installed: false, already: false, error: e.message }; }
    }
    packs.identify(true).catch(() => {});
    return { reports, iris };
  }));

  ipcMain.handle('packs:toggle', wrap(async (kind, fileName) => {
    const r = await packs.togglePack(kind, fileName);
    packs.identify(true).catch(() => {});
    return r;
  }));

  ipcMain.handle('packs:delete', wrap(async (kind, fileName) => {
    const r = await packs.deletePack(kind, fileName);
    packs.identify(true).catch(() => {});
    return r;
  }));

  ipcMain.handle('packs:activate', wrap(async (kind, fileName) => {
    const k = packs.normKind(kind);
    if (k === 'shader') {
      const r = packs.setActiveShader(fileName);
      return { active: r.active, shaderPack: r.shaderPack };
    }
    const r = packs.setResourcePackEnabled(fileName, true);
    return { enabledInGame: r };
  }));

  ipcMain.handle('packs:deactivate', wrap(async (kind, fileName) => {
    const k = packs.normKind(kind);
    if (k === 'shader') {
      const r = packs.setActiveShader('');
      return { active: '', shaderPack: r.shaderPack };
    }
    const r = packs.setResourcePackEnabled(fileName, false);
    return { enabledInGame: r };
  }));

  ipcMain.handle('packs:irisStatus', wrap(async () => irisStatus()));
  ipcMain.handle('packs:ensureIris', wrap(async () => catalog.ensureIris()));
  ipcMain.handle('packs:builtinShaderInfo', wrap(async () => packs.builtinShaderInfo()));
  ipcMain.handle('packs:installBuiltinShader', wrap(async () => {
    if (!fs.existsSync(packs.BUILTIN_SHADER_PATH)) {
      throw new Error('Встроенный шейдер-пак Kotomarh Shaders не найден — переустановите лаунчер или обновитесь');
    }
    const info = packs.builtinShaderInfo();
    const report = await packs.importFile(packs.BUILTIN_SHADER_PATH, {
      kind: 'shader',
      fileName: info.fileName,
      title: info.title,
      description: info.description,
      source: 'builtin',
    });
    if (!report || report.status === 'error' || report.status === 'skipped') {
      return { ok: false, report, iris: null, activated: false, file: '' };
    }
    let iris = null;
    try { iris = await catalog.ensureIris(); } catch (e) { iris = { installed: false, already: false, error: e.message }; }
    let file = report.file || info.fileName;
    if (/\.disabled$/i.test(file)) {
      try {
        const t = await packs.togglePack('shader', file);
        if (t && t.fileName) file = t.fileName;
      } catch {}
    }
    let activated = false;
    let activateError = '';
    try {
      const r = packs.setActiveShader(file);
      activated = !!r.active;
    } catch (e) {
      activateError = e.message;
    }
    return { ok: true, report, iris, activated, activateError, file };
  }));
  ipcMain.handle('packs:exportBuiltinShader', wrap(async () => {
    if (!fs.existsSync(packs.BUILTIN_SHADER_PATH)) {
      throw new Error('Встроенный шейдер-пак Kotomarh Shaders не найден в файлах лаунчера');
    }
    const info = packs.builtinShaderInfo();
    let downloads = '';
    try { downloads = app.getPath('downloads'); } catch {}
    let fallbackDir = '';
    try { fallbackDir = app.getPath('documents'); } catch {}
    const res = await dialog.showSaveDialog(win, {
      title: 'Скачать Kotomarh Shaders (Iris / OptiFine)',
      defaultPath: path.join(downloads || fallbackDir || '', info.fileName),
      filters: [{ name: 'Шейдер-пак Minecraft (.zip)', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    let dest = res.filePath;
    if (!/\.zip$/i.test(dest)) dest += '.zip';
    fs.copyFileSync(packs.BUILTIN_SHADER_PATH, dest);
    let size = info.size;
    try { size = fs.statSync(dest).size; } catch {}
    return { canceled: false, path: dest, fileName: info.fileName, version: info.version, size };
  }));

  // ---------- Многопоток ----------
  ipcMain.handle('boost:status', wrap(async () => boost.boostStatus()));
  ipcMain.handle('boost:apply', wrap(async () => boost.applyBoost()));
  ipcMain.handle('boost:rollback', wrap(async (id) => boost.rollbackBoost(id)));
  ipcMain.handle('boost:fpsStatus', wrap(async () => boost.readFpsStatus()));
  ipcMain.handle('boost:fpsApply', wrap(async () => boost.applyFpsPreset()));
  ipcMain.handle('boost:fpsRollback', wrap(async (id) => boost.rollbackFpsPreset(id)));

  // ---------- Скины и плащи ----------
  ipcMain.handle('skins:library', wrap(async () => skins.library()));
  ipcMain.handle('skins:status', wrap(async () => ({ csl: skins.cslStatus(), applied: skins.loadLibrary().applied, dir: skins.skinsDir() })));
  ipcMain.handle('skins:generate', wrap(async (args) => skins.generate(args || {})));
  ipcMain.handle('skins:pickFiles', wrap(async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите скин или картинку персонажа (PNG, JPG, WebP)',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Картинки (PNG, JPG, WebP)', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        { name: 'Скин Minecraft (PNG)', extensions: ['png'] },
      ],
      defaultPath: fs.existsSync(skins.skinsDir()) ? skins.skinsDir() : undefined,
    });
    return res.canceled ? [] : res.filePaths;
  }));
  ipcMain.handle('skins:importPaths', wrap(async (paths) => skins.importPaths(Array.isArray(paths) ? paths : [])));
  ipcMain.handle('skins:catalogList', wrap(async (args) => skinsCatalog.list(args || {})));
  ipcMain.handle('skins:catalogFetch', wrap(async (args) => skinsCatalog.fetchSkin(args || {})));
  ipcMain.handle('skins:downloadUrl', wrap(async (url) => skinsCatalog.importFromUrl(url)));
  ipcMain.handle('skins:export', wrap(async (args) => {
    const id = args && typeof args === 'object' ? args.id : args;
    const lib = skins.loadLibrary();
    const item = lib.items.find((x) => x.id === id);
    if (!item) throw new Error('Скин не найден в библиотеке');
    const src = path.join(skins.skinsDir(), item.file);
    if (!fs.existsSync(src)) throw new Error('Файл скина пропал из библиотеки');
    const safe = String(item.name || 'skin').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.png$/i, '').trim().slice(0, 60) || 'skin';
    let pics = '';
    try { pics = app.getPath('pictures'); } catch {}
    const res = await dialog.showSaveDialog(win, {
      title: 'Экспортировать скин',
      defaultPath: path.join(pics || app.getPath('documents'), safe + '.png'),
      filters: [{ name: 'PNG-скин Minecraft', extensions: ['png'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    let dest = res.filePath;
    if (!/\.png$/i.test(dest)) dest += '.png';
    fs.copyFileSync(src, dest);
    return { canceled: false, path: dest, name: item.name };
  }));
  ipcMain.handle('skins:lookup', wrap(async (nick) => skins.lookupNick(nick)));
  ipcMain.handle('skins:apply', wrap(async (args) => {
    const id = args && typeof args === 'object' ? args.id : args;
    const res = skins.applySkin(id, { gameRunning: !!game.getStatus().running });
    res.csl = skins.cslStatus();
    res.profile = profile.onSkinApplied();
    return res;
  }));
  ipcMain.handle('skins:clearApplied', wrap(async () => skins.clearApplied()));
  ipcMain.handle('skins:remove', wrap(async (id) => skins.removeSkin(id)));
  ipcMain.handle('skins:ensureMod', wrap(async () => skins.ensureMod()));
  ipcMain.handle('skins:exportMod', wrap(async () => {
    if (!fs.existsSync(skins.BUNDLED_CSL_PATH)) throw new Error('Встроенный мод CustomSkinLoader не найден в файлах лаунчера');
    const info = skins.modInfo();
    let downloads = '';
    try { downloads = app.getPath('downloads'); } catch {}
    let fallbackDir = '';
    try { fallbackDir = app.getPath('documents'); } catch {}
    const res = await dialog.showSaveDialog(win, {
      title: 'Скачать мод CustomSkinLoader (все версии)',
      defaultPath: path.join(downloads || fallbackDir || '', info.fileName),
      filters: [{ name: 'Мод Minecraft (.jar)', extensions: ['jar'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    let dest = res.filePath;
    if (!/\.jar$/i.test(dest)) dest += '.jar';
    fs.copyFileSync(skins.BUNDLED_CSL_PATH, dest);
    let size = info.size;
    try { size = fs.statSync(dest).size; } catch {}
    return { canceled: false, path: dest, fileName: info.fileName, version: info.version, size };
  }));

  // ---------- Профиль и аватарка ----------
  ipcMain.handle('profile:get', wrap(async () => profile.getProfileSync()));
  ipcMain.handle('profile:pickAvatar', wrap(async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Выберите картинку для аватарки',
      properties: ['openFile'],
      filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true, profile: profile.getProfileSync() };
    return { canceled: false, profile: profile.setAvatarFromFile(res.filePaths[0]) };
  }));
  ipcMain.handle('profile:setAvatarFile', wrap(async (file) => profile.setAvatarFromFile(file)));
  ipcMain.handle('profile:fromSkin', wrap(async () => profile.setAvatarFromSkin()));
  ipcMain.handle('profile:reset', wrap(async () => profile.resetAvatar()));

  // ---------- Друзья ----------
  ipcMain.handle('friends:list', wrap(async () => friends.list()));
  ipcMain.handle('friends:add', wrap(async (args) => {
    if (args && typeof args === 'object') return friends.add(args.nick, { allowOffline: !!args.allowOffline });
    return friends.add(args, {});
  }));
  ipcMain.handle('friends:remove', wrap(async (id) => friends.remove(id)));

  // ---------- Социальная система: друзья по ID, чат, сборки ----------
  ipcMain.handle('social:state', wrap(async () => social.getState()));
  ipcMain.handle('social:setBio', wrap(async (text) => social.setBio(text)));
  ipcMain.handle('social:add', wrap(async (id) => social.addFriend(id)));
  ipcMain.handle('social:remove', wrap(async (id) => social.removeFriend(id)));
  ipcMain.handle('social:send', wrap(async (id, text) => social.sendMessage(id, text)));
  ipcMain.handle('social:read', wrap(async (id) => social.markRead(id)));
  ipcMain.handle('social:getChat', wrap(async (id) => social.getChat(id)));
  ipcMain.handle('social:requestBuild', wrap(async (id) => social.requestBuild(id)));
  ipcMain.handle('social:getBundle', wrap(async (id) => social.getBundle(id)));
  ipcMain.handle('social:checkBuild', wrap(async (id, opts) => social.checkBuild(id, opts || {})));
  ipcMain.handle('social:installBuild', wrap(async (id, opts) => social.installBuild(id, opts || {})));
  ipcMain.handle('social:accountStatus', wrap(async () => social.accountStatus()));
  ipcMain.handle('social:accountLogin', wrap(async (login, password, nick) => social.accountLogin(login, password, nick)));
  ipcMain.handle('social:accountLogout', wrap(async () => social.accountLogout()));
  ipcMain.handle('social:accountQr', wrap(async () => social.accountQr()));

  // ---------- ИИ-помощник ----------
  ipcMain.handle('ai:history', wrap(async () => ai.getHistory()));
  ipcMain.handle('ai:new', wrap(async () => ai.newChat()));
  ipcMain.handle('ai:stop', wrap(async () => ai.stop()));
  ipcMain.handle('ai:send', wrap(async (text) => ai.send(text)));
  ipcMain.handle('ai:openCodeStatus', wrap(async () => opencode.status()));
  ipcMain.handle('ai:downloadOpenCode', wrap(async () => opencode.downloadAndInstall({
    onProgress: (p) => send('ai:setupProgress', p),
  })));

  // ---------- Запуск игры ----------
  ipcMain.handle('launch:start', wrap(async (opts) => {
    // Если выбран скин, перед запуском гарантируем CustomSkinLoader, конфиг и файл скина
    // в папке именно запускаемой сборки (opts.versionId, если запуск другой версии)
    try { await skins.ensureForLaunch(opts && opts.versionId ? String(opts.versionId) : undefined); } catch {}
    return game.launch(opts || {});
  }));
  ipcMain.handle('launch:stop', wrap(async () => game.stopGame()));
  ipcMain.handle('launch:status', wrap(async () => game.getStatus()));

  // ---------- Сервер для друзей ----------
  ipcMain.handle('server:status', wrap(async () => server.getStatus()));
  ipcMain.handle('server:worlds', wrap(async () => server.listWorlds()));
  ipcMain.handle('server:start', wrap(async (opts) => server.start(opts || {})));
  ipcMain.handle('server:stop', wrap(async () => server.stop()));
  ipcMain.handle('server:log', wrap(async () => server.readLog()));

  // ---------- Группы друзей: чат, общие миры и сборки, запуск сервера ----------
  ipcMain.handle('groups:state', wrap(async () => groups.getState()));
  ipcMain.handle('groups:create', wrap(async (name) => groups.createGroup(name)));
  ipcMain.handle('groups:remove', wrap(async (id) => groups.removeGroup(id)));
  ipcMain.handle('groups:setActive', wrap(async (id) => groups.setActive(id)));
  ipcMain.handle('groups:invite', wrap(async (id, friendId) => groups.inviteFriend(id, friendId)));
  ipcMain.handle('groups:respondInvite', wrap(async (gid, accept) => groups.respondInvite(gid, !!accept)));
  ipcMain.handle('groups:send', wrap(async (id, text) => groups.sendChat(id, text)));
  ipcMain.handle('groups:localWorlds', wrap(async () => groups.listLocalWorlds()));
  ipcMain.handle('groups:shareWorld', wrap(async (gid, opts) => groups.shareWorld(gid, opts || {})));
  ipcMain.handle('groups:syncWorld', wrap(async (gid, wid) => groups.syncWorld(gid, wid)));
  ipcMain.handle('groups:startServer', wrap(async (gid, wid, opts) => groups.startGroupServer(gid, wid, opts || {})));
  ipcMain.handle('groups:installMod', wrap(async (gid, wid, opts) => groups.installModToWorld(gid, wid, opts || {})));
  ipcMain.handle('groups:listMods', wrap(async (gid, wid) => groups.listWorldMods(gid, wid)));
  ipcMain.handle('groups:removeMod', wrap(async (gid, wid, fileName) => groups.removeModFromWorld(gid, wid, fileName)));
  ipcMain.handle('groups:removeAllMods', wrap(async (gid, wid) => groups.removeAllModsFromWorld(gid, wid)));

  // ---------- Radmin VPN (подключение друзей в обход CGNAT) ----------
  ipcMain.handle('radmin:scan', wrap(async () => radmin.scan()));
  ipcMain.handle('radmin:open', wrap(async () => {
    const r = radmin.open();
    if (r && r.ok) return r;
    const inst = radmin.findInstall();
    if (inst && inst.dir) {
      const err = await shell.openPath(inst.dir);
      if (!err) return { ok: true, fallback: true };
    }
    throw new Error((r && r.error) || 'Radmin VPN не установлен');
  }));

  // ---------- Аналитика производительности ----------
  ipcMain.handle('perf:status', wrap(async () => perf.getStatus()));
  ipcMain.handle('perf:record:start', wrap(async () => perf.startRecording()));
  ipcMain.handle('perf:record:stop', wrap(async (opts) => perf.stopRecording(opts || {})));
  ipcMain.handle('perf:overlay:set', wrap(async (on) => perf.setOverlay(!!on)));
  ipcMain.handle('perf:list', wrap(async () => perf.listRecordings()));
  ipcMain.handle('perf:get', wrap(async (id) => perf.getRecording(id)));
  ipcMain.handle('perf:delete', wrap(async (id) => perf.deleteRecording(id)));
  ipcMain.handle('perf:overlayInteractive', wrap(async (on) => {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.setIgnoreMouseEvents(!on, { forward: true });
    return true;
  }));

  // ---------- Бэкапы и проверка ----------
  ipcMain.handle('backup:create', wrap(async () => {
    const b = await ai.createBackup('backup', { reason: 'Ручной бэкап из лаунчера' });
    return b;
  }));
  ipcMain.handle('backups:list', wrap(async () => ({ zip: ai.listBackupsAll(), boost: boost.listBackups() })));
  ipcMain.handle('integrity:check', wrap(async () => game.integrityCheck()));

  // ---------- Обновления (GitHub Releases) ----------
  ipcMain.handle('updates:state', wrap(async () => updater.getState()));
  ipcMain.handle('updates:check', wrap(async () => updater.check({ manual: true })));
  ipcMain.handle('updates:download', wrap(async () => updater.download()));
  ipcMain.handle('updates:install', wrap(async () => {
    if (game.getStatus().running) throw new Error('Сначала закройте Minecraft — обновление перезапустит лаунчер.');
    return updater.install();
  }));
  ipcMain.handle('updates:postpone', wrap(async () => updater.postpone()));
}

function setupBus() {
  const forward = [
    'mods:changed', 'packs:identified', 'catalog:progress', 'boost:progress', 'ai:event',
    'launch:event', 'launch:changed', 'social:event', 'server:changed', 'groups:changed',
    'updates:changed', 'vpn:changed',
    'perf:sample', 'perf:state', 'perf:saved',
  ];
  for (const ch of forward) {
    bus.on(ch, (payload) => send(ch, payload === undefined ? null : payload));
  }
  bus.on('mods:changed', () => {
    // Обновляем сопоставление модов и паков с Modrinth в фоне
    catalog.identifyInstalled(true).catch(() => {});
    packs.identify(true).catch(() => {});
  });
  // Оверлей появляется/прячется вслед за состоянием аналитики
  bus.on('perf:state', () => {
    try { syncOverlayWindow(); } catch {}
  });
  bus.on('game:lan', (payload) => { try { social.onLan(payload && payload.port); } catch {} });
  bus.on('launch:changed', () => { try { if (social.isInitialized()) social.syncGame(game.getStatus()); } catch {} });
  // Сервер запущен/остановлен/изменилось число игроков — сообщаем друзьям через presence
  bus.on('server:changed', () => { try { social.syncServer(server.getStatus()); } catch {} try { groups.onServerChanged(server.getStatus()); } catch {} });
  // Автозапись при запуске игры (если включена в настройках аналитики)
  bus.on('launch:changed', () => {
    try {
      const st = game.getStatus();
      const s = settings.getSettings();
      if (st.running && s.perfAutoRecord && !perf.getStatus().recording) {
        perfAutoRecording = true;
        perf.startRecording();
      } else if (!st.running && perfAutoRecording) {
        perfAutoRecording = false;
        // Автозапись завершается вместе с игрой — оверлей тоже убираем
        if (perf.getStatus().recording) perf.stopRecording({ hideOverlay: true });
      }
    } catch {}
  });
}

/* ---------- Оверлей аналитики поверх игры (левый верхний угол экрана) ---------- */

function overlayBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(wa.x + 6), y: Math.round(wa.y + 6), width: 330, height: 178 };
}

function ensureOverlayWindow() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;
  overlayWin = new BrowserWindow({
    ...overlayBounds(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: 'Kotomarh Analytics',
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  try { overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch {}
  overlayWin.setIgnoreMouseEvents(true, { forward: true });
  overlayWin.once('ready-to-show', () => {
    if (overlayWin && !overlayWin.isDestroyed() && perf.getStatus().overlay) {
      overlayWin.setBounds(overlayBounds());
      overlayWin.showInactive();
      overlayWin.setAlwaysOnTop(true, 'screen-saver');
    }
  });
  overlayWin.on('closed', () => { overlayWin = null; });
  overlayWin.webContents.on('render-process-gone', () => {
    // Перерисуем оверлей, если рендерер упал
    try { if (overlayWin && !overlayWin.isDestroyed()) overlayWin.destroy(); } catch {}
    overlayWin = null;
    setTimeout(() => { try { syncOverlayWindow(); } catch {} }, 500);
  });
  overlayWin.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
  return overlayWin;
}

function syncOverlayWindow() {
  let on = false;
  try { on = perf.getStatus().overlay; } catch {}
  if (on) {
    const w = ensureOverlayWindow();
    w.setBounds(overlayBounds());
    w.setAlwaysOnTop(true, 'screen-saver');
    if (!w.isVisible() && !w.webContents.isLoading()) w.showInactive();
  } else if (overlayWin && !overlayWin.isDestroyed()) {
    overlayWin.hide();
    overlayWin.setIgnoreMouseEvents(true, { forward: true });
  }
}

function appIconPath() {
  const candidates = [
    path.join(__dirname, '..', '..', 'build', 'icon.png'),
    path.join(__dirname, '..', '..', 'build', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.png'),
  ];
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) return p; } catch {}
  }
  return undefined;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    backgroundColor: '#08090b',
    title: 'Kotomarh Launcher',
    icon: appIconPath(),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0a0c', symbolColor: '#f1d7d9', height: 46 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) e.preventDefault();
  });
  win.on('closed', () => {
    win = null;
    // Лаунчер закрыт — завершаем запись аналитики и убираем оверлей
    try { perf.shutdown(); } catch {}
    if (overlayWin && !overlayWin.isDestroyed()) {
      try { overlayWin.close(); } catch {}
    }
  });
}

// Идентификатор приложения: Windows группирует окно и иконку на панели задач
if (process.platform === 'win32') app.setAppUserModelId('com.kotomarh.launcher');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    settings.load();
    // Подчищаем «корзину» от удалённых сборок, если прошлый раз файлы были заняты
    try { versions.sweepTrash(); } catch {}
    setupBus();
    registerIpc();
    createWindow();
    try {
      const keepOverlayInCorner = () => {
        if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) overlayWin.setBounds(overlayBounds());
      };
      screen.on('display-metrics-changed', keepOverlayInCorner);
      screen.on('display-added', keepOverlayInCorner);
      screen.on('display-removed', keepOverlayInCorner);
    } catch {}
    // Локальный помощник для ИИ (поиск/установка/включение шейдеров и ресурс-паков)
    helper.start().catch(() => {});
    try { server.init(); } catch {}
    try { social.init(game.getStatus(), server.getStatus()); } catch (e) { console.error('[social] init:', e && e.message); }
    try { groups.init(); } catch (e) { console.error('[groups] init:', e && e.message); }
    try { vpn.init(); } catch (e) { console.error('[vpn] init:', e && e.message); }
    try { updater.init(); } catch (e) { console.error('[updater] init:', e && e.message); }
    setTimeout(() => {
      catalog.identifyInstalled(true).catch(() => {});
      packs.identify(true).catch(() => {});
    }, 1000);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  let shutdownDone = false;
  app.on('before-quit', () => {
    if (shutdownDone) return;
    shutdownDone = true;
    // Сервер не останавливаем: он работает в отдельном процессе и переживает закрытие лаунчера.
    // Просто отцепляемся от него (таймеры опроса), чтобы окно могло закрыться.
    try { server.shutdown(); } catch {}
    // Если ИИ ещё отвечает — аккуратно останавливаем, чтобы не висел процесс
    try {
      if (ai.isBusy()) ai.stop();
    } catch {}
    try { helper.stop(); } catch {}
    try { perf.shutdown(); } catch {}
    try { groups.shutdown(); } catch {}
    try { social.shutdown(); } catch {}
    try { vpn.shutdown(); } catch {}
    try { updater.shutdown(); } catch {}
  });
}
