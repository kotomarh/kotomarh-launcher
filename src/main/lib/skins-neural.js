'use strict';

/**
 * Нейросетевая генерация скинов (Pollinations FLUX) и универсальный разбор картинок:
 *  - PNG/JPEG/WebP → RGBA (PNG декодируем сами, JPEG/WebP — через Electron nativeImage);
 *  - апскейленные UV-текстуры 64×64/64×32 приводим к стандарту;
 *  - любую картинку-персонажа (в т.ч. арт-лист) превращаем в скин 64×64:
 *    находим фигуру, проецируем её на переднюю часть модели, остальные грани
 *    достраиваем из краёв и зеркала.
 */

const { decodePng } = require('./skins-png');
const { SkinCanvas, facesOf } = require('./skins-draw');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function nativeImageApi() {
  try {
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.nativeImage) return electron.nativeImage;
  } catch {}
  return null;
}

function isPng(buf) {
  return !!buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

function loadImage(buf) {
  if (!buf || !buf.length) throw new Error('Пустой файл картинки');
  if (isPng(buf)) {
    try {
      const img = decodePng(buf);
      return { width: img.width, height: img.height, data: img.data };
    } catch (e) {
      // Нестандартный PNG (большой размер, другой bit depth) — попробуем nativeImage ниже
      var pngErr = e;
    }
  }
  const ni = nativeImageApi();
  if (!ni) {
    if (typeof pngErr !== 'undefined') throw pngErr;
    throw new Error('Это не PNG. JPEG и WebP декодируются внутри лаунчера');
  }
  let img = null;
  try { img = ni.createFromBuffer(buf); } catch {}
  if (!img || img.isEmpty()) throw new Error('Не удалось открыть картинку (поддерживаются PNG, JPEG, WebP)');
  // decodePng рассчитан на картинки до 1024 px по стороне — большие скриншоты
  // и арт-листы аккуратно уменьшаем через nativeImage (для скина 64×64 этого достаточно).
  try {
    const size = img.getSize();
    if (size.width > 1024 || size.height > 1024) {
      const k = 1024 / Math.max(size.width, size.height);
      img = img.resize({ width: Math.max(64, Math.round(size.width * k)), height: Math.max(64, Math.round(size.height * k)), quality: 'best' });
    }
  } catch {}
  const origWidth = img.getSize().width, origHeight = img.getSize().height;
  const png = img.toPNG();
  const dec = decodePng(png);
  return { width: dec.width, height: dec.height, data: dec.data, origWidth, origHeight };
}

/** Старый формат 64×32 → 64×64 (как в Minecraft SkinTextureDownloader.processLegacySkin). */
function convertLegacySkin(src) {
  const out = new Uint8Array(64 * 64 * 4);
  out.set(src.subarray(0, 64 * 32 * 4));
  const copyMirror = (sx, sy, dx, dy, w, h) => {
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const si = ((sy + row) * 64 + (sx + col)) * 4;
        const di = ((sy + dy + row) * 64 + (sx + dx + (w - 1 - col))) * 4;
        out[di] = out[si]; out[di + 1] = out[si + 1]; out[di + 2] = out[si + 2]; out[di + 3] = out[si + 3];
      }
    }
  };
  copyMirror(4, 16, 16, 32, 4, 4);
  copyMirror(8, 16, 16, 32, 4, 4);
  copyMirror(0, 20, 24, 32, 4, 12);
  copyMirror(4, 20, 16, 32, 4, 12);
  copyMirror(8, 20, 8, 32, 4, 12);
  copyMirror(12, 20, 16, 32, 4, 12);
  copyMirror(44, 16, -8, 32, 4, 4);
  copyMirror(48, 16, -8, 32, 4, 4);
  copyMirror(40, 20, 0, 32, 4, 12);
  copyMirror(44, 20, -8, 32, 4, 12);
  copyMirror(48, 20, -16, 32, 4, 12);
  copyMirror(52, 20, -8, 32, 4, 12);
  const setNoAlpha = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) out[(y * 64 + x) * 4 + 3] = 255;
    }
  };
  setNoAlpha(0, 0, 32, 16);
  let anyTranslucent = false;
  for (let y = 0; y < 32 && !anyTranslucent; y++) {
    for (let x = 32; x < 64; x++) {
      if (out[(y * 64 + x) * 4 + 3] < 128) { anyTranslucent = true; break; }
    }
  }
  if (!anyTranslucent) {
    for (let y = 0; y < 32; y++) {
      for (let x = 32; x < 64; x++) out[(y * 64 + x) * 4 + 3] = 0;
    }
  }
  setNoAlpha(0, 16, 64, 32);
  setNoAlpha(16, 48, 48, 64);
  return out;
}

