'use strict';

/**
 * Профиль игрока: аватарка (загруженная картинка / лицо применённого скина / буква ника).
 * Хранится в userData/profile/avatar.png (160×160) и profile.json.
 */

const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');
const settings = require('./settings');
const { readJson, writeJson, ensureDir } = require('./util');

const AVATAR_SIZE = 160;

function dir() {
  return ensureDir(path.join(settings.getPaths().userData, 'profile'));
}
function avatarFile() {
  return path.join(dir(), 'avatar.png');
}
function metaFile() {
  return path.join(dir(), 'profile.json');
}
function readMeta() {
  const m = readJson(metaFile(), null);
  return m && typeof m === 'object' ? m : { source: 'letter' };
}
function fileDataUrl(file) {
  return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
}

function getProfileSync() {
  try {
    const meta = readMeta();
    const file = avatarFile();
    if (fs.existsSync(file)) {
      return { avatar: fileDataUrl(file), source: meta.source || 'custom', updatedAt: meta.updatedAt || 0 };
    }
    if (meta.source === 'skin') {
      // Аватарка была из скина, но файл пропал — пробуем собрать заново
      const skins = require('./skins');
      const url = skins.appliedHeadDataUrl();
      if (url) {
        try { fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64')); } catch {}
        return { avatar: url, source: 'skin', updatedAt: meta.updatedAt || Date.now() };
      }
    }
  } catch {}
  return { avatar: null, source: 'letter', updatedAt: 0 };
}

/** Устанавливает аватарку из файла-картинки (PNG/JPG/WebP и т.п.), кроп по центру. */
function setAvatarFromFile(file) {
  if (!file) throw new Error('Не выбран файл картинки');
  let img;
  try { img = nativeImage.createFromPath(file); } catch { img = null; }
  if (!img || img.isEmpty()) throw new Error('Не удалось открыть картинку — поддерживаются PNG, JPG, WebP, BMP');
  const size = img.getSize();
  const side = Math.min(size.width, size.height);
  if (!side) throw new Error('Пустая картинка');
  let square = img;
  if (size.width !== size.height) {
    square = img.crop({
      x: Math.floor((size.width - side) / 2),
      y: Math.floor((size.height - side) / 2),
      width: side,
      height: side,
    });
  }
  const resized = square.resize({ width: AVATAR_SIZE, height: AVATAR_SIZE, quality: 'best' });
  const png = resized.toPNG();
  if (!png || !png.length) throw new Error('Не удалось преобразовать картинку');
  ensureDir(dir());
  fs.writeFileSync(avatarFile(), png);
  writeJson(metaFile(), { source: 'custom', updatedAt: Date.now() });
  return getProfileSync();
}

/** Ставит аватарку-лицо применённого скина. */
function setAvatarFromSkin() {
  const skins = require('./skins');
  const lib = skins.loadLibrary();
  const head = skins.appliedHeadDataUrl();
  if (!head) throw new Error('Сначала примените скин во вкладке «Скины» — тогда лицо скина станет аватаркой');
  ensureDir(dir());
  fs.writeFileSync(avatarFile(), Buffer.from(head.split(',')[1], 'base64'));
  writeJson(metaFile(), { source: 'skin', skinId: lib.applied ? lib.applied.id : '', updatedAt: Date.now() });
  return getProfileSync();
}

function resetAvatar() {
  try { if (fs.existsSync(avatarFile())) fs.unlinkSync(avatarFile()); } catch {}
  writeJson(metaFile(), { source: 'letter', updatedAt: Date.now() });
  return getProfileSync();
}

/** Если аватарка была «из скина» — обновляет её после смены применённого скина. */
function onSkinApplied() {
  try {
    const meta = readMeta();
    if (meta.source !== 'skin') return getProfileSync();
    const skins = require('./skins');
    const head = skins.appliedHeadDataUrl();
    if (!head) return getProfileSync();
    ensureDir(dir());
    fs.writeFileSync(avatarFile(), Buffer.from(head.split(',')[1], 'base64'));
    writeJson(metaFile(), { source: 'skin', updatedAt: Date.now() });
  } catch {}
  return getProfileSync();
}

module.exports = {
  getProfileSync,
  setAvatarFromFile,
  setAvatarFromSkin,
  resetAvatar,
  onSkinApplied,
};
