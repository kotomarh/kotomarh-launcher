'use strict';

/**
 * Встроенный прокси-клиент лаунчера (HTTP/HTTPS CONNECT и SOCKS5).
 * Работает только для сетевых запросов самого лаунчера (каталог, загрузки Minecraft
 * и модов). Системный прокси и другие программы не затрагиваются.
 * Никаких внешних зависимостей — только встроенные модули Node.js.
 */

const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');

const CF_PROBE_URL = 'https://api.curse.tools/v1/mods/search?gameId=432&classId=6&pageSize=1';
const CF_PROBE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
  Origin: 'https://www.curseforge.com',
  Referer: 'https://www.curseforge.com/',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};

function getProxyConfig() {
  try {
    const vpn = require('./vpn');
    const vUrl = vpn && vpn.getProxyUrl ? vpn.getProxyUrl() : '';
    if (vUrl) return { enabled: true, url: vUrl, builtin: true };
  } catch {}
  try {
    const settings = require('./settings');
    const s = (settings && settings.getSettings && settings.getSettings()) || {};
    return { enabled: !!s.proxyEnabled, url: String(s.proxyUrl || '').trim() };
  } catch {
    return { enabled: false, url: '' };
  }
}

function parseProxy(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('Не указан адрес прокси');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error('Некорректный адрес прокси');
  }
  let protocol = u.protocol.replace(':', '').toLowerCase();
  if (protocol === 'socks') protocol = 'socks5';
  if (protocol === 'socks5h') protocol = 'socks5';
  if (protocol !== 'http' && protocol !== 'https' && protocol !== 'socks5') {
    throw new Error('Поддерживаются только HTTP, HTTPS и SOCKS5 прокси');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new Error('Не указан адрес прокси');
  const defaultPort = protocol === 'socks5' ? 1080 : protocol === 'https' ? 443 : 80;
  const port = u.port ? Number(u.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный порт прокси');
  let username = '';
  let password = '';
  try {
    username = decodeURIComponent(u.username || '');
    password = decodeURIComponent(u.password || '');
  } catch {
    username = u.username || '';
    password = u.password || '';
  }
  return { protocol, host, port, username, password };
}

function isEnabled() {
  const cfg = getProxyConfig();
  if (!cfg.enabled) return false;
  try {
    parseProxy(cfg.url);
    return true;
  } catch {
    return false;
  }
}

function basicAuthHeader(proxy) {
  if (!proxy.username && !proxy.password) return '';
  return 'Basic ' + Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64');
}

function connectProxy(proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (socket) {
        socket.removeListener('error', onError);
        socket.setTimeout(0);
      }
      if (err) {
        try { if (socket) socket.destroy(); } catch {}
        reject(err);
      } else {
        resolve(socket);
      }
    };
    const onError = (err) => {
      const code = err && (err.code || err.message);
      const hint = code === 'ECONNREFUSED' ? '. Прокси не запущен — включите VPN/прокси (например, Arman VPN) и повторите' : '';
      finish(new Error(`Прокси ${proxy.host}:${proxy.port} недоступен: ${code}${hint}`));
    };
    try {
      if (proxy.protocol === 'https') {
        socket = tls.connect({
          host: proxy.host,
          port: proxy.port,
          ...(net.isIP(proxy.host) ? {} : { servername: proxy.host }),
        });
        socket.once('secureConnect', () => finish(null));
      } else {
        socket = net.connect({ host: proxy.host, port: proxy.port });
        socket.once('connect', () => finish(null));
      }
    } catch (e) {
      finish(e);
      return;
    }
    socket.once('error', onError);
    socket.setTimeout(timeoutMs, () => {
      const e = new Error(`Таймаут подключения к прокси ${proxy.host}:${proxy.port}`);
      e.code = 'PROXY_TIMEOUT';
      finish(e);
    });
  });
}

/** Читает данные из сокета, пока parser(buffer) не вернёт { result, consume } или не бросит ошибку. */
function exchange(socket, toSend, parser, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('end', onEnd);
      socket.removeListener('close', onClose);
      try { socket.pause(); } catch {}
    };
    const fail = (err) => {
      if (done) return;
      done = true;
      cleanup();
      reject(err);
    };
    const onData = (chunk) => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      let out;
      try {
        out = parser(buf);
      } catch (e) {
        fail(e);
        return;
      }
      if (!out) return;
      done = true;
      cleanup();
      const rest = buf.subarray(out.consume || 0);
      if (rest.length) {
        try { socket.unshift(rest); } catch {}
      }
      resolve(out.result);
    };
    const onError = (err) => fail(new Error(`${label}: ${err.code || err.message}`));
    const onEnd = () => fail(new Error(`${label}: соединение закрыто`));
    const onClose = () => fail(new Error(`${label}: соединение закрыто`));
    const timer = setTimeout(() => fail(new Error(`${label}: таймаут`)), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('end', onEnd);
    socket.once('close', onClose);
    try {
      socket.resume();
      if (toSend && toSend.length) socket.write(toSend);
    } catch (e) {
      fail(new Error(`${label}: ${e.message}`));
    }
  });
}

