'use strict';

/**
 * Вход через официальный аккаунт Майкрософт (Minecraft Java Edition).
 *
 * Схема: OAuth 2.0 (публичный клиент Xbox/Minecraft) → токен Майкрософт →
 * Xbox Live → XSTS → токен Minecraft → профиль Java. Refresh-токен и токен
 * Minecraft хранятся в настройках только в зашифрованном виде (Electron
 * safeStorage), в интерфейс никогда не передаются.
 */

const crypto = require('crypto');

const settings = require('./settings');

const CLIENT_ID = '00000000402b5328';
const SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf';
const AUTHORIZE_URL = 'https://login.live.com/oauth20_authorize.srf';
const TOKEN_URL = 'https://login.live.com/oauth20_token.srf';

const XBL_AUTH_URL = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_AUTH_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const MC_LOGIN_URL = 'https://api.minecraftservices.com/launcher/login';
const MC_LOGIN_FALLBACK_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
const MC_ENTITLEMENTS_URL = 'https://api.minecraftservices.com/entitlements/license';
const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

/** За сколько до истечения токена Minecraft пора его обновлять. */
const REFRESH_BUFFER_MS = 10 * 60 * 1000;
const HTTP_TIMEOUT_MS = 25000;
const AUTH_WINDOW_TIMEOUT_MS = 10 * 60 * 1000;

/** Ошибка с кодом для программной обработки. */
function authError(message, code) {
  const err = new Error(message);
  if (code) err.code = code;
  return err;
}

function cancelError() {
  return authError('Вход через Майкрософт отменён', 'MS_CANCELLED');
}

function expiredError(cause) {
  const err = authError('Сессия Майкрософт истекла или была отозвана — откройте «Аккаунты» и войдите через Майкрософт заново.', 'MS_SESSION_EXPIRED');
  if (cause) err.cause = cause;
  return err;
}

function networkError(cause) {
  const err = authError('Нет связи с серверами входа. Проверьте интернет и попробуйте снова.', 'MS_NETWORK');
  if (cause) err.cause = cause;
  return err;
}

/* ============================================================
 * Шифрование токенов (Electron safeStorage с запасным вариантом)
 * ============================================================ */

function safeStorageOrNull() {
  try {
    // require внутри функции: main.js загружает модуль до app.whenReady()
    const { safeStorage } = require('electron');
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return safeStorage;
    }
  } catch {}
  return null;
}

/**
 * Шифрует секрет для хранения в settings.json.
 * safeStorage (DPAPI в Windows) → префикс "safe:", запасной вариант → "b64:".
 */
function sealSecret(plain) {
  const str = String(plain || '');
  if (!str) return '';
  const ss = safeStorageOrNull();
  if (ss) {
    try {
      const buf = ss.encryptString(str);
      return 'safe:' + Buffer.from(buf).toString('base64');
    } catch {}
  }
  return 'b64:' + Buffer.from(str, 'utf8').toString('base64');
}

/** Расшифровывает секрет, созданный sealSecret. */
function openSecret(sealed) {
  const str = String(sealed || '');
  if (!str) return '';
  if (str.startsWith('safe:')) {
    const ss = safeStorageOrNull();
    if (!ss) throw authError('Не удалось расшифровать сохранённую сессию Майкрософт. Войдите через Майкрософт заново.', 'MS_DECRYPT');
    try {
      return ss.decryptString(Buffer.from(str.slice(5), 'base64'));
    } catch {
      throw authError('Не удалось расшифровать сохранённую сессию Майкрософт. Войдите через Майкрософт заново.', 'MS_DECRYPT');
    }
  }
  if (str.startsWith('b64:')) {
    try {
      return Buffer.from(str.slice(4), 'base64').toString('utf8');
    } catch {}
  }
  throw authError('Сохранённая сессия Майкрософт повреждена. Войдите через Майкрософт заново.', 'MS_DECRYPT');
}

/** Зашифрован ли секрет системным хранилищем (а не запасным base64). */
function secretUsesSafeStorage(sealed) {
  return typeof sealed === 'string' && sealed.startsWith('safe:');
}

/* ============================================================
 * HTTP и протокол входа
 * ============================================================ */