function resizeNearest(img, tw, th) {
  const out = new Uint8Array(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / th));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / tw));
      const si = (sy * img.width + sx) * 4;
      const di = (y * tw + x) * 4;
      out[di] = img.data[si]; out[di + 1] = img.data[si + 1]; out[di + 2] = img.data[si + 2]; out[di + 3] = img.data[si + 3];
    }
  }
  return out;
}

/** Похожа ли картинка на увеличенную UV-текстуру (а не на рисунок/арт)? */
function looksUpscaledTexture(img, scale) {
  if (!Number.isInteger(scale) || scale < 2 || scale > 16) return false;
  const w = img.width, h = img.height;
  if (w !== 64 * scale || (h !== 64 * scale && h !== 32 * scale)) return false;
  let same = 0, total = 0;
  const colors = new Set();
  const stepX = Math.max(1, Math.floor(w / 96));
  const stepY = Math.max(1, Math.floor(h / 96));
  for (let y = 0; y < h; y += stepY) {
    for (let x = 0; x < w; x += stepX) {
      const i = (y * w + x) * 4;
      const bx = Math.floor(x / scale) * scale;
      const by = Math.floor(y / scale) * scale;
      const j = (by * w + bx) * 4;
      const d = Math.abs(img.data[i] - img.data[j]) + Math.abs(img.data[i + 1] - img.data[j + 1]) + Math.abs(img.data[i + 2] - img.data[j + 2]);
      if (d <= 8) same++;
      total++;
      if (colors.size <= 4000) {
        colors.add((img.data[i] >> 3 << 10) | (img.data[i + 1] >> 3 << 5) | (img.data[i + 2] >> 3));
      }
    }
  }
  const uniform = total ? same / total : 0;
  // Настоящая увеличенная пиксельная текстура однородна внутри каждого блока.
  // Рисунки и арт (даже с плоскими заливками) дают границы не по сетке блоков.
  return uniform >= 0.995 && colors.size <= 1200;
}

/* ---------- Превращение произвольного рисунка в скин ---------- */

function pixelAt(img, x, y) {
  const xi = Math.max(0, Math.min(img.width - 1, x));
  const yi = Math.max(0, Math.min(img.height - 1, y));
  const i = (yi * img.width + xi) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

function sampleBilinear(img, fx, fy) {
  const x = Math.max(0, Math.min(img.width - 1.001, fx));
  const y = Math.max(0, Math.min(img.height - 1.001, fy));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const i00 = (y0 * img.width + x0) * 4, i10 = (y0 * img.width + x1) * 4;
  const i01 = (y1 * img.width + x0) * 4, i11 = (y1 * img.width + x1) * 4;
  const d = img.data;
  const out = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = d[i00 + c] * (1 - tx) + d[i10 + c] * tx;
    const bot = d[i01 + c] * (1 - tx) + d[i11 + c] * tx;
    out[c] = Math.round(top * (1 - ty) + bot * ty);
  }
  return out;
}

