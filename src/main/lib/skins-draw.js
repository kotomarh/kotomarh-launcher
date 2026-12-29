'use strict';

/**
 * Общие примитивы локального генератора скинов: RGBA-холст, UV-развёртка 64×64,
 * словарь цветов и таблица образов (архетипов).
 */

const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const hexCache = new Map();

function rgba(hex) {
  const key = String(hex || '#000000');
  let c = hexCache.get(key);
  if (c) return c;
  const h = key.replace('#', '');
  c = [
    parseInt(h.slice(0, 2), 16) || 0,
    parseInt(h.slice(2, 4), 16) || 0,
    parseInt(h.slice(4, 6), 16) || 0,
    255,
  ];
  hexCache.set(key, c);
  return c;
}

const mul = (c, f) => [clamp(c[0] * f), clamp(c[1] * f), clamp(c[2] * f), c[3] == null ? 255 : c[3]];
const mixc = (a, b, t) => [
  clamp(a[0] + (b[0] - a[0]) * t),
  clamp(a[1] + (b[1] - a[1]) * t),
  clamp(a[2] + (b[2] - a[2]) * t),
  clamp((a[3] == null ? 255 : a[3]) + ((b[3] == null ? 255 : b[3]) - (a[3] == null ? 255 : a[3])) * t),
];
const withAlpha = (c, a) => [c[0], c[1], c[2], clamp(a)];
const WHITE = [248, 250, 252, 255];
const INK = [17, 24, 39, 255];

class SkinCanvas {
  constructor() {
    this.data = new Uint8Array(64 * 64 * 4);
  }
  set(x, y, col) {
    if (!col || x < 0 || y < 0 || x >= 64 || y >= 64) return;
    const o = (y * 64 + x) * 4;
    const a = col[3] == null ? 255 : col[3];
    if (a >= 255) {
      this.data[o] = clamp(col[0]); this.data[o + 1] = clamp(col[1]); this.data[o + 2] = clamp(col[2]); this.data[o + 3] = 255;
      return;
    }
    if (a <= 0) return;
    const sa = a / 255;
    const da = this.data[o + 3] / 255;
    const oa = sa + da * (1 - sa);
    if (oa <= 0) return;
    this.data[o] = clamp((col[0] * sa + this.data[o] * da * (1 - sa)) / oa);
    this.data[o + 1] = clamp((col[1] * sa + this.data[o + 1] * da * (1 - sa)) / oa);
    this.data[o + 2] = clamp((col[2] * sa + this.data[o + 2] * da * (1 - sa)) / oa);
    this.data[o + 3] = clamp(oa * 255);
  }
  get(x, y) {
    const o = (y * 64 + x) * 4;
    return [this.data[o], this.data[o + 1], this.data[o + 2], this.data[o + 3]];
  }
}

const PARTS = ['head', 'body', 'rArm', 'lArm', 'rLeg', 'lLeg'];
const ARM_PARTS = new Set(['rArm', 'lArm']);
const DIMS = {
  head: [8, 8, 8],
  body: [8, 12, 4],
  rArm: [4, 12, 4],
  lArm: [4, 12, 4],
  rLeg: [4, 12, 4],
  lLeg: [4, 12, 4],
};
const BASE_ORIGIN = {
  head: [0, 0],
  rLeg: [0, 16],
  body: [16, 16],
  rArm: [40, 16],
  lLeg: [16, 48],
  lArm: [32, 48],
};
const OVERLAY_ORIGIN = {
  head: [32, 0],
  rLeg: [0, 32],
  body: [16, 32],
  rArm: [40, 32],
  lLeg: [0, 48],
  lArm: [48, 48],
};

/**
 * Прямоугольники граней коробки в UV-развёртке 64×64.
 * Для slim-рук ширина коробки 3 (а не 4), поэтому все грани сдвигаются как в игре:
 * front 44..46, left 47..50, back 51..53, а колонки 54–55 остаются прозрачными.
 */
