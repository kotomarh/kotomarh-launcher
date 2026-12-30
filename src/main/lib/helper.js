'use strict';

/**
 * Локальный HTTP-помощник для ИИ-ассистента (только 127.0.0.1 + токен).
 * Позволяет ИИ искать, ставить и включать шейдеры и ресурс-паки через тот же код лаунчера,
 * что и кнопки интерфейса. CLI-обёртка: kotomarh-packs.js / kotomarh-packs.cmd в userData.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const settings = require('./settings');
const packs = require('./packs');
const catalog = require('./catalog');
const mods = require('./mods');
const boost = require('./boost');
const { writeJson } = require('./util');

let server = null;
let port = 0;
let token = '';
let nodePath = '';

function helperPaths() {
  const dir = settings.getPaths().userData;
  return {
    dir,
    helperFile: path.join(dir, 'helper.json'),
    tokenFile: path.join(dir, 'helper-token.txt'),
    script: path.join(dir, 'kotomarh-packs.js'),
    cmd: path.join(dir, 'kotomarh-packs.cmd'),
  };
}

function findNode() {
  const cands = [];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir) cands.push(path.join(dir, 'node.exe'));
  }
  cands.push(
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe') : '',
    process.env.NVM_SYMLINK ? path.join(process.env.NVM_SYMLINK, 'node.exe') : ''
  );
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {}
  }
  return '';
}

function cmdSource() {
  const p = helperPaths();
  const lines = ['@echo off', 'chcp 65001 >nul', 'setlocal'];
  if (nodePath) {
    lines.push('if exist "' + nodePath + '" (');
    lines.push('  "' + nodePath + '" "' + p.script + '" %*');
    lines.push(') else (');
    lines.push('  set "ELECTRON_RUN_AS_NODE=1"');
    lines.push('  "' + process.execPath + '" "' + p.script + '" %*');
    lines.push(')');
  } else {
    lines.push('set "ELECTRON_RUN_AS_NODE=1"');
    lines.push('"' + process.execPath + '" "' + p.script + '" %*');
  }
  lines.push('exit /b %ERRORLEVEL%');
  return lines.join('\r\n') + '\r\n';
}

async function start() {
  if (server) return;
  const p = helperPaths();
  let tk = '';
  try { tk = fs.readFileSync(p.tokenFile, 'utf8').trim(); } catch {}
  if (!/^[a-f0-9]{32,}$/.test(tk)) {
    tk = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(p.tokenFile, tk, 'utf8');
  }
  token = tk;
  try {
    await fsp.copyFile(path.join(__dirname, 'packs-cli.js'), p.script);
  } catch {}
  nodePath = findNode();
  try { fs.writeFileSync(p.cmd, cmdSource(), 'ascii'); } catch {}
  server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      try { sendJson(res, 500, { error: e && e.message ? e.message : String(e) }); } catch {}
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  writeJson(p.helperFile, { port, token });
}

function stop() {
  if (server) {
    try { server.close(); } catch {}
    server = null;
  }
}

function info() {
  const p = helperPaths();
  return { running: !!server, port, node: nodePath, script: p.script, cmd: p.cmd };
}

// ---------- Данные ----------

function irisInfo() {
  try {
    const list = mods.listMods().filter((x) => x && (x.modId === 'iris' || /^iris([-_.]|$)/i.test(x.realName || '')));
    const m = list.find((x) => x.enabled) || list[0];
    if (m) return { installed: !!m.enabled, disabled: !m.enabled, fileName: m.fileName, version: m.version || '' };
  } catch {}
  return { installed: false, disabled: false, fileName: '', version: '' };
}

function installedSummary(kind) {
  let list = [];
  try { list = packs.listPacks(kind).items; } catch { return []; }
  return list.map((m) => ({
    fileName: m.fileName,
    realName: m.realName,
    name: m.name,
    version: m.version || '',
    enabled: m.enabled,
    active: !!m.active,
    inGame: !!m.inGame,
    compat: m.compat,
    projectId: m.projectId || '',
    slug: m.slug || '',
  }));
}

function multithreadInfo() {
  try {
    const inst = settings.getInstanceInfo();
    if (!inst.instanceDir) {
      return { installed: false, enabled: false, jarExists: false, configExists: false, version: '', threads: 0, sourceVersion: boost.AGENT_VERSION, path: 'kotomarh/' + boost.AGENT_DEST, configPath: 'kotomarh/multithread.json' };
    }
    const st = boost.readAgentState(inst.instanceDir);
    return {
      installed: !!(st.jarExists && st.configExists),
      enabled: !!st.enabled,
      jarExists: !!st.jarExists,
      configExists: !!st.configExists,
      version: st.version || '',
      threads: st.threads || 0,
      sourceVersion: boost.AGENT_VERSION,
      path: 'kotomarh/' + boost.AGENT_DEST,
      configPath: 'kotomarh/multithread.json',
      note: 'Наш мод — Java-агент: лаунчер подключает его через -javaagent, в mods/ его класть не нужно. Строка в F3 появляется при следующем запуске игры.',
    };
  } catch (e) {
    return { installed: false, enabled: false, error: (e && e.message) || String(e) };
  }
}

function statePayload() {
  const inst = settings.getInstanceInfo();
  const sh = packs.listPacks('shader');
  const rp = packs.listPacks('resourcepack');
  return {
    mcVersion: inst.mcVersion,
    loader: inst.loader,
    loaderVersion: inst.loaderVersion,
    instanceDir: inst.instanceDir,
    multithread: multithreadInfo(),
    iris: irisInfo(),
    shader: { active: sh.activeShader, shaderPack: sh.shaderPack, shaderEnabled: sh.shaderEnabled },
    resourcepack: { enabledInGame: rp.enabledInGame, incompatibleInGame: rp.incompatibleInGame },
    installed: { shader: installedSummary('shader'), resourcepack: installedSummary('resourcepack') },
    dirs: { shader: sh.dir, resourcepack: rp.dir },
  };
}

function listPayload(kind) {
  const sh = packs.listPacks('shader');
  const rp = packs.listPacks('resourcepack');
  const out = {
    installed: { shader: installedSummary('shader'), resourcepack: installedSummary('resourcepack') },
    shader: { active: sh.activeShader, shaderPack: sh.shaderPack, shaderEnabled: sh.shaderEnabled },
    resourcepack: { enabledInGame: rp.enabledInGame },
    dirs: { shader: sh.dir, resourcepack: rp.dir },
    iris: irisInfo(),
  };
  if (kind) out.kind = kind;
  return out;
}

// ---------- HTTP ----------

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('Некорректный JSON в запросе'));
      }
    });
    req.on('error', reject);
  });
}

const OFF_RE = /^(none|off|нет|выкл|выключить|снять)$/i;

async function handle(req, res) {
  try {
    if (!token || req.headers['x-kotomarh-token'] !== token) {
      return sendJson(res, 401, { error: 'Неверный или отсутствующий токен помощника' });
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const q = u.searchParams;

    if (req.method === 'GET' && u.pathname === '/state') {
      return sendJson(res, 200, statePayload());
    }
    if (req.method === 'GET' && u.pathname === '/list') {
      const kind = q.get('kind') ? packs.normKind(q.get('kind')) : '';
      return sendJson(res, 200, listPayload(kind));
    }
    if (req.method === 'GET' && u.pathname === '/search') {
      const kind = packs.normKind(q.get('kind') || 'shader');
      const categories = String(q.get('categories') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const r = await catalog.search({
        kind,
        query: q.get('q') || '',
        limit: Math.min(20, Math.max(1, Number(q.get('limit')) || 10)),
        sort: q.get('sort') || 'relevance',
        categories,
      });
      return sendJson(res, 200, {
        kind,
        total: r.total,
        mc: r.context.mc,
        hits: r.hits.map((h) => ({
          slug: h.slug,
          projectId: h.projectId,
          title: h.title,
          author: h.author,
          downloads: h.downloads,
          categories: h.categories,
          description: h.description,
          installed: h.installed,
        })),
      });
    }

    if (req.method === 'POST') {
      const body = await readBody(req);

      if (u.pathname === '/install') {
        const want = body.kind ? packs.normKind(body.kind) : '';
        let ref = String(body.ref || body.slug || body.projectId || '').trim();
        if (!ref) throw new Error('Не указан slug или projectId');
        if (/modrinth\.com/i.test(ref)) {
          const m = ref.match(/\/(?:shader|resourcepack|project)\/([^/?#]+)/);
          if (!m) throw new Error('Не похоже на ссылку Modrinth на шейдер или ресурс-пак');
          ref = m[1];
        }
        const proj = await catalog.getProject(ref);
        const realKind = proj.project_type === 'shader' ? 'shader' : proj.project_type === 'resourcepack' ? 'resourcepack' : '';
        if (!realKind) {
          throw new Error(`«${proj.title}» — не шейдер и не ресурс-пак (тип: ${proj.project_type || '?'}). Моды ставятся через раздел «Моды»/«Каталог модов».`);
        }
        if (want && want !== realKind) {
          throw new Error(`«${proj.title}» — это ${realKind === 'shader' ? 'шейдер-пак' : 'ресурс-пак'}, а не ${want === 'shader' ? 'шейдер-пак' : 'ресурс-пак'}`);
        }
        const r = await catalog.installProject(proj.id, proj.slug, proj.title, { kind: realKind });
        let iris = null;
        if (realKind === 'shader') {
          try { iris = await catalog.ensureIris(); } catch (e) { r.warnings.push('Iris не установлен: ' + e.message); }
        }
        const first = r.installed.find((x) => x.projectId === proj.id);
        const file = first?.fileName || packs.getInstalledByProject(realKind, proj.id)?.fileName || '';
        const next = [];
        if (file) next.push(realKind === 'shader' ? `activate shader "${file}"` : `activate resourcepack "${file}"`);
        return sendJson(res, 200, { ...r, kind: realKind, dirs: packs.DIRS, iris, file, next });
      }

      if (u.pathname === '/iris') {
        const r = await catalog.ensureIris();
        return sendJson(res, 200, r);
      }

      // Наш мод Kotomarh Multithread: это Java-агент в kotomarh/, а не мод в mods/.
      if (u.pathname === '/multithread') {
        const action = String(body.action || 'install').toLowerCase();
        const inst = settings.getInstanceInfo();
        if (!inst.instanceDir) throw new Error('Не выбрана сборка Minecraft');
        if (action === 'status') return sendJson(res, 200, { ok: true, multithread: multithreadInfo() });
        if (action === 'install') {
          const st = boost.installOwnMod({ threads: body.threads });
          return sendJson(res, 200, { ok: true, action, multithread: multithreadInfo(), state: st });
        }
        if (action === 'enable' || action === 'disable') {
          const st = boost.setOwnModEnabled(action === 'enable');
          return sendJson(res, 200, { ok: true, action, multithread: multithreadInfo(), state: st });
        }
        throw new Error('Неизвестное действие для multithread: ' + action + ' (можно: install, enable, disable, status)');
      }

      if (u.pathname === '/activate' || u.pathname === '/deactivate') {
        const kind = packs.normKind(body.kind || 'shader');
        const ref = String(body.ref || '').trim();
        const on = u.pathname === '/activate' && !OFF_RE.test(ref);
        if (kind === 'shader') {
          if (!on) {
            const r = packs.setActiveShader('');
            return sendJson(res, 200, { active: '', shaderPack: r.shaderPack });
          }
          if (!ref) throw new Error('Укажите имя файла или slug шейдер-пака');
          const item = packs.findInstalled('shader', ref);
          if (!item) throw new Error(`Шейдер-пак «${ref}» не найден среди установленных. Сначала: install shader <slug>`);
          if (!item.enabled) throw new Error(`Шейдер-пак ${item.fileName} выключен в лаунчере — выберите включённый или включите его`);
          const r = packs.setActiveShader(item.realName);
          return sendJson(res, 200, { active: r.active, shaderPack: r.shaderPack, fileName: item.fileName });
        }
        if (!ref) throw new Error('Укажите имя файла или slug ресурс-пака');
        const item = packs.findInstalled('resourcepack', ref);
        if (!item) throw new Error(`Ресурс-пак «${ref}» не найден среди установленных. Сначала: install resourcepack <slug>`);
        if (on && !item.enabled) throw new Error(`Ресурс-пак ${item.fileName} выключен в лаунчере — включите его или выберите включённый`);
        let note = '';
        if (on && item.compat === false) note = 'Пак сделан для другого формата — добавлен в incompatibleResourcePacks, Minecraft покажет предупреждение о несовместимости.';
        const list = packs.setResourcePackEnabled(item.realName, on);
        return sendJson(res, 200, { enabledInGame: list, note, fileName: item.fileName });
      }

      if (u.pathname === '/toggle') {
        const kind = packs.normKind(body.kind || 'shader');
        const ref = String(body.ref || '').trim();
        const item = packs.findInstalled(kind, ref);
        if (!item) throw new Error(`Пак «${ref}» не найден среди установленных`);
        const want = body.enabled === undefined ? !item.enabled : !!body.enabled;
        let r = { fileName: item.fileName, enabled: item.enabled, realName: item.realName };
        if (want !== item.enabled) r = await packs.togglePack(kind, item.fileName);
        return sendJson(res, 200, { ok: true, ...r });
      }

      if (u.pathname === '/remove') {
        const kind = packs.normKind(body.kind || 'shader');
        const ref = String(body.ref || '').trim();
        const item = packs.findInstalled(kind, ref);
        if (!item) throw new Error(`Пак «${ref}» не найден среди установленных`);
        await packs.deletePack(kind, item.fileName);
        return sendJson(res, 200, { ok: true, fileName: item.fileName });
      }
    }

    return sendJson(res, 404, { error: 'Неизвестный маршрут помощника' });
  } catch (e) {
    return sendJson(res, 400, { error: e && e.message ? e.message : String(e) });
  }
}

module.exports = { start, stop, info };