function colorDist(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/** Ищет персонажа на картинке: убирает однотонный фон, берёт самую крупную фигуру. */
function findSubjectCrop(img) {
  const whole = { x: 0, y: 0, w: img.width, h: img.height };
  try {
    const MAX = 150;
    const k = Math.min(1, MAX / Math.max(img.width, img.height));
    const pw = Math.max(8, Math.round(img.width * k));
    const ph = Math.max(8, Math.round(img.height * k));
    const px = new Uint8Array(pw * ph * 3);
    for (let y = 0; y < ph; y++) {
      const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / ph));
      for (let x = 0; x < pw; x++) {
        const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / pw));
        const i = (sy * img.width + sx) * 4;
        const o = (y * pw + x) * 3;
        px[o] = img.data[i]; px[o + 1] = img.data[i + 1]; px[o + 2] = img.data[i + 2];
      }
    }
    const get = (x, y) => { const o = (y * pw + x) * 3; return [px[o], px[o + 1], px[o + 2]]; };
    const corners = [get(0, 0), get(pw - 1, 0), get(0, ph - 1), get(pw - 1, ph - 1)];
    let spread = 0;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) spread = Math.max(spread, colorDist(corners[i], corners[j]));
    // Углы должны быть похожи (однотонный фон). Если это полноформатный кадр — берём центр.
    if (spread > 190) return centerCrop(img, whole);

    const bg = [0, 1, 2].map((c) => Math.round((corners[0][c] + corners[1][c] + corners[2][c] + corners[3][c]) / 4));
    const tol = 58;
    const isBgLike = (x, y) => colorDist(get(x, y), bg) <= tol;
    const bgMask = new Uint8Array(pw * ph);
    const queue = new Int32Array(pw * ph);
    let qh = 0, qt = 0;
    const push = (x, y) => {
      const id = y * pw + x;
      if (!bgMask[id] && isBgLike(x, y)) { bgMask[id] = 1; queue[qt++] = id; }
    };
    for (let x = 0; x < pw; x++) { push(x, 0); push(x, ph - 1); }
    for (let y = 0; y < ph; y++) { push(0, y); push(pw - 1, y); }
    while (qh < qt) {
      const id = queue[qh++];
      const x = id % pw, y = (id / pw) | 0;
      if (x > 0) push(x - 1, y);
      if (x < pw - 1) push(x + 1, y);
      if (y > 0) push(x, y - 1);
      if (y < ph - 1) push(x, y + 1);
    }
    let fgCount = 0;
    for (let i = 0; i < bgMask.length; i++) if (!bgMask[i]) fgCount++;
    const fgFrac = fgCount / (pw * ph);
    if (fgFrac < 0.015 || fgFrac > 0.94) return centerCrop(img, whole);

    // Связные компоненты переднего плана; берём самую крупную.
    const seen = new Uint8Array(pw * ph);
    let best = { area: 0, x0: 0, y0: 0, x1: 0, y1: 0 };
    const stack = new Int32Array(pw * ph);
    for (let sy = 0; sy < ph; sy++) {
      for (let sx = 0; sx < pw; sx++) {
        const sid = sy * pw + sx;
        if (bgMask[sid] || seen[sid]) continue;
        let sp = 0, area = 0, x0 = pw, y0 = ph, x1 = 0, y1 = 0;
        stack[sp++] = sid; seen[sid] = 1;
        while (sp > 0) {
          const id = stack[--sp];
          const x = id % pw, y = (id / pw) | 0;
          area++;
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
          const nbrs = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
          for (const [nx, ny] of nbrs) {
            if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) continue;
            const nid = ny * pw + nx;
            if (bgMask[nid] || seen[nid]) continue;
            seen[nid] = 1; stack[sp++] = nid;
          }
        }
        if (area > best.area) best = { area, x0, y0, x1, y1 };
      }
    }
    if (best.area < 20) return centerCrop(img, whole);
    let bx0 = best.x0, by0 = best.y0, bx1 = best.x1 + 1, by1 = best.y1 + 1;
    let bw = bx1 - bx0, bh = by1 - by0;
    const aspect = bw / bh;
    if (aspect > 1.15) {
      // Широкий блок (лист-концепт, панель): ищем в нём вертикальную полосу с максимумом деталей/фигуры.
      const winW = Math.max(4, Math.min(bw, Math.round(bh * 0.62)));
      let bestScore = -1, bestX = bx0 + Math.floor((bw - winW) / 2);
      for (let wx = bx0; wx + winW <= bx1; wx += Math.max(1, Math.round(winW / 12))) {
        let fg = 0, varSum = 0;
        for (let y = by0; y < by1; y += 2) {
          let prev = null;
          for (let x = wx; x < wx + winW; x += 2) {
            const id = y * pw + x;
            if (!bgMask[id]) fg++;
            const cur = get(x, y);
            if (prev) varSum += colorDist(cur, prev);
            prev = cur;
          }
        }
        const score = fg * 2 + varSum * 0.02;
        if (score > bestScore) { bestScore = score; bestX = wx; }
      }
      bx0 = bestX; bx1 = bestX + winW; bw = winW;
    } else if (aspect < 0.22) {
      const nw = Math.min(pw, Math.round(bh * 0.62));
      const cx = Math.round((bx0 + bx1) / 2);
      bx0 = Math.max(0, cx - Math.floor(nw / 2)); bx1 = Math.min(pw, bx0 + nw); bw = bx1 - bx0;
    }
    const sx = img.width / pw, sy = img.height / ph;
    let x = Math.floor(bx0 * sx), y = Math.floor(by0 * sy);
    let w = Math.max(8, Math.ceil(bw * sx)), h = Math.max(8, Math.ceil(bh * sy));
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > img.width) w = img.width - x;
    if (y + h > img.height) h = img.height - y;
    if (w < 8 || h < 8) return centerCrop(img, whole);
    return { x, y, w, h };
  } catch {
    return centerCrop(img, whole);
  }
}

