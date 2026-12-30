'use strict';

// Встроенный VPN только для лаунчера: запускает открытое ядро Arman VPN
// (arman-vpn-core) с отдельной папкой данных и локальным прокси на 127.0.0.1.
// Системный прокси и TUN никогда не включаются — трафик других программ не
// затрагивается, через VPN идут только запросы самого лаунчера.

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');
const bus = require('./bus');

const DEFAULT_PROXY_PORT = 10810;
const POLL_MS = 1000;
const READY_TIMEOUT_MS = 20000;

const SIGNIN_ERRORS = {
  no_account: 'Аккаунт Firefox с таким email не найден',
  wrong_password: 'Неверный пароль Firefox Account',
  no_password: 'У аккаунта нет пароля (вход через Google/Apple). Используйте Firefox Account с паролем',
  too_many_attempts: 'Слишком много попыток. Подождите немного и попробуйте снова',
  unblock_code_rejected: 'Неверный код подтверждения входа',
  wrong_code: 'Неверный код из письма',
  wrong_totp: 'Неверный код из приложения-аутентификатора',
  too_many_codes: 'Слишком много неверных кодов. Начните вход заново',
  timed_out: 'Время входа истекло. Начните заново',
  network: 'Не удалось связаться с Mozilla. Проверьте интернет',
  dns: 'Не удалось проверить DNS. Проверьте интернет',
  blocked: 'Проверка Mozilla заблокировала вход. Попробуйте позже',
  token_blocked: 'Mozilla отклонила вход. Попробуйте позже',
};

let ctx = {
  inited: false,
  corePath: '',
  dataDir: '',
  configPath: '',
  statePath: '',
  child: null,
  proxyPort: 0,
  dashboardPort: 0,
  ready: false,
  starting: null,
  desiredOn: false,
  powered: false,
  phase: 'off',
  message: '',
  code: '',
  status: null,
  accounts: [],
  traffic: null,
  activeSignin: null,
  signinNotice: '',
  lastError: '',
  logs: [],
  pollTimer: null,
  polling: false,
  exitHandled: false,
  shutdownFlag: false,
};

function emit() {
  try { bus.emit('vpn:changed', getState()); } catch {}
}

function log(line) {
  const s = String(line || '').trim();
  if (!s) return;
  ctx.logs.push(s.slice(0, 500));
  if (ctx.logs.length > 40) ctx.logs.shift();
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file, data) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function appUserData() {
  try {
    const settings = require('./settings');
    const p = settings.getPaths();
    if (p && p.userData) return p.userData;
  } catch {}
  try {
    const { app } = require('electron');
    if (app && app.getPath) return app.getPath('userData');
  } catch {}
  return path.join(process.cwd(), 'kotomarh-data');
}

