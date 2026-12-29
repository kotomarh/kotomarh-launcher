'use strict';

/**
 * Локальный генератор скинов Minecraft 64×64 (classic / slim) по текстовому описанию.
 * Это алгоритмический генератор (не нейросеть): он разбирает ключевые слова
 * (образ, цвета, стиль), подбирает палитру и рисует скин по UV-развёртке.
 */

const {
  rgba, mul, mixc, WHITE, INK, SkinCanvas, drawBox,
  extractColors, STYLES, GENERIC_STYLE,
} = require('./skins-draw');
const { applyOverlay } = require('./skins-overlays');

function baseHead(c, sp) {
  const K = sp.colors;
  const type = sp.head;
  drawBox(c, 'head', 'base', sp.slim, (part, dir, u, v, w, h) => {
    if (type === 'dknight') {
      // Глухой тёмный шлем: чёрная сталь, серые канты и алые светящиеся прорези глаз.
      const edge = u === 0 || u === 7;
      if (dir === 'front') {
        if (v === 0) return mul(K.p, 1.22);
        if (v === 1) return (u >= 2 && u <= 5) ? K.s : K.p;
        if (v === 2) return (u === 3 || u === 4) ? K.a : K.s;
        if (v === 3) {
          if (u === 1 || u === 2 || u === 5 || u === 6) return K.a;
          if (u === 3 || u === 4) return K.s;
          return K.p;
        }
        if (v === 4) {
          if (u === 1 || u === 2 || u === 5 || u === 6) return K.s;
          if (u === 3 || u === 4) return mul(K.p, 1.35);
          return K.p;
        }
        if (v === 5) return (u >= 2 && u <= 5) ? mul(K.s, 0.62) : K.p;
        if (v === 6) {
          if (u === 3 || u === 4) return K.a;
          return edge ? K.s : K.p;
        }
        return edge ? K.s : mul(K.p, 0.82);
      }
      if (dir === 'top') return (u === 3 || u === 4) ? K.a : (v <= 1 ? mul(K.p, 1.18) : mul(K.p, 1.05));
      if (dir === 'bottom') return mul(K.p, 0.7);
      if (dir === 'back') {
        if (v <= 1) return mul(K.p, 1.15);
        if (u === 3 || u === 4) return K.a;
        if (v === 3 || v === 5) return (u >= 1 && u <= 6) ? K.s : K.p;
        return edge ? mul(K.p, 0.8) : K.p;
      }
      // боковые стороны
      if (v === 2) return K.s;
      if (v === 4) return (u === 1 || u === 2) ? K.a : K.p;
      if (v === 6) return K.s;
      return u >= 2 ? mul(K.p, 0.88) : K.p;
    }
    if (type === 'skull') {
      if (dir === 'front') {
        if (((u >= 1 && u <= 2) || (u >= 5 && u <= 6)) && v >= 3 && v <= 4) return rgba('#0b0d12');
        if ((u === 3 || u === 4) && v === 5) return rgba('#1f2937');
        if (v === 7 && (u === 2 || u === 4 || u === 6)) return rgba('#6b7280');
        return K.s;
      }
      if (dir === 'top') return K.s;
      return v >= h - 2 ? mul(K.s, 0.82) : K.s;
    }
    if (type === 'animal') {
      if (sp.id === 'panda') {
        if (dir === 'front') {
          if (v >= 3 && v <= 5 && ((u >= 1 && u <= 2) || (u >= 5 && u <= 6))) {
            if (v === 4 && (u === 1 || u === 6)) return WHITE;
            if (v === 4 && (u === 2 || u === 5)) return K.eye;
            return K.s;
          }
          if (v === 5 && (u === 2 || u === 3 || u === 4 || u === 5)) return rgba('#0f172a');
          if (v === 6 && u >= 2 && u <= 5) return mul(K.p, 0.86);
          return K.p;
        }
        return dir === 'back' && v >= h - 2 ? mul(K.p, 0.9) : K.p;
      }
      if (dir === 'front') {
        const muzzle = K.s;
        if (sp.id === 'bear') {
          if (v >= 4 && u >= 2 && u <= 5) {
            if (v === 4 && (u === 3 || u === 4)) return INK;
            if (v === 6 && (u === 3 || u === 4)) return mul(muzzle, 0.55);
            return muzzle;
          }
        } else {
          if (v >= 5 && u >= 3 && u <= 4) {
            if (v === 5 && (u === 3 || u === 4)) return INK;
            if (v === 6 && (u === 3 || u === 4)) return mul(muzzle, 0.55);
            return muzzle;
          }
        }
        if (v === 4 && (u === 1 || u === 6)) return WHITE;
        if (v === 4 && (u === 2 || u === 5)) return K.eye;
        return K.p;
      }
      if (dir === 'top' && sp.id === 'bee') return u % 2 === 1 ? K.s : K.p;
      if (dir === 'back') return v >= h - 2 ? K.s : K.p;
      if (dir === 'bottom') return K.p;
      return K.p;
    }
    if (type === 'machine') {
      if (dir === 'front') {
        if (v >= 2 && v <= 5 && u >= 2 && u <= 5) return rgba('#0f172a');
        if (v === 7 && u >= 2 && u <= 5) return K.s;
        return K.p;
      }
      if (dir === 'top') return K.p;
      if (dir === 'back') return K.p;
      return K.s;
    }
    // human
    if (dir === 'front') {
      if (v < 2) return K.hair;
      if (v === 2 && (u === 0 || u === 7)) return K.hair;
      if (v === 4) {
        if (u === 1 || u === 5) return WHITE;
        if (u === 2 || u === 6) return K.eye;
      }
      if (v === 3 && (u === 1 || u === 2 || u === 5 || u === 6)) return mul(K.hair, 0.82);
      if (v === 5 && (u === 3 || u === 4)) return mul(K.skin, 0.88);
      if (v === 6 && (u === 3 || u === 4)) return mixc(K.skin, [140, 70, 60, 255], 0.42);
      return K.skin;
    }
    if (dir === 'top') return K.hair;
    if (dir === 'back') return v >= h - 2 ? K.skin : K.hair;
    if (v < 3 || (sp.hairLong && v < 7)) return K.hair;
    if (v >= h - 1) return K.skin;
    return K.skin;
  });
}