function facesOf(part, layer, slim = false) {
  let [w, h, d] = DIMS[part];
  if (slim && ARM_PARTS.has(part)) w = 3;
  const [ox, oy] = (layer === 'overlay' ? OVERLAY_ORIGIN : BASE_ORIGIN)[part];
  return {
    top: { x: ox + d, y: oy, w, h: d },
    bottom: { x: ox + d + w, y: oy, w, h: d },
    right: { x: ox, y: oy + d, w: d, h },
    front: { x: ox + d, y: oy + d, w, h },
    left: { x: ox + d + w, y: oy + d, w: d, h },
    back: { x: ox + d + w + d, y: oy + d, w, h },
  };
}

/**
 * Рисует коробку (часть тела). Для slim-рук используется раскладка с шириной 3,
 * поэтому неиспользуемые колонки UV (54–55 и др.) остаются прозрачными — по ним
 * игра и определяет slim-модель.
 * paint(part, dir, u, v, fw, fh) возвращает цвет или null (не рисовать).
 */
function drawBox(c, part, layer, slim, paint) {
  const faces = facesOf(part, layer, slim);
  for (const dir of Object.keys(faces)) {
    const f = faces[dir];
    for (let v = 0; v < f.h; v++) {
      for (let u = 0; u < f.w; u++) {
        const col = paint(part, dir, u, v, f.w, f.h);
        if (col) c.set(f.x + u, f.y + v, col);
      }
    }
  }
}

/* Цветовые слова: русские и английские. Первое совпадение становится основным цветом. */
const COLORS = [
  [/ч[её]рн|black/i, '#1f2937', 'чёрный'],
  [/бел|white/i, '#f1f5f9', 'белый'],
  [/бордов|багров|малинов|вишн[её]в|crimson|maroon/i, '#9f1239', 'бордовый'],
  [/красн|алый|red/i, '#dc2626', 'красный'],
  [/оранж|апельсин|orange/i, '#f97316', 'оранжевый'],
  [/ж[её]лт|yellow/i, '#facc15', 'жёлтый'],
  [/салатов|лайм|lime/i, '#84cc16', 'салатовый'],
  [/зел[её]н|изумруд|green/i, '#22c55e', 'зелёный'],
  [/бирюз|морск|teal|cyan/i, '#14b8a6', 'бирюзовый'],
  [/голуб|небесн|sky|light.?blue/i, '#38bdf8', 'голубой'],
  [/син|blue/i, '#3b82f6', 'синий'],
  [/фиолет|сирен|пурпур|purple|violet/i, '#8b5cf6', 'фиолетовый'],
  [/розов|pink/i, '#ec4899', 'розовый'],
  [/коричнев|шоколад|brown/i, '#8b5e3c', 'коричневый'],
  [/золот|gold/i, '#eab308', 'золотой'],
  [/серебр|silver/i, '#cbd5e1', 'серебряный'],
  [/сер(ый|ая|ое|ые|ом|ой|ую|ого|ому|ым|ых|еньк|оват)|grey|gray/i, '#94a3b8', 'серый'],
  [/беж|персик|песочн|beige|peach/i, '#f5d0b0', 'бежевый'],
  [/цветн|радуж|rainbow/i, '#f472b6', 'радужный'],
];

function extractColors(prompt) {
  const s = String(prompt || '');
  const found = [];
  for (const [re, hex, label] of COLORS) {
    const m = re.exec(s);
    if (m) found.push({ idx: m.index, hex, label });
  }
  found.sort((a, b) => a.idx - b.idx);
  return found;
}