function resolveCorePath() {
  const exe = process.platform === 'win32' ? 'arman-vpn-core.exe' : 'arman-vpn-core';
  const candidates = [];
  if (process.env.KOTOMARH_VPN_CORE) candidates.push(process.env.KOTOMARH_VPN_CORE);
  try {
    const { app } = require('electron');
    if (app && app.isPackaged && process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'vpn', exe));
    }
  } catch {}
  candidates.push(path.join(__dirname, '..', '..', '..', 'vendor', exe));
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    if (local) candidates.push(path.join(local, 'Programs', 'Arman VPN', 'core', 'arman-vpn-core.exe'));
  }
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c; } catch {}
  }
  return '';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function buildConfig(proxyPort, dashPort) {
  const existing = readJson(ctx.configPath) || {};
  const cfg = existing && typeof existing === 'object' ? existing : {};
  if (!cfg.version) cfg.version = 2;

  const proxy = cfg.proxy && typeof cfg.proxy === 'object' ? cfg.proxy : {};
  cfg.proxy = {
    ...proxy,
    listen: `127.0.0.1:${proxyPort}`,
    transport: proxy.transport || 'h2',
    ip_version: proxy.ip_version || 'auto',
    upstream_connections: proxy.upstream_connections || 1,
    max_connections: proxy.max_connections || 256,
    idle_sleep: proxy.idle_sleep || '15m0s',
  };

  const accounts = cfg.accounts && typeof cfg.accounts === 'object' ? cfg.accounts : {};
  cfg.accounts = {
    switch_threshold_percent: accounts.switch_threshold_percent || 95,
    order: Array.isArray(accounts.order) ? accounts.order : [],
  };

  cfg.dashboard = {
    ...(cfg.dashboard && typeof cfg.dashboard === 'object' ? cfg.dashboard : {}),
    enabled: true,
    listen: `127.0.0.1:${dashPort}`,
  };

  const network = cfg.network && typeof cfg.network === 'object' ? cfg.network : {};
  cfg.network = {
    api_relay_enabled: network.api_relay_enabled !== false,
    shared_relay_enabled: network.shared_relay_enabled !== false,
    api_relay_ech: network.api_relay_ech || 'on',
    guardian_endpoint: network.guardian_endpoint || 'https://vpn.mozilla.org',
    hello_split: network.hello_split || 'auto',
    ...network,
    warp_enabled: false,
    warp_always: false,
  };

  cfg.system_proxy = {
    ...(cfg.system_proxy && typeof cfg.system_proxy === 'object' ? cfg.system_proxy : {}),
    mode: 'clear', // никогда не трогаем системный прокси и не поднимаем TUN
  };
  cfg.routing = {
    ...(cfg.routing && typeof cfg.routing === 'object' ? cfg.routing : {}),
    enabled: false,
  };
  cfg.tun = {
    ...(cfg.tun && typeof cfg.tun === 'object' ? cfg.tun : {}),
    programs: Array.isArray(cfg.tun && cfg.tun.programs) ? cfg.tun.programs : [],
  };
  cfg.logging = {
    ...(cfg.logging && typeof cfg.logging === 'object' ? cfg.logging : {}),
    verbose: false,
  };
  if (!cfg.dns || typeof cfg.dns !== 'object') {
    cfg.dns = {
      servers: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query', 'https://9.9.9.9/dns-query'],
      fallback_to_system: true,
    };
  }
  return cfg;
}

function dashReq(method, pathname, body, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    if (!ctx.dashboardPort) return reject(new Error('Ядро VPN ещё не запущено'));
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1',
      port: ctx.dashboardPort,
      path: pathname,
      method,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch {}
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0, data, text });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Таймаут запроса к ядру VPN')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function coreErrorText(res) {
  if (!res) return 'Ядро VPN не ответило';
  const d = res.data;
  if (d && typeof d === 'object') {
    if (typeof d.error === 'string') return d.error;
    if (d.error && typeof d.error === 'object' && d.error.message) return String(d.error.message);
    if (d.message) return String(d.message);
  }
  const t = String(res.text || '').trim();
  return t ? t.slice(0, 300) : `HTTP ${res.status}`;
}

function isCoreAlive() {
  return !!(ctx.child && ctx.child.exitCode === null && !ctx.child.killed);
}

function stopPolling() {
  if (ctx.pollTimer) {
    clearInterval(ctx.pollTimer);
    ctx.pollTimer = null;
  }
}

function startPolling() {
  if (ctx.pollTimer) return;
  ctx.pollTimer = setInterval(() => { pollOnce().catch(() => {}); }, POLL_MS);
  if (ctx.pollTimer.unref) ctx.pollTimer.unref();
}

