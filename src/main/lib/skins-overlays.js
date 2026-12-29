'use strict';

const { drawBox, rgba, mixc, withAlpha, mul, WHITE, INK } = require('./skins-draw');

/** Второй слой скина (шляпа/одежда/украшения) — рисуется поверх базового. */
function applyOverlay(c, sp) {
  const K = sp.colors;
  const slim = sp.slim;
  const H = (fn) => drawBox(c, 'head', 'overlay', slim, (part, dir, u, v, w, h) => fn(dir, u, v, w, h));
  const B = (fn) => drawBox(c, 'body', 'overlay', slim, (part, dir, u, v, w, h) => fn(dir, u, v, w, h));
  const A = (fn) => {
    drawBox(c, 'rArm', 'overlay', slim, (part, dir, u, v, w, h) => fn(part, dir, u, v, w, h));
    drawBox(c, 'lArm', 'overlay', slim, (part, dir, u, v, w, h) => fn(part, dir, u, v, w, h));
  };
  const L = (fn) => {
    drawBox(c, 'rLeg', 'overlay', slim, (part, dir, u, v, w, h) => fn(part, dir, u, v, w, h));
    drawBox(c, 'lLeg', 'overlay', slim, (part, dir, u, v, w, h) => fn(part, dir, u, v, w, h));
  };
  const earTop = (inner) => H((dir, u, v) => {
    if (dir === 'top') {
      if ((u >= 1 && u <= 2) || (u >= 5 && u <= 6)) {
        const c0 = (u === 2 || u === 5) && v >= 2 && v <= 5 ? inner : K.p;
        return c0;
      }
      return null;
    }
    if (dir === 'front') {
      if (v <= 1 && ((u >= 1 && u <= 2) || (u >= 5 && u <= 6))) return (u === 2 || u === 5) && v === 1 ? inner : K.p;
      return null;
    }
    return null;
  });

  switch (sp.overlay) {
    case 'dknight': {
      // Второй слой: алые светящиеся глаза, гребень шлема и полосы на броне.
      H((dir, u, v) => {
        if (dir === 'front') {
          if (v === 3 && (u === 1 || u === 2 || u === 5 || u === 6)) return withAlpha(K.a, 235);
          if ((u === 3 || u === 4) && v <= 2) return K.a;
          if (v === 6 && (u === 3 || u === 4)) return K.a2;
          return null;
        }
        if (dir === 'top') return u === 3 || u === 4 ? K.a : null;
        if (dir === 'back') {
          if (u === 3 || u === 4) return K.a;
          if (v === 3 || v === 5) return K.s;
          return null;
        }
        if (dir === 'right' || dir === 'left') {
          if (v === 2) return K.s;
          if (v === 4 && (u === 1 || u === 2)) return withAlpha(K.a, 220);
          return null;
        }
        return null;
      });
      B((dir, u, v) => {
        if (dir === 'front') {
          if (v === 0 && (u === 1 || u === 6)) return K.s;
          if (v >= 2 && v <= 5 && (u === 3 || u === 4)) return v === 4 ? K.a2 : K.a;
          if (v === 7 && (u === 1 || u === 6)) return K.a;
          return null;
        }
        if (dir === 'back') {
          if (v >= 2 && v <= 6 && (u === 3 || u === 4)) return K.a;
          if (v === 1 && (u === 1 || u === 6)) return K.s;
          return null;
        }
        if (dir === 'right' || dir === 'left') return v === 3 || v === 4 ? K.a : null;
        if (dir === 'top') return u <= 1 || u >= 6 ? K.s : null;
        return null;
      });
      A((part, dir, u, v) => {
        if (dir === 'top') return K.s;
        if (v === 0) return K.s;
        if (v === 3) return K.s;
        if (v === 6) return K.a;
        if (v === 9) return K.a2;
        return null;
      });
      L((part, dir, u, v) => {
        if (v === 3) return K.a;
        if (v === 7) return K.s;
        if (v === 10) return K.a;
        return null;
      });
      break;
    }
    case 'helmet': {
      H((dir, u, v) => {
        if (dir === 'top') return u === 3 || u === 4 ? K.a : u <= 1 || u >= 6 ? K.s : K.p;
        if (dir === 'bottom') return K.s;
        if (dir === 'front') {
          if (v <= 2) return K.p;
          if (u <= 1 || u >= 6) return K.p;
          if (v === 3) return K.a;
          if (v === 7) return K.s;
          return null;
        }
        if (v <= 6) return v === 2 || v === 5 ? K.s : K.p;
        return null;
      });
      if (sp.id === 'samurai') {
        H((dir, u, v) => {
          if (dir === 'front' && v <= 1 && (u <= 1 || u >= 6)) return K.a;
          if (dir === 'top' && (u === 3 || u === 4) && v >= 1 && v <= 6) return K.s;
          return null;
        });
      }
      A((part, dir, u, v) => (dir === 'top' || v <= 3 ? (v === 3 ? K.a : K.p) : v === 9 ? K.s : null));
      L((part, dir, u, v) => (v >= 10 ? K.s : (dir === 'front' || dir === 'back') && v >= 3 && v <= 4 ? K.a : null));
      break;
    }
    case 'ninja': {
      H((dir, u, v) => {
        if (dir === 'front' && v === 4 && u >= 1 && u <= 6) return null;
        if (v === 3) return K.a;
        if (dir === 'back' && v >= 4 && v <= 6 && u >= 6) return K.a;
        return K.s;
      });
      B((part, dir, u, v) => (v === 8 ? K.a : null));
      A((part, dir, u, v) => (v === 9 ? K.a : null));
      L((part, dir, u, v) => (v === 4 || v === 9 ? K.a : null));
      break;
    }
    case 'robot': {
      H((dir, u, v) => {
        if (dir === 'top') return u <= 1 || u >= 6 || v <= 1 || v >= 6 ? K.s : K.p;
        if (dir === 'bottom') return K.s;
        if (dir === 'front') {
          if (v >= 2 && v <= 5 && u >= 2 && u <= 5) {
            if ((u === 2 && v === 2) || (u === 3 && v === 2)) return WHITE;
            return withAlpha(mixc(K.a, INK, 0.55), 240);
          }
          if ((u === 1 || u === 6) && v >= 2 && v <= 5) return K.s;
          if ((v === 1 || v === 6) && u >= 1 && u <= 6) return K.s;
          return null;
        }
        if (dir === 'back') return v <= 2 || v === 6 ? K.s : null;
        if ((v <= 1 || v >= 6)) return K.s;
        if (v === 3) return K.a;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'top') return K.s;
        if (dir === 'front') {
          if (v >= 3 && v <= 5 && u >= 3 && u <= 4) return K.a;
          if (v === 8) return K.s;
        }
        if ((dir === 'right' || dir === 'left') && v === 4) return K.a;
        if (dir === 'back' && v >= 3 && v <= 5 && (u === 3 || u === 4)) return K.a;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 2 ? K.p : v === 3 ? K.a : v === 9 ? K.a : null));
      L((part, dir, u, v) => (v >= 10 ? K.s : dir === 'front' && v === 4 ? K.a : null));
      break;
    }
    case 'space': {
      H((dir, u, v) => {
        if (dir === 'front') {
          if (v >= 2 && v <= 5 && u >= 2 && u <= 5) {
            if ((u === 2 && v === 2) || (u === 3 && v === 2) || (u === 2 && v === 3)) return WHITE;
            return withAlpha(mixc(K.a, [10, 25, 45, 255], 0.35), 235);
          }
          if ((u === 1 || u === 6) && v >= 2 && v <= 5) return K.a;
          if ((v === 1 || v === 6) && u >= 1 && u <= 6) return K.a;
          return null;
        }
        if (dir === 'top' && v <= 1) return K.a;
        if (dir === 'back' && v <= 1) return K.p;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'back') return v <= 10 ? K.s : null;
        if (dir === 'top') return K.s;
        if (dir === 'front') {
          if (v === 0) return K.a;
          if (v >= 3 && v <= 6 && u >= 1 && u <= 6) return K.s;
          if ((u === 2 && v === 4) || (u === 5 && v === 5)) return K.a;
        }
        return null;
      });
      A((part, dir, u, v) => (v === 9 ? K.a : v >= 10 ? K.s : dir === 'top' ? K.p : null));
      L((part, dir, u, v) => (v >= 10 ? K.s : dir === 'front' && v === 4 ? K.a : null));
      break;
    }
    case 'hood': {
      H((dir, u, v) => {
        if (dir === 'front') {
          if (v <= 1) return K.p;
          if ((u === 3 || u === 4) && v >= 2 && v <= 4) return K.a;
          if (u <= 1 || u >= 6) return K.p;
          return null;
        }
        if (dir === 'bottom') return null;
        if (dir === 'back') return v <= 7 ? K.p : null;
        if (v <= 6) return K.p;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'top') return K.p;
        if (dir === 'back' && v <= 4 && u >= 1 && u <= 6) return K.p;
        if (dir === 'front' && v === 0 && (u <= 1 || u >= 6)) return K.p;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 1 ? K.p : null));
      break;
    }
    case 'cat':
    case 'fox':
    case 'wolf': {
      earTop(sp.overlay === 'cat' ? K.a : K.s);
      if (sp.overlay === 'fox') {
        H((dir, u, v) => (dir === 'front' && v >= 5 && v <= 7 && (u === 0 || u === 7) ? K.s : null));
        B((part, dir, u, v) => (dir === 'back' && u >= 3 && u <= 5 && v >= 3 ? (v >= 10 ? K.s : K.p) : null));
      } else if (sp.overlay === 'cat') {
        B((part, dir, u, v) => (dir === 'back' && (u === 3 || u === 4) && v >= 4 ? K.p : null));
      } else {
        H((dir, u, v) => (dir === 'front' && v === 2 && (u === 0 || u === 7) ? K.s : null));
      }
      break;
    }
    case 'bear': {
      H((dir, u, v) => {
        if (dir === 'top' && ((u <= 2 && v <= 2) || (u >= 5 && v <= 2))) return u === 2 && v === 2 || u === 5 && v === 2 ? K.a : K.p;
        if (dir === 'front' && v <= 1 && (u <= 1 || u >= 6)) return u === 1 && v === 1 || u === 6 && v === 1 ? K.a : K.p;
        return null;
      });
      break;
    }
    case 'bunny': {
      H((dir, u, v) => {
        if (dir === 'top' && ((u >= 1 && u <= 2) || (u >= 5 && u <= 6))) return u === 2 || u === 5 ? K.a : K.p;
        if (dir === 'front' && v <= 2 && ((u >= 1 && u <= 2) || (u >= 5 && u <= 6))) return (u === 2 || u === 5) && v <= 1 ? K.s : K.p;
        return null;
      });
      break;
    }
    case 'panda': {
      H((dir, u, v) => {
        if (dir === 'top' && v <= 2 && (u <= 1 || u >= 6)) return K.s;
        if (dir === 'front' && v <= 1 && (u <= 1 || u >= 6)) return K.s;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'top' || v <= 3) return K.s;
        if ((dir === 'right' || dir === 'left') && v <= 5) return K.s;
        return null;
      });
      A((part, dir, u, v) => (v >= 10 ? K.p : null));
      break;
    }
    case 'bee': {
      H((dir, u, v) => {
        if (dir === 'top' && (u === 1 || u === 3 || u === 5 || u === 7)) return K.s;
        if (dir === 'front' && ((v <= 1) || (v === 0 && (u === 2 || u === 5)))) return K.s;
        if (dir !== 'front' && dir !== 'bottom' && v <= 1) return K.s;
        return null;
      });
      B((part, dir, u, v) => ((v >= 1 && Math.floor((v - 1) / 2) % 2 === 0) || dir === 'top' ? K.s : null));
      A((part, dir, u, v) => ((v >= 2 && v <= 3) || (v >= 6 && v <= 7) || dir === 'top' ? K.s : null));
      L((part, dir, u, v) => (v === 1 || v === 2 || v === 5 || v === 6 || v === 9 ? K.s : null));
      break;
    }
    case 'dragon': {
      H((dir, u, v) => {
        if (dir === 'front' && v <= 2 && (u <= 1 || u >= 6)) return v === 2 ? K.a : K.s;
        if (dir === 'top' && (u <= 1 || u >= 6) && v <= 2) return K.s;
        if ((dir === 'right' || dir === 'left' || dir === 'back') && v <= 1) return K.s;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'front' && u >= 3 && u <= 4 && v >= 1 && v % 3 === 1) return K.a;
        if (dir === 'back' && u >= 3 && u <= 4 && (v === 1 || v === 4 || v === 7 || v === 10)) return K.a;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 1 ? K.s : v === 9 ? K.a : null));
      L((part, dir, u, v) => (dir === 'front' && v >= 10 ? K.a : null));
      break;
    }
    case 'crown': {
      H((dir, u, v) => {
        if (dir === 'top') return K.a;
        if (dir === 'front') {
          if (v <= 1) {
            if ((u === 2 || u === 6) && v === 1) return rgba('#ec4899');
            if (u === 4 && v === 0) return rgba('#38bdf8');
            return K.a;
          }
          return null;
        }
        if ((dir === 'right' || dir === 'left' || dir === 'back') && v <= 1) return K.a;
        return null;
      });
      B((part, dir, u, v) => (dir === 'front' && v === 0 ? K.a : dir === 'back' && v === 0 ? K.a : null));
      A((part, dir, u, v) => (dir === 'top' || v <= 1 ? K.s : null));
      L((part, dir, u, v) => (v === 11 ? K.a : dir === 'front' && v === 7 && (u === 1 || u === 3) ? K.a : null));
      break;
    }
    case 'mage':
    case 'witch': {
      H((dir, u, v) => {
        if (dir === 'top') return (u === 3 || u === 4) && (v === 3 || v === 4) ? K.a : K.p;
        if (dir === 'bottom') return null;
        if (v <= 1) return sp.overlay === 'mage' ? K.p : K.s;
        if (dir === 'front' && v === 2) return u === 3 || u === 4 ? K.a : K.s;
        if ((dir === 'back' || dir === 'right' || dir === 'left') && v === 2) return K.s;
        if (dir === 'front' && v === 0 && (u === 3 || u === 4)) return K.a;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'back' && v <= 10) return (u === 3 && (v === 2 || v === 6)) || (u === 5 && v === 4) ? K.a : K.p;
        if (dir === 'front' && v === 0) return K.a;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 2 ? K.p : null));
      L((part, dir, u, v) => (v === 11 ? K.a : null));
      break;
    }
    case 'tricorn': {
      H((dir, u, v) => {
        if (dir === 'top') return u === 0 || u === 7 || v === 0 || v === 7 ? K.a : K.s;
        if (dir === 'front') {
          if (v <= 1) return v === 1 && (u === 3 || u === 4) ? K.a : K.s;
          if (v === 2 && (u === 0 || u === 7)) return K.s;
          return null;
        }
        if ((dir === 'right' || dir === 'left' || dir === 'back') && v <= 1) return K.s;
        return null;
      });
      A((part, dir, u, v) => (v === 9 ? K.a : null));
      break;
    }
    case 'cyber': {
      H((dir, u, v) => {
        if (dir === 'front' && v >= 3 && v <= 4 && u >= 1 && u <= 6) {
          if ((u === 2 || u === 5) && v === 3) return WHITE;
          return withAlpha((u === 3 || u === 4) ? K.a2 : K.a, 235);
        }
        if ((dir === 'right' || dir === 'left') && v === 3) return K.a2;
        if (dir === 'top' && (u === 3 || u === 4)) return K.a;
        return null;
      });
      B((part, dir, u, v) => {
        if ((dir === 'front' || dir === 'back') && v === 1 && u >= 1 && u <= 6) return K.a;
        if (dir === 'front' && v === 9 && u >= 3 && u <= 4) return K.a2;
        return null;
      });
      A((part, dir, u, v) => (v === 4 ? K.a2 : v === 8 ? K.a : null));
      L((part, dir, u, v) => (dir === 'front' && v === 5 ? K.a : null));
      break;
    }
    case 'angel': {
      H((dir, u, v) => {
        if (dir === 'top' && (u === 2 || u === 5 || v === 2 || v === 5)) return withAlpha(K.a, 220);
        if (dir === 'front' && v === 0 && u >= 2 && u <= 5) return withAlpha(K.a, 220);
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'back') return v <= 10 ? (u <= 1 || u >= 6 ? K.s : K.a) : null;
        if ((dir === 'right' || dir === 'left') && v <= 4) return K.s;
        if (dir === 'front' && v === 0) return K.a;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 2 ? withAlpha(K.s, 235) : null));
      break;
    }
    case 'demon': {
      H((dir, u, v) => {
        if (dir === 'front' && v <= 2 && (u <= 1 || u >= 6)) return v === 2 ? K.a : K.s;
        if (dir === 'top' && (u <= 1 || u >= 6) && v <= 1) return K.s;
        if ((dir === 'right' || dir === 'left' || dir === 'back') && v <= 1) return K.s;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'front' && v >= 1 && v <= 5 && u >= 2 && u <= 5) return (u === 3 || u === 4) && (v === 2 || v === 3) ? K.a : withAlpha(K.s, 235);
        if (dir === 'back' && v >= 2 && v <= 8 && (u === 1 || u === 2 || u === 5 || u === 6)) return withAlpha(K.s, 225);
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 2 ? withAlpha(K.s, 235) : null));
      L((part, dir, u, v) => (dir === 'front' && v === 4 ? K.a : null));
      break;
    }
    case 'vampire': {
      H((dir, u, v) => {
        if ((dir === 'right' || dir === 'left') && v >= 6) return K.s;
        if (dir === 'back' && v >= 5) return K.s;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'back') return K.s;
        if (dir === 'front' && v === 0 && (u <= 2 || u >= 5)) return K.s;
        if ((dir === 'right' || dir === 'left') && v <= 9) return K.s;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' ? K.s : null));
      break;
    }
    case 'elf': {
      H((dir, u, v) => {
        if (dir === 'top') return K.a;
        if (dir === 'front' && v <= 1 && (u <= 1 || u >= 6)) return K.a;
        if ((dir === 'right' || dir === 'left') && ((v <= 1) || (v === 3 && u === 0))) return v === 3 ? K.skin : K.a;
        if (dir === 'back' && v <= 3) return K.a;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'back' && v <= 11) return v === 11 ? K.a : K.p;
        if (dir === 'front' && v === 0) return K.a;
        return null;
      });
      L((part, dir, u, v) => (v === 11 ? K.a : null));
      break;
    }
    case 'cape': {
      B((part, dir, u, v) => {
        if (dir === 'back') return v <= 11 ? K.s : null;
        if ((dir === 'right' || dir === 'left') && v <= 7) return withAlpha(K.s, 240);
        if (dir === 'front' && v === 0 && (u <= 1 || u >= 6)) return K.s;
        if (dir === 'top') return K.s;
        return null;
      });
      A((part, dir, u, v) => (dir === 'top' || v <= 2 ? K.s : null));
      break;
    }
    case 'santa': {
      H((dir, u, v) => {
        if (dir === 'top') return v <= 2 ? K.s : K.p;
        if (dir === 'front') {
          if (v <= 1) return K.p;
          if (v === 2) return K.s;
          if (v === 3 && (u === 1 || u === 2 || u === 5 || u === 6)) return K.a;
          return null;
        }
        if (dir === 'bottom') return null;
        if (v <= 1) return K.p;
        if (v === 2) return K.s;
        return null;
      });
      B((part, dir, u, v) => {
        if (dir === 'front' && (u === 3 || u === 4)) return K.s;
        if (v === 11) return K.s;
        if (v === 8) return withAlpha(INK, 235);
        if (dir === 'front' && v === 8 && u === 4) return K.a;
        return null;
      });
      A((part, dir, u, v) => (v === 9 ? K.s : null));
      L((part, dir, u, v) => (v === 8 || v === 9 ? K.s : null));
      break;
    }
    case 'zombie': {
      B((part, dir, u, v) => {
        if (dir === 'front' && v >= 10 && (u === 1 || u === 4 || u === 6)) return withAlpha(K.s, 170);
        if (dir === 'back' && v >= 9 && (u === 2 || u === 5)) return withAlpha(K.s, 170);
        return null;
      });
      A((part, dir, u, v) => (v === 6 && (u === 1 || u === 2) ? withAlpha(K.s, 170) : null));
      break;
    }
    case 'skeleton': {
      H((dir, u, v) => (dir === 'top' && ((u === 1 && v === 5) || (u === 6 && v === 3)) ? rgba('#9ca3af') : null));
      L((part, dir, u, v) => (v === 7 && dir === 'front' ? rgba('#9ca3af') : null));
      break;
    }
    default:
      break;
  }

  if (sp.glasses) {
    H((dir, u, v) => {
      if (dir !== 'front' || v !== 4) return null;
      if (u >= 1 && u <= 2) return withAlpha(INK, 215);
      if (u >= 5 && u <= 6) return withAlpha(INK, 215);
      if (u === 3 || u === 4) return withAlpha([100, 116, 139, 255], 200);
      return null;
    });
  }
}

module.exports = { applyOverlay };