async function httpConnect(proxy, targetHost, targetPort, timeoutMs) {
  const socket = await connectProxy(proxy, timeoutMs);
  let authority = `${targetHost}:${targetPort}`;
  if (net.isIPv6(targetHost)) authority = `[${targetHost}]:${targetPort}`;
  let req = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: Keep-Alive\r\n`;
  const auth = basicAuthHeader(proxy);
  if (auth) req += `Proxy-Authorization: ${auth}\r\n`;
  req += '\r\n';
  let head;
  try {
    head = await exchange(socket, Buffer.from(req, 'latin1'), (buf) => {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx < 0) return null;
      return { result: buf.subarray(0, idx).toString('latin1'), consume: idx + 4 };
    }, timeoutMs, 'HTTP-прокси');
  } catch (e) {
    try { socket.destroy(); } catch {}
    throw e;
  }
  const m = head.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})([^\r\n]*)/i);
  if (!m) {
    socket.destroy();
    throw new Error('HTTP-прокси вернул некорректный ответ');
  }
  const status = Number(m[1]);
  if (status !== 200) {
    socket.destroy();
    if (status === 407) throw new Error('HTTP-прокси требует логин и пароль (407)');
    throw new Error(`HTTP-прокси отклонил соединение (HTTP ${status})`);
  }
  socket.setTimeout(0);
  socket.on('error', () => {});
  return socket;
}

function socksReply(buf) {
  if (buf.length < 2) return null;
  const rep = buf[1];
  if (rep !== 0) {
    const names = {
      1: 'общий сбой SOCKS-прокси',
      2: 'соединение запрещено правилами прокси',
      3: 'сеть недоступна',
      4: 'хост недоступен',
      5: 'соединение отклонено',
      6: 'истёк TTL',
      7: 'команда не поддерживается',
      8: 'тип адреса не поддерживается',
    };
    throw new Error(names[rep] || `SOCKS-прокси отклонил соединение (код ${rep})`);
  }
  if (buf.length < 5) return null;
  const atyp = buf[3];
  let addrLen;
  if (atyp === 1) addrLen = 4;
  else if (atyp === 4) addrLen = 16;
  else if (atyp === 3) addrLen = buf[4];
  else throw new Error('SOCKS-прокси вернул неизвестный тип адреса');
  const need = 4 + (atyp === 3 ? 1 + buf[4] : addrLen) + 2;
  if (buf.length < need) return null;
  return { result: true, consume: need };
}

async function socksHandshake(proxy, targetHost, targetPort, timeoutMs) {
  const socket = await connectProxy(proxy, timeoutMs);
  try {
    const hasAuth = !!(proxy.username || proxy.password);
    const methods = hasAuth ? [0, 2] : [0];
    const greeting = Buffer.from([5, methods.length, ...methods]);
    const greetingReply = await exchange(socket, greeting, (buf) => {
      if (buf.length < 2) return null;
      if (buf[0] !== 5) throw new Error('SOCKS-прокси вернул некорректный ответ');
      return { result: buf.subarray(0, 2), consume: 2 };
    }, timeoutMs, 'SOCKS5-прокси');
    const method = greetingReply[1];
    if (method === 0xff) throw new Error('SOCKS5-прокси не принял способ авторизации');
    if (method === 2) {
      if (!hasAuth) throw new Error('SOCKS5-прокси требует логин и пароль');
      const u = Buffer.from(proxy.username, 'utf8');
      const p = Buffer.from(proxy.password, 'utf8');
      if (u.length > 255 || p.length > 255) throw new Error('Слишком длинные логин или пароль прокси');
      const authReq = Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]);
      const authReply = await exchange(socket, authReq, (buf) => {
        if (buf.length < 2) return null;
        return { result: buf.subarray(0, 2), consume: 2 };
      }, timeoutMs, 'SOCKS5-прокси');
      if (authReply[1] !== 0) throw new Error('SOCKS5-прокси: неверный логин или пароль');
    } else if (method !== 0) {
      throw new Error(`SOCKS5-прокси предложил неподдерживаемый способ авторизации (${method})`);
    }

    let host = String(targetHost || '');
    let atyp;
    let addr;
    if (net.isIPv4(host)) {
      atyp = 1;
      addr = Buffer.from(host.split('.').map(Number));
    } else if (net.isIPv6(host)) {
      atyp = 4;
      addr = Buffer.alloc(16);
      // Разворачиваем сжатую запись IPv6 через встроенный парсер URL.
      const expanded = new URL(`http://[${host}]/`).hostname.replace(/^\[|\]$/g, '');
      const halves = expanded.split('::');
      const left = halves[0] ? halves[0].split(':') : [];
      const right = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
      const groups = [...left];
      if (halves.length > 1) while (groups.length + right.length < 8) groups.push('0');
      groups.push(...right);
      for (let i = 0; i < 8; i++) addr.writeUInt16BE(parseInt(groups[i] || '0', 16) || 0, i * 2);
    } else {
      atyp = 3;
      const hostBuf = Buffer.from(host, 'utf8');
      if (hostBuf.length > 255) throw new Error('Слишком длинное имя хоста');
      addr = Buffer.concat([Buffer.from([hostBuf.length]), hostBuf]);
    }
    const connectReq = Buffer.concat([
      Buffer.from([5, 1, 0, atyp]),
      addr,
      Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
    ]);
    await exchange(socket, connectReq, socksReply, timeoutMs, 'SOCKS5-прокси');
  } catch (e) {
    try { socket.destroy(); } catch {}
    throw e;
  }
  socket.setTimeout(0);
  socket.on('error', () => {});
  return socket;
}