function baseBody(c, sp) {
  const K = sp.colors;
  const t = sp.torso;
  drawBox(c, 'body', 'base', sp.slim, (part, dir, u, v) => {
    const front = dir === 'front';
    const back = dir === 'back';
    const side = dir === 'right' || dir === 'left';
    switch (t) {
      case 'dknight':
        if (v === 0) return (front || back) && (u === 3 || u === 4) ? K.a : mul(K.p, 1.2);
        if (v === 8) return K.s;
        if (v === 11) return mul(K.p, 0.75);
        if (front) {
          if (v === 2 && (u === 1 || u === 6)) return K.s;
          if (u === 3 || u === 4) {
            if (v === 2 || v === 3 || v === 5) return K.a;
            if (v === 4) return K.a2;
            if (v === 6) return K.s;
          }
          if ((v === 3 || v === 4) && (u === 2 || u === 5)) return K.s;
          if (v === 7 && (u === 1 || u === 6)) return K.a;
          return K.p;
        }
        if (back) {
          if (v >= 2 && v <= 6 && (u === 3 || u === 4)) return K.a;
          if ((v === 1 || v === 7) && (u === 1 || u === 2 || u === 5 || u === 6)) return K.s;
          return mul(K.p, 0.94);
        }
        if (side) {
          if (v === 3) return K.s;
          if (v === 4 || v === 5) return K.a;
          return mul(K.p, 0.86);
        }
        return dir === 'top' ? mul(K.p, 1.15) : mul(K.p, 0.7);
      case 'armor':
        if (v === 0) return K.a;
        if (v === 8) return K.s;
        if (front && v >= 3 && v <= 4 && (u === 3 || u === 4)) return K.a;
        if (front && v === 5 && (u === 3 || u === 4)) return K.s;
        if (back && v >= 2 && v <= 7 && (u === 3 || u === 4)) return K.s;
        return side ? mul(K.p, 0.9) : K.p;
      case 'robot':
        if (v === 8) return K.s;
        if (front && v >= 3 && v <= 4 && (u === 3 || u === 4)) return K.a;
        if (side && v === 4) return K.a;
        return side ? K.s : K.p;
      case 'suit':
        if (front) {
          if (v >= 1 && v <= 4 && (u === 3 || u === 4)) return K.a;
          if (v >= 1 && v <= 4 && (u === 2 || u === 5)) return K.s;
          if (v === 8) return K.s;
          if (u === 4 && (v === 5 || v === 7)) return K.a;
        }
        return side ? mul(K.p, 0.92) : K.p;
      case 'robe':
        if ((front || back) && (u === 3 || u === 4) && v >= 6) return K.a;
        if (v === 11) return K.a;
        if (front && v === 1) return K.s;
        return side ? mul(K.p, 0.9) : K.p;
      case 'dress':
        if (v < 5) return front && v === 0 ? K.s : K.p;
        if ((u === 2 || u === 5) && (v === 7 || v === 10)) return K.a;
        return K.s;
      case 'hoodie':
        if (front) {
          if (v >= 7 && v <= 10 && u >= 2 && u <= 5) return K.s;
          if ((u === 3 || u === 4) && v >= 2 && v <= 4) return K.a;
          if (v === 0) return K.s;
        }
        return side ? mul(K.p, 0.9) : K.p;
      case 'cyber':
        if (v === 2 || v === 6 || v === 10) return K.a;
        if (front && v >= 3 && v <= 5 && (u === 4 || u === 5)) return K.s;
        if (front && v === 4 && u === 5) return K.a2;
        return side ? mul(K.p, 0.86) : K.p;
      case 'skull':
        if (front || back) {
          if (u === 3 || u === 4) return K.s;
          if ((v === 2 || v === 4 || v === 6) && u >= 1 && u <= 6) return K.s;
        } else if (side && (v === 2 || v === 4 || v === 6)) return K.s;
        if (dir === 'top') return K.s;
        return K.p;
      case 'panda':
        if (front || back) return v < 4 ? K.s : K.p;
        if (side) return v < 5 ? K.s : K.p;
        if (dir === 'top') return K.s;
        return K.p;
      case 'coat':
        if (front) {
          if (v === 0) return K.s;
          if (u === 3 || u === 4) return K.s;
          if (u === 4 && (v === 2 || v === 4 || v === 6)) return K.a;
          if (v === 8) return INK;
          if (v === 8 && u === 4) return K.a;
        }
        if (back && (u === 1 || u === 6) && v >= 1 && v <= 10) return K.s;
        return side ? mul(K.p, 0.9) : K.p;
      case 'hero':
        if (front) {
          if ((v === 2 || v === 3 || v === 4) && (u === 3 || u === 4)) return K.a;
          if (v === 8) return K.a;
        }
        if (dir === 'top') return K.s;
        return side ? mul(K.p, 0.9) : K.p;
      case 'fur':
        if (front) {
          const bw = sp.overlay === 'bear' ? 1 : 2;
          if (v >= 2 && u >= bw && u <= 7 - bw) return K.s;
        }
        return side ? mul(K.p, 0.92) : K.p;
      default:
        if (v === 8) return K.s;
        if (front && sp.id === 'casual' && sp.emblem && u === sp.emblem.x && v === sp.emblem.y) return K.a;
        return side ? mul(K.p, 0.92) : K.p;
    }
  });
}