async function pollOnce() {
  if (ctx.polling || !ctx.ready || !isCoreAlive()) return;
  ctx.polling = true;
  try {
    const [stRes, accRes] = await Promise.all([
      dashReq('GET', '/api/status'),
      dashReq('GET', '/api/accounts'),
    ]);
    if (stRes.ok && stRes.data) {
      const st = stRes.data;
      ctx.status = st;
      ctx.phase = (st.state && st.state.phase) || 'off';
      ctx.message = (st.state && st.state.message) || '';
      ctx.code = (st.state && st.state.code) || '';
      ctx.powered = ctx.phase !== 'off';
      ctx.traffic = st.traffic || null;
      if (ctx.phase === 'off' && ctx.desiredOn && !ctx.activeSignin && !startBusy) {
        // Ядро могло перезапуститься/сбросить питание — вернём включённое состояние.
      }
    }
    if (accRes.ok && accRes.data) {
      ctx.accounts = Array.isArray(accRes.data.accounts) ? accRes.data.accounts : [];
    } else if (stRes.ok && stRes.data && stRes.data.accounts) {
      ctx.accounts = Array.isArray(stRes.data.accounts) ? stRes.data.accounts : ctx.accounts;
    }
    if (ctx.activeSignin && ctx.activeSignin.id) {
      const sr = await dashReq('GET', `/api/signin/${encodeURIComponent(ctx.activeSignin.id)}`);
      if (sr.ok && sr.data) {
        const view = sr.data;
        ctx.activeSignin = view;
        if (view.step === 'done') {
          ctx.signinNotice = 'Вход выполнен';
          ctx.activeSignin = { ...view, step: 'done' };
          // После успешного входа обновим список аккаунтов и включим VPN, если нужно.
          const acc2 = await dashReq('GET', '/api/accounts');
          if (acc2.ok && acc2.data) ctx.accounts = Array.isArray(acc2.data.accounts) ? acc2.data.accounts : [];
          ctx.activeSignin = null;
          if (ctx.desiredOn) await applyPower(true).catch(() => {});
        } else if (view.step === 'failed' || view.step === 'cancelled') {
          // Оставляем экран с ошибкой/отменой, пока пользователь не начнёт заново.
        }
      } else if (sr.status === 404) {
        ctx.activeSignin = null;
      }
    }
  } catch (e) {
    // временная ошибка опроса — не рушим соединение
  } finally {
    ctx.polling = false;
    emit();
  }
}

let startBusy = false;