async function openTunnel(proxy, targetHost, targetPort, timeoutMs) {
  if (proxy.protocol === 'socks5') return socksHandshake(proxy, targetHost, targetPort, timeoutMs);
  return httpConnect(proxy, targetHost, targetPort, timeoutMs);
}

class TunnelHttpsAgent extends https.Agent {
  constructor(proxy, timeoutMs) {
    super({ keepAlive: false });
    this.proxy = proxy;
    this.timeoutMs = timeoutMs;
  }

  createConnection(options, callback) {
    const targetHost = String(options.host || options.hostname || '').replace(/^\[|\]$/g, '');
    const targetPort = Number(options.port) || 443;
    openTunnel(this.proxy, targetHost, targetPort, this.timeoutMs)
      .then((socket) => {
        const tlsSocket = tls.connect({
          socket,
          ALPNProtocols: ['http/1.1'],
          ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
        });
        let done = false;
        const finish = (err) => {
          if (done) return;
          done = true;
          if (err) {
            try { tlsSocket.destroy(); } catch {}
            callback(err);
          } else {
            callback(null, tlsSocket);
          }
        };
        tlsSocket.once('secureConnect', () => finish(null));
        tlsSocket.once('error', finish);
      })
      .catch((err) => callback(err));
  }
}

class TunnelHttpAgent extends http.Agent {
  constructor(proxy, timeoutMs) {
    super({ keepAlive: false });
    this.proxy = proxy;
    this.timeoutMs = timeoutMs;
  }

  createConnection(options, callback) {
    const targetHost = String(options.host || options.hostname || '').replace(/^\[|\]$/g, '');
    const targetPort = Number(options.port) || 80;
    openTunnel(this.proxy, targetHost, targetPort, this.timeoutMs)
      .then((socket) => {
        callback(null, socket);
        // Сокет после рукопожатия был поставлен на паузу (чтобы не потерять
        // данные, пришедшие вместе с ответом прокси). Возобновляем чтение после
        // того, как HTTP-клиент повесит на сокет свой парсер.
        setImmediate(() => { try { socket.resume(); } catch {} });
      })
      .catch((err) => callback(err));
  }
}