function baseArm(c, sp, part) {
  const K = sp.colors;
  const t = sp.torso;
  drawBox(c, part, 'base', sp.slim, (part2, dir, u, v) => {
    if (t === 'dknight') {
      if (dir === 'top') return K.s;
      if (v === 0) return mul(K.p, 1.18);
      if (v === 2 || v === 7) return K.a;
      if (v === 5) return K.s;
      if (v >= 8) return v === 8 ? mul(K.s, 0.8) : K.s;
      return mul(K.p, 0.96);
    }
    if (t === 'armor') {
      if (v === 9) return K.a;
      if (v >= 10) return K.s;
      return dir === 'top' ? K.s : K.p;
    }
    if (t === 'robot') {
      if (v === 9) return K.a;
      if (v >= 10) return K.s;
      return dir === 'top' ? K.p : mul(K.p, 0.92);
    }
    if (t === 'suit') {
      if (v === 9) return K.a;
      if (v >= 10) return K.s;
      return K.p;
    }
    if (t === 'hero') {
      if (v === 9) return K.a;
      if (v >= 10) return K.s;
      return dir === 'top' ? K.s : K.p;
    }
    if (t === 'skull') {
      if ((u === 1 || u === 2) && v >= 1 && v <= 10) return K.s;
      return v <= 0 || v >= 11 ? K.s : K.p;
    }
    if (sp.id === 'panda') return v >= 10 ? K.p : K.s;
    if (t === 'fur') return v >= 10 ? K.s : (dir === 'top' ? K.p : mul(K.p, 0.93));
    if (t === 'dress') return v >= 7 ? K.skin : K.p;
    const bareFrom = sp.sleeve === 'short' ? 6 : sp.sleeve === 'none' ? 0 : 10;
    if (t === 'coat' && v === 9) return K.a;
    if (t === 'cyber' && (v === 3 || v === 7)) return K.a;
    if (v >= bareFrom) return sp.gloves && v >= 10 ? K.p : K.skin;
    return dir === 'top' ? mul(K.p, 1.06) : K.p;
  });
}

