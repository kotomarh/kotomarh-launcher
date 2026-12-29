'use strict';

/**
 * Перенос данных из других лаунчеров Minecraft:
 *  - поиск установленных лаунчеров в известных папках;
 *  - чтение офлайн- и официальных аккаунтов (без секретов);
 *  - копирование миров (saves) в текущую сборку без перезаписи;
 *  - безопасное удаление папки другого лаунчера в Корзину (только после переноса).
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const NICK_RE = /^[A-Za-z0-9_]{3,16}$/;

let detected = new Map();
let transferred = new Set();
let lastCtx = null;

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function existsDir(p) {
  try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; }
}

function existsFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

function norm(p) {
  try { return path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase(); } catch { return ''; }
}

/** child находится внутри parent (или совпадает с ним). */
function isInside(parent, child) {
  const a = norm(parent);
  const b = norm(child);
  if (!a || !b) return false;
  if (a === b) return true;
  return b.startsWith(a + path.sep.toLowerCase());
}

function listDirs(dir) {
  if (!existsDir(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

function loadSettingsSafe() {
  try { return require('./settings'); } catch { return null; }
}

function buildCtx(opts = {}) {
  const env = Object.assign({}, process.env, opts.env || {});
  let currentMcDir = opts.currentMcDir;
  let currentInstanceDir = opts.currentInstanceDir;
  let currentUserData = opts.currentUserData;
  if (currentMcDir === undefined || currentInstanceDir === undefined || currentUserData === undefined) {
    const s = loadSettingsSafe();
    if (s) {
      try {
        const st = s.getSettings();
        if (currentMcDir === undefined) currentMcDir = st.mcDir || '';
        if (currentInstanceDir === undefined) currentInstanceDir = s.getInstanceInfo().instanceDir || '';
        if (currentUserData === undefined) currentUserData = s.getPaths().userData || '';
      } catch {}
    }
  }
  return {
    env,
    appData: env.APPDATA || '',
    localAppData: env.LOCALAPPDATA || '',
    userProfile: env.USERPROFILE || env.HOME || os.homedir(),
    currentMcDir: currentMcDir || '',
    currentInstanceDir: currentInstanceDir || '',
    currentUserData: currentUserData || '',
    // Для модульных тестов без Electron: не считать эти папки защищёнными data-папками самого лаунчера
    userData: opts.userData || '',
  };
}

/* ---------- Аккаунты ---------- */

function accountDedupe(accounts) {
  const seen = new Set();
  const out = [];
  for (const a of accounts) {
    if (!a || !a.nick) continue;
    const key = `${a.type}|${String(a.nick).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: a.type, nick: a.nick, login: a.login || '' });
  }
  return out;
}

function classifyType(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (!t || t === 'offline' || t === 'free' || t === 'legacy' || t === 'cracked') return 'offline';
  if (t === 'tlauncher' || t === 'mojang' || t === 'msa' || t === 'microsoft' || t === 'premium') return 'microsoft';
  return '';
}

function parseAccountEntries(data) {
  const out = [];
  if (!data) return out;
  let entries = [];
  if (Array.isArray(data)) entries = data;
  else if (Array.isArray(data.accounts)) entries = data.accounts;
  else if (Array.isArray(data.Accounts)) entries = data.Accounts;
  else if (data.accounts && typeof data.accounts === 'object') entries = Object.values(data.accounts);
  else if (data.authenticationDatabase && typeof data.authenticationDatabase === 'object') {
    for (const db of Object.values(data.authenticationDatabase)) {
      if (db && db.profiles && typeof db.profiles === 'object') entries.push(...Object.values(db.profiles));
    }
  }
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const type = classifyType(e.type || e.accountType || (e.legacy ? 'legacy' : ''));
    if (!type) continue;
    const nick = String(
      (type === 'microsoft' && e.profile && e.profile.name)
        ? e.profile.name
        : (e.username || e.displayName || e.nick || (e.profile && e.profile.name) || e.name || '')
    ).trim();
    if (!NICK_RE.test(nick)) continue;
    out.push({ type, nick });
  }
  return accountDedupe(out);
}

function parseTlauncherAccounts(root) {
  const out = [];
  const tprof = readJsonSafe(path.join(root, 'TlauncherProfiles.json')) || readJsonSafe(path.join(root, 'TLauncherProfiles.json'));
  if (tprof && tprof.accounts && typeof tprof.accounts === 'object') {
    for (const acc of Object.values(tprof.accounts)) {
      if (!acc || typeof acc !== 'object') continue;
      const nick = String(acc.username || acc.displayName || '').trim();
      if (!NICK_RE.test(nick)) continue;
      const t = String(acc.type || '').toLowerCase();
      const premium = acc.premiumAccount === true || (
        acc.premiumAccount !== false && !!acc.accessToken && t !== 'free' && t !== 'offline' && t !== 'legacy'
      );
      out.push({ type: premium ? 'microsoft' : 'offline', nick });
    }
  }
  const lacc = readJsonSafe(path.join(root, 'launcher_accounts.json'));
  out.push(...parseAccountEntries(lacc));
  return accountDedupe(out);
}

/** Убирает из имён секретные поля на случай нестандартных форматов. */
function sanitizeAccounts(list) {
  return accountDedupe(list.map((a) => ({ type: a.type, nick: a.nick })));
}

/* ---------- Миры ---------- */

function collectWorldsFromDirs(dirs, ctx) {
  const out = [];
  const seen = new Set();
  for (const item of dirs) {
    const savesDir = item && item.dir;
    const label = (item && item.instance) || '';
    if (!savesDir || !existsDir(savesDir)) continue;
    // Миры собственной активной сборки не считаем «чужими».
    if (ctx.currentInstanceDir && isInside(ctx.currentInstanceDir, savesDir)) continue;
    for (const name of listDirs(savesDir)) {
      const worldDir = path.join(savesDir, name);
      if (!existsFile(path.join(worldDir, 'level.dat'))) continue;
      const key = norm(worldDir);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, path: worldDir, instance: label });
    }
  }
  return out;
}

function versionSavesDirs(root) {
  const out = [];
  const versions = path.join(root, 'versions');
  for (const v of listDirs(versions)) {
    out.push({ dir: path.join(versions, v, 'saves'), instance: v });
  }
  return out;
}

function instanceSavesDirs(instancesDir, variants) {
  const out = [];
  for (const inst of listDirs(instancesDir)) {
    for (const rel of variants) {
      out.push({ dir: path.join(instancesDir, inst, rel, 'saves'), instance: inst });
    }
  }
  return out;
}

/* ---------- Сканирование лаунчеров ---------- */

function makeSource(spec) {
  return {
    id: spec.id,
    title: spec.title,
    root: path.resolve(spec.root),
    deleteRoot: spec.deletable ? path.resolve(spec.root) : '',
    deletable: !!spec.deletable,
    deleteBlockReason: spec.deletable ? '' : (spec.deleteBlockReason || ''),
    accounts: sanitizeAccounts(spec.accounts || []),
    worlds: spec.worlds || [],
  };
}

function scanSharedMinecraft(root, ctx, sources) {
  if (!existsDir(root)) return;
  const tprof = readJsonSafe(path.join(root, 'TlauncherProfiles.json')) || readJsonSafe(path.join(root, 'TLauncherProfiles.json'));
  const lprof = readJsonSafe(path.join(root, 'launcher_profiles.json'));
  const lacc = readJsonSafe(path.join(root, 'launcher_accounts.json'));
  const hasTLauncher = !!tprof || existsFile(path.join(root, 'TLauncher.exe')) || existsFile(path.join(root, 'TLauncher-win7.exe')) || existsFile(path.join(root, 'TLauncher32bit.exe'));
  const hasOfficial = !!lacc || !!lprof;
  if (!hasTLauncher && !hasOfficial) return;
  const worlds = collectWorldsFromDirs(
    [{ dir: path.join(root, 'saves'), instance: '' }, ...versionSavesDirs(root)],
    ctx
  );
  const sharedReason = 'Папка .minecraft общая: в ней лежат данные этого лаунчера и других программ. Удалите TLauncher или официальный лаунчер вручную через «Параметры → Приложения», чтобы не потерять сборку и миры.';
  if (hasTLauncher) {
    const accounts = parseTlauncherAccounts(root);
    if (lacc) {
      for (const a of parseAccountEntries(lacc)) accounts.push(a);
    }
    sources.push(makeSource({
      id: 'tlauncher',
      title: 'TLauncher',
      root,
      deletable: false,
      deleteBlockReason: sharedReason,
      accounts,
      worlds,
    }));
  } else {
    const accounts = [];
    if (lacc) accounts.push(...parseAccountEntries(lacc));
    if (lprof) accounts.push(...parseAccountEntries(lprof));
    sources.push(makeSource({
      id: 'minecraft-launcher',
      title: 'Minecraft Launcher (официальный)',
      root,
      deletable: false,
      deleteBlockReason: sharedReason,
      accounts,
      worlds,
    }));
  }
}

function scanPrismLike(id, title, root, ctx, sources) {
  if (!existsDir(root)) return;
  const accounts = parseAccountEntries(readJsonSafe(path.join(root, 'accounts.json')));
  const instancesDir = path.join(root, 'instances');
  const worlds = collectWorldsFromDirs(instanceSavesDirs(instancesDir, ['minecraft', '.minecraft', '']), ctx);
  sources.push(makeSource({ id, title, root, deletable: true, accounts, worlds }));
}

function scanModrinthApp(root, ctx, sources) {
  if (!existsDir(root)) return;
  const accounts = [];
  for (const f of ['accounts.json', 'profile.json']) {
    const data = readJsonSafe(path.join(root, f));
    if (data) accounts.push(...parseAccountEntries(data));
  }
  const dirs = [];
  for (const sub of ['profiles', 'instances']) {
    const base = path.join(root, sub);
    for (const name of listDirs(base)) {
      dirs.push({ dir: path.join(base, name, 'saves'), instance: name });
      dirs.push({ dir: path.join(base, name, 'minecraft', 'saves'), instance: name });
    }
  }
  const worlds = collectWorldsFromDirs(dirs, ctx);
  sources.push(makeSource({ id: 'modrinth', title: 'Modrinth App', root, deletable: true, accounts, worlds }));
}

function scanCurseForge(root, ctx, sources) {
  if (!existsDir(root)) return;
  const instancesDir = path.join(root, 'minecraft', 'Instances');
  const altInstancesDir = path.join(root, 'Instances');
  const worlds = collectWorldsFromDirs(
    [...instanceSavesDirs(instancesDir, ['']), ...instanceSavesDirs(altInstancesDir, [''])],
    ctx
  );
  const accounts = parseAccountEntries(readJsonSafe(path.join(root, 'accounts.json')));
  sources.push(makeSource({ id: 'curseforge', title: 'CurseForge', root, deletable: true, accounts, worlds }));
}

function scanATLauncher(root, ctx, sources) {
  if (!existsDir(root)) return;
  const worlds = collectWorldsFromDirs(instanceSavesDirs(path.join(root, 'instances'), ['', '.minecraft', 'minecraft']), ctx);
  const accounts = [];
  for (const f of ['accounts.json', 'account.json']) {
    const data = readJsonSafe(path.join(root, f));
    if (data) accounts.push(...parseAccountEntries(data));
  }
  sources.push(makeSource({ id: 'atlauncher', title: 'ATLauncher', root, deletable: true, accounts, worlds }));
}

function scanHmcl(root, ctx, sources) {
  if (!existsDir(root)) return;
  const accounts = [];
  for (const f of ['.hmcl.json', 'accounts.json', 'hmcl.json']) {
    const data = readJsonSafe(path.join(root, f));
    if (data) accounts.push(...parseAccountEntries(data));
  }
  const worlds = collectWorldsFromDirs(
    [{ dir: path.join(root, '.minecraft', 'saves'), instance: '' }, { dir: path.join(root, 'saves'), instance: '' }],
    ctx
  );
  sources.push(makeSource({ id: 'hmcl', title: 'HMCL', root, deletable: true, accounts, worlds }));
}

function scanGdLauncher(root, ctx, sources) {
  if (!existsDir(root)) return;
  const accounts = parseAccountEntries(readJsonSafe(path.join(root, 'accounts.json')));
  const dirs = instanceSavesDirs(path.join(root, 'instances'), ['', '.minecraft', 'minecraft']);
  const worlds = collectWorldsFromDirs(dirs, ctx);
  sources.push(makeSource({ id: 'gdlauncher', title: 'GDLauncher', root, deletable: true, accounts, worlds }));
}

/**
 * Ищет установленные другие лаунчеры в известных папках и возвращает список
 * с аккаунтами и мирами. Ничего не изменяет на диске.
 */
function detect(opts = {}) {
  const ctx = buildCtx(opts);
  lastCtx = ctx;
  detected = new Map();
  transferred = new Set();
  const sources = [];
  const seenRoots = new Set();
  const push = (s) => {
    if (!s) return;
    const key = `${s.id}|${norm(s.root)}`;
    if (seenRoots.has(key)) return;
    seenRoots.add(key);
    sources.push(s);
  };
  const A = ctx.appData;
  const U = ctx.userProfile;
  if (!A || !U) return [];

  scanSharedMinecraft(path.join(A, '.minecraft'), ctx, { push });
  const tmp = { push: (s) => push(s) };
  scanPrismLike('prism', 'PrismLauncher', path.join(A, 'PrismLauncher'), ctx, tmp);
  scanPrismLike('multimc', 'MultiMC', path.join(A, 'MultiMC'), ctx, tmp);
  scanModrinthApp(path.join(A, 'ModrinthApp'), ctx, tmp);
  scanCurseForge(path.join(U, 'curseforge'), ctx, tmp);
  scanATLauncher(path.join(A, 'ATLauncher'), ctx, tmp);
  for (const root of [path.join(A, '.hmcl'), path.join(U, '.hmcl')]) scanHmcl(root, ctx, tmp);
  for (const root of [path.join(A, 'gdlauncher'), path.join(U, 'gdlauncher')]) scanGdLauncher(root, ctx, tmp);

  for (const s of sources) detected.set(s.id, s);
  return sources;
}

/* ---------- Перенос ---------- */

function safeWorldFolderName(name) {
  let n = String(name || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!n) n = 'world';
  return n.slice(0, 120);
}

function uniqueWorldName(savesDir, base) {
  const safe = safeWorldFolderName(base);
  if (!fs.existsSync(path.join(savesDir, safe))) return safe;
  for (let i = 1; i < 1000; i++) {
    const candidate = `${safe} (перенос ${i})`;
    if (!fs.existsSync(path.join(savesDir, candidate))) return candidate;
  }
  return `${safe} (перенос ${Date.now()})`;
}

async function transfer(sourceId, opts = {}) {
  const src = detected.get(String(sourceId || ''));
  if (!src) throw new Error('Лаунчер не найден. Нажмите «Искать лаунчеры» ещё раз.');
  const settings = loadSettingsSafe();
  if (!settings) throw new Error('Настройки лаунчера недоступны');
  const info = settings.getInstanceInfo();
  const targetDir = info.instanceDir && fs.existsSync(info.instanceDir) ? info.instanceDir : (info.mcDir || '');
  if (!targetDir || !existsDir(targetDir)) {
    throw new Error('Сборка Minecraft не найдена. Сначала выберите папку .minecraft и версию в настройках.');
  }
  const targetSaves = path.join(targetDir, 'saves');
  const report = {
    source: { id: src.id, title: src.title, root: src.root, deletable: src.deletable, deleteBlockReason: src.deleteBlockReason || '' },
    targetDir,
    accounts: { added: [], skipped: [], official: [] },
    worlds: { copied: [], skipped: [] },
    warnings: [],
  };
  const progress = (p) => { try { if (typeof opts.onProgress === 'function') opts.onProgress(p); } catch {} };
  progress({ stage: 'start', text: `Переношу данные из ${src.title}…` });

  // 1. Аккаунты: офлайн-ники добавляем, официальные — только показываем (токены другого лаунчера не переносим).
  const officialSeen = new Set();
  for (const a of src.accounts || []) {
    if (a.type === 'microsoft') {
      const key = a.nick.toLowerCase();
      if (!officialSeen.has(key)) {
        officialSeen.add(key);
        report.accounts.official.push({ nick: a.nick });
      }
      continue;
    }
    progress({ stage: 'account', text: `Переношу аккаунт «${a.nick}»…` });
    try {
      const res = typeof settings.importOfflineAccount === 'function'
        ? settings.importOfflineAccount(a.nick)
        : { added: false, reason: 'unsupported' };
      if (res && res.added) report.accounts.added.push({ nick: res.nick || a.nick, id: res.id || '' });
      else {
        const reason = res && res.reason === 'exists' ? 'уже есть в лаунчере'
          : res && res.reason === 'limit' ? 'достигнут лимит 20 аккаунтов'
            : res && res.reason === 'invalid' ? 'некорректный ник' : 'не удалось добавить';
        report.accounts.skipped.push({ nick: a.nick, reason });
      }
    } catch (e) {
      report.accounts.skipped.push({ nick: a.nick, reason: (e && e.message) || 'ошибка' });
    }
  }

  // 2. Миры: копируем каждую папку мира в saves текущей сборки, не перезаписывая существующие.
  try { fs.mkdirSync(targetSaves, { recursive: true }); } catch (e) {
    throw new Error('Не удалось создать папку сохранений: ' + ((e && e.message) || String(e)));
  }
  const worlds = Array.isArray(src.worlds) ? src.worlds : [];
  for (let i = 0; i < worlds.length; i++) {
    const w = worlds[i];
    const srcPath = w.path;
    progress({ stage: 'world', index: i + 1, total: worlds.length, name: w.name, text: `Копирую мир «${w.name}»${w.instance ? ` (${w.instance})` : ''}…` });
    if (!srcPath || !existsDir(srcPath)) {
      report.worlds.skipped.push({ name: w.name, reason: 'папка мира не найдена' });
      continue;
    }
    // Мир из той же папки, куда копируем (например, сборка лежит в общем .minecraft) — не дублируем.
    if (isInside(targetSaves, srcPath) || isInside(path.join(targetDir, 'saves'), srcPath)) {
      report.worlds.skipped.push({ name: w.name, reason: 'это мир текущей сборки' });
      continue;
    }
    const destName = uniqueWorldName(targetSaves, w.name);
    const destPath = path.join(targetSaves, destName);
    const tempPath = `${destPath}.importing-${Date.now().toString(36)}-${i}`;
    try {
      await fsp.cp(srcPath, tempPath, { recursive: true, force: false, errorOnExist: true });
      // Имя Dest уже уникально; на всякий случай проверяем ещё раз перед переименованием.
      if (fs.existsSync(destPath)) throw new Error('папка с таким именем уже появилась');
      await fsp.rename(tempPath, destPath);
      report.worlds.copied.push({ name: w.name, toName: destName, instance: w.instance || '' });
    } catch (e) {
      try { await fsp.rm(tempPath, { recursive: true, force: true }); } catch {}
      const reason = (e && e.message) || String(e);
      report.worlds.skipped.push({ name: w.name, reason });
      report.warnings.push(`Мир «${w.name}» не перенесён: ${reason}`);
    }
  }

  transferred.add(src.id);
  progress({ stage: 'done', text: 'Перенос завершён' });
  return report;
}

/* ---------- Удаление другого лаунчера ---------- */

function validateDeleteRoot(root, ctx) {
  if (!root) throw new Error('У этого лаунчера нет отдельной папки для безопасного удаления.');
  const resolved = path.resolve(root);
  if (!existsDir(resolved)) throw new Error('Папка другого лаунчера уже не найдена — возможно, он уже удалён.');
  if (path.parse(resolved).root === resolved) throw new Error('Нельзя удалить корень диска.');
  const protectedDirs = [
    ctx.appData, ctx.localAppData, ctx.userProfile,
    ctx.currentMcDir, ctx.currentInstanceDir, ctx.currentUserData, ctx.userData,
    process.env.SystemRoot || 'C:\\Windows', 'C:\\Windows',
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'C:\\ProgramData',
  ].filter(Boolean);
  for (const p of protectedDirs) {
    if (isInside(resolved, p)) {
      throw new Error('Нельзя удалить эту папку: в ней находятся важные данные Windows, этого лаунчера или общие файлы. Удалите другой лаунчер вручную.');
    }
  }
  const insideBases = [ctx.appData, ctx.localAppData, ctx.userProfile].filter(Boolean);
  if (!insideBases.some((base) => isInside(base, resolved))) {
    throw new Error('Нельзя удалить папку за пределами папок пользователя.');
  }
  // Нельзя удалять папку, внутри которой лежит текущая .minecraft или настройки этого лаунчера.
  if (ctx.currentMcDir && (isInside(resolved, ctx.currentMcDir) || isInside(ctx.currentMcDir, resolved))) {
    throw new Error('Нельзя удалить папку, связанную с текущей .minecraft этого лаунчера.');
  }
  if (ctx.currentUserData && (isInside(resolved, ctx.currentUserData) || isInside(ctx.currentUserData, resolved))) {
    throw new Error('Нельзя удалить папку с настройками этого лаунчера.');
  }
  return resolved;
}

async function deleteLauncher(sourceId) {
  const id = String(sourceId || '');
  const src = detected.get(id);
  if (!src) throw new Error('Лаунчер не найден. Нажмите «Искать лаунчеры» ещё раз.');
  if (!transferred.has(id)) throw new Error('Сначала перенесите аккаунты и миры, а уже потом удаляйте другой лаунчер.');
  if (!src.deletable) throw new Error(src.deleteBlockReason || 'Этот лаунчер нельзя удалить автоматически — удалите его вручную.');
  const ctx = lastCtx || buildCtx({});
  const root = validateDeleteRoot(src.deleteRoot || src.root, ctx);
  let shell;
  try { ({ shell } = require('electron')); } catch { shell = null; }
  if (!shell || typeof shell.trashItem !== 'function') throw new Error('Не удалось открыть Корзину Windows.');
  try {
    await shell.trashItem(root);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    throw new Error(`Не удалось переместить папку «${src.title}» в корзину: ${msg}. Закройте лаунчер и повторите или удалите его вручную.`);
  }
  transferred.delete(id);
  src.deletable = false;
  src.deleteBlockReason = 'Удалён';
  return { ok: true, id, title: src.title, root };
}

function resetForTests() {
  detected = new Map();
  transferred = new Set();
  lastCtx = null;
}

module.exports = {
  detect,
  transfer,
  deleteLauncher,
  // для тестов/переиспользования
  _internal: { validateDeleteRoot, uniqueWorldName, safeWorldFolderName, parseAccountEntries, parseTlauncherAccounts, collectWorldsFromDirs, resetForTests, isInside },
};
