#!/usr/bin/env node
'use strict';

/**
 * Kotomarh Launcher — консольный помощник для подбора и установки шейдеров и ресурс-паков.
 * Лаунчер копирует этот файл в userData и кладёт рядом helper.json (порт + токен).
 * Связывается с запущенным лаунчером по локальному HTTP (127.0.0.1).
 *
 * Команды:
 *   state
 *   search <shader|resourcepack> <запрос…> [--category a,b] [--limit N] [--sort downloads|newest|updated|relevance]
 *   install <shader|resourcepack> <slug|projectId>
 *   list [shader|resourcepack]
 *   activate <shader|resourcepack> <файл|slug|none>
 *   deactivate <shader|resourcepack> <файл|slug>
 *   remove <shader|resourcepack> <файл|slug>
 *   iris
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const HELP_FILE = path.join(__dirname, 'helper.json');

const USAGE = `Kotomarh Launcher — помощник по шейдерам и ресурс-пакам

  state
  search <shader|resourcepack> <запрос…> [--category a,b] [--limit N] [--sort relevance|downloads|newest|updated]
  install <shader|resourcepack> <slug|projectId>
  list [shader|resourcepack]
  activate <shader|resourcepack> <файл|slug|none>
  deactivate <shader|resourcepack> <файл|slug>
  remove <shader|resourcepack> <файл|slug>
  iris
  multithread [status|install|enable|disable] [--threads N]   (наш мод Kotomarh Multithread — Java-агент в kotomarh/)
`;

function usage(out) {
  (out || process.stdout).write(USAGE + '\n');
}

function kindArg(s) {
  const v = String(s || '').toLowerCase();
  if (['shader', 'shaders', 'шейдер', 'шейдеры'].includes(v)) return 'shader';
  if (['resourcepack', 'resourcepacks', 'rp', 'packs', 'pack', 'ресурспак', 'ресурс-пак', 'ресурспаки'].includes(v)) return 'resourcepack';
  throw new Error(`Неизвестный тип «${s}». Нужно: shader или resourcepack`);
}

function parseArgs(args) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a === 'string' && a.startsWith('--')) {
      const eq = a.indexOf('=');
      let k;
      let v;
      if (eq > 0) {
        k = a.slice(2, eq);
        v = a.slice(eq + 1);
      } else {
        k = a.slice(2);
        if (i + 1 < args.length && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--')) v = args[++i];
        else v = 'true';
      }
      if (opts[k] === undefined) opts[k] = v;
      else opts[k] = [].concat(opts[k], v);
    } else {
      pos.push(a);
    }
  }
  return { pos, opts };
}

function loadHelper() {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(HELP_FILE, 'utf8'));
  } catch {
    throw new Error('Не найден helper.json рядом со скриптом — запустите Kotomarh Launcher и повторите.');
  }
  if (!info || !info.port || !info.token) throw new Error('helper.json повреждён — перезапустите лаунчер.');
  return info;
}

function request(method, urlPath, body) {
  const info = loadHelper();
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: info.port,
        path: urlPath,
        method,
        headers: {
          'x-kotomarh-token': info.token,
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          if (res.statusCode >= 400) {
            reject(new Error((json && json.error) || `HTTP ${res.statusCode}: ${text.slice(0, 300)}`));
          } else if (!json) {
            reject(new Error('Пустой ответ от лаунчера'));
          } else {
            resolve(json);
          }
        });
      }
    );
    req.setTimeout(10 * 60 * 1000, () => req.destroy(new Error('Таймаут ожидания ответа лаунчера')));
    req.on('error', (e) => {
      if (e && e.code === 'ECONNREFUSED') reject(new Error('Лаунчер не запущен (или уже закрыт) — помощник работает только при открытом Kotomarh Launcher.'));
      else reject(new Error(e.message || String(e)));
    });
    if (data) req.write(data);
    req.end();
  });
}

const KIND_RU = { shader: 'шейдер-пак', resourcepack: 'ресурс-пак' };

function fmtDownloads(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',')} млн`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',')} тыс.`;
  return String(n);
}

function printState(d) {
  const lines = [];
  lines.push(`Сборка: Minecraft ${d.mcVersion || '?'} · ${d.loader || '?'}${d.loaderVersion ? ' ' + d.loaderVersion : ''}`);
  lines.push(
    `Iris: ${
      d.iris && d.iris.installed
        ? `установлен (${d.iris.fileName || d.iris.version || 'iris'})`
        : d.iris && d.iris.disabled
          ? `выключен в mods (${d.iris.fileName || 'iris'}) — включится сам при install shader или командой iris`
          : 'НЕ установлен — для шейдеров нужен, установится сам при install shader'
    }`
  );
  const mt = d.multithread || {};
  lines.push(
    `Kotomarh Multithread (наш мод, Java-агент в kotomarh/): ${
      mt.installed && mt.enabled
        ? `включён, версия ${mt.version || mt.sourceVersion || '?'}${mt.threads ? `, потоков: ${mt.threads}` : ''}`
        : mt.installed
          ? 'установлен, но выключен'
          : 'не установлен — команда: multithread install'
    }`
  );
  const a = d.shader || {};
  lines.push(
    `Активный шейдер: ${
      a.active
        ? a.active
        : a.shaderEnabled && a.shaderPack
          ? `шейдеры включены, но файла ${a.shaderPack} нет в shaderpacks`
          : a.shaderPack
            ? `выключены (в iris.properties записан ${a.shaderPack}, enableShaders=false)`
            : 'не выбран (шейдеры выключены)'
    }`
  );
  const inGame = (d.resourcepack && d.resourcepack.enabledInGame) || [];
  lines.push(`Ресурс-паки в игре (options.txt): ${inGame.length ? inGame.join(', ') : 'нет'}`);
  for (const kind of ['shader', 'resourcepack']) {
    const items = (d.installed && d.installed[kind]) || [];
    lines.push(`${kind === 'shader' ? 'Установленные шейдеры' : 'Установленные ресурс-паки'} (${(d.dirs && d.dirs[kind]) || ''}): ${items.length ? '' : 'нет'}`);
    for (const it of items) {
      const flags = [];
      if (!it.enabled) flags.push('выключен');
      if (it.active) flags.push('АКТИВЕН');
      if (it.inGame) flags.push('в игре');
      if (it.compat === false) flags.push('другой формат');
      lines.push(`  - ${it.fileName} — ${it.name}${it.version ? ' ' + it.version : ''}${flags.length ? ' [' + flags.join(', ') + ']' : ''}`);
    }
  }
  console.log(lines.join('\n'));
}

function printSearch(d) {
  const lines = [];
  lines.push(`Найдено: ${d.total} (${d.kind === 'shader' ? 'шейдеры' : 'ресурс-паки'}, Minecraft ${d.mc || '?'}). Показано: ${d.hits.length}.`);
  d.hits.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.slug} — ${h.title}`);
    lines.push(`   автор: ${h.author || '?'} | скачиваний: ${fmtDownloads(h.downloads)} | категории: ${(h.categories || []).join(', ') || '—'}${h.installed ? ` | установлен: ${h.installed}` : ''}`);
    if (h.description) lines.push(`   ${String(h.description).replace(/\s+/g, ' ').slice(0, 220)}`);
  });
  console.log(lines.join('\n'));
}

function printInstall(kind, d) {
  const lines = [];
  const inst = d.installed || [];
  const unch = d.unchanged || [];
  for (const x of inst) {
    lines.push(`${x.status === 'replaced' ? 'Обновлено' : 'Установлено'}: ${x.title} ${x.versionNumber} → ${(d.dirs && d.dirs[kind]) || (kind === 'shader' ? 'shaderpacks' : 'resourcepacks')}/${x.fileName}`);
  }
  for (const x of unch) lines.push(`Уже установлено: ${x.title} ${x.versionNumber || ''} (файл не менялся)`);
  if (!inst.length && !unch.length) lines.push('Ничего не установлено.');
  if (d.iris) {
    if (d.iris.installed) lines.push(`Iris установлен: ${d.iris.version || ''} ${d.iris.fileName || ''}`.trim());
    else if (d.iris.already && d.iris.enabledNow) lines.push(`Iris был выключен в mods — включён (${d.iris.fileName || 'iris'}).`);
    else if (d.iris.already) lines.push('Iris уже установлен.');
    else if (d.iris.error) lines.push(`Iris установить не удалось (${d.iris.error}) — шейдеры без него не заработают.`);
    else lines.push('Iris установить не удалось — шейдеры без него не заработают.');
  }
  for (const w of d.warnings || []) lines.push(`Предупреждение: ${w}`);
  const next = d.next || [];
  if (next.length) lines.push(`Дальше: ${next.join(' ; ')}`);
  console.log(lines.join('\n'));
}

function printList(kind, d) {
  const lines = [];
  for (const k of kind ? [kind] : ['shader', 'resourcepack']) {
    const list = ((d.installed && d.installed[k]) || []);
    lines.push(`${k === 'shader' ? 'Шейдеры' : 'Ресурс-паки'} (${list.length}): ${list.length ? '' : 'нет'}`);
    for (const it of list) {
      const flags = [];
      if (!it.enabled) flags.push('выключен');
      if (it.active) flags.push('АКТИВЕН');
      if (it.inGame) flags.push('в игре');
      if (it.compat === false) flags.push('другой формат');
      lines.push(`  - ${it.fileName} — ${it.name}${it.version ? ' ' + it.version : ''}${flags.length ? ' [' + flags.join(', ') + ']' : ''}`);
    }
  }
  if (d.shader) lines.push(`Активный шейдер: ${d.shader.active || 'нет'}`);
  if (d.resourcepack) lines.push(`В игре: ${(d.resourcepack.enabledInGame || []).join(', ') || 'нет'}`);
  console.log(lines.join('\n'));
}

async function main() {
  const raw = process.argv.slice(2);
  const cmd = String(raw.shift() || '').toLowerCase();
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    usage();
    return;
  }
  if (cmd === 'state') {
    printState(await request('GET', '/state'));
    return;
  }
  if (cmd === 'iris') {
    const d = await request('POST', '/iris', {});
    console.log(
      d.installed || d.already
        ? `Iris готов: ${d.version || ''} ${d.fileName || ''}`.trim() + (d.enabledNow ? ' (был выключен — включён)' : '')
        : 'Не удалось установить Iris' + (d.error ? `: ${d.error}` : '')
    );
    for (const w of d.warnings || []) console.log('Предупреждение: ' + w);
    return;
  }
  if (cmd === 'search') {
    const { pos, opts } = parseArgs(raw);
    const kind = kindArg(pos[0]);
    const query = pos.slice(1).join(' ').trim();
    const cats = []
      .concat(opts.category || [], opts.categories || [])
      .flatMap((s) => String(s).split(','))
      .map((s) => s.trim())
      .filter(Boolean);
    const qs = new URLSearchParams({
      kind,
      q: query,
      limit: String(opts.limit || 10),
      sort: String(opts.sort || 'relevance'),
    });
    if (cats.length) qs.set('categories', cats.join(','));
    const d = await request('GET', '/search?' + qs.toString());
    printSearch(d);
    return;
  }
  if (cmd === 'install') {
    const { pos } = parseArgs(raw);
    const kind = kindArg(pos[0]);
    const ref = String(pos[1] || '').trim();
    if (!ref) throw new Error('Укажите slug или projectId: install ' + kind + ' <slug>');
    const d = await request('POST', '/install', { kind, ref });
    printInstall(kind, d);
    return;
  }
  if (cmd === 'list') {
    const kind = raw[0] ? kindArg(raw[0]) : '';
    const d = await request('GET', '/list' + (kind ? '?kind=' + kind : ''));
    printList(kind, d);
    return;
  }
  if (cmd === 'activate') {
    const { pos } = parseArgs(raw);
    const kind = kindArg(pos[0]);
    const ref = String(pos[1] || '').trim();
    if (!ref) throw new Error('Укажите файл или slug: activate ' + kind + ' <файл|slug|none>');
    const d = await request('POST', '/activate', { kind, ref });
    if (kind === 'shader') {
      console.log(d.active ? `Активный шейдер: ${d.active} (записан в config/iris.properties, enableShaders=true)` : 'Шейдеры выключены (enableShaders=false в config/iris.properties)');
    } else {
      console.log(`Ресурс-паки в options.txt: ${(d.enabledInGame || []).join(', ') || 'нет'}`);
      if (d.note) console.log(d.note);
    }
    return;
  }
  if (cmd === 'deactivate') {
    const { pos } = parseArgs(raw);
    const kind = kindArg(pos[0]);
    const ref = String(pos[1] || '').trim();
    if (!ref) throw new Error('Укажите файл или slug: deactivate ' + kind + ' <файл|slug>');
    const d = await request('POST', '/deactivate', { kind, ref });
    if (kind === 'shader') console.log(d.active ? `Активный шейдер: ${d.active}` : 'Шейдеры выключены');
    else console.log(`Ресурс-паки в options.txt: ${(d.enabledInGame || []).join(', ') || 'нет'}`);
    return;
  }
  if (cmd === 'multithread' || cmd === 'ownmod') {
    const sub = String(raw.shift() || 'status').toLowerCase();
    const { opts } = parseArgs(raw);
    let action = 'status';
    if (sub === 'install' || sub === 'on') action = 'install';
    else if (sub === 'enable') action = 'enable';
    else if (sub === 'disable' || sub === 'off') action = 'disable';
    else if (sub === 'status' || sub === 'list') action = 'status';
    else throw new Error(`Неизвестное действие multithread: ${sub}. Можно: status, install, enable, disable`);
    const d = await request('POST', '/multithread', { action, threads: opts.threads ? Number(opts.threads) : undefined });
    const m = d.multithread || {};
    if (m.installed && m.enabled) {
      console.log(`Kotomarh Multithread включён: версия ${m.version || m.sourceVersion || '?'}, потоков: ${m.threads || '?'}.`);
      console.log(`Файлы: ${m.path} и ${m.configPath} (Java-агент, подключается через -javaagent; в папке mods/ его нет и не должно быть).`);
      console.log('Строка «Kotomarh Multithread» появится в F3 после следующего запуска игры.');
    } else if (m.installed) {
      console.log('Kotomarh Multithread установлен, но выключен. Включить: multithread enable');
    } else {
      console.log('Kotomarh Multithread не установлен. Установить: multithread install');
    }
    return;
  }
  if (cmd === 'remove' || cmd === 'delete') {
    const { pos } = parseArgs(raw);
    const kind = kindArg(pos[0]);
    const ref = String(pos[1] || '').trim();
    if (!ref) throw new Error('Укажите файл или slug: remove ' + kind + ' <файл>');
    const d = await request('POST', '/remove', { kind, ref });
    console.log(`Удалено (в корзину): ${d.fileName}`);
    return;
  }
  throw new Error(`Неизвестная команда «${cmd}». Запустите без аргументов, чтобы увидеть справку.`);
}

main().catch((e) => {
  process.stderr.write('Ошибка: ' + (e && e.message ? e.message : String(e)) + '\n');
  process.exit(1);
});
