'use strict';

/**
 * Мини-клиент UPnP IGD (SSDP + SOAP): открывает порт на роутере для сервера,
 * чтобы друзья из интернета могли подключаться без ручной настройки.
 * Всё делается тихо: если роутер не поддерживает UPnP, возвращаем понятную ошибку.
 */

const dgram = require('dgram');
const http = require('http');
const os = require('os');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const URN_IMMEDIATELY = 1000;

function localInterfaces() {
  const ifs = os.networkInterfaces();
  const list = [];
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name] || []) {
      if (!it || it.internal) continue;
      const fam = it.family === 'IPv4' || it.family === 4;
      if (!fam || !it.address || it.address.startsWith('169.254.')) continue;
      list.push({ name, address: it.address });
    }
  }
  // Приоритет: Wi-Fi / Ethernet, затем остальные (VPN/виртуальные адаптеры в конце)
  const rank = (n) => {
    const s = String(n).toLowerCase();
    if (/wi-?fi|wlan|беспровод|ethernet|ethernet 2|ethernet 3|локальная сеть|сетевое подключение/.test(s)) return 0;
    if (/virtual|vmware|vbox|hyper-v|vethernet|loopback|tailscale|radmin|hamachi|zerotier|wintun|tun |tap /.test(s)) return 2;
    return 1;
  };
  list.sort((a, b) => rank(a.name) - rank(b.name));
  return list;
}

function localIp() {
  const list = localInterfaces();
  return list[0] ? list[0].address : '';
}

/**
 * Ищет UPnP-роутер. Важно: при нескольких активных интерфейсах (VPN, Radmin, Wi-Fi)
 * широковещательный SSDP без привязки к адресу может уйти не в ту сеть, поэтому
 * шлём M-SEARCH с каждого локального IPv4 отдельно и собираем все ответы.
 */