function baseLeg(c, sp, part) {
  const K = sp.colors;
  const legs = sp.legs;
  drawBox(c, part, 'base', sp.slim, (part2, dir, u, v) => {
    if (legs === 'dknight') {
      if (dir === 'top') return mul(K.p, 1.1);
      if (v === 2) return K.a;
      if (v === 5) return K.s;
      if (v === 8) return mul(K.s, 1.1);
      if (v === 9) return K.a;
      if (v >= 10) return mul(K.s, 0.85);
      return mul(K.p, 0.95);
    }
    if (legs === 'armor') {
      if (v === 4) return K.a;
      if (v >= 9) return K.s;
      return dir === 'top' ? K.s : mul(K.p, 0.95);
    }
    if (legs === 'robe') {
      if (v === 11) return K.a;
      return dir === 'top' ? K.p : mul(K.p, 0.95);
    }
    if (legs === 'dress') {
      if (v >= 11) return K.a;
      if ((v === 7 || v === 9) && (u === 1 || u === 3)) return K.a;
      return v < 4 ? K.p : K.s;
    }
    if (legs === 'fur') return v >= 9 ? K.s : K.p;
    if (legs === 'skull') {
      if ((u === 1 || u === 2) && v <= 9) return K.s;
      return v >= 10 ? K.s : K.p;
    }
    if (sp.id === 'panda') return K.s;
    if (v >= 9) return K.shoes;
    return dir === 'top' ? mul(K.pants, 0.9) : K.pants;
  });
}