function centerCrop(img, rect) {
  const w = img.width, h = img.height;
  const ratio = w / h;
  if (ratio > 1.15) {
    // Широкий кадр: центральная вертикальная полоса
    const cw = Math.round(h * 0.62);
    return { x: Math.floor((w - cw) / 2), y: 0, w: cw, h };
  }
  if (ratio < 0.35) {
    const ch = Math.round(w / 0.62);
    return { x: 0, y: Math.floor((h - ch) / 2), w, h: ch };
  }
  return rect;
}

/** Раскладывает выбранную фигуру на UV-развёртку 64×64. */
function paintFigureToSkin(img, crop, opts = {}) {
  const model = opts.model === 'slim' ? 'slim' : 'wide';
  const slim = model === 'slim';
  const c = new SkinCanvas();
  const cx = crop.x, cy = crop.y, cw = Math.max(1, crop.w), ch = Math.max(1, crop.h);
  // Нормализованные области фигуры (вид спереди): голова, торс, руки, ноги.
  const R = {
    head: [0.26, 0.00, 0.74, 0.255],
    body: [0.26, 0.255, 0.74, 0.63],
    rArm: [0.00, 0.255, 0.26, 0.63],
    lArm: [0.74, 0.255, 1.00, 0.63],
    rLeg: [0.26, 0.63, 0.50, 1.00],
    lLeg: [0.50, 0.63, 0.74, 1.00],
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const quant = (v) => Math.max(0, Math.min(255, Math.round(v / 8) * 8));
  const parts = ['head', 'body', 'rArm', 'lArm', 'rLeg', 'lLeg'];
  for (const part of parts) {
    const [x0, y0, x1, y1] = R[part];
    const faces = facesOf(part, 'base', slim);
    for (const faceName of ['front', 'back', 'right', 'left', 'top', 'bottom']) {
      const f = faces[faceName];
      if (!f || !f.w || !f.h) continue;
      // Для slim-рук передняя грань уже, но берём ту же область рисунка.
      for (let py = 0; py < f.h; py++) {
        const v = (py + 0.5) / f.h;
        for (let px = 0; px < f.w; px++) {
          const u = (px + 0.5) / f.w;
          let nx, ny, shade = 1;
          if (faceName === 'front') {
            nx = lerp(x0, x1, u); ny = lerp(y0, y1, v);
          } else if (faceName === 'back') {
            nx = lerp(x1, x0, u); ny = lerp(y0, y1, v); shade = 0.86;
          } else if (faceName === 'right' || faceName === 'left') {
            const edge = 0.2 * (x1 - x0);
            if (faceName === 'right') { nx = lerp(x0, x0 + edge, u); shade = 0.9; }
            else { nx = lerp(x1, x1 - edge, u); shade = 0.93; }
            ny = lerp(y0, y1, v);
          } else if (faceName === 'top') {
            nx = lerp(x0, x1, u); ny = lerp(y0, y0 + 0.12 * (y1 - y0), v); shade = 1.06;
          } else {
            nx = lerp(x0, x1, u); ny = lerp(y1, y1 - 0.12 * (y1 - y0), v); shade = 0.78;
          }
          const sx = cx + nx * cw;
          const sy = cy + ny * ch;
          const col = sampleBilinear(img, sx, sy);
          if (col[3] < 12) { c.set(f.x + px, f.y + py, [40, 44, 52, 255]); continue; }
          const outCol = [
            quant(col[0] * shade),
            quant(col[1] * shade),
            quant(col[2] * shade),
            255,
          ];
          c.set(f.x + px, f.y + py, outCol);
        }
      }
    }
  }
  return { data: c.data, model };
}

function paletteFromSkin(data) {
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i] >> 4, g = data[i + 1] >> 4, b = data[i + 2] >> 4;
    const key = (r << 8) | (g << 4) | b;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const hex = (k) => '#' + [((k >> 8) & 15) * 17, ((k >> 4) & 15) * 17, (k & 15) * 17]
    .map((v) => v.toString(16).padStart(2, '0')).join('');
  const colors = top.map(([k]) => hex(k));
  return {
    palette: { primary: colors[0] || '#556677', secondary: colors[1] || colors[0] || '#334455', accent: colors[2] || colors[1] || '#8899aa' },
    colorsUsed: colors,
  };
}