async function ensureCore() {
  if (ctx.ready && isCoreAlive()) return;
  if (ctx.starting) return ctx.starting;
  if (!ctx.corePath) ctx.corePath = resolveCorePath();
  if (!ctx.corePath) throw new Error('Ядро Arman VPN не найдено');
  if (!ctx.dataDir) initPaths();
  ctx.starting = (async () => {
    try {
      stopPolling();
      if (ctx.child && !isCoreAlive()) ctx.child = null;
      const pPort = await freePort();
      let dPort = await freePort();
      if (dPort === pPort) dPort = await freePort();
      ctx.proxyPort = pPort;
      ctx.dashboardPort = dPort;
      const cfg = buildConfig(pPort, dPort);
      writeJson(ctx.configPath, cfg);
      ctx.ready = false;
      ctx.powered = false;
      ctx.lastError = '';
      ctx.exitHandled = false;
      ctx.logs = [];
      const child = spawn(ctx.corePath, ['-app', '-data-dir', ctx.dataDir], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      ctx.child = child;
      child.stdout.on('data', (c) => String(c).split(/\r?\n/).forEach(log));
      child.stderr.on('data', (c) => String(c).split(/\r?\n/).forEach(log));
      child.on('error', (e) => {
        ctx.lastError = `Не удалось запустить ядро VPN: ${e.message || e}`;
        ctx.ready = false;
      });
      child.on('exit', (code, signal) => {
        const wasCurrent = ctx.child === child;
        if (!wasCurrent) return;
        ctx.child = null;
        ctx.ready = false;
        ctx.powered = false;
        ctx.phase = 'off';
        if (ctx.shutdownFlag) return;
        if (!ctx.exitHandled) {
          ctx.exitHandled = true;
          const tail = ctx.logs.slice(-2).join(' | ');
          if (code !== 0 && code !== null) {
            ctx.lastError = `Ядро VPN завершилось (код ${code})${tail ? ': ' + tail : ''}`;
          } else {
            ctx.lastError = 'Ядро VPN неожиданно остановилось';
          }
          stopPolling();
          emit();
        }
      });
      const started = Date.now();
      while (Date.now() - started < READY_TIMEOUT_MS) {
        if (!isCoreAlive()) {
          throw new Error(ctx.lastError || 'Ядро VPN не запустилось');
        }
        try {
          const r = await dashReq('GET', '/api/status', undefined, 1500);
          if (r.ok && r.data) {
            ctx.ready = true;
            ctx.status = r.data;
            ctx.phase = (r.data.state && r.data.state.phase) || 'off';
            ctx.message = (r.data.state && r.data.state.message) || '';
            ctx.code = (r.data.state && r.data.state.code) || '';
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      if (!ctx.ready) throw new Error('Ядро VPN не ответило вовремя');
      try {
        const acc = await dashReq('GET', '/api/accounts');
        ctx.accounts = acc.ok && acc.data && Array.isArray(acc.data.accounts) ? acc.data.accounts : [];
      } catch { ctx.accounts = []; }
      startPolling();
      emit();
    } catch (e) {
      ctx.lastError = e.message || String(e);
      ctx.ready = false;
      try { if (ctx.child) ctx.child.kill(); } catch {}
      ctx.child = null;
      stopPolling();
      throw e;
    } finally {
      ctx.starting = null;
      startBusy = false;
    }
  })();
  startBusy = true;
  return ctx.starting;
}

async function applyPower(on) {
  if (!on) {
    if (ctx.ready) {
      await dashReq('POST', '/api/power', { on: false }).catch(() => {});
    }
    ctx.powered = false;
    ctx.phase = 'off';
    return;
  }
  await ensureCore();
  const res = await dashReq('POST', '/api/power', { on: true });
  if (!res.ok) throw new Error(coreErrorText(res));
  ctx.powered = true;
  // сразу подтянем состояние, чтобы UI не ждал секунду
  setTimeout(() => { pollOnce().catch(() => {}); }, 80);
  return res.data;
}

function initPaths() {
  ctx.dataDir = path.join(appUserData(), 'arman-vpn');
  ensureDir(ctx.dataDir);
  ctx.configPath = path.join(ctx.dataDir, 'config.json');
  ctx.statePath = path.join(ctx.dataDir, 'launcher-state.json');
}

function loadPersisted() {
  const s = readJson(ctx.statePath) || {};
  ctx.desiredOn = !!s.desiredOn;
}

function savePersisted() {
  try { writeJson(ctx.statePath, { desiredOn: !!ctx.desiredOn }); } catch {}
}

function init() {
  if (ctx.inited) return;
  ctx.inited = true;
  ctx.shutdownFlag = false;
  ctx.corePath = resolveCorePath();
  initPaths();
  loadPersisted();
  if (ctx.desiredOn) {
    ensureCore().then(async () => {
      if (ctx.desiredOn && ctx.accounts.length) {
        await applyPower(true).catch((e) => { ctx.lastError = e.message || String(e); emit(); });
      } else {
        ctx.desiredOn = false;
        savePersisted();
        emit();
      }
    }).catch((e) => { ctx.lastError = e.message || String(e); emit(); });
  }
}

function shutdown() {
  ctx.shutdownFlag = true;
  stopPolling();
  const child = ctx.child;
  ctx.child = null;
  ctx.ready = false;
  if (child) {
    try { if (child.stdin) child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
  }
}

function fmtAccount(a) {
  if (!a) return null;
  return {
    id: a.id || '',
    email: a.email || '',
    name: a.name || '',
    enabled: !!a.enabled,
    active: !!a.active,
    status: a.status || '',
    reason: a.reason || '',
    reasonCode: a.reason_code || '',
    usedPercent: Number(a.used_percent || 0),
    usage: a.usage || null,
    hasPassword: !!a.has_password,
  };
}

function normalizeSignin(v) {
  if (!v || typeof v !== 'object') return null;
  const view = {
    id: v.id || '',
    email: v.email || '',
    step: v.step || 'working',
    message: v.message || '',
    error: v.error || '',
    errorCode: v.error_code || '',
    passwordAccepted: !!v.password_accepted,
    captcha: v.captcha || '',
    accountId: v.account_id || '',
  };
  if (view.errorCode && SIGNIN_ERRORS[view.errorCode]) {
    view.errorText = SIGNIN_ERRORS[view.errorCode];
  } else if (view.error) {
    view.errorText = view.error;
  } else {
    view.errorText = '';
  }
  return view;
}

function activeAccount() {
  const list = ctx.accounts || [];
  return list.find((a) => a.active) || list[0] || null;
}

let lastStateSignature = '';
function computeState() {
  const acc = activeAccount();
  const st = ctx.status || {};
  const signin = normalizeSignin(ctx.activeSignin);
  const accounts = (ctx.accounts || []).map(fmtAccount);
  const phase = ctx.ready ? (ctx.phase || 'off') : 'off';
  const running = ctx.ready && isCoreAlive();
  const builtinUrl = running && ctx.desiredOn && (phase === 'running' || phase === 'starting')
    ? `http://127.0.0.1:${ctx.proxyPort}` : '';
  let statusText = 'Выключено';
  if (!ctx.corePath) statusText = 'Ядро не найдено';
  else if (!running) statusText = ctx.starting ? 'Запуск…' : 'Выключено';
  else if (!ctx.desiredOn) statusText = 'Выключено';
  else if (phase === 'running') statusText = 'Подключено';
  else if (phase === 'starting') statusText = 'Подключение…';
  else if (phase === 'waiting') statusText = ctx.code === 'no_accounts' ? 'Войдите в аккаунт Firefox' : 'Ожидание сети…';
  else if (phase === 'error') statusText = 'Ошибка подключения';
  else statusText = 'Выключено';
  const trafficRaw = ctx.traffic || (st.traffic) || {};
  const privacy = st.proxy || null;
  return {
    available: !!ctx.corePath,
    running,
    ready: running,
    enabled: !!ctx.desiredOn,
    on: running && ctx.desiredOn && phase === 'running',
    phase,
    message: ctx.message || '',
    code: ctx.code || '',
    statusText,
    error: ctx.lastError || '',
    corePath: ctx.corePath || '',
    dataDir: ctx.dataDir || '',
    proxyPort: ctx.proxyPort || 0,
    proxyUrl: builtinUrl,
    version: st.version || '',
    exit: st.exit || null,
    proxy: privacy ? (privacy.country || privacy.server || privacy.name || '') : '',
    account: fmtAccount(acc),
    accounts,
    usedPercent: acc ? Number(acc.used_percent || 0) : 0,
    traffic: {
      up: Number(trafficRaw.up || 0),
      down: Number(trafficRaw.down || 0),
      upRate: Number(trafficRaw.up_rate || trafficRaw.upRate || 0),
      downRate: Number(trafficRaw.down_rate || trafficRaw.downRate || 0),
    },
    signin,
    signinNotice: ctx.signinNotice || '',
  };
}

function getState() {
  return computeState();
}

function getProxyUrl() {
  const st = computeState();
  return st.enabled && st.on ? st.proxyUrl : '';
}

function emitState(force = false) {
  const s = computeState();
  const sig = JSON.stringify({ ...s, signin: s.signin, traffic: s.traffic });
  if (!force && sig === lastStateSignature) return;
  lastStateSignature = sig;
  try { bus.emit('vpn:changed', s); } catch {}
}

async function state() {
  if (!ctx.inited) init();
  if (ctx.corePath && !ctx.ready && !ctx.starting) {
    // При открытии панели поднимаем ядро, чтобы показать аккаунты/вход.
    try { await ensureCore(); } catch {}
  } else if (ctx.ready) {
    pollOnce().catch(() => {});
  }
  return computeState();
}

async function power(on) {
  if (!ctx.inited) init();
  if (!ctx.corePath && !resolveCorePath()) throw new Error('Ядро Arman VPN не найдено');
  ctx.corePath = ctx.corePath || resolveCorePath();
  ctx.lastError = '';
  if (on) {
    await ensureCore();
    if (!ctx.accounts.length) {
      ctx.desiredOn = false;
      savePersisted();
      emitState(true);
      throw new Error('Сначала войдите в аккаунт Firefox Account');
    }
    ctx.desiredOn = true;
    savePersisted();
    try {
      await applyPower(true);
    } catch (e) {
      ctx.desiredOn = false;
      savePersisted();
      ctx.lastError = e.message || String(e);
      emitState(true);
      throw e;
    }
  } else {
    ctx.desiredOn = false;
    savePersisted();
    await applyPower(false);
  }
  await pollOnce().catch(() => {});
  emitState(true);
  return computeState();
}

async function signinStart(email, password) {
  if (!ctx.inited) init();
  const em = String(email || '').trim();
  const pw = String(password || '');
  if (!em || !em.includes('@')) throw new Error('Введите email от Firefox Account');
  if (!pw) throw new Error('Введите пароль от Firefox Account');
  if (!ctx.corePath && !resolveCorePath()) throw new Error('Ядро Arman VPN не найдено');
  ctx.corePath = ctx.corePath || resolveCorePath();
  await ensureCore();
  ctx.signinNotice = '';
  ctx.lastError = '';
  const res = await dashReq('POST', '/api/signin', { email: em, password: pw });
  if (!res.ok) throw new Error(coreErrorText(res));
  ctx.activeSignin = res.data;
  startPolling();
  emitState(true);
  return normalizeSignin(ctx.activeSignin);
}

async function signinAnswer(id, value) {
  const sid = String(id || (ctx.activeSignin && ctx.activeSignin.id) || '');
  if (!sid) throw new Error('Нет активного входа');
  if (!ctx.ready) throw new Error('Ядро VPN не запущено');
  const res = await dashReq('POST', `/api/signin/${encodeURIComponent(sid)}`, { value: String(value || '') });
  if (!res.ok) throw new Error(coreErrorText(res));
  ctx.activeSignin = res.data || ctx.activeSignin;
  emitState(true);
  return normalizeSignin(ctx.activeSignin);
}

async function signinCancel(id) {
  const sid = String(id || (ctx.activeSignin && ctx.activeSignin.id) || '');
  if (sid && ctx.ready) {
    await dashReq('DELETE', `/api/signin/${encodeURIComponent(sid)}`).catch(() => {});
  }
  ctx.activeSignin = null;
  emitState(true);
  return computeState();
}

async function removeAccount(id) {
  const aid = String(id || '');
  if (!aid) throw new Error('Не указан аккаунт');
  await ensureCore();
  const res = await dashReq('DELETE', `/api/accounts/${encodeURIComponent(aid)}`);
  if (!res.ok) throw new Error(coreErrorText(res));
  if (ctx.activeSignin) ctx.activeSignin = null;
  const acc = await dashReq('GET', '/api/accounts');
  ctx.accounts = acc.ok && acc.data && Array.isArray(acc.data.accounts) ? acc.data.accounts : [];
  if (!ctx.accounts.length) {
    ctx.desiredOn = false;
    savePersisted();
    await dashReq('POST', '/api/power', { on: false }).catch(() => {});
  }
  await pollOnce().catch(() => {});
  emitState(true);
  return computeState();
}

async function retry() {
  await ensureCore();
  const res = await dashReq('POST', '/api/retry');
  if (!res.ok) throw new Error(coreErrorText(res));
  await pollOnce().catch(() => {});
  emitState(true);
  return computeState();
}

module.exports = {
  init,
  shutdown,
  isEnabled: () => !!getProxyUrl(),
  getProxyUrl,
  getState,
  state,
  power,
  signinStart,
  signinAnswer,
  signinCancel,
  removeAccount,
  retry,
  _test: { buildConfig, initPaths, ctx, SIGNIN_ERRORS, normalizeSignin },
};