function defaultFetch(...args) {
  if (typeof globalThis.fetch !== 'function') {
    throw networkError(new Error('fetch недоступен'));
  }
  return globalThis.fetch(...args);
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text.slice(0, 500) };
  }
}

async function request(fetchImpl, url, opts = {}) {
  try {
    return await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch (e) {
    throw networkError(e);
  }
}

function describeRemoteError(data, fallback) {
  if (!data || typeof data !== 'object') return fallback;
  const d = data.error_description || data.errorMessage || data.message || data.error || data._raw;
  if (typeof d === 'string' && d.trim()) return d.trim().slice(0, 300);
  return fallback;
}

/** Собирает URL страницы входа Майкрософт. */
function buildAuthorizeUrl(state) {
  const p = new URLSearchParams();
  p.set('client_id', CLIENT_ID);
  p.set('response_type', 'code');
  p.set('scope', SCOPE);
  p.set('redirect_uri', REDIRECT_URI);
  if (state) p.set('state', state);
  p.set('prompt', 'select_account');
  return `${AUTHORIZE_URL}?${p.toString()}`;
}

/** Обменивает код авторизации на токены Майкрософт. */
async function exchangeMsaCode(code, { fetchImpl = defaultFetch } = {}) {
  if (!code) throw authError('Майкрософт не вернул код входа. Попробуйте ещё раз.', 'MS_OAUTH');
  const body = new URLSearchParams();
  body.set('client_id', CLIENT_ID);
  body.set('scope', SCOPE);
  body.set('code', code);
  body.set('grant_type', 'authorization_code');
  body.set('redirect_uri', REDIRECT_URI);
  const res = await request(fetchImpl, TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });
  const data = await readJson(res);
  if (!res.ok || data.error || !data.access_token) {
    const codeName = String(data.error || '');
    if (codeName === 'invalid_grant' || codeName === 'invalid_request') {
      throw authError('Код входа Майкрософт устарел или не подошёл. Попробуйте войти ещё раз.', 'MS_OAUTH');
    }
    throw authError('Не удалось получить токен Майкрософт: ' + describeRemoteError(data, `ошибка ${res.status}`), 'MS_OAUTH');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresIn: Number(data.expires_in) || 3600,
  };
}

/** Обновляет токены Майкрософт по refresh-токену (токен может смениться). */
async function refreshMsaToken(refreshToken, { fetchImpl = defaultFetch } = {}) {
  if (!refreshToken) throw expiredError();
  const body = new URLSearchParams();
  body.set('client_id', CLIENT_ID);
  body.set('scope', SCOPE);
  body.set('grant_type', 'refresh_token');
  body.set('refresh_token', refreshToken);
  const res = await request(fetchImpl, TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });
  const data = await readJson(res);
  if (!res.ok || data.error || !data.access_token) {
    // Сервер может вернуть 400 invalid_grant, 401/403 и т.п. — сессия больше недействительна.
    throw expiredError(authError(describeRemoteError(data, `ошибка ${res.status}`), 'MS_REFRESH'));
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresIn: Number(data.expires_in) || 3600,
  };
}

/** Ошибка XSTS (XErr) → понятный текст. */
function xstsErrorMessage(xerr) {
  const code = String(xerr || '');
  switch (code) {
    case '2148916233':
      return 'У этого аккаунта Майкрософт нет профиля Xbox Live. Войдите на xbox.com или купите Minecraft Java Edition и попробуйте снова.';
    case '2148916235':
      return 'Xbox Live недоступен в вашем регионе — вход невозможен.';
    case '2148916238':
      return 'Это детский аккаунт Майкрософт. Добавьте его в семейную группу (Microsoft Family), чтобы войти.';
    case '2148916236':
      return 'Аккаунт требует подтверждения совершеннолетия (взрослой верификации) в Майкрософт.';
    case '2148916237':
      return 'Вход ограничен: аккаунт заблокирован или исчерпан лимит времени Xbox Live.';
    case '2148916227':
      return 'Аккаунт заблокирован в Xbox Live.';
    case '2148916229':
      return 'Родительские ограничения не разрешают этот вход.';
    case '2148916234':
      return 'Необходимо принять условия использования Xbox Live.';
    default:
      return `Xbox Live отклонил вход (код ${code || '?'}). Проверьте аккаунт Майкрософт и попробуйте снова.`;
  }
}