function wrapResponse(res, finalUrl) {
  const headers = {
    get(name) {
      const v = res.headers[String(name || '').toLowerCase()];
      if (v === undefined || v === null) return null;
      return Array.isArray(v) ? v.join(', ') : String(v);
    },
  };
  return {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    status: res.statusCode,
    statusText: res.statusMessage || '',
    url: finalUrl,
    headers,
    body: res,
    async text() {
      const chunks = [];
      for await (const chunk of res) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString('utf8');
    },
    async json() {
      return JSON.parse(await this.text());
    },
    async arrayBuffer() {
      const chunks = [];
      for await (const chunk of res) chunks.push(Buffer.from(chunk));
      const buf = Buffer.concat(chunks);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function stripBody(headers) {
  const out = { ...headers };
  for (const k of Object.keys(out)) {
    if (/^content-(length|type)$/i.test(k)) delete out[k];
  }
  return out;
}

function httpRequestViaAgent(targetUrl, opts, agent, transport, extraOpts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = { ...(opts.headers || {}) };
    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null && method !== 'GET' && method !== 'HEAD') {
      bodyBuf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body));
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) headers['Content-Length'] = String(bodyBuf.length);
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'connection')) headers.Connection = 'close';
    const timeoutMs = Number(opts.timeoutMs) || 30000;
    let settled = false;
    let req;
    let resObj = null;
    const signal = opts.signal;
    const cleanupSignal = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      try { req && req.destroy(new Error('Запрос отменён')); } catch {}
    };
    try {
      req = transport.request({
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: `${u.pathname || '/'}${u.search || ''}`,
        method,
        headers,
        agent,
        ...extraOpts,
      }, (res) => {
        settled = true;
        resObj = res;
        res.once('close', cleanupSignal);
        resolve({ req, res });
      });
    } catch (e) {
      cleanupSignal();
      reject(e);
      return;
    }
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Таймаут запроса через прокси'));
    });
    req.on('error', (err) => {
      cleanupSignal();
      if (!settled) {
        settled = true;
        reject(err);
      } else if (resObj) {
        resObj.destroy(err);
      }
    });
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function requestOnce(targetUrl, proxy, opts) {
  const u = new URL(targetUrl);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Неподдерживаемый протокол: ${u.protocol}`);
  const method = String(opts.method || 'GET').toUpperCase();
  const headers = { ...(opts.headers || {}) };
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
    headers.Host = u.port ? `${u.hostname}:${u.port}` : u.hostname;
  }
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')) {
    headers['User-Agent'] = 'KotomarhLauncher/0.1.0 (local Minecraft launcher)';
  }
  const timeoutMs = Number(opts.timeoutMs) || 30000;

  if (u.protocol === 'https:') {
    const agent = new TunnelHttpsAgent(proxy, timeoutMs);
    const { req, res } = await httpRequestViaAgent(targetUrl, { ...opts, headers }, agent, https);
    return { req, res, agent };
  }

  // HTTP-цель: через HTTP/HTTPS-прокси отправляем absolute-form запрос напрямую прокси.
  if (proxy.protocol === 'http' || proxy.protocol === 'https') {
    const proxyHeaders = { ...headers };
    const auth = basicAuthHeader(proxy);
    if (auth) proxyHeaders['Proxy-Authorization'] = auth;
    return requestHttpViaProxyAbsolute(targetUrl, proxy, { ...opts, headers, method }, proxyHeaders, timeoutMs);
  }

  // SOCKS5 + HTTP-цель — туннель до цели.
  const agent = new TunnelHttpAgent(proxy, timeoutMs);
  const { req, res } = await httpRequestViaAgent(targetUrl, { ...opts, headers }, agent, http);
  return { req, res, agent };
}

function requestHttpViaProxyAbsolute(targetUrl, proxy, opts, proxyHeaders, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = proxy.protocol === 'https' ? https : http;
    const u = new URL(targetUrl);
    const method = String(opts.method || 'GET').toUpperCase();
    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null && method !== 'GET' && method !== 'HEAD') {
      bodyBuf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body));
      if (!Object.keys(proxyHeaders).some((k) => k.toLowerCase() === 'content-length')) proxyHeaders['Content-Length'] = String(bodyBuf.length);
    }
    if (!Object.keys(proxyHeaders).some((k) => k.toLowerCase() === 'connection')) proxyHeaders.Connection = 'close';
    const agent = transport === https ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
    let settled = false;
    let resObj = null;
    let req;
    const signal = opts.signal;
    const onAbort = () => { try { req && req.destroy(new Error('Запрос отменён')); } catch {} };
    const cleanupSignal = () => { if (signal && onAbort) signal.removeEventListener('abort', onAbort); };
    try {
      req = transport.request({
        hostname: proxy.host,
        port: proxy.port,
        path: targetUrl,
        method,
        headers: proxyHeaders,
        agent,
      }, (res) => {
        settled = true;
        resObj = res;
        res.once('close', cleanupSignal);
        res.once('close', () => agent.destroy());
        resolve({ req, res, agent });
      });
    } catch (e) {
      cleanupSignal();
      reject(e);
      return;
    }
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Таймаут запроса через прокси')));
    req.on('error', (err) => {
      cleanupSignal();
      agent.destroy();
      if (!settled) {
        settled = true;
        reject(err);
      } else if (resObj) {
        resObj.destroy(err);
      }
    });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function requestViaProxy(rawUrl, proxy, opts = {}) {
  const redirectMode = opts.redirect === undefined ? 'follow' : opts.redirect;
  let currentUrl = String(rawUrl);
  let method = String(opts.method || 'GET').toUpperCase();
  let body = opts.body;
  let headers = { ...(opts.headers || {}) };
  const maxRedirects = Number.isFinite(Number(opts.maxRedirects)) ? Number(opts.maxRedirects) : 6;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let req;
    let res;
    let agent;
    try {
      const r = await requestOnce(currentUrl, proxy, { ...opts, method, headers, body });
      req = r.req;
      res = r.res;
      agent = r.agent;
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      throw new Error(msg);
    }
    const loc = res.headers && res.headers.location;
    const isRedirect = res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 || res.statusCode === 307 || res.statusCode === 308;
    if (isRedirect && loc && redirectMode === 'follow') {
      try { res.resume(); } catch {}
      try { if (agent) agent.destroy(); } catch {}
      if (hop >= maxRedirects) throw new Error('Слишком много перенаправлений');
      let next;
      try {
        next = new URL(loc, currentUrl).toString();
      } catch {
        throw new Error('Прокси/сервер вернул некорректный адрес перенаправления');
      }
      currentUrl = next;
      if (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        headers = stripBody(headers);
      }
      continue;
    }
    const wrapped = wrapResponse(res, currentUrl);
    if (agent) {
      const origDestroy = wrapped.body && typeof wrapped.body.destroy === 'function' ? wrapped.body.destroy.bind(wrapped.body) : null;
      const destroyAgent = () => { try { agent.destroy(); } catch {} };
      if (wrapped.body && typeof wrapped.body.once === 'function') {
        wrapped.body.once('close', destroyAgent);
        wrapped.body.once('end', destroyAgent);
        wrapped.body.once('error', destroyAgent);
      }
      // Если тело не читают — агент всё равно закроется по Connection: close.
      if (origDestroy) wrapped._destroyBody = origDestroy;
    }
    return wrapped;
  }
  throw new Error('Слишком много перенаправлений');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CONN_RETRY_RE = /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET|ECONNABORTED/i;

async function withConnRetry(fn, attempts) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e || '');
      if (i >= attempts - 1 || !CONN_RETRY_RE.test(msg)) throw e;
      await sleep(400 + i * 400);
    }
  }
  throw lastErr;
}

async function request(rawUrl, opts = {}) {
  let proxy;
  if (opts.proxyUrl !== undefined) {
    proxy = parseProxy(opts.proxyUrl);
  } else {
    const cfg = getProxyConfig();
    if (!cfg.enabled) throw new Error('Прокси выключен в настройках');
    proxy = parseProxy(cfg.url);
  }
  const method = String(opts.method || 'GET').toUpperCase();
  const attempts = method === 'GET' || method === 'HEAD' ? 3 : 1;
  try {
    return await withConnRetry(() => requestViaProxy(rawUrl, proxy, opts), attempts);
  } catch (e) {
    const msg = String((e && e.message) || e || 'ошибка');
    if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|ETIMEDOUT|ECONNABORTED/i.test(msg)) {
      throw new Error(`Не удалось подключиться через прокси ${proxy.host}:${proxy.port}: ${msg}`);
    }
    throw e;
  }
}

async function test(rawProxyUrl) {
  const raw = String(rawProxyUrl || getProxyConfig().url || '').trim();
  const started = Date.now();
  if (!raw) return { ok: false, status: 0, ms: 0, error: 'Укажите адрес прокси, например http://127.0.0.1:10810' };
  let proxy;
  try {
    proxy = parseProxy(raw);
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - started, error: e.message };
  }
  try {
    const res = await withConnRetry(() => requestViaProxy(CF_PROBE_URL, proxy, {
      headers: CF_PROBE_HEADERS,
      timeoutMs: 15000,
      redirect: 'follow',
    }), 3);
    let text = '';
    try { text = await res.text(); } catch {}
    const ms = Date.now() - started;
    if (!res.ok) {
      const tip = res.status === 403 ? ' (Cloudflare заблокировал запрос — попробуйте другой прокси/VPN)' : '';
      return { ok: false, status: res.status, ms, error: `Сервер ответил HTTP ${res.status}${tip}` };
    }
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    if (!parsed || !Array.isArray(parsed.data)) {
      return { ok: false, status: res.status, ms, error: 'Прокси вернул не JSON-ответ CurseForge' };
    }
    return { ok: true, status: res.status, ms };
  } catch (e) {
    const msg = String((e && e.message) || e || 'ошибка').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return { ok: false, status: 0, ms: Date.now() - started, error: msg };
  }
}

module.exports = {
  isEnabled,
  getProxyConfig,
  request,
  test,
  _parseProxy: parseProxy,
  _openTunnel: openTunnel,
};