/* Образы. re проверяются по порядку; pal — палитра по умолчанию. */
const STYLES = [
  { id: 'dknight', name: 'Тёмный рыцарь', re: /т[её]мн[а-яё]*\s+(рыцар|латник|паладин)|ч[её]рн[а-яё]*\s+(рыцар|латник|паладин)|рыцар[а-яё]*\s+(тьмы|смерти|ада)|т[её]мн[а-яё]*\s+рыцар|dark\s*knight|мордекайзер|mordekaiser|алый\s*рыцар/i, head: 'dknight', torso: 'dknight', legs: 'dknight', sleeve: 'long', overlay: 'dknight', pal: { p: '#141924', s: '#3b4559', a: '#e11d2e', a2: '#ff4050', skin: '#c9ced8', hair: '#0b0f16', eye: '#ff2d2d', pants: '#141924', shoes: '#2b3342' } },
  { id: 'knight', name: 'Рыцарь', re: /рыцар|латник|паладин|knight|брон[еяи]/i, head: 'human', torso: 'armor', legs: 'armor', sleeve: 'long', overlay: 'helmet', pal: { p: '#94a3b8', s: '#475569', a: '#eab308', skin: '#e8b48c', hair: '#5b3a24', eye: '#3b82f6', pants: '#475569', shoes: '#334155' } },
  { id: 'samurai', name: 'Самурай', re: /самурай|samurai|ронин|сёгун|сегун/i, head: 'human', torso: 'armor', legs: 'armor', sleeve: 'long', overlay: 'samurai', pal: { p: '#1e293b', s: '#991b1b', a: '#f59e0b', skin: '#e8b48c', hair: '#111827', eye: '#111827', pants: '#1e293b', shoes: '#450a0a' } },
  { id: 'ninja', name: 'Ниндзя', re: /ниндз|ninja|синоби|ассасин|тень/i, head: 'human', torso: 'plain', legs: 'pants', sleeve: 'long', overlay: 'ninja', pal: { p: '#1f2937', s: '#0f172a', a: '#dc2626', skin: '#e8b48c', hair: '#111827', eye: '#111827', pants: '#1f2937', shoes: '#0b1120' } },
  { id: 'robot', name: 'Робот', re: /робот|киборг|андроид|мех(а|анизм)?\b|robot|mech/i, head: 'machine', torso: 'robot', legs: 'armor', sleeve: 'long', overlay: 'robot', pal: { p: '#94a3b8', s: '#334155', a: '#22d3ee', skin: '#cbd5e1', hair: '#64748b', eye: '#22d3ee', pants: '#64748b', shoes: '#334155' } },
  { id: 'space', name: 'Космонавт', re: /космон|астронавт|космос|space|astronaut/i, head: 'machine', torso: 'suit', legs: 'armor', sleeve: 'long', overlay: 'space', pal: { p: '#f1f5f9', s: '#cbd5e1', a: '#f97316', skin: '#f1c7a4', hair: '#5b3a24', eye: '#0ea5e9', pants: '#e2e8f0', shoes: '#64748b' } },
  { id: 'dragon', name: 'Дракон', re: /дракон|dragon|ящер|виверн/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'dragon', pal: { p: '#16a34a', s: '#065f46', a: '#f97316', skin: '#16a34a', hair: '#065f46', eye: '#facc15', pants: '#15803d', shoes: '#065f46' } },
  { id: 'panda', name: 'Панда', re: /панд|panda/i, head: 'animal', torso: 'panda', legs: 'panda', sleeve: 'long', overlay: 'panda', pal: { p: '#f8fafc', s: '#111827', a: '#f9a8d4', skin: '#f8fafc', hair: '#111827', eye: '#38bdf8', pants: '#111827', shoes: '#111827' } },
  { id: 'cat', name: 'Кот', re: /(^|[^а-яёa-z])кот([^а-яёa-z]|$)|кошк|котик|кот[её]нок|kitty|\bcat\b/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'cat', pal: { p: '#f59e0b', s: '#fef3c7', a: '#fb7185', skin: '#f59e0b', hair: '#d97706', eye: '#84cc16', pants: '#d97706', shoes: '#fef3c7' } },
  { id: 'fox', name: 'Лиса', re: /лис[аыуеой]|лисиц|лис[её]нок|\bfox\b/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'fox', pal: { p: '#f97316', s: '#fff7ed', a: '#1f2937', skin: '#f97316', hair: '#c2410c', eye: '#1f2937', pants: '#c2410c', shoes: '#1f2937' } },
  { id: 'wolf', name: 'Волк', re: /волк|волчиц|волчонок|\bwolf\b/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'wolf', pal: { p: '#64748b', s: '#e2e8f0', a: '#1e293b', skin: '#64748b', hair: '#475569', eye: '#facc15', pants: '#475569', shoes: '#1e293b' } },
  { id: 'bear', name: 'Медведь', re: /медвед|мишк|мишка|гризли|\bbear\b/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'bear', pal: { p: '#8b5e3c', s: '#d6b08a', a: '#3f2a1a', skin: '#8b5e3c', hair: '#6b4429', eye: '#1f2937', pants: '#7c5233', shoes: '#3f2a1a' } },
  { id: 'bunny', name: 'Заяц', re: /заяц|зайц|зайк|кролик|крольч|\bbunny\b|\brabbit\b/i, head: 'animal', torso: 'fur', legs: 'fur', sleeve: 'long', overlay: 'bunny', pal: { p: '#f1f5f9', s: '#fbcfe8', a: '#94a3b8', skin: '#f1f5f9', hair: '#e2e8f0', eye: '#1f2937', pants: '#e2e8f0', shoes: '#fbcfe8' } },
  { id: 'bee', name: 'Пчела', re: /пчел|пчёл|шмел|\bbee\b/i, head: 'animal', torso: 'plain', legs: 'pants', sleeve: 'long', overlay: 'bee', pal: { p: '#facc15', s: '#1f2937', a: '#fef3c7', skin: '#facc15', hair: '#1f2937', eye: '#1f2937', pants: '#facc15', shoes: '#1f2937' } },
  { id: 'witch', name: 'Ведьма', re: /ведьм|witch|баба.?яга/i, head: 'human', torso: 'robe', legs: 'robe', sleeve: 'long', overlay: 'witch', pal: { p: '#312e81', s: '#1e1b4b', a: '#84cc16', skin: '#86efac', hair: '#1f2937', eye: '#84cc16', pants: '#312e81', shoes: '#1e1b4b' } },
  { id: 'mage', name: 'Маг', re: /маг(?!нит)|волшебн|колдун|чародей|wizard|\bmage\b|sorcer/i, head: 'human', torso: 'robe', legs: 'robe', sleeve: 'long', overlay: 'mage', pal: { p: '#6d28d9', s: '#3b0764', a: '#fbbf24', skin: '#e8b48c', hair: '#e2e8f0', eye: '#38bdf8', pants: '#6d28d9', shoes: '#3b0764' } },
  { id: 'princess', name: 'Принцесса', re: /принцесс|королев|\bprincess\b|фея|\bfairy\b|русалк/i, head: 'human', torso: 'dress', legs: 'dress', sleeve: 'short', overlay: 'crown', hairLong: true, pal: { p: '#ec4899', s: '#f9a8d4', a: '#facc15', skin: '#f3d0b5', hair: '#f6d365', eye: '#7c3aed', pants: '#f9a8d4', shoes: '#f472b6' } },
  { id: 'angel', name: 'Ангел', re: /ангел|херувим|\bangel\b/i, head: 'human', torso: 'robe', legs: 'robe', sleeve: 'long', overlay: 'angel', hairLong: true, pal: { p: '#f8fafc', s: '#e0f2fe', a: '#fde047', skin: '#f3d0b5', hair: '#fde68a', eye: '#38bdf8', pants: '#f8fafc', shoes: '#fde047' } },
  { id: 'demon', name: 'Демон', re: /демон|дьявол|сатана|\bdemon\b|\bdevil\b/i, head: 'human', torso: 'plain', legs: 'pants', sleeve: 'long', overlay: 'demon', pal: { p: '#991b1b', s: '#450a0a', a: '#f97316', skin: '#dc2626', hair: '#111827', eye: '#fde047', pants: '#450a0a', shoes: '#111827' } },
  { id: 'vampire', name: 'Вампир', re: /вампир|дракул|\bvampire\b|dracula/i, head: 'human', torso: 'suit', legs: 'pants', sleeve: 'long', overlay: 'vampire', hairLong: false, pal: { p: '#1f2937', s: '#7f1d1d', a: '#ef4444', skin: '#f1e3d3', hair: '#111827', eye: '#dc2626', pants: '#111827', shoes: '#0b1120' } },
  { id: 'elf', name: 'Эльф', re: /эльф|\belf\b|эльфийк/i, head: 'human', torso: 'robe', legs: 'pants', sleeve: 'long', overlay: 'elf', hairLong: true, pal: { p: '#15803d', s: '#166534', a: '#fbbf24', skin: '#f3d0b5', hair: '#fde68a', eye: '#16a34a', pants: '#3f6212', shoes: '#14532d' } },
  { id: 'hero', name: 'Супергерой', re: /супергерой|супермен|человек.?паук|спидермен|бэтмен|\bhero\b|superhero|spiderman/i, head: 'human', torso: 'hero', legs: 'pants', sleeve: 'long', overlay: 'cape', pal: { p: '#2563eb', s: '#dc2626', a: '#facc15', skin: '#e8b48c', hair: '#3b2416', eye: '#1d4ed8', pants: '#1d4ed8', shoes: '#dc2626' } },
  { id: 'santa', name: 'Санта', re: /сант|дед.?мороз|снегур|claus|рождеств|нов(ый|огод)/i, head: 'human', torso: 'coat', legs: 'pants', sleeve: 'long', overlay: 'santa', pal: { p: '#b91c1c', s: '#f8fafc', a: '#facc15', skin: '#f3c6a5', hair: '#f1f5f9', eye: '#1f2937', pants: '#b91c1c', shoes: '#1f2937' } },
  { id: 'skeleton', name: 'Скелет', re: /скелет|костян|\bskeleton\b/i, head: 'skull', torso: 'skull', legs: 'skull', sleeve: 'long', overlay: 'skeleton', pal: { p: '#111827', s: '#f1f1e6', a: '#94a3b8', skin: '#f1f1e6', hair: '#e5e7eb', eye: '#111827', pants: '#111827', shoes: '#f1f1e6' } },
  { id: 'zombie', name: 'Зомби', re: /зомби|мертвец|\bzombie\b/i, head: 'human', torso: 'plain', legs: 'pants', sleeve: 'long', overlay: 'zombie', pal: { p: '#4d7c0f', s: '#3f6212', a: '#84cc16', skin: '#65a30d', hair: '#365314', eye: '#0f172a', pants: '#3f551f', shoes: '#1f2937' } },
  { id: 'pirate', name: 'Пират', re: /пират|корсар|флинт|\bpirate\b/i, head: 'human', torso: 'coat', legs: 'pants', sleeve: 'long', overlay: 'tricorn', pal: { p: '#b91c1c', s: '#1f2937', a: '#eab308', skin: '#e0ac7e', hair: '#3b2416', eye: '#1f2937', pants: '#1e293b', shoes: '#0b1120' } },
  { id: 'cyber', name: 'Киберпанк', re: /киберпанк|хакер|неон|cyberpunk|hacker|\bcyber\b/i, head: 'human', torso: 'cyber', legs: 'pants', sleeve: 'long', overlay: 'cyber', pal: { p: '#111827', s: '#1f2937', a: '#22d3ee', a2: '#f0abfc', skin: '#e8b48c', hair: '#0f172a', eye: '#22d3ee', pants: '#0f172a', shoes: '#1e293b' } },
  { id: 'hoodie', name: 'Худи', re: /худи|свитшот|толстовк|джемпер|кофт|\bhoodie\b/i, head: 'human', torso: 'hoodie', legs: 'pants', sleeve: 'long', overlay: 'hood', pal: { p: '#3b82f6', s: '#1d4ed8', a: '#f8fafc', skin: '#e8b48c', hair: '#3b2416', eye: '#1d4ed8', pants: '#1f2937', shoes: '#e2e8f0' } },
];

const GENERIC_STYLE = {
  id: 'casual', name: 'Персонаж', head: 'human', torso: 'plain', legs: 'pants', sleeve: 'long', overlay: 'none',
  pal: { p: '#3b82f6', s: '#1e293b', a: '#f8fafc', skin: '#e8b48c', hair: '#4b3621', eye: '#3b82f6', pants: '#1f2937', shoes: '#e2e8f0' },
};

module.exports = {
  clamp, rgba, mul, mixc, withAlpha, WHITE, INK, SkinCanvas,
  PARTS, DIMS, facesOf, drawBox,
  COLORS, extractColors, STYLES, GENERIC_STYLE,
};
