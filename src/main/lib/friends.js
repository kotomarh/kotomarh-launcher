'use strict';

/**
 * Друзья: список в userData/friends.json, добавление по нику через Mojang,
 * аватарка-голова из скина. Онлайн-статус недоступен: Mojang его не отдаёт.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const settings = require('./settings');
const skins = require('./skins');
const { readJson, writeJson, ensureDir, UA } = require('./util');

const ONLINE_NOTE = 'Онлайн-статус недоступен: Mojang не отдаёт, кто сейчас в игре.';

function dir() {
  return ensureDir(path.join(settings.getPaths().userData, 'friends'));
}
function indexFile() {
  return path.join(settings.getPaths().userData, 'friends.json');
}
function load() {
  const raw = readJson(indexFile(), null);
  const items = raw && Array.isArray(raw.items) ? raw.items.filter((x) => x && x.id && x.nick) : [];
  return { version: 1, items };
}
function save(data) {
  writeJson(indexFile(), data);
}
function headFile(id) {
  return path.join(dir(), `${String(id).replace(/[^a-zA-Z0-9_-]/g, '_')}.png`);
}
function viewItem(item) {
  const f = headFile(item.id);
  const head = fs.existsSync(f) ? 'data:image/png;base64,' + fs.readFileSync(f).toString('base64') : null;
  return { ...item, head };
}
function list() {
  const data = load();
  return { items: data.items.map(viewItem), note: ONLINE_NOTE };
}

async function add(nick, opts = {}) {
  const clean = String(nick || '').trim();
  if (!skins.NICK_RE.test(clean)) throw new Error('Ник может содержать только латинские буквы, цифры и _ (от 2 до 16 символов)');
  const data = load();
  if (data.items.some((x) => x.nick.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`Игрок ${clean} уже есть в друзьях`);
  }
  const prof = await skins.lookupProfile(clean);
  if (!prof.found && !opts.allowOffline) {
    return { notFound: true, nick: clean };
  }
  let item;
  if (prof.found) {
    item = {
      id: prof.uuid,
      nick: prof.name,
      uuid: prof.uuid,
      skinUrl: prof.skinUrl || '',
      model: prof.model || 'wide',
      offline: false,
      addedAt: Date.now(),
    };
    if (prof.skinUrl) {
      try {
        const res = await fetch(prof.skinUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const { data: rgba } = skins.normalizeSkinPng(buf);
          fs.writeFileSync(headFile(item.id), skins.renderHeadPng(rgba));
        }
      } catch {}
    }
  } else {
    const h = crypto.createHash('md5').update(clean.toLowerCase()).digest('hex').slice(0, 10);
    item = {
      id: `offline-${h}`,
      nick: clean,
      uuid: '',
      skinUrl: '',
      model: 'wide',
      offline: true,
      addedAt: Date.now(),
    };
  }
  data.items.push(item);
  save(data);
  return { notFound: false, item: viewItem(item), friends: { items: data.items.map(viewItem), note: ONLINE_NOTE } };
}

function remove(idOrNick) {
  const key = String(idOrNick || '').trim().toLowerCase();
  const data = load();
  const idx = data.items.findIndex((x) => x.id.toLowerCase() === key || x.nick.toLowerCase() === key);
  if (idx < 0) throw new Error('Друг не найден');
  const [item] = data.items.splice(idx, 1);
  try { const f = headFile(item.id); if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
  save(data);
  return { items: data.items.map(viewItem), note: ONLINE_NOTE };
}

module.exports = { ONLINE_NOTE, list, add, remove };
