'use strict';

/**
 * Минимальный PNG-кодек без внешних зависимостей.
 * Нужен для генерации скинов 64×64 и проверки/нормализации импортированных PNG
 * (8 бит на канал, без чересстрочности; цветовые типы 0, 2, 3, 4, 6).
 */

const zlib = require('zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let crcTable = null;
function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

function crc32(buf) {
  const t = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** Кодирует RGBA-буфер (Uint8Array или Buffer длиной w*h*4) в PNG. */
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // фильтр None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([SIG, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Декодирует PNG в RGBA.
 * @returns {{width:number,height:number,data:Uint8Array}}
 */
function decodePng(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) throw new Error('Это не PNG-файл');
  let pos = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idats = [];
  let ended = false;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const start = pos + 8;
    const end = start + len;
    if (end + 4 > buf.length) throw new Error('PNG обрезан');
    const data = buf.subarray(start, end);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idats.push(Buffer.from(data));
    else if (type === 'IEND') { ended = true; break; }
    pos = end + 4;
  }
  if (!ihdr) throw new Error('В PNG нет заголовка IHDR');
  if (!ended && !idats.length) throw new Error('PNG повреждён');
  const { width, height, bitDepth, colorType, compression, filter, interlace } = ihdr;
  if (compression !== 0 || filter !== 0) throw new Error('Неподдерживаемый PNG');
  if (interlace !== 0) throw new Error('Чересстрочные PNG не поддерживаются');
  if (bitDepth !== 8) throw new Error(`Неподдерживаемая глубина цвета PNG: ${bitDepth} бит`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Неподдерживаемый тип цвета PNG: ${colorType}`);
  if (colorType === 3 && !palette) throw new Error('В PNG отсутствует палитра');
  if (width < 1 || height < 1 || width > 1024 || height > 1024) throw new Error('Недопустимый размер PNG');
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idats));
  } catch {
    throw new Error('Не удалось распаковать данные PNG');
  }
  const bpp = channels;
  const stride = width * bpp;
  const need = (stride + 1) * height;
  if (raw.length < need) throw new Error('PNG повреждён: мало данных');
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const f = raw[rowStart];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (f) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: v = x + paeth(a, b, c); break;
        default: throw new Error('PNG повреждён: неизвестный фильтр строки');
      }
      cur[i] = v & 0xff;
    }
    for (let px = 0; px < width; px++) {
      const o = (y * width + px) * 4;
      const i = px * bpp;
      if (colorType === 6) {
        out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; out[o + 3] = cur[i + 3];
      } else if (colorType === 2) {
        out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; out[o + 3] = 255;
      } else if (colorType === 0) {
        out[o] = cur[i]; out[o + 1] = cur[i]; out[o + 2] = cur[i]; out[o + 3] = 255;
      } else if (colorType === 4) {
        out[o] = cur[i]; out[o + 1] = cur[i]; out[o + 2] = cur[i]; out[o + 3] = cur[i + 1];
      } else {
        const idx = cur[i];
        const p = idx * 3;
        out[o] = palette[p] || 0; out[o + 1] = palette[p + 1] || 0; out[o + 2] = palette[p + 2] || 0;
        out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return { width, height, data: out };
}

module.exports = { encodePng, decodePng };