function hashSeed(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const toHex = (c) => '#' + [c[0], c[1], c[2]].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/**
 * Генерирует скин по текстовому описанию.
 * @param {string} prompt
 * @param {{model?: 'wide'|'slim'}} opts
 * @returns {{data:Uint8Array, model:string, archetype:string, archetypeName:string, name:string, prompt:string, palette:object, colorsUsed:string[]}}
 */
function generateSkin(prompt, opts = {}) {
  const text = String(prompt || '').trim().slice(0, 400);
  const low = text.toLowerCase();
  const spec = STYLES.find((s) => s.re.test(low)) || GENERIC_STYLE;
  const found = extractColors(low);

  // Модель: явная настройка важнее слов в описании
  let model = opts.model === 'slim' || opts.model === 'wide' ? opts.model : '';
  if (!model) {
    if (/slim|слим|узк|тонк|стройн|худощ|изящн/i.test(low)) model = 'slim';
    else if (/wide|классик|широк|обычн|стандарт/i.test(low)) model = 'wide';
    else model = 'wide';
  }

  const pal = { ...spec.pal };
  const accDk = spec.id === 'dknight' ? found.find((f) => !/чёрный|серый|белый|серебряный/.test(f.label)) : null;
  if (spec.id === 'casual') {
    if (found[0]) {
      pal.p = found[0].hex;
      pal.s = found[1] ? found[1].hex : '#1e293b';
      pal.a = '#f8fafc';
      pal.pants = found[1] ? mixc(rgba(found[1].hex), rgba('#0f172a'), 0.35).slice(0, 3).reduce((acc, v, i) => (i === 0 ? '#' : acc) + Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'), '') : '#1f2937';
    }
  } else if (spec.id === 'dknight') {
    // У тёмного рыцаря броня всегда чёрная; цвет из описания (если он не чёрный/серый) красит свечение.
    if (accDk) { pal.a = accDk.hex; pal.a2 = accDk.hex; }
  } else if (found.length) {
    pal.p = found[0].hex;
    if (found[1]) pal.s = found[1].hex;
    if (found[2] && (spec.id === 'knight' || spec.id === 'cyber' || spec.id === 'mage' || spec.id === 'princess' || spec.id === 'santa')) pal.a = found[2].hex;
  }
  // Особые пожелания к тону кожи и волосам
  if (/бледн/i.test(low)) pal.skin = '#f3d7c4';
  else if (/смугл|загорел/i.test(low)) pal.skin = '#c68642';
  else if (/темнокож|афро|негр/i.test(low)) pal.skin = '#8d5524';
  if (/блондин|светловолос|светлые волосы/i.test(low)) pal.hair = '#f1e3b0';
  else if (/седые волосы|седой/i.test(low)) pal.hair = '#e5e7eb';
  else if (/рыжие волосы|рыжий/i.test(low) && spec.id !== 'fox') pal.hair = '#c2410c';

  const colors = {};
  for (const k of Object.keys(pal)) colors[k] = rgba(pal[k]);
  if (!colors.a2) colors.a2 = colors.a;

  const rng = mulberry32(hashSeed(low || 'kotomarh'));
  const sp = {
    id: spec.id,
    overlay: spec.overlay || 'none',
    head: spec.head || 'human',
    torso: spec.torso || 'plain',
    legs: spec.legs || 'pants',
    sleeve: spec.sleeve || 'long',
    hairLong: !!spec.hairLong,
    slim: model === 'slim',
    glasses: /очк|glasses|sunglass|пенсне/i.test(low),
    gloves: /перчатк|gloves/i.test(low),
    colors,
    emblem: { x: 1 + Math.floor(rng() * 6), y: 2 + Math.floor(rng() * 4) },
  };

  const c = new SkinCanvas();
  baseHead(c, sp);
  baseBody(c, sp);
  baseArm(c, sp, 'rArm');
  baseArm(c, sp, 'lArm');
  baseLeg(c, sp, 'rLeg');
  baseLeg(c, sp, 'lLeg');
  applyOverlay(c, sp);

  const paletteOut = {};
  for (const k of Object.keys(colors)) paletteOut[k] = toHex(colors[k]);
  const labelList = spec.id === 'dknight' ? (accDk ? [accDk] : []) : found;
  const colorLabel = labelList.map((f) => f.label).join(', ');
  const name = `${spec.name}${colorLabel ? ' · ' + colorLabel : ''}${model === 'slim' ? ' (slim)' : ''}`;
  return {
    data: c.data,
    model,
    archetype: spec.id,
    archetypeName: spec.name,
    name: name.slice(0, 80),
    prompt: text,
    palette: paletteOut,
    colorsUsed: labelList.map((f) => f.label),
  };
}

module.exports = { generateSkin, STYLES };