/** Любую картинку превращает в валидный скин 64×64 RGBA. */
function convertArtToSkin(img, opts = {}) {
  const crop = findSubjectCrop(img);
  const { data, model } = paintFigureToSkin(img, crop, opts);
  return { data, width: 64, height: 64, model, converted: true, crop };
}

/**
 * Главный вход для импорта: PNG/JPEG/WebP любого размера → 64×64 RGBA.
 * @returns {{data:Uint8Array,width:64,height:64,converted:boolean,note?:string,width0?:number,height0?:number}}
 */
function normalizeImageToSkin(buf, opts = {}) {
  const img = loadImage(buf);
  const srcW = img.origWidth || img.width;
  const srcH = img.origHeight || img.height;
  let out = null;
  let converted = false;
  let note = '';
  if (img.width === 64 && img.height === 64) {
    out = img.data;
  } else if (img.width === 64 && img.height === 32) {
    out = convertLegacySkin(img.data);
    note = 'старый формат 64×32 сконвертирован в 64×64';
  } else {
    // Увеличенная UV-текстура (128×128, 256×256, 256×128 и т.п.)
    const isSquare = img.width === img.height && img.width % 64 === 0;
    const isLegacy2x = img.width === img.height * 2 && img.width % 64 === 0;
    const scale = isSquare || isLegacy2x ? img.width / 64 : 0;
    if (scale >= 2 && looksUpscaledTexture(img, scale)) {
      if (isLegacy2x) {
        out = convertLegacySkin(resizeNearest(img, 64, 32));
        note = `увеличенная текстура ${srcW}×${srcH} приведена к 64×64`;
      } else {
        out = resizeNearest(img, 64, 64);
        note = `увеличенная текстура ${srcW}×${srcH} приведена к 64×64`;
      }
    } else {
      const art = convertArtToSkin(img, opts);
      out = art.data;
      converted = true;
      note = `картинка ${srcW}×${srcH} автоматически превращена в скин 64×64 (приблизительный перенос рисунка)`;
    }
  }
  let opaque = 0;
  for (let i = 3; i < out.length; i += 4) if (out[i] > 8) opaque++;
  if (opaque < 100) throw new Error('На картинке нет видимых пикселей');
  return {
    data: out, width: 64, height: 64, converted, note,
    width0: img.origWidth || img.width, height0: img.origHeight || img.height,
  };
}

/* ---------- Нейросеть (Pollinations FLUX) ---------- */