function discoverAll(timeoutMs = 3000) {
  return new Promise((resolve) => {
    const addrs = localInterfaces().map((x) => x.address);
    const socks = new Map();
    const found = new Map();
    let finished = false;
    let finishTimer = null;
    const closeAll = () => {
      for (const s of socks.values()) { try { s.close(); } catch {} }
      socks.clear();
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (finishTimer) clearTimeout(finishTimer);
      closeAll();
      const list = [...found.values()].sort((a, b) => score(a) - score(b));
      resolve(list);
    };
    const score = (r) => {
      let s = 0;
      if (/InternetGatewayDevice|WANIPConnection|WANPPPConnection/i.test(r.st || '')) s -= 10;
      if (/upnp:rootdevice/i.test(r.st || '')) s += 2;
      if (/chromecast|google|dial|mediaserver/i.test(`${r.server || ''} ${r.st || ''}`)) s += 10;
      return s;
    };
    const timer = setTimeout(finish, timeoutMs);
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\n' +
      `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
      'MAN: "ssdp:discover"\r\n' +
      'MX: 2\r\n' +
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n',
      'utf8'
    );
    const onMessage = (buf) => {
      const text = buf.toString('utf8');
      const loc = (text.match(/^location:\s*(\S+)/im) || [])[1];
      if (!loc) return;
      const st = (text.match(/^st:\s*(.+)$/im) || [])[1] || '';
      const server = (text.match(/^server:\s*(.+)$/im) || [])[1] || '';
      if (!found.has(loc)) {
        found.set(loc, { location: loc.trim(), st: st.trim(), server: server.trim() });
        if (!finishTimer) finishTimer = setTimeout(finish, 350);
      }
    };
    const sendOn = (bindAddr) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      socks.set(bindAddr || '__any__', sock);
      sock.on('error', () => {});
      sock.on('message', onMessage);
      const send = () => {
        if (finished) return;
        try { sock.setBroadcast(true); sock.setMulticastTTL(2); } catch {}
        sock.send(msg, 0, msg.length, SSDP_PORT, SSDP_ADDR, () => {});
      };
      try {
        sock.bind(0, bindAddr || undefined, send);
      } catch {
        try { sock.bind(0, send); } catch {}
      }
    };
    for (const a of addrs) sendOn(a);
    // Запасной вариант без привязки к интерфейсу (если список адресов пуст или нестандартная сеть)
    sendOn('');
  });
}

async function discover(timeoutMs = 3000) {
  const list = await discoverAll(timeoutMs);
  if (!list.length) throw new Error('Роутер с UPnP не найден в сети (проверьте, что UPnP включён в настройках роутера)');
  return list[0].location;
}

function httpGetText(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs, headers: { Connection: 'close' } }, (res) => {
      if (res.statusCode >= 400) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; if (data.length > 512 * 1024) req.destroy(new Error('Слишком большой ответ роутера')); });
      res.on('end', () => resolve(data));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Роутер не ответил вовремя')));
    req.on('error', reject);
  });
}

function tagText(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? m[1].trim() : '';
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function parseServices(xml, baseUrl) {
  const out = [];
  const blocks = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
  for (const b of blocks) {
    const type = tagText(b, 'serviceType');
    const controlURL = tagText(b, 'controlURL');
    if (!type || !controlURL) continue;
    let url;
    try { url = new URL(controlURL, baseUrl).toString(); } catch { continue; }
    out.push({ type, controlURL: url });
  }
  return out;
}

async function describe(location) {
  const xml = await httpGetText(location);
  const urlBase = tagText(xml, 'URLBase');
  const base = urlBase || location;
  const services = parseServices(xml, base);
  const wan = services.find((s) => /WANIPConnection|WANPPPConnection/i.test(s.type));
  if (!wan) throw new Error('На роутере не найден сервис управления интернет-подключением (WAN)');
  return { location, serviceType: wan.type, controlURL: wan.controlURL };
}

function soap(desc, action, bodyArgs, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const args = Object.entries(bodyArgs || {}).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
    const body =
      '<?xml version="1.0"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      '<s:Body>' +
      `<u:${action} xmlns:u="${desc.serviceType}">${args}</u:${action}>` +
      '</s:Body></s:Envelope>';
    let u;
    try { u = new URL(desc.controlURL); } catch { reject(new Error('Некорректный адрес управления роутером')); return; }
    const req = http.request({
      hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        'Content-Length': Buffer.byteLength(body),
        'SOAPAction': `"${desc.serviceType}#${action}"`,
        'Connection': 'close',
      },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          const code = (data.match(/<errorCode>(\d+)<\/errorCode>/i) || [])[1] || '';
          const msg = (data.match(/<errorDescription>([\s\S]*?)<\/errorDescription>/i) || [])[1] || '';
          const err = new Error(`Роутер отклонил запрос${code ? ' (' + code + ')' : ''}${msg ? ': ' + msg : ''}`);
          err.upnpCode = code ? Number(code) : 0;
          reject(err);
          return;
        }
        resolve(data);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Роутер не ответил вовремя')));
    req.on('error', reject);
    req.end(body);
  });
}

async function describeAny(timeoutMs) {
  const list = await discoverAll(timeoutMs);
  if (!list.length) throw new Error('Роутер с UPnP не найден в сети (проверьте, что UPnP включён в настройках роутера)');
  let lastErr = null;
  for (const c of list) {
    try { return await describe(c.location); } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Роутер с UPnP не найден в сети');
}

async function mapPort({ port, lanIp, timeoutMs = 4000 } = {}) {
  const p = Number(port) || 0;
  const ip = lanIp || localIp();
  if (!p) throw new Error('Не указан порт');
  if (!ip) throw new Error('Не удалось определить локальный IP для проброса порта');
  const desc = await describeAny(timeoutMs);
  let externalIp = '';
  try {
    const ext = await soap(desc, 'GetExternalIPAddress', {}, timeoutMs);
    externalIp = tagText(ext, 'NewExternalIPAddress');
  } catch {}
  await soap(desc, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: String(p),
    NewProtocol: 'TCP',
    NewInternalPort: String(p),
    NewInternalClient: ip,
    NewEnabled: '1',
    NewPortMappingDescription: 'Kotomarh Launcher Server',
    NewLeaseDuration: '0',
  }, timeoutMs);
  return { ok: true, port: p, localIp: ip, externalIp: /^\d+\.\d+\.\d+\.\d+$/.test(externalIp) && externalIp !== '0.0.0.0' ? externalIp : '', controlURL: desc.controlURL, serviceType: desc.serviceType };
}

async function unmapPort({ port, controlURL, serviceType, timeoutMs = 2000 } = {}) {
  const p = Number(port) || 0;
  if (!p) return false;
  let desc = null;
  if (controlURL && serviceType) desc = { controlURL, serviceType };
  else {
    try {
      desc = await describeAny(timeoutMs);
    } catch { return false; }
  }
  try {
    await soap(desc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: String(p), NewProtocol: 'TCP' }, timeoutMs);
    return true;
  } catch { return false; }
}

module.exports = { localIp, localInterfaces, discover, discoverAll, mapPort, unmapPort };