/** Аутентификация в Xbox Live по токену Майкрософт. */
async function xboxLiveAuthenticate(msAccessToken, { fetchImpl = defaultFetch } = {}) {
  const res = await request(fetchImpl, XBL_AUTH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-xbl-contract-version': '1',
    },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: 'd=' + msAccessToken,
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.Token) {
    throw authError('Не удалось войти в Xbox Live: ' + describeRemoteError(data, `ошибка ${res.status}`), 'MS_XBOX');
  }
  const uhs = data.DisplayClaims && data.DisplayClaims.xui && data.DisplayClaims.xui[0] && data.DisplayClaims.xui[0].uhs;
  if (!uhs) throw authError('Xbox Live не вернул идентификатор пользователя. Попробуйте ещё раз.', 'MS_XBOX');
  return { token: data.Token, uhs };
}

/** Получение токена XSTS для Minecraft. */
async function xstsAuthorize(xblToken, { fetchImpl = defaultFetch } = {}) {
  const res = await request(fetchImpl, XSTS_AUTH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-xbl-contract-version': '1',
    },
    body: JSON.stringify({
      Properties: {
        SandboxId: 'RETAIL',
        UserTokens: [xblToken],
      },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.Token) {
    if (data && data.XErr !== undefined && data.XErr !== null) {
      const err = authError(xstsErrorMessage(data.XErr), 'MS_XSTS');
      err.xerr = String(data.XErr);
      throw err;
    }
    throw authError('Не удалось подтвердить вход в Xbox Live: ' + describeRemoteError(data, `ошибка ${res.status}`), 'MS_XSTS');
  }
  const xui = (data.DisplayClaims && data.DisplayClaims.xui && data.DisplayClaims.xui[0]) || {};
  const uhs = xui.uhs || '';
  const xuid = String(xui.xid || '');
  if (!uhs) throw authError('Xbox Live не вернул идентификатор пользователя. Попробуйте ещё раз.', 'MS_XSTS');
  return { token: data.Token, uhs, xuid };
}

/** Получение токена Minecraft по токену XSTS. */
async function loginWithXbox(xsts, { fetchImpl = defaultFetch, platform = 'PC_LAUNCHER' } = {}) {
  const xtoken = `XBL3.0 x=${xsts.uhs};${xsts.token}`;
  let res = await request(fetchImpl, MC_LOGIN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ xtoken, platform }),
  });
  let data = await readJson(res);
  // На случай изменения официального эндпоинта — пробуем прежний login_with_xbox.
  if (res.status === 404 || res.status === 405) {
    res = await request(fetchImpl, MC_LOGIN_FALLBACK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ identityToken: xtoken }),
    });
    data = await readJson(res);
  }
  if (!res.ok || !data.access_token) {
    throw authError('Minecraft отклонил вход: ' + describeRemoteError(data, `ошибка ${res.status}`), 'MS_MINECRAFT');
  }
  const expiresIn = Number(data.expires_in) || 86400;
  return {
    accessToken: data.access_token,
    expiresIn,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

/** Проверка наличия купленной игры (необязательная, при сбое не мешает входу). */
async function checkEntitlements(mcAccessToken, { fetchImpl = defaultFetch } = {}) {
  try {
    const requestId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
    const res = await fetchImpl(`${MC_ENTITLEMENTS_URL}?requestId=${encodeURIComponent(requestId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { checked: false };
    const data = await readJson(res);
    if (!data || !Array.isArray(data.items)) return { checked: false };
    const owned = data.items.some((it) => {
      const name = it && (it.name || it.itemName || it.productName);
      return name === 'game_minecraft' || name === 'product_minecraft';
    });
    return { checked: true, owned };
  } catch {
    return { checked: false };
  }
}

/** Профиль Minecraft Java. */
async function fetchMinecraftProfile(mcAccessToken, { fetchImpl = defaultFetch } = {}) {
  const res = await request(fetchImpl, MC_PROFILE_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json' },
  });
  const data = await readJson(res);
  if (res.status === 404) {
    throw authError('У этого аккаунта нет профиля Minecraft Java Edition: игра не куплена или профиль ещё не создан.', 'MS_NO_PROFILE');
  }
  if (!res.ok) {
    throw authError('Не удалось получить профиль Minecraft: ' + describeRemoteError(data, `ошибка ${res.status}`), 'MS_PROFILE');
  }
  const id = String(data.id || '').toLowerCase();
  const name = String(data.name || '');
  if (!/^[0-9a-f]{32}$/.test(id)) {
    throw authError('Minecraft вернул некорректный профиль (нет UUID). Попробуйте ещё раз.', 'MS_PROFILE');
  }
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
    throw authError('Minecraft вернул некорректный ник профиля. Попробуйте ещё раз.', 'MS_PROFILE');
  }
  return { id, name };
}

/**
 * Полная цепочка после получения токена Майкрософт:
 * Xbox Live → XSTS → токен Minecraft → проверка игры → профиль.
 * Возвращает данные для сохранения в аккаунте.
 */
async function completeAuthChain({ msAccessToken, refreshToken, fetchImpl = defaultFetch, onStatus } = {}) {
  const say = (t) => { try { if (onStatus) onStatus(t); } catch {} };
  say('Проверяю аккаунт Xbox Live…');
  const xbl = await xboxLiveAuthenticate(msAccessToken, { fetchImpl });
  const xsts = await xstsAuthorize(xbl.token, { fetchImpl });
  say('Получаю токен Minecraft…');
  const mc = await loginWithXbox(xsts, { fetchImpl });
  say('Проверяю профиль Minecraft…');
  const ent = await checkEntitlements(mc.accessToken, { fetchImpl });
  if (ent.checked && !ent.owned) {
    throw authError('На этом аккаунте Майкрософт не куплена Minecraft Java Edition (или игра доступна только в Game Pass без профиля Java).', 'MS_NOT_OWNED');
  }
  const profile = await fetchMinecraftProfile(mc.accessToken, { fetchImpl });
  return {
    msAccessToken,
    refreshToken: refreshToken || '',
    msRefresh: refreshToken || '',
    mcToken: mc.accessToken,
    mcExpiresAt: mc.expiresAt,
    mcUuid: profile.id,
    xuid: xsts.xuid || '',
    nick: profile.name,
  };
}

/** Вход по коду авторизации: обмен кода и полная цепочка. */
async function finishLoginWithCode(code, { fetchImpl = defaultFetch, onStatus } = {}) {
  const say = (t) => { try { if (onStatus) onStatus(t); } catch {} };
  say('Получаю токен Майкрософт…');
  const msa = await exchangeMsaCode(code, { fetchImpl });
  if (!msa.refreshToken) throw authError('Майкрософт не выдал долгосрочный токен входа. Попробуйте ещё раз.', 'MS_OAUTH');
  return completeAuthChain({
    msAccessToken: msa.accessToken,
    refreshToken: msa.refreshToken,
    fetchImpl,
    onStatus,
  });
}

/** Обновление сессии по refresh-токену и полная цепочка. */
async function refreshMicrosoftSession({ refreshToken, fetchImpl = defaultFetch, onStatus } = {}) {
  const say = (t) => { try { if (onStatus) onStatus(t); } catch {} };
  say('Обновляю сессию Майкрософт…');
  const msa = await refreshMsaToken(refreshToken, { fetchImpl });
  const session = await completeAuthChain({
    msAccessToken: msa.accessToken,
    // Если сервер не прислал новый refresh-токен, оставляем прежний.
    refreshToken: msa.refreshToken || refreshToken,
    fetchImpl,
    onStatus,
  });
  return session;
}

/* ============================================================
 * Окно входа Майкрософт (Electron BrowserWindow)
 * ============================================================ */

let activeLogin = null;

/** Проверяет, является ли URL адресом возврата OAuth. */
function parseCallbackUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
  if (u.origin !== 'https://login.live.com') return null;
  if (u.pathname !== '/oauth20_desktop.srf' && u.pathname !== '/oauth20_desktop.srf/') return null;
  return u.searchParams;
}

function chromeUserAgent(electronApp, wc) {
  let ua = '';
  try { ua = wc.getUserAgent(); } catch {}
  if (!ua) ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  // Убираем Electron и имя приложения, чтобы страница входа Майкрософт видела обычный Chrome.
  const names = ['Electron', 'kotomarh-launcher', 'Kotomarh Launcher'];
  try {
    const n = electronApp && typeof electronApp.getName === 'function' ? electronApp.getName() : '';
    if (n) names.push(n);
  } catch {}
  for (const name of names) {
    try {
      ua = ua.replace(new RegExp(`\\s${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/\\S+`, 'gi'), '');
    } catch {}
  }
  return ua.replace(/\s+/g, ' ').trim();
}

/**
 * Открывает модальное окно входа Майкрософт и ждёт код авторизации.
 * Закрытие окна пользователем считается отменой входа.
 */
function runOAuthWindow(parent, { state, timeoutMs = AUTH_WINDOW_TIMEOUT_MS, onStatus } = {}) {
  return new Promise((resolve, reject) => {
    const { BrowserWindow, shell, app: electronApp } = require('electron');
    let settled = false;
    let closing = false;
    let win = null;
    let timer = null;

    const finish = (err, code) => {
      if (settled) return;
      settled = true;
      closing = true;
      if (timer) clearTimeout(timer);
      const w = win;
      win = null;
      if (activeLogin && activeLogin.win === w) activeLogin = null;
      try {
        if (w && !w.isDestroyed()) w.close();
      } catch {}
      if (err) reject(err);
      else resolve(code);
    };

    try {
      win = new BrowserWindow({
        parent: parent && !parent.isDestroyed() ? parent : undefined,
        modal: !!(parent && !parent.isDestroyed()),
        show: false,
        width: 520,
        height: 740,
        minWidth: 420,
        minHeight: 580,
        title: 'Вход через Майкрософт',
        autoHideMenuBar: true,
        backgroundColor: '#0b1018',
        webPreferences: {
          // Гостевой раздел без сохранения: куки входа не остаются на диске.
          partition: 'msauth-' + crypto.randomBytes(8).toString('hex'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
          webviewTag: false,
        },
      });
    } catch (e) {
      reject(authError('Не удалось открыть окно входа Майкрософт: ' + (e && e.message ? e.message : String(e)), 'MS_WINDOW'));
      return;
    }

    const wc = win.webContents;
    activeLogin = {
      win,
      cancel: () => finish(cancelError()),
    };

    try {
      wc.session.setUserAgent(chromeUserAgent(electronApp, wc));
    } catch {}
    try { wc.setWindowOpenHandler(({ url }) => {
      // Ссылки «создать аккаунт», «забыли пароль» и т.п. открываем в системном браузере.
      if (/^https?:\/\//i.test(String(url || ''))) {
        try { shell.openExternal(url); } catch {}
      }
      return { action: 'deny' };
    }); } catch {}
    try { wc.on('will-attach-webview', (e) => e.preventDefault()); } catch {}

    const handleUrl = (url) => {
      const params = parseCallbackUrl(url);
      if (!params) return false;
      if (params.get('error')) {
        const desc = params.get('error_description') || '';
        if (params.get('error') === 'access_denied') finish(cancelError());
        else finish(authError('Майкрософт отклонил вход: ' + (desc || params.get('error')), 'MS_OAUTH'));
        return true;
      }
      const gotState = params.get('state') || '';
      if (!gotState || gotState !== state) {
        finish(authError('Ошибка проверки входа (state). Закройте окно и попробуйте ещё раз.', 'MS_STATE'));
        return true;
      }
      const code = params.get('code') || '';
      if (!code) {
        finish(authError('Майкрософт не вернул код входа. Попробуйте ещё раз.', 'MS_OAUTH'));
        return true;
      }
      finish(null, code);
      return true;
    };

    const guard = (event, url) => {
      if (handleUrl(String(url || ''))) {
        try { event.preventDefault(); } catch {}
      }
    };
    wc.on('will-redirect', guard);
    wc.on('will-navigate', guard);
    wc.on('did-navigate', (_e, url) => { handleUrl(String(url || '')); });

    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (settled || closing) return;
      if (!win || win.isDestroyed()) return;
      if (!isMainFrame) return;
      if (errorCode === -3) return; // ERR_ABORTED — обычно это наш перехват адреса возврата
      if (parseCallbackUrl(validatedURL)) return;
      finish(networkError(new Error(`${errorCode} ${errorDescription || ''}`)));
    });

    win.once('ready-to-show', () => {
      if (settled || !win || win.isDestroyed()) return;
      try { win.show(); } catch {}
      try { win.focus(); } catch {}
    });
    // Пользователь закрывает окно (в т.ч. во время загрузки страницы) — это отмена входа,
    // а не сетевая ошибка: обрывы загрузки при закрытии игнорируем.
    win.on('close', () => { closing = true; });
    win.on('closed', () => {
      const w = win;
      win = null;
      if (!settled) finish(cancelError());
      else if (activeLogin && activeLogin.win === w) activeLogin = null;
    });

    timer = setTimeout(() => {
      finish(authError('Время ожидания входа через Майкрософт истекло. Попробуйте снова.', 'MS_TIMEOUT'));
    }, Math.max(30000, Number(timeoutMs) || AUTH_WINDOW_TIMEOUT_MS));
    if (timer.unref) timer.unref();

    try { if (onStatus) onStatus('Войдите в аккаунт Майкрософт в открытом окне…'); } catch {}
    const authUrl = buildAuthorizeUrl(state);
    win.loadURL(authUrl, { userAgent: wc.getUserAgent() }).catch((e) => {
      if (settled) return;
      finish(networkError(e));
    });
  });
}

/* ============================================================
 * Публичные операции
 * ============================================================ */

/**
 * Готовит сессию для записи в settings.json: токены шифруются (safeStorage),
 * в хранилище попадают только запечатанные значения и безопасные поля профиля.
 */
function sealSessionForStorage(session) {
  const s = session || {};
  const refresh = s.msRefresh || s.refreshToken || '';
  const mcToken = s.mcToken || '';
  if (!refresh || !mcToken) throw authError('Не удалось сохранить сессию Майкрософт: нет токенов входа. Попробуйте войти ещё раз.', 'MS_OAUTH');
  return {
    msRefresh: sealSecret(refresh),
    mcToken: sealSecret(mcToken),
    mcExpiresAt: Number(s.mcExpiresAt) || Date.now() + (Number(s.expiresIn) || 86400) * 1000,
    mcUuid: s.mcUuid,
    xuid: s.xuid || '',
    nick: s.nick,
  };
}

/**
 * Полный вход: окно Майкрософт → токены → профиль → сохранение аккаунта.
 * Возвращает { accountId, created, nick }.
 */
async function loginMicrosoft(parent, { onStatus } = {}) {
  if (activeLogin) {
    throw authError('Вход через Майкрософт уже выполняется — завершите его в открытом окне.', 'MS_BUSY');
  }
  const say = (t) => { try { if (onStatus) onStatus(t); } catch {} };
  const state = crypto.randomBytes(16).toString('hex');
  say('Открываю окно Майкрософт…');
  const code = await runOAuthWindow(parent, { state, onStatus: say });
  const session = await finishLoginWithCode(code, { onStatus: say });
  say('Сохраняю аккаунт…');
  const res = settings.addMicrosoftAccount(sealSessionForStorage(session));
  say('Готово');
  return { ...res, nick: session.nick };
}

/** Отменить открытое окно входа (если оно есть). */
function cancelLogin() {
  if (activeLogin && typeof activeLogin.cancel === 'function') {
    try { activeLogin.cancel(); } catch {}
    return true;
  }
  return false;
}

/** Блокировки обновления токенов по ID аккаунта. */
const refreshLocks = new Map();

/**
 * Возвращает актуальную сессию официального аккаунта, при необходимости обновив токены.
 * Обновления одного аккаунта выполняются последовательно (refresh-токен одноразовый).
 */
async function ensureFreshSession(accountId, { onProgress, fetchImpl = defaultFetch, now = Date.now } = {}) {
  const id = String(accountId || '');
  const prev = refreshLocks.get(id) || Promise.resolve();
  const task = prev.catch(() => {}).then(async () => {
    const raw = settings.getAccountRaw(id);
    if (!raw || raw.type !== 'microsoft') throw authError('Официальный аккаунт не найден — войдите через Майкрософт заново.', 'MS_ACCOUNT');
    const expiresAt = Number(raw.mcExpiresAt) || 0;
    let mcToken = '';
    if (expiresAt - now() > REFRESH_BUFFER_MS && raw.mcToken) {
      try { mcToken = openSecret(raw.mcToken); } catch { mcToken = ''; }
    }
    if (mcToken) {
      return {
        nick: raw.nick,
        mcUuid: raw.mcUuid,
        xuid: raw.xuid || '',
        mcToken,
        mcExpiresAt: expiresAt,
      };
    }
    // Токен истёк или отсутствует — обновляем всю цепочку по refresh-токену.
    let refreshToken = '';
    try { refreshToken = openSecret(raw.msRefresh); } catch (e) { throw expiredError(e); }
    if (!refreshToken) throw expiredError();
    const say = (t) => { try { if (onProgress) onProgress(t); } catch {} };
    let session;
    try {
      session = await refreshMicrosoftSession({ refreshToken, fetchImpl, onStatus: say });
    } catch (e) {
      // Сетевые ошибки и ошибки Xbox/покупки оставляем как есть; отказ OAuth → «сессия истекла».
      if (e && e.code === 'MS_REFRESH') throw expiredError(e);
      throw e;
    }
    const updated = settings.updateMicrosoftSession(id, sealSessionForStorage(session));
    return {
      nick: session.nick || (updated && updated.nick) || raw.nick,
      mcUuid: session.mcUuid || (updated && updated.mcUuid) || raw.mcUuid,
      xuid: session.xuid || (updated && updated.xuid) || raw.xuid || '',
      mcToken: session.mcToken,
      mcExpiresAt: session.mcExpiresAt,
    };
  });
  refreshLocks.set(id, task);
  try {
    return await task;
  } finally {
    if (refreshLocks.get(id) === task) refreshLocks.delete(id);
  }
}

/**
 * Данные авторизации для запуска игры.
 * Офлайн: { type:'offline', nickname } — как раньше.
 * Официальный: { type:'microsoft', nickname, uuid, accessToken, xuid }.
 */
async function getLaunchAuth({ onProgress, fetchImpl, now } = {}) {
  const s = settings.getSettings();
  // В старых тестовых заглушках settings может не быть этого метода — считаем аккаунт офлайн.
  const raw = typeof settings.getActiveAccountRaw === 'function' ? settings.getActiveAccountRaw() : null;
  if (!raw || raw.type !== 'microsoft') {
    return { type: 'offline', nickname: s.nickname || 'Player' };
  }
  const fresh = await ensureFreshSession(raw.id, { onProgress, fetchImpl, now });
  return {
    type: 'microsoft',
    nickname: fresh.nick,
    uuid: fresh.mcUuid,
    accessToken: fresh.mcToken,
    xuid: fresh.xuid || '',
  };
}

/** Восстановить аккаунт Майкрософт по сохранённому refresh-токену без окна (для тестов/ручного входа не используется). */
async function restoreMicrosoftAccount({ refreshToken, fetchImpl = defaultFetch, onStatus } = {}) {
  const session = await refreshMicrosoftSession({ refreshToken, fetchImpl, onStatus });
  return settings.addMicrosoftAccount(sealSessionForStorage(session));
}

module.exports = {
  // основные операции
  loginMicrosoft,
  cancelLogin,
  getLaunchAuth,
  restoreMicrosoftAccount,
  ensureFreshSession,
  // для тестов и повторного использования
  sealSecret,
  openSecret,
  secretUsesSafeStorage,
  parseCallbackUrl,
  // протокол (чистые функции)
  buildAuthorizeUrl,
  exchangeMsaCode,
  refreshMsaToken,
  xboxLiveAuthenticate,
  xstsAuthorize,
  loginWithXbox,
  checkEntitlements,
  fetchMinecraftProfile,
  completeAuthChain,
  finishLoginWithCode,
  refreshMicrosoftSession,
  xstsErrorMessage,
  chromeUserAgent,
  // константы
  _constants: { CLIENT_ID, SCOPE, REDIRECT_URI, AUTHORIZE_URL, TOKEN_URL, REFRESH_BUFFER_MS },
};