async function translateRuToEn(text) {
  const src = String(text || '').trim();
  if (!src) return '';
  if (!/[А-Яа-яЁё]/.test(src)) return src;
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=ru&tl=en&dt=t&q=' + encodeURIComponent(src.slice(0, 500));
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return src;
    const data = await res.json();
    const parts = Array.isArray(data && data[0]) ? data[0] : [];
    const out = parts.map((p) => (Array.isArray(p) ? p[0] || '' : '')).join('').trim();
    return out || src;
  } catch {
    return src;
  }
}

/** Строит запрос к FLUX: блокированный персонаж в полный рост на чистом фоне для вырезания. */
function buildImagePrompt(enDescription) {
  return 'Full-body Minecraft blocky character, standing straight facing forward, arms slightly apart from body, '
    + 'full figure from head to boots, single character centered, '
    + `${enDescription}, vivid colors, crisp details, game skin design, `
    + 'isolated on solid flat pure magenta background (#FF00FF), chroma key, no shadow, no text, no watermark, no frame, no collage';
}

async function fetchPollinations(prompt, seed) {
  const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt)
    + `?width=512&height=768&seed=${seed}&nologo=true&model=flux&enhance=false`;
  let lastErr = null;
  // Бесплатный сервис иногда отвечает 402/429 при слишком частых запросах —
  // ждём и пробуем ещё раз (в сумме до ~16 секунд ожидания).
  const waits = [2500, 5000, 8000];
  for (let attempt = 0; attempt < waits.length + 1; attempt++) {
    let retryAfterMs = 0;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5' },
        signal: AbortSignal.timeout(50000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      if (res.ok && buf.length > 800 && buf[0] !== 0x7b) {
        return buf;
      }
      const text = buf.subarray(0, 300).toString('utf8');
      const ra = Number(res.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) retryAfterMs = Math.min(15000, ra * (ra < 100 ? 1000 : 1));
      lastErr = new Error(`сервис изображений ответил HTTP ${res.status}${text && text[0] === '{' ? ': ' + text.slice(0, 160) : ''}`);
    } catch (e) {
      lastErr = e;
    }
    if (attempt < waits.length) {
      await new Promise((r) => setTimeout(r, Math.max(waits[attempt], retryAfterMs)));
    }
  }
  throw lastErr || new Error('сервис изображений недоступен');
}

/**
 * Генерирует скин нейросетью по описанию.
 * @returns {Promise<{data:Uint8Array, model:string, name:string, prompt:string, palette:object, colorsUsed:string[], engine:'neural', imagePrompt:string}>}
 */
async function generateNeuralSkin(prompt, opts = {}) {
  const text = String(prompt || '').trim().slice(0, 400);
  if (!text) throw new Error('Опишите скин словами');
  let model = opts.model === 'slim' || opts.model === 'wide' ? opts.model : '';
  if (!model) model = /slim|слим|узк|тонк|стройн|худощ|изящн/i.test(text) ? 'slim' : 'wide';
  const en = await translateRuToEn(text);
  const imagePrompt = buildImagePrompt(en);
  const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) & 0x7fffffff;
  const buf = await fetchPollinations(imagePrompt, seed);
  const img = loadImage(buf);
  if (img.width < 64 || img.height < 64) throw new Error('Нейросеть вернула слишком маленькую картинку');
  const crop = findSubjectCrop(img);
  const { data, model: skinModel } = paintFigureToSkin(img, crop, { model });
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 8) opaque++;
  if (opaque < 100) throw new Error('Не удалось вырезать персонажа из ответа нейросети');
  const { palette, colorsUsed } = paletteFromSkin(data);
  const short = text.replace(/\s+/g, ' ').slice(0, 36);
  return {
    data,
    model: skinModel,
    name: `Нейро-скин: ${short}`,
    prompt: text,
    palette,
    colorsUsed,
    engine: 'neural',
    imagePrompt,
  };
}

module.exports = {
  loadImage,
  convertLegacySkin,
  normalizeImageToSkin,
  convertArtToSkin,
  findSubjectCrop,
  paintFigureToSkin,
  paletteFromSkin,
  generateNeuralSkin,
  buildImagePrompt,
  translateRuToEn,
  fetchPollinations,
  isPng,
};
