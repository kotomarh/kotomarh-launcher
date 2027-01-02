'use strict';

/* =========================================================================
 * Kotomarh Launcher — рендерер (plain JS, без фреймворков)
 * ========================================================================= */

(() => {

const api = window.api;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const on = (sel, evt, fn, opts) => {
  const el = typeof sel === 'string' ? $(sel) : sel;
  if (el) el.addEventListener(evt, fn, opts);
  return el;
};

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const icon = (name, cls = 'ic') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;

const fmtBytes = (n) => {
  n = Number(n) || 0;
  if (n < 1024) return `${n} Б`;
  const units = ['КБ', 'МБ', 'ГБ'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return `${n >= 100 ? Math.round(n) : n.toFixed(1).replace('.', ',')} ${units[i]}`;
};

const fmtNum = (n) => new Intl.NumberFormat('ru-RU').format(Number(n) || 0);

const fmtDownloads = (n) => {
  n = Number(n) || 0;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',')} млн`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} тыс.`;
  return String(n);
};

const ramLabel = (mb) => {
  const v = Math.round(((Number(mb) || 0) / 1024) * 10) / 10;
  return `${String(v).replace('.', ',')} ГБ`;
};

const fmtStamp = (label) =>
  String(label || '').replace(/^(\d{4}-\d{2}-\d{2})[ _](\d{2})-(\d{2})-(\d{2})/, '$1 $2:$3:$4');

function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

/* ---------- Состояние ---------- */

function makeCatalogState() {
  return { query: '', sort: 'relevance', source: 'all', offset: 0, limit: 12, hits: [], total: 0, loaded: false, loading: false, seq: 0, installing: new Set(), warnings: [] };
}

const state = {
  info: null,
  page: 'home',
  mods: [],
  modCounts: null,
  modsFilter: '',
  catalog: makeCatalogState(),
  catalogs: { shader: makeCatalogState(), resourcepack: makeCatalogState() },
  modpacks: { query: '', sort: 'relevance', offset: 0, limit: 12, hits: [], total: 0, loaded: false, loading: false, seq: 0 },
  packModal: {
    open: false, hit: null, versions: [], versionsLoading: false, versionsError: '',
    selectedVersionId: '', name: '', nameTouched: false, installing: false, taskId: '',
    progress: null, installError: '', installedBuilds: [], reqSeq: 0,
  },
  packs: {
    shader: { data: null, filter: '' },
    resourcepack: { data: null, filter: '' },
  },
  shaderBuiltin: { info: null, installBusy: false, downloadBusy: false },
  boost: null,
  boostRefreshing: false,
  boostRefreshAgain: false,
  boostApplying: false,
  boostRollingBack: false,
  fps: null,
  fpsBusy: false,
  skins: {
    library: null, selectedId: null, busy: false, loading: false, previewItem: null,
    catalog: { category: 'new', page: 1, query: '', items: [], loading: false, hasMore: false, loaded: false, seq: 0, error: '', busy: null },
    sheetOpen: false, genOpen: false, urlBusy: false, exportBusy: false, modBusy: false, modInstallBusy: false, angle3d: 0, dragging3d: false,
  },
  social: {
    data: null, loading: false, busy: false, chatOpen: false, chatWith: null, messages: [],
    profileWith: null, menuWith: null, join: null, joinBusy: false,
  },
  groups: {
    data: null, loading: false, dirty: false, busyWorld: '', chatFor: '', knownInvites: null,
    cheats: {}, menuWorld: null, share: { builds: [] }, mod: null,
  },
  accounts: { menuOpen: false, busy: false },
  vpn: null,
  vpnUi: {
    open: false, loaded: false, loading: false, powerBusy: false,
    loginBusy: false, signinBusy: false, loginError: '', signinError: '', signinKey: '',
  },
  migration: {
    attempted: false, detected: false, loading: false, sources: [], selectedId: '',
    transferring: false, progress: null, result: null, deleteDone: '', deleting: false, error: '',
  },
  versions: {
    mode: 'installed', loaded: false, loading: false, items: [], latest: null, error: '',
    query: '', type: 'all', limit: 80,
    installing: '', progress: null, installError: '', deleting: '', menuOpen: false, menuId: '',
    pick: null, loaderLists: {}, loaderSeq: 0,
    rename: { open: false, oldId: '', busy: false },
  },
  details: {
    open: false, loading: false, data: null, args: null, showOriginal: false, galleryIndex: 0, reqId: 0, _keepScroll: false,
    versions: { items: [], loading: false, error: '', selectedId: '', reqId: 0, loaded: false, installing: false },
  },
  detailsCache: new Map(),
  translations: {},
  catalogTranslateQueue: new Set(),
  catalogTranslateBusy: false,
  ai: { messages: [], busy: false, stream: null, blocks: new Map() },
  opencode: { modalOpen: false, busy: false, progress: null, error: '', prompted: false },
  launch: { state: 'idle', pid: null, lastLine: '', logFile: '', crashFile: '', exitCode: null },
  server: {
    status: null, worlds: [], loaded: false, busy: false, error: '',
    world: '', worldSelected: false, worldsSig: '', portInited: false,
    log: '', logOpen: false, logAt: 0, lastSocialKey: '',
  },
  radmin: { info: null, scanning: false, error: '', at: 0, network: '', touched: false },
  updates: { state: null, loaded: false },
  perf: {
    status: null,
    lastSample: null,
    live: [],
    rec: [],
    elapsedMs: 0,
    view: 'live',
    viewRecord: null,
    records: [],
    recordsLoaded: false,
    busy: false,
  },
};

const PAGE_TITLES = {
  home: 'Главная',
  modpacks: 'Сборки',
  mods: 'Моды',
  catalog: 'Каталог модов',
  shaders: 'Шейдеры',
  packs: 'Ресурс-паки',
  skins: 'Скины и плащи',
  friends: 'Друзья',
  groups: 'Группы',
  boost: 'Многопоток',
  analytics: 'Аналитика',
  ai: 'ИИ-помощник',
  settings: 'Настройки',
};

/* ---------- Тосты ---------- */

function toast(text, kind = 'info', ms = 4200) {
  const root = $('#toasts');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  const ic = kind === 'success' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'info';
  node.innerHTML = `${icon(ic)}<div>${esc(text)}</div>`;
  root.appendChild(node);
  while (root.children.length > 4) root.firstElementChild.remove();
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 280);
  }, ms);
}

/* ---------- Навигация ---------- */

function navigate(page) {
  if (!PAGE_TITLES[page]) return;
  state.page = page;
  if (page !== 'settings' && state.vpnUi && state.vpnUi.open) {
    state.vpnUi.open = false;
    renderVpn();
  }
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
  $('#topTitle').textContent = PAGE_TITLES[page];
  $('#content').classList.toggle('chat-mode', page === 'ai');
  const ot = $('#dropOverlayTitle');
  const os = $('#dropOverlaySub');
  if (ot && os) {
    if (page === 'shaders') {
      ot.textContent = 'Отпустите, чтобы добавить шейдер-паки';
      os.textContent = 'Архивы .zip попадут в shaderpacks';
    } else if (page === 'packs') {
      ot.textContent = 'Отпустите, чтобы добавить ресурс-паки';
      os.textContent = 'Архивы .zip попадут в resourcepacks';
    } else if (page === 'skins') {
      ot.textContent = 'Отпустите скин или картинку персонажа';
      os.textContent = 'PNG, JPG или WebP: скин 64×64 или рисунок — лаунчер сам превратит его в скин';
    } else {
      ot.textContent = 'Отпустите, чтобы добавить файлы';
      os.textContent = 'Моды (.jar) → в mods, шейдеры и ресурс-паки (.zip) → в свои разделы';
    }
  }
  if (page === 'settings' && !state.migration.attempted && !state.migration.loading) detectLaunchers();
  if (page === 'modpacks' && !state.modpacks.loaded && !state.modpacks.loading) searchModpacks(true);
  if (page === 'catalog' && !state.catalog.loaded && !state.catalog.loading) searchCatalog(CATALOG_DEFS.mod, true);
  if (page === 'shaders') {
    loadPacks('shader');
    const c = state.catalogs.shader;
    if (!c.loaded && !c.loading) searchCatalog(CATALOG_DEFS.shader, true);
  }
  if (page === 'packs') {
    loadPacks('resourcepack');
    const c = state.catalogs.resourcepack;
    if (!c.loaded && !c.loading) searchCatalog(CATALOG_DEFS.resourcepack, true);
  }
  if (page === 'skins') loadSkins();
  if (page === 'home') loadServer();
  if (page === 'friends') loadSocial();
  if (page === 'groups') loadGroups(); else closeGroupWorldMenu();
  if (page === 'boost') { refreshBoost(); refreshFps(); }
  if (page === 'analytics') refreshPerf();
  if (page === 'ai') {
    renderOpenCodeUi();
    setTimeout(() => { $('#aiInput').focus(); scrollChat(true); }, 60);
  }
}

/* ---------- Информация о приложении ---------- */

async function refreshInfo() {
  const info = await api.app.info();
  state.info = info;
  if (info.launch) state.launch = { ...state.launch, ...info.launch };
  if (info.server) state.server.status = info.server;
  // Сменилась сборка/папка — миры и настройки сервера могли измениться
  if (state.server.loaded && state.server.worldsSig && state.server.lastVersion !== (info.info && info.info.versionId)) {
    state.server.worldSelected = false;
  }
  state.server.lastVersion = info.info && info.info.versionId;
  renderChrome();
  renderHome();
  renderSettings();
  applyDynamicTexts();
  renderOpenCodeUi();
  updateLaunchUI();
}

let versionsRefreshTimer = null;
/** Освежает список сборок с диска: после изменений в другом окне, при возврате фокуса, после удаления. */
function scheduleVersionsRefresh() {
  if (state.versions.installing || state.versions.deleting) return;
  clearTimeout(versionsRefreshTimer);
  versionsRefreshTimer = setTimeout(async () => {
    if (state.versions.installing || state.versions.deleting) return;
    try {
      await refreshInfo();
      applyVersionInstalledFlags();
      const modal = $('#versionModal');
      if (modal && !modal.classList.contains('hidden') && !state.versions.pick) renderVersionModal();
    } catch {}
  }, 220);
}

/** Сколько окон Minecraft сейчас открыто (или запускается). */
function gameWindowCount() {
  const st = state.launch || {};
  if (typeof st.count === 'number') return st.count;
  return st.state === 'running' || st.state === 'launching' ? 1 : 0;
}

/** Максимум одновременно открытых окон Minecraft. */
function gameMaxWindows() {
  const max = Number(state.launch && state.launch.max);
  return max > 0 ? max : 2;
}

function isGameBusy() {
  const st = state.launch || {};
  return !!(Number(st.count) > 0 || st.state === 'running' || st.state === 'launching');
}

/** Оба окна уже открыты — третье не запустится, пока не закроют одно из них. */
function isGameFull() {
  return gameWindowCount() >= gameMaxWindows();
}

/** Переключает версию (сборку) и обновляет всё, что от неё зависит. Возвращает true при успехе. */
async function selectVersion(v) {
  const value = String(v || '').trim();
  if (!value) return false;
  const cur = (state.info && state.info.settings && state.info.settings.versionId) || '';
  if (value === cur) return true;
  await api.settings.update({ versionId: value });
  await refreshInfo();
  await loadMods();
  state.boost = null;
  refreshBoost();
  state.catalog.loaded = false;
  state.catalogs.shader.loaded = false;
  state.catalogs.resourcepack.loaded = false;
  await loadPacks('shader');
  await loadPacks('resourcepack');
  toast(`Выбрана сборка: ${value}`, 'success', 2400);
  return true;
}

function currentVersionId() {
  const s = (state.info && state.info.settings) || {};
  const i = (state.info && state.info.info) || {};
  return String(s.versionId || i.versionId || '').trim();
}

const VERSION_TYPE_LABELS = { release: 'Релиз', snapshot: 'Снапшот' };

function versionDateRu(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try { return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }); } catch { return ''; }
}

function versionBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' ГБ';
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' МБ';
  if (v >= 1024) return Math.round(v / 1024) + ' КБ';
  return v + ' Б';
}

function applyVersionInstalledFlags() {
  const info = state.info && state.info.info;
  const installed = new Set((info && Array.isArray(info.versions) && info.versions) || []);
  const cur = (state.info && state.info.settings && state.info.settings.versionId) || '';
  state.versions.items = (state.versions.items || []).map((it) => ({
    ...it,
    installed: installed.has(it.id),
    installedAs: installed.has(it.id) ? it.id : null,
    current: installed.has(it.id) && it.id === cur,
  }));
}

function renderVersionFilters() {
  $$('#versionFilters [data-version-type]').forEach((b) => {
    b.classList.toggle('active', (b.dataset.versionType || 'all') === (state.versions.type || 'all'));
  });
}

function renderVersionProgressDom() {
  const v = state.versions;
  const box = $('#versionProgress');
  if (box) {
    const p = v.installing && v.progress ? v.progress : null;
    box.classList.toggle('hidden', !p);
    if (p) {
      const pct = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)));
      const text = $('#versionProgressText');
      const pc = $('#versionProgressPercent');
      const fill = $('#versionProgressFill');
      const sub = $('#versionProgressSub');
      if (text) text.textContent = p.message || 'Загрузка…';
      if (pc) pc.textContent = pct + '%';
      if (fill) fill.style.width = pct + '%';
      if (sub) {
        const parts = [];
        if (p.done != null && p.total != null && p.total > 0) parts.push(`${Math.min(p.done, p.total)} / ${p.total} файлов`);
        if (p.bytesTotal) parts.push(`${versionBytes(p.bytesDone || 0)} из ${versionBytes(p.bytesTotal)}`);
        sub.textContent = parts.join(' · ');
      }
    }
  }
  const err = $('#versionInstallError');
  if (err) {
    const msg = v.installError || '';
    err.classList.toggle('hidden', !msg);
    err.textContent = msg;
  }
}

function renderVersionInstalled() {
  const host = $('#versionList');
  if (!host) return;
  const info = state.info && state.info.info;
  const s = (state.info && state.info.settings) || {};
  const versions = (info && Array.isArray(info.versions) && info.versions) || [];
  const cur = s.versionId || '';
  const busyInstall = !!state.versions.installing || !!state.versions.deleting;
  if (!versions.length) {
    host.innerHTML = `<div class="version-empty">${icon('alert')}<span>В папке <code>.minecraft/versions</code> не найдено ни одной сборки. Проверьте папку .minecraft в настройках или скачайте официальную версию.</span></div>`;
    return;
  }
  host.innerHTML = versions.map((v) => {
    const active = v === cur;
    const deleting = state.versions.deleting === v;
    const meta = active && info
      ? `Minecraft ${esc(info.mcVersion || '?')}${info.loader ? ' · ' + esc(info.loader) + (info.loaderVersion ? ' ' + esc(info.loaderVersion) : '') : ''}`
      : 'Сборка из папки versions';
    return `<div class="version-row" data-version-row="${esc(v)}">
      <button class="version-item${active ? ' current' : ''}" type="button" data-version-pick="${esc(v)}"${active ? ' aria-current="true"' : ''}>
        <span class="version-item-main"><b>${esc(v)}</b><small>${deleting ? 'Удаляю…' : meta}</small></span>
        <span class="version-item-badge">${active ? 'Текущая' : 'Выбрать'}</span>
      </button>
      <button class="version-rename" type="button" data-version-rename="${esc(v)}" title="Переименовать версию «${esc(v)}»" aria-label="Переименовать версию ${esc(v)}"${busyInstall ? ' disabled' : ''}>${icon('edit')}<span>Имя</span></button>
      <button class="version-rename version-del" type="button" data-version-delete="${esc(v)}" title="Удалить сборку «${esc(v)}»" aria-label="Удалить сборку ${esc(v)}"${busyInstall ? ' disabled' : ''}>${icon('trash')}</button>
    </div>`;
  }).join('');
}

/* Контекстное меню сборки: правый клик по строке в списке «Мои сборки». */
function renderVersionMenu(id) {
  const m = $('#versionMenu');
  if (!m) return;
  const cur = currentVersionId();
  const active = id === cur;
  const busy = !!state.versions.installing || !!state.versions.deleting;
  m.innerHTML = `<div class="ctx-label">Сборка «${esc(id)}»</div>
    ${active ? '' : `<button type="button" role="menuitem" data-version-menu="pick" data-version-menu-id="${esc(id)}"${busy ? ' disabled' : ''}>${icon('check')}<span>Выбрать эту сборку</span></button>`}
    <button type="button" role="menuitem" data-version-menu="rename" data-version-menu-id="${esc(id)}"${busy ? ' disabled' : ''}>${icon('edit')}<span>Переименовать…</span></button>
    <div class="ctx-sep"></div>
    <button type="button" role="menuitem" class="danger" data-version-menu="delete" data-version-menu-id="${esc(id)}"${busy ? ' disabled' : ''}>${icon('trash')}<span>Удалить сборку…</span></button>`;
}

function openVersionMenu(id, x, y) {
  const m = $('#versionMenu');
  if (!m || !id) return;
  closeVersionMenu();
  closeAccountMenu();
  renderVersionMenu(id);
  m.classList.remove('hidden');
  const w = m.offsetWidth || 240;
  const h = m.offsetHeight || 150;
  const left = Math.max(8, Math.min(Number(x) || 0, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(Number(y) || 0, window.innerHeight - h - 8));
  m.style.left = left + 'px';
  m.style.top = top + 'px';
  state.versions.menuOpen = true;
  state.versions.menuId = id;
}

function closeVersionMenu() {
  const m = $('#versionMenu');
  if (m) m.classList.add('hidden');
  state.versions.menuOpen = false;
  state.versions.menuId = '';
}

async function deleteVersion(id) {
  const versionId = String(id || '').trim();
  if (!versionId || state.versions.installing || state.versions.deleting) return;
  closeVersionMenu();
  const info = state.info && state.info.info;
  const versions = (info && Array.isArray(info.versions) && info.versions) || [];
  const active = versionId === currentVersionId();
  const last = versions.length <= 1;
  const ok = await uiConfirm({
    title: `Удалить сборку «${versionId}»?`,
    text: `Папка .minecraft/versions/${versionId} будет удалена вместе со всеми модами, конфигами, ресурс-паками и мирами внутри неё. Отменить это действие нельзя.`,
    note: last
      ? 'Это ваша единственная сборка. После удаления лаунчер останется без выбранной версии — потом можно скачать официальную версию Mojang или перенести сборку из другого лаунчера.'
      : active
        ? 'Это активная сборка. Она будет удалена, а лаунчер автоматически выберет другую доступную сборку. Если Minecraft сейчас запущен, удаление будет отклонено — сначала закройте игру.'
        : 'Сборка не активна. Моды и настройки других сборок не затрагиваются.',
    confirmText: 'Удалить сборку',
    cancelText: 'Оставить',
    danger: true,
    icon: 'trash',
  });
  if (!ok) return;
  state.versions.deleting = versionId;
  renderVersionInstalled();
  try {
    const res = await api.versions.remove(versionId);
    state.versions.deleting = '';
    await refreshInfo();
    await loadMods();
    state.boost = null;
    refreshBoost();
    state.catalog.loaded = false;
    state.catalogs.shader.loaded = false;
    state.catalogs.resourcepack.loaded = false;
    applyVersionInstalledFlags();
    if (res && res.active) {
      // Активная сборка сменилась: перечитываем паки и каталог для новой версии
      loadPacks('shader').catch(() => {});
      loadPacks('resourcepack').catch(() => {});
      try { refreshCatalogIfActive(); } catch {}
    }
    renderVersionModal();
    const next = res && res.nextVersionId ? ` Активна теперь: «${res.nextVersionId}».` : ' Сборок больше не осталось — скачайте версию во вкладке «Скачать любую версию».';
    toast(`Сборка «${versionId}» удалена.${res && res.active ? next : ''}`, 'success', 6000);
  } catch (e) {
    state.versions.deleting = '';
    // Ошибка могла случиться уже после частичного удаления — показываем актуальное состояние с диска.
    try { await refreshInfo(); applyVersionInstalledFlags(); } catch {}
    renderVersionModal();
    toast('Не удалось удалить сборку: ' + ((e && e.message) || String(e)), 'error', 8500);
  }
}

const LOADER_LABELS = { vanilla: 'Ванилла', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };
const LOADER_CORES = [
  { id: 'vanilla', title: 'Ванилла', sub: 'Чистый Minecraft без модов' },
  { id: 'fabric', title: 'Fabric', sub: 'Лёгкие моды и оптимизация' },
  { id: 'forge', title: 'Forge', sub: 'Классические моды' },
  { id: 'neoforge', title: 'NeoForge', sub: 'Современные моды' },
];

function installedVersionIdSet() {
  const info = state.info && state.info.info;
  const list = (info && Array.isArray(info.versions) && info.versions) || [];
  return new Set(list.map((x) => String((x && x.id) || x || '')));
}

/** Ожидаемый ID сборки ядра, если он однозначно известен (для подписи «уже установлена»). */
function expectedLoaderId(p) {
  if (!p || p.loader === 'vanilla' || !p.selectedVersion) return '';
  if (p.loader === 'fabric') return `fabric-loader-${p.selectedVersion}-${p.mc}`;
  if (p.loader === 'neoforge') return /^1\.20\.1-/.test(p.selectedVersion) ? '' : `neoforge-${p.selectedVersion}`;
  if (p.loader === 'forge') return `${p.mc}-forge-${p.selectedVersion}`;
  return '';
}

function installedVersionIdsLower() {
  const out = new Set();
  for (const id of installedVersionIdSet()) out.add(String(id || '').toLowerCase());
  return out;
}

/** Имя новой сборки по умолчанию: стандартное имя ядра для этой версии. */
function buildDefaultName(p) {
  if (!p || p.loader === 'vanilla' || !p.selectedVersion) return (p && p.mc) || '';
  if (p.loader === 'fabric') return `fabric-loader-${p.selectedVersion}-${p.mc}`;
  if (p.loader === 'neoforge') return `neoforge-${p.selectedVersion}`;
  if (p.loader === 'forge') return `${p.mc}-forge-${p.selectedVersion}`;
  return p.mc || '';
}

/** Свободное имя сборки: стандартное, либо с суффиксом -2, -3… Одинаковые версии и ядра разрешены. */
function suggestBuildName(p) {
  const base = buildDefaultName(p) || (p && p.mc) || 'build';
  const used = installedVersionIdsLower();
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; i < 500; i++) {
    const cand = `${base}-${i}`;
    if (!used.has(cand.toLowerCase())) return cand;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Проверка названия новой сборки (те же правила, что в main/lib/versions.js). */
function buildNameError(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) return 'Введите название сборки.';
  if (name.length > 64) return 'Слишком длинное название: максимум 64 символа.';
  if (/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(name)) return 'В названии нельзя использовать символы \\ / : * ? " < > | и управляющие символы.';
  if (name === '.' || name === '..' || /[. ]$/.test(name)) return 'Название не может заканчиваться точкой или пробелом.';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name.split('.')[0])) return 'Это имя зарезервировано Windows — выберите другое название.';
  if (installedVersionIdsLower().has(name.toLowerCase())) return `Сборка «${name}» уже есть. Выберите другое название.`;
  return '';
}

function resetPickBuildName(p) {
  if (!p) return;
  p.name = suggestBuildName(p);
  p.nameTouched = false;
}

const BUILD_NAME_HINT = 'У каждой сборки своё название, свои моды, конфиги и миры. Одну и ту же версию и ядро можно ставить сколько угодно раз.';

function pickerBaseReady(p) {
  if (!p) return false;
  if (p.loader === 'vanilla') return true;
  return !p.loading && !p.error && Array.isArray(p.items) && p.items.length > 0 && !!p.selectedVersion;
}

/** Живое обновление подсказки/ошибки названия и кнопки установки без перерисовки всего пикера. */
function updateBuildNameUi() {
  const v = state.versions;
  const p = v.pick;
  if (!p) return;
  const err = buildNameError(p.name);
  const msg = $('#buildNameMsg');
  if (msg) {
    msg.textContent = err || BUILD_NAME_HINT;
    msg.classList.toggle('error', !!err);
  }
  const btn = document.querySelector('#versionPicker [data-loader-install]');
  if (btn) btn.disabled = !!v.installing || !pickerBaseReady(p) || !!err;
}

function renderVersionPicker() {
  const host = $('#versionPicker');
  if (!host) return;
  const v = state.versions;
  const p = v.pick;
  if (!p) { host.classList.add('hidden'); host.innerHTML = ''; return; }
  host.classList.remove('hidden');
  if (p.name == null) p.name = suggestBuildName(p);
  const nameErr = buildNameError(p.name);
  const busy = !!v.installing;
  const label = LOADER_LABELS[p.loader] || p.loader;
  const installedSet = installedVersionIdSet();
  const coresHtml = LOADER_CORES.map((c) => {
    const sel = p.loader === c.id;
    return `<button class="loader-core${sel ? ' selected' : ''}" type="button" role="tab" aria-selected="${sel}" data-loader-core="${c.id}"${busy ? ' disabled' : ''}>
      <span class="loader-core-title">${c.title}</span>
      <span class="loader-core-sub">${c.sub}</span>
    </button>`;
  }).join('');

  let bodyHtml = '';
  let installLabel = '';
  let installDisabled = true;
  const items = Array.isArray(p.items) ? p.items : [];
  const sel = p.selectedVersion || '';
  if (p.loader === 'vanilla') {
    const vanillaInstalled = installedSet.has(p.mc);
    bodyHtml = `<div class="loader-note">${vanillaInstalled
      ? `Чистая версия Minecraft ${esc(p.mc)} уже есть в «Моих сборках». Можно создать ещё одну сборку с другим названием — у неё будут свои моды, конфиги и миры.`
      : `Будет установлена чистая версия Minecraft ${esc(p.mc)}: клиент, библиотеки и ассеты с официальных серверов Mojang.`}</div>`;
    installLabel = `Установить Ваниллу ${p.mc}`;
    installDisabled = busy || !!nameErr;
  } else if (p.loading) {
    bodyHtml = `<div class="loader-state"><span class="spinner"></span><span>Загружаю версии ${esc(label)} для Minecraft ${esc(p.mc)}…</span></div>`;
    installLabel = 'Загрузка списка…';
    installDisabled = true;
  } else if (p.error) {
    bodyHtml = `<div class="loader-state loader-state-error">${icon('alert')}<span>Не удалось получить список версий ${esc(label)}: ${esc(p.error)}</span><button class="btn btn-ghost btn-sm" type="button" data-loader-retry>Повторить</button></div>`;
    installLabel = `Установить ${label}`;
    installDisabled = true;
  } else if (!items.length) {
    const why = p.loader === 'neoforge'
      ? `NeoForge поддерживается только для Minecraft 1.20.1 и новее — для ${esc(p.mc)} его нет.`
      : p.loader === 'fabric'
        ? `Для Minecraft ${esc(p.mc)} нет сборок Fabric: Fabric выпускается только для Minecraft 1.14 и новее. Если нужны моды на ${esc(p.mc)} — выберите ядро Forge (для 1.12.2 это Forge 14.23.5.2864).`
        : `Для Minecraft ${esc(p.mc)} нет сборок ${esc(label)}.`;
    bodyHtml = `<div class="loader-note">${why}</div>`;
    installLabel = `${label} недоступен`;
    installDisabled = true;
  } else {
    const options = items.map((it) => `<option value="${esc(it.version)}"${it.version === sel ? ' selected' : ''}>${esc(it.label || it.version)}</option>`).join('');
    const expId = expectedLoaderId(p);
    const already = !!expId && installedSet.has(expId);
    bodyHtml = `<div class="loader-select-row">
        <label class="loader-select-label" for="loaderVersionSelect">Версия ${esc(label)}</label>
        <select class="select loader-select" id="loaderVersionSelect"${busy ? ' disabled' : ''}>${options}</select>
      </div>
      <div class="loader-note">${p.loader === 'fabric'
        ? 'Fabric ставится напрямую: библиотеки скачиваются с maven.fabricmc.net, установщик не нужен.'
        : `${esc(label)} ставится официальным установщиком в папку .minecraft — это может занять 1–3 минуты. Сборка появится в «Моих сборках».`}${already ? ' Эта версия уже установлена — можно создать ещё одну сборку с другим названием: у неё будут свои моды, конфиги и миры.' : ''}</div>
      <div class="loader-meta">Доступно версий: ${items.length} · выбрано: <b>${esc(sel || '—')}</b></div>`;
    installLabel = `Установить ${label} ${sel}`;
    installDisabled = busy || !sel || !!nameErr;
  }

  const nameHtml = `<div class="loader-build-name">
      <label class="loader-select-label" for="buildNameInput">Название сборки</label>
      <input class="input loader-name-input" id="buildNameInput" type="text" maxlength="64" autocomplete="off" spellcheck="false" value="${esc(p.name || '')}" placeholder="Например, ${esc((buildDefaultName(p) || p.mc) + '-2')}"${busy ? ' disabled' : ''}>
      <div class="loader-name-msg${nameErr ? ' error' : ''}" id="buildNameMsg">${nameErr ? esc(nameErr) : esc(BUILD_NAME_HINT)}</div>
    </div>`;
  const spin = busy ? `<span class="spinner dark"></span><span>Устанавливаю…</span>` : `${icon('download')}<span>${esc(installLabel)}</span>`;
  host.innerHTML = `<div class="loader-picker-head">
      <button class="btn btn-ghost btn-sm loader-back" type="button" data-loader-back${busy ? ' disabled' : ''}>${icon('back')}<span>К списку версий</span></button>
      <div class="loader-pick-title">Minecraft <b>${esc(p.mc)}</b></div>
    </div>
    <div class="loader-pick-sub">Выберите ядро и название новой сборки</div>
    <div class="loader-cores" role="tablist" aria-label="Ядро Minecraft">${coresHtml}</div>
    <div class="loader-body">${bodyHtml}${nameHtml}</div>
    <div class="loader-actions">
      <button class="btn btn-accent loader-install-btn" type="button" data-loader-install${installDisabled ? ' disabled' : ''}>${spin}</button>
    </div>`;
}

function openVersionPicker(mcId) {
  const v = state.versions;
  const mc = String(mcId || '').trim();
  if (!mc || v.installing) return;
  v.pick = { mc, loader: 'vanilla', selectedVersion: mc, items: [{ version: mc, label: mc }], loading: false, error: '', name: '', nameTouched: false };
  resetPickBuildName(v.pick);
  v.installError = '';
  renderVersionModal();
}

async function chooseLoaderCore(loader, force) {
  const v = state.versions;
  const p = v.pick;
  if (!p || v.installing) return;
  const ld = ['vanilla', 'fabric', 'forge', 'neoforge'].includes(loader) ? loader : 'vanilla';
  p.loader = ld;
  p.error = '';
  v.installError = '';
  if (ld === 'vanilla') {
    p.items = [{ version: p.mc, label: p.mc }];
    p.selectedVersion = p.mc;
    p.loading = false;
    resetPickBuildName(p);
    renderVersionModal();
    return;
  }
  const key = `${p.mc}:${ld}`;
  const cached = v.loaderLists[key];
  if (cached && !force) {
    p.items = cached.items || [];
    p.selectedVersion = (cached.items && cached.items[0] && cached.items[0].version) || '';
    p.loading = false;
    resetPickBuildName(p);
    renderVersionModal();
    return;
  }
  p.loading = true;
  p.items = [];
  p.selectedVersion = '';
  resetPickBuildName(p);
  renderVersionModal();
  const seq = ++v.loaderSeq;
  const mc = p.mc;
  try {
    const res = await api.versions.loaderVersions(mc, ld);
    if (v.loaderSeq !== seq) return;
    const cur = v.pick;
    if (!cur || cur.mc !== mc || cur.loader !== ld) return;
    const items = Array.isArray(res && res.items) ? res.items : [];
    v.loaderLists[key] = { items };
    cur.items = items;
    cur.selectedVersion = items.length ? items[0].version : '';
    cur.loading = false;
    cur.error = '';
    resetPickBuildName(cur);
    renderVersionModal();
  } catch (e) {
    if (v.loaderSeq !== seq) return;
    const cur = v.pick;
    if (!cur || cur.mc !== mc || cur.loader !== ld) return;
    cur.loading = false;
    cur.error = (e && e.message) || String(e);
    cur.items = [];
    cur.selectedVersion = '';
    renderVersionModal();
  }
}

function retryLoaderList() {
  const v = state.versions;
  const p = v.pick;
  if (!p || v.installing || p.loader === 'vanilla') return;
  delete v.loaderLists[`${p.mc}:${p.loader}`];
  chooseLoaderCore(p.loader, true);
}

async function startLoaderInstall() {
  const v = state.versions;
  const p = v.pick;
  if (!p || v.installing) return;
  if (p.name == null) p.name = suggestBuildName(p);
  const buildName = String(p.name || '').trim();
  const nameErr = buildNameError(buildName);
  if (nameErr) { updateBuildNameUi(); toast(nameErr, 'warn', 4500); return; }
  if (!pickerBaseReady(p)) return;
  const version = p.loader === 'vanilla' ? p.mc : String(p.selectedVersion || '');
  if (!version) return;
  const label = LOADER_LABELS[p.loader] || p.loader;
  const mc = p.mc;
  const loader = p.loader;
  const taskId = `loader:${mc}:${loader}:${Date.now()}`;
  const wasBrowser = true;
  v.installing = taskId;
  v.installError = '';
  v.mode = wasBrowser ? 'browser' : 'installed';
  v.progress = {
    versionId: taskId, phase: 'prepare',
    message: loader === 'vanilla' ? `Готовлю загрузку Minecraft ${mc}…` : `Готовлю установку ${label} ${version}…`,
    percent: 0, done: 0, total: 0, bytesDone: 0, bytesTotal: 0,
  };
  renderVersionModal();
  try {
    const res = await api.versions.installLoader({ mc, loader, version, taskId, name: buildName });
    v.installing = '';
    v.progress = null;
    v.installError = '';
    await refreshInfo();
    applyVersionInstalledFlags();
    v.mode = 'installed';
    v.pick = null;
    renderVersionModal();
    const id = (res && res.id) || buildName;
    toast(`Установлено: Minecraft ${mc} · ${label} ${version} (сборка «${id}»).`, 'success', 5200);
    if (res && Array.isArray(res.warnings) && res.warnings.length) {
      toast('Замечания: ' + res.warnings.slice(0, 2).join('; '), 'warn', 7000);
    }
  } catch (e) {
    const msg = (e && e.message) || String(e);
    v.installing = '';
    v.progress = null;
    v.installError = msg;
    v.mode = 'browser';
    renderVersionModal();
    toast('Не удалось установить ядро: ' + msg, 'error', 9000);
  }
}

function renderVersionBrowser() {
  const host = $('#versionBrowserList');
  if (!host) return;
  const v = state.versions;
  const picker = $('#versionPicker');
  const searchRow = $('#versionBrowser .version-search-row');
  const note = $('#versionBrowserNote');
  if (v.pick) {
    if (picker) picker.classList.remove('hidden');
    if (searchRow) searchRow.classList.add('hidden');
    host.classList.add('hidden');
    if (note) note.classList.add('hidden');
    renderVersionProgressDom();
    renderVersionPicker();
    return;
  }
  if (picker) { picker.classList.add('hidden'); picker.innerHTML = ''; }
  if (searchRow) searchRow.classList.remove('hidden');
  host.classList.remove('hidden');
  if (note) note.classList.remove('hidden');
  const items = Array.isArray(v.items) ? v.items : [];
  const q = String(v.query || '').trim().toLowerCase();
  const type = v.type || 'all';
  const filtered = items.filter((it) => (type === 'all' || it.type === type) &&
    (!q || String(it.id || '').toLowerCase().includes(q)));
  const limit = Math.max(20, Number(v.limit) || 80);
  const list = filtered.slice(0, limit);
  renderVersionFilters();
  renderVersionProgressDom();
  if (v.loading && !items.length) {
    host.innerHTML = `<div class="version-empty"><span class="spinner"></span><span>Загружаю список официальных версий Mojang…</span></div>`;
  } else if (v.error && !items.length) {
    host.innerHTML = `<div class="version-empty">${icon('alert')}<span>Не удалось получить список версий: ${esc(v.error)}</span></div>
      <button class="btn btn-ghost btn-sm version-more" type="button" data-version-retry>Повторить</button>`;
  } else if (!list.length) {
    host.innerHTML = `<div class="version-empty">${icon('search')}<span>${items.length ? 'Ничего не найдено. Попробуйте другой запрос или фильтр.' : 'Список версий пуст.'}</span></div>`;
  } else {
    const busyInstall = !!v.installing;
    host.innerHTML = list.map((it) => {
      const t = VERSION_TYPE_LABELS[it.type] || it.type || '';
      const date = versionDateRu(it.releaseTime);
      const installed = !!it.installed;
      const instName = it.installedAs || it.id;
      const current = !!it.current || (installed && instName === currentVersionId());
      const coresBtn = `<button class="btn btn-ghost btn-sm" type="button" data-version-choose="${esc(it.id)}" title="Создать сборку или добавить ядро: Ванилла, Fabric, Forge или NeoForge"${busyInstall ? ' disabled' : ''}>Ядра</button>`;
      let action = '';
      if (current) {
        action = `<span class="version-item-badge">Текущая</span>${coresBtn}`;
      } else if (installed) {
        action = `<button class="btn btn-ghost btn-sm" type="button" data-version-pick="${esc(instName)}">Выбрать</button>${coresBtn}`;
      } else {
        const loading = busyInstall && (v.installing === it.id || v.installing === `vanilla:${it.id}`);
        action = `<button class="btn btn-accent btn-sm" type="button" data-version-choose="${esc(it.id)}"${busyInstall ? ' disabled' : ''}>${icon('download')}<span>${loading ? 'Загрузка…' : 'Установить'}</span></button>`;
      }
      return `<div class="version-row">
        <div class="version-item version-browser-item${current ? ' current' : ''}" data-version-choose="${esc(it.id)}">
          <span class="version-item-main">
            <b>${esc(it.id)}</b>
            <small class="version-meta-line">${t ? `<span class="version-type ${esc(it.type || '')}">${esc(t)}</span>` : ''}${date ? `<span>${esc(date)}</span>` : ''}${installed && instName && instName !== it.id ? `<span>· установлена как ${esc(instName)}</span>` : ''}</small>
          </span>
          <span class="version-browser-actions">${action}</span>
        </div>
      </div>`;
    }).join('');
    if (filtered.length > list.length) {
      host.insertAdjacentHTML('beforeend', `<button class="btn btn-ghost btn-sm version-more" type="button" data-version-more>Показать ещё (${filtered.length - list.length})</button>`);
    }
  }
  if (note) {
    if (v.loading) note.textContent = 'Загружаю официальный список Mojang…';
    else if (v.error) note.textContent = 'Список не загружен: ' + v.error;
    else if (items.length) note.textContent = `Найдено версий: ${filtered.length} из ${items.length}. Показаны только официальные релизы и снапшоты Mojang. Нажмите на версию — выберите ядро и название сборки: одну и ту же версию можно установить сколько угодно раз.`;
    else note.textContent = '';
  }
}

function renderVersionModal() {
  const v = state.versions;
  if (!v) return;
  const browser = v.mode === 'browser';
  const installedDesc = $('#versionInstalledDesc');
  const installedBox = $('#versionInstalled');
  const browserBox = $('#versionBrowser');
  if (installedDesc) installedDesc.classList.toggle('hidden', browser);
  if (installedBox) installedBox.classList.toggle('hidden', browser);
  if (browserBox) browserBox.classList.toggle('hidden', !browser);
  const toggle = $('#versionDownloadToggle');
  if (toggle) {
    toggle.disabled = !!v.installing;
    toggle.classList.toggle('btn-accent', !browser);
    toggle.classList.toggle('btn-ghost', browser);
    toggle.innerHTML = browser
      ? `${icon('back')}<span id="versionDownloadToggleText">Мои сборки</span>`
      : `${icon('download')}<span id="versionDownloadToggleText">Скачать любую версию</span>`;
  }
  const renameHome = $('#versionRenameHome');
  if (renameHome) {
    renameHome.disabled = !!v.installing;
    renameHome.classList.toggle('hidden', browser);
    const rnText = $('#versionRenameHomeText');
    if (rnText) rnText.textContent = 'Переименовать выбранную';
  }
  const hint = $('#versionHint');
  if (browser) {
    renderVersionBrowser();
    if (hint) {
      hint.textContent = v.pick
        ? `Minecraft ${v.pick.mc}: выберите ядро, при желании измените название сборки — и нажмите «Установить». Уже установленную версию тоже можно добавить ещё раз: у новой сборки будут свои моды, конфиги и миры.`
        : 'Нажмите на нужную версию Minecraft — откроется выбор ядра: Ванилла, Fabric, Forge или NeoForge. Одну и ту же версию можно устанавливать несколько раз: у каждой сборки своё название, моды, конфиги и миры.';
    }
  } else {
    renderVersionInstalled();
    renderVersionProgressDom();
    const info = state.info && state.info.info;
    const versions = (info && Array.isArray(info.versions) && info.versions) || [];
    if (hint) {
      hint.textContent = versions.length
        ? `Найдено сборок: ${versions.length}. Нажмите на название, чтобы выбрать, или на карандаш, чтобы переименовать. Выбор меняет только версию запуска — файлы модов не трогаются.`
        : 'Выбор версии недоступен: сборки не найдены. Можно скачать официальную версию Mojang.';
    }
  }
}

async function loadVersionManifest(force) {
  const v = state.versions;
  if (v.loading) return;
  if (v.loaded && !force) return;
  v.loading = true;
  v.error = '';
  renderVersionBrowser();
  try {
    const res = await api.versions.list();
    v.items = Array.isArray(res && res.versions) ? res.versions : [];
    v.latest = (res && res.latest) || null;
    v.loaded = true;
    applyVersionInstalledFlags();
  } catch (e) {
    v.error = (e && e.message) || String(e);
  } finally {
    v.loading = false;
    if (v.mode === 'browser') renderVersionModal();
  }
}

function toggleVersionBrowser() {
  const v = state.versions;
  if (v.installing) return;
  v.mode = v.mode === 'browser' ? 'installed' : 'browser';
  v.pick = null;
  v.installError = '';
  renderVersionModal();
  if (v.mode === 'browser') loadVersionManifest();
}

async function startVersionInstall(id) {
  const v = state.versions;
  const versionId = String(id || '').trim();
  if (!versionId || v.installing) return;
  v.installing = versionId;
  v.installError = '';
  v.mode = 'browser';
  v.limit = Math.max(Number(v.limit) || 80, 80);
  v.progress = { versionId, phase: 'prepare', message: 'Готовлю загрузку с серверов Mojang…', percent: 0, done: 0, total: 0, bytesDone: 0, bytesTotal: 0 };
  renderVersionModal();
  try {
    await api.versions.install(versionId);
    v.installing = '';
    v.progress = null;
    v.installError = '';
    await refreshInfo();
    applyVersionInstalledFlags();
    v.mode = 'installed';
    renderVersionModal();
    toast(`Версия ${versionId} скачана. Её можно выбрать или переименовать.`, 'success', 4800);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    v.installing = '';
    v.progress = null;
    v.installError = msg;
    renderVersionModal();
    toast('Не удалось скачать версию: ' + msg, 'error', 8500);
  }
}

function handleVersionProgress(p) {
  if (!p || !p.versionId) return;
  const v = state.versions;
  if (v.installing !== p.versionId) return;
  v.progress = p;
  renderVersionProgressDom();
}

function openVersionModal() {
  if (state.versions.installing) state.versions.mode = 'browser';
  renderVersionModal();
  const m = $('#versionModal');
  if (m) m.classList.remove('hidden');
  if (state.versions.mode === 'browser') loadVersionManifest();
  // Подтягиваем свежий список сборок с диска: в другом окне лаунчера могли что-то удалить или добавить.
  refreshInfo().then(() => {
    applyVersionInstalledFlags();
    const mm = $('#versionModal');
    if (mm && !mm.classList.contains('hidden') && !state.versions.pick && !state.versions.installing && !state.versions.deleting) renderVersionModal();
  }).catch(() => {});
}

function closeVersionModal() {
  closeVersionMenu();
  const v = state.versions;
  if (v && !v.installing) {
    v.pick = null;
    v.installError = '';
  }
  const m = $('#versionModal');
  if (m) m.classList.add('hidden');
}

function openRenameModal(oldId) {
  const id = String(oldId || currentVersionId() || '').trim();
  if (!id) {
    toast('Сборка не выбрана — сначала выберите версию.', 'warn', 4200);
    return;
  }
  state.versions.rename = { open: true, oldId: id, busy: false };
  const inp = $('#renameInput');
  if (inp) inp.value = id;
  const err = $('#renameError');
  if (err) { err.classList.add('hidden'); err.textContent = ''; }
  const save = $('#renameSave');
  if (save) save.disabled = false;
  const saveText = $('#renameSaveText');
  if (saveText) saveText.textContent = 'Сохранить';
  const sub = $('#renameSub');
  if (sub) sub.innerHTML = 'Новое название папки и версии в <code>.minecraft/versions</code>. Моды, конфиги и миры внутри останутся на месте.';
  const modal = $('#renameModal');
  if (modal) modal.classList.remove('hidden');
  setTimeout(() => {
    const el = $('#renameInput');
    if (el) { el.focus(); el.select(); }
  }, 25);
}

function closeRenameModal(force) {
  const rn = state.versions.rename;
  if (rn.busy && !force) return;
  rn.open = false;
  rn.busy = false;
  rn.oldId = '';
  const modal = $('#renameModal');
  if (modal) modal.classList.add('hidden');
}

function showRenameError(msg) {
  const err = $('#renameError');
  if (!err) return;
  err.textContent = msg || 'Не удалось переименовать версию.';
  err.classList.remove('hidden');
}

async function submitRename() {
  const rn = state.versions.rename;
  if (!rn.open || rn.busy) return;
  const inp = $('#renameInput');
  if (!inp) return;
  const oldId = rn.oldId;
  const newName = inp.value.trim();
  if (!newName) {
    showRenameError('Введите новое название версии.');
    inp.focus();
    return;
  }
  if (newName === oldId) {
    closeRenameModal(true);
    return;
  }
  rn.busy = true;
  const save = $('#renameSave');
  const saveText = $('#renameSaveText');
  const err = $('#renameError');
  if (save) save.disabled = true;
  if (saveText) saveText.textContent = 'Переименовываю…';
  if (err) { err.classList.add('hidden'); err.textContent = ''; }
  try {
    const res = await api.versions.rename(oldId, newName);
    rn.busy = false;
    closeRenameModal(true);
    if (res && res.unchanged) return;
    await refreshInfo();
    await loadMods();
    state.boost = null;
    refreshBoost();
    state.catalog.loaded = false;
    state.catalogs.shader.loaded = false;
    state.catalogs.resourcepack.loaded = false;
    loadPacks('shader').catch(() => {});
    loadPacks('resourcepack').catch(() => {});
    applyVersionInstalledFlags();
    renderVersionModal();
    toast(`Версия переименована: ${oldId} → ${(res && res.newId) || newName}`, 'success', 4800);
  } catch (e) {
    rn.busy = false;
    if (save) save.disabled = false;
    if (saveText) saveText.textContent = 'Сохранить';
    showRenameError((e && e.message) || String(e));
    inp.focus();
    inp.select();
  }
}

function renderHeroBuildName() {
  const el = $('#heroBuildName');
  if (!el) return;
  const cur = currentVersionId();
  el.textContent = cur || 'не выбрана';
  const btn = $('#heroBuildBtn');
  if (btn) btn.title = cur ? `Сборка «${cur}» — нажмите, чтобы переименовать` : 'Версия не выбрана — нажмите, чтобы выбрать';
}

function renderChrome() {
  const info = state.info;
  if (!info) return;
  const i = info.info;
  $('#sideVersion').textContent = i.exists ? `MC ${i.mcVersion} · ${i.loader}` : 'Сборка не найдена';
  $('#sidePlayer').textContent = info.settings.nickname || 'Игрок';
  $('#heroNick').textContent = info.settings.nickname || 'игрок';
  renderHeroBuildName();
  renderProfileUI();
}

function renderHome() {
  const info = state.info;
  if (!info) return;
  const i = info.info;
  const s = info.settings;
  $('#heroSub').textContent = i.exists
    ? `Minecraft ${i.mcVersion} · ${i.loader} ${i.loaderVersion} · ${s.nickname}`
    : 'Сборка не найдена — проверьте папку .minecraft и версию в настройках';
  $('#statRam').textContent = ramLabel(s.ramMb);
  $('#statRamSub').textContent = `выделено игре из ${Math.round(info.totalRamMb / 1024)} ГБ`;
  $('#statVer').textContent = i.exists ? `MC ${i.mcVersion}` : '—';
  $('#statLoader').textContent = i.exists ? `${i.loader} ${i.loaderVersion || ''}`.trim() : 'не найдено';
  const enabled = state.mods.filter((m) => m.enabled).length;
  const counts = state.modCounts || { files: state.mods.length, inGame: state.mods.length, embedded: 0, fromLog: false };
  const total = Math.max(counts.inGame || 0, state.mods.length);
  $('#statMods').textContent = String(total);
  $('#statModsSub').textContent = state.mods.length
    ? counts.embedded > 0
      ? `${counts.files} файлов + ${counts.embedded} встроенных · вкл. ${enabled}`
      : `включено ${enabled} · выключено ${state.mods.length - enabled}`
    : 'модов пока нет';
  $('#navModsCount').textContent = total ? String(total) : '';
  renderHomeBoost();
  renderHomeServer();
}

/* ---------- Сервер для друзей (главная) ---------- */

function serverSt() {
  return state.server.status || { phase: 'idle', running: false, active: false, players: [], upnp: {}, error: '', port: 25565 };
}

/** Частный / серый IP (включая CGNAT 100.64.0.0/10): по нему из интернета не подключиться. */
function isPrivateIp(ip) {
  const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** Адреса запущенного сервера: для интернета, своей сети и виртуальной сети (Radmin VPN и т.п.). */
function serverAddrs(st) {
  st = st || serverSt();
  const port = Number(st.port) || 25565;
  const d = socialData();
  const me = (d && d.me) || {};
  const u = st.upnp || {};
  const ifs = Array.isArray(st.interfaces) ? st.interfaces : [];
  const isVirtual = (n) => /radmin|tailscale|zerotier|hamachi|vpn|tun\b|tap\b|wireguard|wintun/i.test(String(n || ''));
  const rad = (state.radmin && state.radmin.info) || {};
  const radIp = rad.connected && rad.ip ? String(rad.ip) : '';
  const peerIf = (radIp ? { name: rad.adapterName || 'Radmin VPN', address: radIp } : null)
    || ifs.find((x) => x && x.address && /radmin|tailscale|zerotier|hamachi/i.test(String(x.name || ''))) || null;
  const realIf = ifs.find((x) => x && x.address && !isVirtual(x.name)) || null;
  const lanIp = (realIf && realIf.address) || (u.ok && u.localIp) || me.lanIp || st.lanIp || '';
  const routerIp = (u.mapped || u.ok) ? String(u.externalIp || '') : '';
  const cgnat = !!routerIp && isPrivateIp(routerIp);
  const netIp = String(me.publicIp || '');
  // Если роутер получил публичный адрес — берём его; иначе публичный IP из сети (может не работать при CGNAT).
  const publicIp = (routerIp && !cgnat) ? routerIp : (cgnat ? netIp : (routerIp || netIp));
  const internetOk = !!publicIp && !cgnat;
  const lanAddr = lanIp ? `${lanIp}:${port}` : '';
  const internetAddr = publicIp ? `${publicIp}:${port}` : '';
  const vpnName = peerIf ? String(peerIf.name) : '';
  const vpnAddr = peerIf ? `${peerIf.address}:${port}` : '';
  let friendAddr = internetAddr;
  if (!internetOk) friendAddr = vpnAddr || lanAddr || internetAddr;
  return { port, lanIp, publicIp, lanAddr, internetAddr, vpnName, vpnAddr, internetOk, cgnat, routerIp, friendAddr };
}

/* ----- Radmin VPN: подключение друзей в обход CGNAT ----- */

let radminScanPromise = null;
let radminPollTimer = null;

function clearRadminPoll() {
  if (radminPollTimer) { clearTimeout(radminPollTimer); radminPollTimer = null; }
}

/** Пока сервер запущен, периодически проверяем Radmin: подключение могло появиться или пропасть. */
function scheduleRadminPoll() {
  if (radminPollTimer) return;
  const st = serverSt();
  if (!st || !st.running) return;
  const connected = !!(state.radmin.info && state.radmin.info.connected);
  const delay = connected ? 20000 : 6000;
  radminPollTimer = setTimeout(async () => {
    radminPollTimer = null;
    if (!serverSt().running) return;
    await loadRadmin(false);
    scheduleRadminPoll();
  }, delay);
  if (radminPollTimer && radminPollTimer.unref) radminPollTimer.unref();
}

/** Сканирует Radmin VPN (установлен / подключён / сохранённые сети). Не чаще раза в несколько секунд. */
async function loadRadmin(force) {
  if (radminScanPromise) return radminScanPromise;
  const info = state.radmin.info;
  if (!force && info) {
    const ttl = info.connected ? 12000 : 4000;
    if (Date.now() - state.radmin.at < ttl) return null;
  }
  if (!force && state.radmin.scanning) return null;
  state.radmin.scanning = true;
  renderRadminBlock();
  radminScanPromise = (async () => {
    try {
      const next = await api.radmin.scan();
      const prev = state.radmin.info;
      state.radmin.info = next || null;
      state.radmin.error = '';
      state.radmin.at = Date.now();
      // Radmin только что подключился — сразу обновляем адреса в карточке сервера
      if (next && next.connected && next.ip && (!prev || !prev.connected || prev.ip !== next.ip)) {
        try {
          const st = await api.server.status();
          if (st) state.server.status = st;
        } catch {}
      }
      return state.radmin.info;
    } catch (e) {
      state.radmin.error = (e && e.message) || 'Не удалось проверить Radmin VPN';
      return null;
    } finally {
      radminScanPromise = null;
      state.radmin.scanning = false;
      renderRadminBlock();
      renderHomeServer();
      scheduleRadminPoll();
    }
  })();
  return radminScanPromise;
}

function radminInviteText() {
  const r = state.radmin.info || {};
  const a = serverAddrs(serverSt());
  const ip = (r.connected && r.ip) || (a.vpnAddr ? a.vpnAddr.replace(/:\d+$/, '') : '');
  if (!ip) return '';
  const net = String(state.radmin.network || '').trim();
  const port = Number(a.port) || 25565;
  return `Заходи ко мне на сервер Minecraft! Установи Radmin VPN${net ? `, вступи в сеть «${net}»` : ''} и подключись по адресу ${ip}:${port}.`;
}

function renderRadminBlock() {
  const box = $('#srvRadmin');
  if (!box) return;
  const r = state.radmin.info;
  const scanning = state.radmin.scanning;
  const badge = $('#srvRadminBadge');
  const status = $('#srvRadminStatus');
  const dl = $('#srvRadminDownload');
  const form = $('#srvRadminForm');
  const openBtn = $('#btnRadminOpen');
  const rescanBtn = $('#btnRadminRescan');
  const setBadge = (text, cls) => {
    if (!badge) return;
    badge.textContent = text;
    badge.className = 'srv-radmin-badge' + (cls ? ' ' + cls : '');
  };
  const setStatus = (html, cls) => {
    if (!status) return;
    status.className = 'srv-radmin-status' + (cls ? ' ' + cls : '');
    status.innerHTML = html;
  };
  if (rescanBtn) { rescanBtn.classList.toggle('spinning', scanning); rescanBtn.disabled = scanning; }

  if (!r && scanning) {
    setBadge('проверяю…');
    setStatus('<span class="spinner"></span><span>Проверяю Radmin VPN…</span>');
    if (dl) dl.classList.add('hidden');
    if (form) form.classList.add('hidden');
    if (openBtn) openBtn.classList.add('hidden');
    return;
  }
  if (!r) {
    setBadge('нет данных', 'warn');
    const errText = state.radmin.error ? esc(state.radmin.error) : 'Нажмите «Проверить», чтобы найти Radmin VPN.';
    setStatus(`${icon('alert')}<span>${errText}</span>`, 'warn');
    if (dl) dl.classList.add('hidden');
    if (form) form.classList.add('hidden');
    if (openBtn) openBtn.classList.add('hidden');
    return;
  }

  const settings = (state.info && state.info.settings) || {};
  if (!state.radmin.touched) {
    const saved = String(settings.radminNetwork || '').trim();
    if (saved && !state.radmin.network) state.radmin.network = saved;
  }

  if (!r.installed) {
    setBadge('не найден', 'err');
    setStatus(`${icon('alert')}<span>Radmin VPN не обнаружен. Он нужен, чтобы друзья могли подключаться к вашему серверу из интернета, даже когда провайдер использует общий NAT (CGNAT).</span>`, 'err');
    if (openBtn) openBtn.classList.add('hidden');
    if (form) form.classList.add('hidden');
    if (dl) dl.classList.remove('hidden');
    return;
  }
  if (dl) dl.classList.add('hidden');
  if (openBtn) openBtn.classList.remove('hidden');

  const connected = !!(r.connected && r.ip);
  if (connected) {
    setBadge('подключён', 'ok');
    setStatus(`${icon('check')}<span>Radmin VPN подключён · ваш IP: <b class="srv-addr">${esc(r.ip)}</b>${r.adapterName ? ` (${esc(r.adapterName)})` : ''}. Друзья смогут зайти на сервер через эту сеть.</span>`, 'ok');
  } else {
    setBadge('не подключён', 'warn');
    setStatus(`${icon('alert')}<span>Radmin VPN установлен, но подключение не активно. Нажмите «Открыть Radmin VPN» и войдите в вашу сеть — лаунчер сам подхватит адрес.</span>`, 'warn');
  }

  if (form) form.classList.remove('hidden');
  const nets = Array.isArray(r.networks) ? r.networks.filter((x) => typeof x === 'string' && x.trim()) : [];
  const dlEl = $('#srvRadminNets');
  const sig = nets.join('\u0001');
  if (dlEl && dlEl.dataset.sig !== sig) {
    dlEl.dataset.sig = sig;
    dlEl.innerHTML = nets.map((n) => `<option value="${esc(n)}"></option>`).join('');
  }
  const inp = $('#srvRadminNet');
  if (inp && document.activeElement !== inp && inp.value !== state.radmin.network) inp.value = state.radmin.network;

  const net = String(state.radmin.network || '').trim();
  const a = serverAddrs(serverSt());
  const port = a.port;
  const ip = (connected && r.ip) || (a.vpnAddr ? a.vpnAddr.replace(/:\d+$/, '') : '');
  const hint = $('#srvRadminHint');
  if (hint) {
    let html = '';
    if (ip) {
      const netLabel = net ? ` «${esc(net)}»` : '';
      html += `Друзья должны установить Radmin VPN, вступить в вашу сеть${netLabel} и подключиться в Minecraft по адресу <b>${esc(ip)}:${esc(String(port))}</b>.`;
      if (!net) html += ' Выберите или введите название сети — оно попадёт в приглашение.';
    } else {
      html += 'Когда Radmin VPN подключится, здесь появится адрес для друзей.';
    }
    if (nets.length) html += ` Найдены сети Radmin: ${nets.map((n) => `«${esc(n)}»`).join(', ')}.`;
    else html += ' Список сохранённых сетей пуст — введите название сети вручную (оно показано в окне Radmin VPN).';
    hint.innerHTML = html;
  }
  const copyBtn = $('#btnRadminCopyInvite');
  if (copyBtn) copyBtn.disabled = !ip;
}

async function loadServer() {
  let ok = true;
  try {
    const [st, worlds] = await Promise.all([api.server.status(), api.server.worlds()]);
    state.server.status = st;
    state.server.worlds = Array.isArray(worlds) ? worlds : [];
    state.server.loaded = true;
  } catch (e) {
    ok = false;
    state.server.error = (e && e.message) || 'Не удалось получить состояние сервера';
  }
  const s = (state.info && state.info.settings) || {};
  const worlds = state.server.worlds;
  // Выбранный мир: прошлый выбор, сохранённый в настройках, либо последний по времени
  const valid = worlds.some((w) => w.name === state.server.world && !w.reserved);
  if (!state.server.worldSelected || (!valid && !serverSt().active)) {
    const saved = s.serverWorld;
    const pick = worlds.find((w) => w.name === saved && !w.reserved) || worlds.find((w) => !w.reserved) || worlds[0];
    state.server.world = pick ? pick.name : '';
    state.server.worldSelected = true;
  }
  if (!state.server.portInited) {
    state.server.portInited = true;
    const p = $('#srvPort');
    if (p) p.value = String(Number(s.serverPort) || 25565);
    const m = $('#srvMem');
    if (m) m.value = String(Number(s.serverMemMb) || 0);
    const c = $('#srvCheats');
    if (c) c.checked = s.serverCheats === true;
  }
  renderHomeServer();
  loadServerLog();
  return ok;
}

let serverRefreshBusy = false;
async function refreshServerFromHome() {
  if (serverRefreshBusy) return;
  serverRefreshBusy = true;
  const btn = $('#btnServerRefresh');
  if (btn) { btn.classList.add('spinning'); btn.disabled = true; }
  state.server.error = '';
  try {
    const ok = await loadServer();
    loadRadmin(true).catch(() => {});
    toast(ok ? 'Состояние сервера обновлено' : 'Не удалось обновить состояние сервера', ok ? 'success' : 'error', 3000);
  } finally {
    serverRefreshBusy = false;
    if (btn) { btn.classList.remove('spinning'); btn.disabled = false; }
  }
}

let serverLogBusy = false;
async function loadServerLog() {
  const st = serverSt();
  const wrap = $('#srvLogWrap');
  const open = !!(wrap && wrap.open);
  state.server.logOpen = open;
  if (!open || !st.logFile || serverLogBusy) return;
  if (Date.now() - state.server.logAt < 450 && st.active) return;
  serverLogBusy = true;
  try {
    const text = await api.server.log();
    state.server.log = text || '';
    state.server.logAt = Date.now();
    const pre = $('#srvLog');
    if (pre) {
      pre.textContent = state.server.log || 'Лог пока пуст';
      pre.scrollTop = pre.scrollHeight;
    }
  } catch {} finally { serverLogBusy = false; }
}

function syncServerMemOptions() {
  const selEl = $('#srvMem');
  if (!selEl) return;
  const total = Number(state.info && state.info.totalRamMb) || 8192;
  const cap = Math.max(2048, Math.floor((total - 2048) / 1024) * 1024);
  const vals = [2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768].filter((v) => v <= cap);
  if (!vals.length) vals.push(2048);
  const sig = vals.join(',');
  const cur = selEl.value;
  if (selEl.dataset.hwSig !== sig) {
    selEl.dataset.hwSig = sig;
    selEl.innerHTML = '<option value="0">Авто</option>' + vals.map((v) => `<option value="${v}">${ramLabel(v)}</option>`).join('');
  }
  const saved = String(Number(state.info && state.info.settings && state.info.settings.serverMemMb) || 0);
  const want = cur && Array.from(selEl.options).some((o) => o.value === cur) ? cur : saved;
  selEl.value = Array.from(selEl.options).some((o) => o.value === want) ? want : '0';
}

function renderHomeServer() {
  const badge = $('#srvBadge');
  if (!badge) return;
  syncServerMemOptions();
  const st = serverSt();
  const worlds = state.server.worlds || [];
  const phase = st.phase || 'idle';
  const active = !!st.active;
  const running = phase === 'running';
  const stopping = phase === 'stopping';
  const starting = phase === 'installing' || phase === 'starting';
  const failed = phase === 'error';

  // Бейдж состояния
  const badgeMap = {
    idle: ['Выключен', 'badge'], installing: ['Подготовка…', 'badge warn'], starting: ['Запускается…', 'badge warn'],
    running: ['Работает', 'badge ok'], stopping: ['Остановка…', 'badge warn'], error: ['Ошибка', 'badge err'],
  };
  const bm = badgeMap[phase] || badgeMap.idle;
  badge.textContent = bm[0];
  badge.className = bm[1];

  // Список миров (перерисовываем только при изменении, чтобы не сбивать выбор)
  const sel = $('#srvWorld');
  if (sel) {
    const sig = worlds.map((w) => `${w.name}:${Math.round(w.mtime || 0)}`).join('|');
    if (state.server.worldsSig !== sig || !sel.options.length) {
      state.server.worldsSig = sig;
      const opts = [];
      if (!worlds.length) opts.push('<option value="">Миров пока нет</option>');
      for (const w of worlds) {
        const dt = w.mtime ? new Date(w.mtime).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
        opts.push(`<option value="${esc(w.name)}"${w.reserved ? ' disabled' : ''}>${esc(w.name)}${dt ? ' · ' + dt : ''}${w.reserved ? ' · служебное имя' : ''}</option>`);
      }
      sel.innerHTML = opts.join('');
    }
    const want = active ? (st.world || state.server.world) : state.server.world;
    if (want && Array.from(sel.options).some((o) => o.value === want && !o.disabled)) sel.value = want;
  }

  // Пустые состояния и подсказки
  const empty = $('#srvEmpty');
  if (empty) empty.classList.toggle('hidden', !!worlds.length || !state.server.loaded);
  const info = state.info && state.info.info;
  const javaBad = !!(info && info.exists && info.java && info.java.ok === false);
  const noJava = $('#srvNoJava');
  if (noJava) noJava.classList.toggle('hidden', !javaBad || active);

  // Форма запуска
  const controls = $('#srvControls');
  if (controls) controls.classList.toggle('hidden', active);
  const startBtn = $('#btnServerStart');
  if (startBtn) {
    startBtn.disabled = active || state.server.busy || !worlds.length;
    const txt = $('#btnServerStartText');
    if (txt) txt.textContent = state.server.busy ? 'Запускаю…' : 'Запустить сервер';
  }
  const busyInputs = active || state.server.busy;
  for (const id of ['#srvWorld', '#srvPort', '#srvMem', '#srvCheats']) {
    const el = $(id);
    if (el && id !== '#srvWorld') el.disabled = busyInputs;
  }
  if (sel) sel.disabled = busyInputs || !worlds.length;
  const chk = $('#srvCheats');
  const chkTxt = $('#srvCheatsText');
  if (chk && chkTxt) {
    const on = active ? !!st.cheats : !!chk.checked;
    chkTxt.textContent = on ? 'Вкл.' : 'Выкл.';
    chkTxt.classList.toggle('on', on);
  }

  // Прогресс установки/запуска/остановки
  const prog = $('#srvProgress');
  if (prog) {
    prog.classList.toggle('hidden', !(starting || stopping));
    if (starting || stopping) {
      const t = $('#srvProgressText');
      const l = $('#srvProgressLine');
      if (t) t.textContent = stopping ? 'Останавливаю сервер…' : (phase === 'installing' ? 'Готовлю сервер…' : 'Запускаю сервер…');
      if (l) l.textContent = stopping ? 'Мир сохраняется, подождите немного.' : (st.lastLine || st.progress || '');
    }
  }

  // Ошибка
  const err = $('#srvError');
  const errText = (failed && st.error) || state.server.error || '';
  if (err) {
    err.classList.toggle('hidden', !errText);
    const et = $('#srvErrorText');
    if (et) et.textContent = errText;
  }

  // Панель работающего сервера
  const run = $('#srvRunning');
  if (run) run.classList.toggle('hidden', !running);
  if (running) {
    const selVid = (state.info && state.info.info && state.info.info.versionId) || '';
    const srvVid = st.versionId || (st.build && st.build.buildName) || '';
    const other = !!(srvVid && selVid && srvVid !== selVid);
    const ob = $('#srvOtherBuild');
    if (ob) ob.classList.toggle('hidden', !other);
    if (other) {
      const obt = $('#srvOtherBuildText');
      if (obt) {
        const bName = (st.build && st.build.buildName) || srvVid;
        const mc = st.mcVersion || (st.build && st.build.mc) || '';
        const ld = st.loader || (st.build && st.build.loader) || '';
        obt.textContent = `Сервер работает на сборке «${bName}»${mc ? ` (Minecraft ${mc}${ld ? ' · ' + ld : ''})` : ''}. Она не остановится, если выбрать или запустить другую сборку — просто нажмите «Остановить сервер», когда захотите выключить его. «Подключиться самому» запустит именно сборку сервера.`;
      }
    }
    const a = serverAddrs(st);
    const w = $('#srvRunWorld');
    if (w) w.textContent = st.world || '—';
    const players = Array.isArray(st.players) ? st.players : [];
    const pl = $('#srvRunPlayers');
    if (pl) {
      pl.textContent = `${players.length} / ${Number(st.maxPlayers) || 20}`;
      pl.title = players.length ? players.join(', ') : 'Пока никто не подключился';
    }
    const rc = $('#srvRunCheats');
    if (rc) {
      rc.textContent = st.cheats ? 'Вкл.' : 'Выкл.';
      rc.title = st.cheats
        ? 'Читы включены: команды и права оператора доступны всем игрокам'
        : 'Читы выключены: команды и оператор недоступны';
    }
    const addr = $('#srvRunAddr');
    if (addr) addr.textContent = a.friendAddr || `порт ${a.port} (адрес определяется…)`;
    const addrLabel = $('#srvRunAddrLabel');
    if (addrLabel) {
      if (a.internetOk && a.publicIp) addrLabel.textContent = 'Адрес для друзей (интернет)';
      else if (a.vpnAddr && a.friendAddr === a.vpnAddr) addrLabel.textContent = `Адрес для друзей (${a.vpnName || 'виртуальная сеть'})`;
      else if (a.cgnat) addrLabel.textContent = 'Адрес для друзей (ваша сеть)';
      else addrLabel.textContent = 'Адрес для друзей';
    }
    const lan = $('#srvRunLan');
    if (lan) lan.textContent = a.lanAddr || '—';
    // Дополнительный адрес виртуальной сети, если основным выбран интернет-адрес
    const vpnWrap = $('#srvRunVpnWrap');
    if (vpnWrap) {
      const showVpn = !!(a.vpnAddr && a.friendAddr !== a.vpnAddr);
      vpnWrap.classList.toggle('hidden', !showVpn);
      if (showVpn) {
        const vl = $('#srvRunVpnLabel');
        if (vl) vl.textContent = `${a.vpnName || 'Виртуальная сеть'} (для друзей в той же сети)`;
        const vv = $('#srvRunVpn');
        if (vv) vv.textContent = a.vpnAddr;
      }
    }
    const u = st.upnp || {};
    const up = $('#srvUpnp');
    if (up) {
      if (u.mapped || u.ok) {
        if (a.cgnat) {
          up.className = 'srv-upnp err';
          const vpnHint = a.vpnAddr
            ? ` Друзья с ${esc(a.vpnName || 'Radmin VPN')} подключатся по адресу ${esc(a.vpnAddr)} (друг должен быть в той же виртуальной сети).`
            : ' Для игры через интернет можно поставить Radmin VPN / ZeroTier / Tailscale или туннель вроде playit.gg.';
          up.innerHTML = `${icon('alert')}<span>Порт ${esc(String(a.port))} на роутере открыт (UPnP работает), но внешний адрес роутера ${esc(a.routerIp)} — частный: провайдер использует общий NAT (CGNAT), поэтому напрямую из интернета по ${esc(a.publicIp || 'публичному IP')} подключиться не получится. Друзья в вашей сети подключатся по LAN-адресу.${vpnHint} Либо попросите у провайдера «белый» IP.</span>`;
        } else {
          up.className = 'srv-upnp ok';
          up.innerHTML = `${icon('check')}<span>Порт ${esc(String(a.port))} открыт на роутере${u.externalIp ? ' · внешний IP ' + esc(u.externalIp) : ''}. Друзья из интернета могут подключаться по адресу выше.</span>`;
        }
      } else if (u.pending) {
        up.className = 'srv-upnp';
        up.innerHTML = `<span class="spinner"></span><span>Пробую автоматически открыть порт ${esc(String(a.port))} на роутере (UPnP)…</span>`;
      } else {
        up.className = 'srv-upnp err';
        up.innerHTML = `${icon('alert')}<span>Автоматически открыть порт не удалось${u.error ? ': ' + esc(u.error) : ''}. Друзья в вашей сети подключатся по LAN-адресу. Для игры через интернет откройте порт ${esc(String(a.port))} TCP на роутере (или включите UPnP) и перезапустите сервер.${a.vpnAddr ? ` Либо друзья с ${esc(a.vpnName || 'Radmin VPN')} подключатся по адресу ${esc(a.vpnAddr)}.` : ''}</span>`;
      }
    }
    renderRadminBlock();
    scheduleRadminPoll();
    loadRadmin(false);
  } else {
    clearRadminPoll();
  }

  // Лог сервера
  const logWrap = $('#srvLogWrap');
  if (logWrap) logWrap.classList.toggle('hidden', !st.logFile || (!active && !failed));
  const logFile = $('#srvLogFile');
  if (logFile && st.logFile) logFile.textContent = String(st.logFile).split(/[\\/]/).pop();
  if (logWrap && logWrap.open) loadServerLog();
}

async function startServerFromHome() {
  if (state.server.busy) return;
  const sel = $('#srvWorld');
  const world = (sel && sel.value) || state.server.world || '';
  if (!world) {
    toast('В этой сборке пока нет миров. Зайдите в одиночную игру, создайте мир — и его можно будет поднять как сервер.', 'warning', 6000);
    return;
  }
  const portInput = $('#srvPort');
  const port = Number(portInput && portInput.value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    toast('Порт должен быть целым числом от 1024 до 65535, например 25565.', 'warning', 5500);
    if (portInput) portInput.focus();
    return;
  }
  const memSel = $('#srvMem');
  const memMb = memSel ? (Number(memSel.value) || 0) : 0;
  const cheats = !!($('#srvCheats') && $('#srvCheats').checked);
  state.server.busy = true;
  state.server.error = '';
  state.server.world = world;
  renderHomeServer();
  try {
    const st = await api.server.start({ world, port, memMb, cheats });
    state.server.status = st;
    state.server.loaded = true;
    toast('Сервер запускается. Как только он будет готов, друзья увидят кнопку подключения.', 'info', 5200);
  } catch (e) {
    state.server.error = (e && e.message) || String(e);
    toast('Не удалось запустить сервер: ' + state.server.error, 'error', 8000);
    try { state.server.status = await api.server.status(); } catch {}
  } finally {
    state.server.busy = false;
    renderHomeServer();
    loadServerLog();
  }
}

async function stopServerFromHome() {
  if (state.server.busy) return;
  state.server.busy = true;
  state.server.error = '';
  renderHomeServer();
  try {
    const st = await api.server.stop();
    state.server.status = st;
    toast('Сервер остановлен, мир сохранён.', 'success');
  } catch (e) {
    toast('Не удалось остановить сервер: ' + ((e && e.message) || e), 'error', 6000);
    try { state.server.status = await api.server.status(); } catch {}
  } finally {
    state.server.busy = false;
    renderHomeServer();
  }
}

function joinOwnServer() {
  const st = serverSt();
  if (!serverSt().running) { toast('Сервер ещё не запущен.', 'warning'); return; }
  if (isGameFull()) { toast('Оба окна Minecraft уже открыты — закройте одно из них.', 'warning'); return; }
  const addr = `127.0.0.1:${Number(st.port) || 25565}`;
  // Запускаем именно ту сборку, на которой работает сервер, даже если в лаунчере выбрана другая
  const srvVersionId = st.versionId || (st.build && st.build.buildName) || '';
  toast(`Запускаю Minecraft и подключаюсь к своему серверу (${addr})…`, 'info');
  Promise.resolve(api.launch.start({ quickPlayMultiplayer: addr, ...(srvVersionId ? { versionId: srvVersionId } : {}) })).catch((e) => {
    toast('Не удалось запустить Minecraft: ' + ((e && e.message) || e), 'error', 7000);
  });
}

function bindServer() {
  on('#srvWorld', 'change', (e) => {
    state.server.world = e.target.value || '';
    if (state.server.world) api.settings.update({ serverWorld: state.server.world }).catch(() => {});
  });
  on('#srvPort', 'change', (e) => {
    const n = Math.round(Number(e.target.value));
    if (!Number.isInteger(n) || n < 1024 || n > 65535) { toast('Порт должен быть числом от 1024 до 65535, например 25565.', 'warning'); return; }
    api.settings.update({ serverPort: n }).catch(() => {});
  });
  on('#srvMem', 'change', (e) => {
    api.settings.update({ serverMemMb: Number(e.target.value) || 0 }).catch(() => {});
  });
  on('#srvCheats', 'change', (e) => {
    const on = !!e.target.checked;
    if (state.info && state.info.settings) state.info.settings.serverCheats = on;
    const txt = $('#srvCheatsText');
    if (txt) { txt.textContent = on ? 'Вкл.' : 'Выкл.'; txt.classList.toggle('on', on); }
    api.settings.update({ serverCheats: on }).catch(() => {});
  });
  on('#btnServerRefresh', 'click', () => refreshServerFromHome());
  on('#btnServerStart', 'click', () => startServerFromHome());
  on('#btnServerStop', 'click', () => stopServerFromHome());
  const radminInput = $('#srvRadminNet');
  if (radminInput && !state.radmin.touched) {
    const savedNet = String((state.info && state.info.settings && state.info.settings.radminNetwork) || state.radmin.network || '').trim();
    state.radmin.network = savedNet;
    radminInput.value = savedNet;
  }
  on('#srvRadminNet', 'input', (e) => {
    state.radmin.touched = true;
    state.radmin.network = String(e.target.value || '').trim();
    renderRadminBlock();
  });
  on('#srvRadminNet', 'change', (e) => {
    state.radmin.touched = true;
    state.radmin.network = String(e.target.value || '').trim();
    if (state.info && state.info.settings) state.info.settings.radminNetwork = state.radmin.network;
    api.settings.update({ radminNetwork: state.radmin.network }).catch(() => {});
    renderRadminBlock();
  });
  on('#btnRadminRescan', 'click', async () => {
    const info = await loadRadmin(true);
    if (!info) {
      toast(state.radmin.error || 'Не удалось проверить Radmin VPN', 'warning', 6000);
      return;
    }
    if (!info.installed) toast('Radmin VPN не найден. Установите его по кнопке «Скачать Radmin VPN».', 'warning', 6500);
    else if (info.connected && info.ip) toast(`Radmin VPN подключён: ${info.ip}`, 'success');
    else toast('Radmin VPN установлен, но подключение не активно — откройте Radmin VPN и войдите в сеть.', 'warning', 6500);
  });
  on('#btnRadminOpen', 'click', async () => {
    try {
      await api.radmin.open();
      toast('Открываю Radmin VPN. Войдите в вашу сеть — лаунчер сам подхватит подключение.', 'info', 5200);
      setTimeout(() => loadRadmin(true), 2500);
      setTimeout(() => loadRadmin(true), 6500);
    } catch (e) {
      toast('Не удалось открыть Radmin VPN: ' + ((e && e.message) || e), 'error', 6500);
    }
  });
  on('#btnRadminDownload', 'click', () => {
    const url = (state.radmin.info && state.radmin.info.downloadUrl) || 'https://www.radmin-vpn.com/ru/';
    Promise.resolve(api.shell.openExternal(url)).catch((e) => {
      toast('Не удалось открыть сайт Radmin VPN: ' + ((e && e.message) || e), 'error', 6500);
    });
  });
  on('#btnRadminCopyInvite', 'click', () => {
    const text = radminInviteText();
    if (!text) { toast('Сначала подключите Radmin VPN.', 'warning'); return; }
    copyToClipboard(text, 'Приглашение скопировано — отправьте его друзьям.');
  });
  on('#btnServerCopy', 'click', () => {
    const a = serverAddrs(serverSt());
    if (!a.friendAddr) { toast('Адрес пока не определён.', 'warning'); return; }
    copyToClipboard(a.friendAddr, `Адрес сервера скопирован: ${a.friendAddr}`);
  });
  on('#btnServerJoin', 'click', () => joinOwnServer());
  on('#srvLogWrap', 'toggle', () => { state.server.logOpen = !!($('#srvLogWrap') && $('#srvLogWrap').open); if (state.server.logOpen) { state.server.logAt = 0; loadServerLog(); } });
  on('#homeServer', 'click', (e) => {
    const open = e.target.closest('[data-srv-open-java]');
    if (open) navigate('settings');
  });
}

function renderHomeBoost() {
  const badge = $('#homeBoostBadge');
  const text = $('#homeBoostText');
  const dot = $('#navBoostDot');
  const stat = $('#statBoost');
  const sub = $('#statBoostSub');
  const b = state.boost;
  if (!b) {
    text.textContent = 'Kotomarh Multithread настраивает рабочие потоки JVM для любой версии и показывает их в F3, а нужные оптимизации лаунчер подбирает сам. Один клик — и всё готово.';
    return;
  }
  const missing = Math.max(0, b.total - b.installedCount);
  if (b.enabled) {
    badge.textContent = `Включён · ${b.threads} потоков`;
    badge.className = 'badge ok';
    text.textContent = `Многопоток включён: Kotomarh Multithread на ${b.threads} рабочих потоков JVM, оптимизации на месте — ${b.installedCount} из ${b.total}.`;
    stat.textContent = 'Включён';
    sub.textContent = `Kotomarh Multithread · ${b.threads} потоков · ${b.installedCount}/${b.total}`;
  } else {
    badge.textContent = missing ? `Не настроен · не хватает ${missing}` : 'Не включён';
    badge.className = 'badge warn';
    text.textContent = b.agent && b.agent.installed
      ? 'Kotomarh Multithread установлен, но сейчас выключен или не хватает оптимизаций. Нажмите «Включить», чтобы всё проверить и включить.'
      : `Kotomarh Multithread настраивает рабочие потоки JVM, а оптимизации лаунчер подберёт сам. Не хватает ${missing} из ${b.total} компонентов — один клик, и всё готово.`;
    stat.textContent = 'Выкл';
    sub.textContent = missing ? `не хватает ${missing} из ${b.total} компонентов` : 'нажмите, чтобы включить';
  }
  dot.classList.toggle('hidden', !b.enabled);
}

/* ---------- Оформление интерфейса ---------- */

const UI_THEMES = {
  dodge: {
    name: 'Dodge', accent: '#ff2b36', accent2: '#ff7043', ink: '#1c0204',
    bg: '#07080a', panel: [24, 21, 23], heroA: [38, 23, 26], heroB: [13, 10, 11], side: [13, 11, 12], glow2: [255, 92, 64],
    art: 'grayscale(1) sepia(1) saturate(5.5) hue-rotate(-48deg) brightness(1.03)', titlebar: '#0b0a0c', symbol: '#f3d9db',
  },
  graphite: {
    name: 'Графит', accent: '#a3e635', accent2: '#4ade80', ink: '#0c1305',
    bg: '#0b0f14', panel: [20, 27, 37], heroA: [27, 38, 50], heroB: [15, 21, 29], side: [13, 18, 26], glow2: [56, 189, 248],
    art: 'none', titlebar: '#0d1219', symbol: '#cbd5e1',
  },
  mac: {
    name: 'macOS', accent: '#0a84ff', accent2: '#64d2ff', ink: '#ffffff',
    bg: '#0c0d10', panel: [28, 30, 36], heroA: [37, 41, 50], heroB: [18, 20, 25], side: [17, 18, 22], glow2: [100, 210, 255],
    art: 'hue-rotate(165deg) saturate(0.92)', titlebar: '#15161b', symbol: '#d7dce5',
  },
  midnight: {
    name: 'Полночь', accent: '#818cf8', accent2: '#38bdf8', ink: '#070b1f',
    bg: '#090c18', panel: [20, 24, 45], heroA: [30, 35, 68], heroB: [13, 16, 32], side: [12, 15, 30], glow2: [56, 189, 248],
    art: 'hue-rotate(160deg) saturate(1.05)', titlebar: '#0b0f1e', symbol: '#c7d2fe',
  },
  ocean: {
    name: 'Океан', accent: '#22d3ee', accent2: '#2dd4bf', ink: '#03181d',
    bg: '#061018', panel: [12, 29, 42], heroA: [16, 42, 60], heroB: [8, 19, 28], side: [7, 18, 27], glow2: [45, 212, 191],
    art: 'hue-rotate(120deg) saturate(1.05)', titlebar: '#08141d', symbol: '#bae6fd',
  },
  emerald: {
    name: 'Изумруд', accent: '#34d399', accent2: '#a3e635', ink: '#04150f',
    bg: '#07120f', panel: [15, 33, 29], heroA: [18, 45, 38], heroB: [9, 20, 17], side: [8, 19, 16], glow2: [163, 230, 53],
    art: 'none', titlebar: '#0a1713', symbol: '#c7f9e5',
  },
  sunset: {
    name: 'Закат', accent: '#fb923c', accent2: '#f472b6', ink: '#200c02',
    bg: '#120b10', panel: [36, 24, 31], heroA: [52, 28, 34], heroB: [20, 12, 17], side: [18, 11, 15], glow2: [244, 114, 182],
    art: 'hue-rotate(290deg) saturate(1.15)', titlebar: '#150d12', symbol: '#fde3cf',
  },
};
const HEX_RE = /^#[0-9a-f]{6}$/i;

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}
function mixHex(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

let lastTitlebar = '';
function applyUiTheme(settings) {
  const s = settings || {};
  const key = UI_THEMES[s.uiTheme] ? s.uiTheme : 'dodge';
  const preset = UI_THEMES[key];
  const custom = HEX_RE.test(s.uiAccent || '');
  const accent = custom ? s.uiAccent : preset.accent;
  const accent2 = custom ? mixHex(accent, '#ffffff', 0.3) : preset.accent2;
  const [ar, ag, ab] = hexToRgb(accent);
  const [br, bg, bb] = hexToRgb(accent2);
  const lum = (0.299 * ar + 0.587 * ag + 0.114 * ab) / 255;
  const ink = lum > 0.62 ? '#0b0f14' : '#ffffff';
  const glass = Math.max(0.35, Math.min(1, (Number(s.uiGlass) || 82) / 100));
  const root = document.documentElement;
  root.dataset.theme = key;
  root.dataset.transparentIcons = s.uiTransparentIcons ? 'true' : 'false';
  root.dataset.compactSidebar = s.uiCompactSidebar ? 'true' : 'false';
  root.dataset.glassHover = s.uiGlassHover === false ? 'false' : 'true';
  const set = (k, v) => root.style.setProperty(k, v);
  set('--accent', accent);
  set('--accent-rgb', `${ar}, ${ag}, ${ab}`);
  set('--accent-2', accent2);
  set('--accent-2-rgb', `${br}, ${bg}, ${bb}`);
  set('--accent-ink', ink);
  set('--glow-rgb', `${ar}, ${ag}, ${ab}`);
  set('--glass', String(glass));
  set('--bg', preset.bg);
  set('--panel-rgb', preset.panel.join(', '));
  set('--hero-a', preset.heroA.join(', '));
  set('--hero-b', preset.heroB.join(', '));
  set('--side-rgb', preset.side.join(', '));
  set('--glow2-rgb', preset.glow2.join(', '));
  set('--art-filter', preset.art || 'none');
  const tb = preset.titlebar + '|' + preset.symbol;
  if (tb !== lastTitlebar) {
    lastTitlebar = tb;
    try { api.ui.setTitlebar({ color: preset.titlebar, symbolColor: preset.symbol }).catch(() => {}); } catch {}
  }
  renderThemeControls(s, key, preset, accent, custom, glass);
}

function renderThemeControls(s, key, preset, accent, custom, glass) {
  const wrap = $('#uiThemes');
  if (!wrap) return;
  if (wrap.dataset.built !== '1') {
    wrap.innerHTML = Object.entries(UI_THEMES).map(([k, t]) => `
      <button type="button" class="theme-card" data-theme="${k}">
        <span class="theme-swatch" style="background: linear-gradient(135deg, ${t.accent} 0%, ${t.accent} 45%, ${t.accent2} 100%)"></span>
        <span class="theme-name">${esc(t.name)}</span>
      </button>`).join('');
    wrap.dataset.built = '1';
  }
  $$('.theme-card', wrap).forEach((b) => b.classList.toggle('active', b.dataset.theme === key));
  const label = $('#uiThemeLabel');
  if (label) label.textContent = custom ? `${preset.name} · свой цвет` : preset.name;
  const picker = $('#uiAccent');
  if (picker && document.activeElement !== picker) picker.value = accent;
  const slider = $('#uiGlass');
  if (slider && document.activeElement !== slider) slider.value = String(Math.round(glass * 100));
  const gl = $('#uiGlassLabel');
  if (gl) gl.textContent = `${Math.round(glass * 100)}%`;
  const ti = $('#uiTransparentIcons');
  if (ti) ti.checked = !!s.uiTransparentIcons;
  const cs = $('#uiCompactSidebar');
  if (cs) cs.checked = !!s.uiCompactSidebar;
  const gh = $('#uiGlassHover');
  if (gh) gh.checked = s.uiGlassHover !== false;
}

function renderSettings() {
  const info = state.info;
  if (!info) return;
  const s = info.settings;
  const i = info.info;
  applyUiTheme(s);
  const nick = $('#setNickname');
  if (document.activeElement !== nick) nick.value = s.nickname || '';
  // Ник официального аккаунта Майкрософт задаётся профилем Minecraft — в лаунчере его не меняем
  const accList = Array.isArray(s.accounts) ? s.accounts : [];
  const activeAcc = accList.find((a) => a.id === s.activeAccountId);
  const officialActive = !!(activeAcc && activeAcc.type === 'microsoft');
  nick.disabled = officialActive;
  nick.title = officialActive ? 'Ник официального аккаунта Майкрософт меняется только на сайте Minecraft' : '';
  const nickHint = $('#setNicknameHint');
  if (nickHint) {
    if (!nickHint.dataset.offline) nickHint.dataset.offline = nickHint.textContent;
    nickHint.textContent = officialActive
      ? 'Активный аккаунт — официальный (Майкрософт). Ник берётся из профиля Minecraft и меняется только на сайте Minecraft; здесь он недоступен для редактирования. Для лицензионных серверов используется настоящий UUID и токен входа.'
      : nickHint.dataset.offline;
  }

  const slider = $('#setRam');
  const totalRamMb = Number(info.totalRamMb) || 8192;
  const max = Math.max(4096, Math.floor((totalRamMb - 2048) / 1024) * 1024);
  slider.min = '2048';
  slider.max = String(max);
  slider.step = '512';
  const ramVal = Math.min(max, Math.max(2048, Number(s.ramMb) || 4096));
  slider.value = String(ramVal);
  $('#setRamLabel').textContent = ramLabel(ramVal);
  $('#setRamTotal').textContent = `всего ${Math.round(totalRamMb / 1024)} ГБ`;
  const ramMaxEl = $('#setRamMax');
  if (ramMaxEl) ramMaxEl.textContent = ramLabel(max);

  const j = i.java;
  const javaBad = j.ok && j.compatible === false;
  $('#setJavaPath').textContent = !j.ok
    ? 'Java не найдена — выберите java.exe вручную'
    : javaBad
      ? `${j.path}${j.version ? `   (Java ${j.version})` : ''} — не подходит: для Minecraft ${i.mcVersion} нужна Java ${j.required}`
      : `${j.path}${j.version ? `   (Java ${j.version})` : ''}`;
  const badge = $('#setJavaBadge');
  if (!j.ok) {
    badge.textContent = 'не найдена';
    badge.className = 'badge err';
  } else if (javaBad) {
    badge.textContent = 'не подходит';
    badge.className = 'badge err';
  } else {
    badge.textContent = { bundled: 'встроенная', system: 'системная', custom: 'вручную' }[j.source] || j.source;
    badge.className = 'badge ok';
  }

  $('#setMcDir').textContent = s.mcDir || 'не выбрана';
  const sel = $('#setVersion');
  sel.innerHTML =
    (i.versions || []).map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('') ||
    '<option value="">— нет версий —</option>';
  if (s.versionId) sel.value = s.versionId;

  const bt = $('#setBoostThreads');
  const logical = Math.max(1, Number(info.logicalCpus) || (state.boost && state.boost.cpu && state.boost.cpu.logical) || 4);
  const autoThreads = Math.max(2, Math.min(8, Math.round(logical / 2)));
  if (bt) {
    const sig = `${logical}|${autoThreads}`;
    if (bt.dataset.hwSig !== sig) {
      bt.dataset.hwSig = sig;
      const vals = [];
      for (let n = 2; n <= Math.min(8, logical); n++) vals.push(n);
      for (const n of [10, 12, 16, 24, 32]) if (n <= logical) vals.push(n);
      bt.innerHTML = `<option value="0">Авто (рекомендуется) — ${autoThreads}</option>` +
        vals.map((n) => `<option value="${n}">${n}</option>`).join('');
    }
    const want = String(Number(s.boostThreads) || 0);
    const has = Array.from(bt.options).some((o) => o.value === want);
    if (document.activeElement !== bt) bt.value = has ? want : '0';
  }
  const bth = $('#setBoostThreadsHint');
  if (bth) bth.textContent = `Применится при следующем нажатии «Включить многопоток». Авто = половина логических потоков процессора (у вас ${logical} логических потоков → ${autoThreads}). Настройка применяется к Kotomarh Multithread.`;

  renderVpnSettings();

  renderUpdatesUi();
  renderOpenCodeUi();
  renderMigration();
}

/* ---------- Запуск игры ---------- */

function renderLaunchLine() {
  const st = state.launch;
  const ls = $('#launchStatus');
  if (st.state === 'running') {
    ls.innerHTML = st.lastLine ? `<span class="ellipsis">${esc(st.lastLine)}</span>` : '';
  } else if (st.state === 'launching') {
    ls.innerHTML = `<span class="spinner"></span><span class="ellipsis">${esc(st.lastLine || 'Подготовка…')}</span>`;
  }
}

function updateLaunchUI() {
  const st = state.launch;
  const count = gameWindowCount();
  const max = gameMaxWindows();
  const launching = st.state === 'launching';
  const hasGame = count > 0 || st.state === 'running';
  const active = hasGame || launching;

  const pill = $('#gamePill');
  pill.className = 'game-pill' + (launching ? ' starting' : hasGame ? ' running' : '');
  $('#gamePillText').textContent = launching
    ? (count > 0 ? 'Запуск ещё одного окна…' : 'Запуск игры…')
    : count > 1 ? `Игра запущена · ${count} окна`
      : hasGame ? 'Игра запущена'
        : 'Игра не запущена';

  const btnPlay = $('#btnPlay');
  const btnStop = $('#btnStopGame');
  const btnSecond = $('#btnExtraGame');
  btnPlay.classList.toggle('hidden', hasGame || launching);
  btnPlay.disabled = launching;
  $('#btnPlayText').textContent = launching ? 'Запуск…' : 'Играть';
  if (btnSecond) {
    // Второе окно доступно, когда одно уже работает и лимит окон ещё не выбран
    btnSecond.classList.toggle('hidden', !(hasGame && !launching && count < max));
    btnSecond.disabled = launching;
  }
  if (btnStop) {
    btnStop.classList.toggle('hidden', !active);
    const stopLabel = btnStop.querySelector('span');
    if (stopLabel) stopLabel.textContent = count > 1 ? `Остановить все окна (${count})` : 'Остановить игру';
  }

  const title = $('#heroTitle');
  if (launching) title.textContent = count > 0 ? 'Запускаем ещё одно окно Minecraft…' : 'Запускаем Minecraft…';
  else if (count > 1) title.textContent = `Запущено окон Minecraft: ${count} — приятной игры!`;
  else if (hasGame) title.textContent = 'Игра запущена — приятной игры!';
  else title.textContent = 'Сборка готова к запуску';

  const ls = $('#launchStatus');
  if (active) {
    renderLaunchLine();
  } else if (st.state === 'exited' && st.exitCode === 0) {
    ls.innerHTML = `${icon('check')}<span>Игра завершена</span>`;
  } else if (st.state === 'exited' && st.exitCode !== null && st.exitCode !== 0) {
    ls.innerHTML = `${icon('alert')}<span>Прошлый запуск завершился с ошибкой${st.crashFile ? ` · ${esc(st.crashFile)}` : ''}</span>`;
  } else {
    ls.innerHTML = '';
  }

  // Если открыт отчёт о подключении к другу — обновляем доступность кнопок при смене состояния игры
  if (state.social && state.social.join && !state.social.joinBusy) {
    const jm = $('#joinModal');
    if (jm && !jm.classList.contains('hidden')) renderJoinModal();
  }
}

async function startGame() {
  if (isGameBusy()) return;
  state.launch = { ...state.launch, state: 'launching', lastLine: 'Подготовка к запуску…', crashFile: '', exitCode: null };
  updateLaunchUI();
  try {
    const r = await api.launch.start();
    state.launch.pid = r.pid;
  } catch (e) {
    state.launch.state = 'exited';
    state.launch.exitCode = -1;
    state.launch.lastLine = '';
    updateLaunchUI();
    toast(e.message, 'error', 9000);
  }
}

/** Открывает ещё одно окно Minecraft, не закрывая уже запущенное. */
async function startExtraWindow() {
  if (isGameFull() || state.launch.state === 'launching') return;
  state.launch = { ...state.launch, state: 'launching', lastLine: 'Подготовка ещё одного окна Minecraft…', crashFile: '', exitCode: null };
  updateLaunchUI();
  try {
    await api.launch.start();
  } catch (e) {
    toast('Не удалось открыть ещё одно окно Minecraft: ' + ((e && e.message) || String(e)), 'error', 8000);
    try {
      const st = await api.launch.status();
      state.launch = { ...state.launch, ...st };
    } catch {}
    updateLaunchUI();
  }
}

function handleLaunchEvent(evt) {
  if (!evt) return;
  if (evt.type === 'progress') {
    if (evt.status) state.launch = { ...state.launch, ...evt.status };
    state.launch.state = 'launching';
    state.launch.lastLine = evt.text || state.launch.lastLine || '';
    updateLaunchUI();
  } else if (evt.type === 'state') {
    if (evt.status) {
      state.launch = { ...state.launch, ...evt.status };
    } else {
      state.launch.state = evt.state;
      if (evt.pid) state.launch.pid = evt.pid;
    }
    if (evt.state === 'running' && /^(Скачивание|Проверка|Распаковка|Запуск Java)/.test(state.launch.lastLine || '')) {
      state.launch.lastLine = '';
    }
    updateLaunchUI();
  } else if (evt.type === 'launch-failed') {
    if (evt.status) state.launch = { ...state.launch, ...evt.status };
    updateLaunchUI();
  } else if (evt.type === 'log') {
    const st = state.launch;
    if (st.state === 'running' || st.state === 'launching') {
      st.lastLine = evt.line || '';
      renderLaunchLine();
    }
  } else if (evt.type === 'exit') {
    const still = !!(evt.status && evt.status.running);
    if (evt.status) state.launch = { ...state.launch, ...evt.status };
    if (still) {
      // Одно из окон закрылось, но другие продолжают работать
      const left = Number(evt.status.count) || 0;
      if (evt.error) toast(`Одно окно Minecraft завершилось с ошибкой: ${evt.error} — осталось окон: ${left}`, 'error', 7000);
      else if (evt.code && evt.code !== 0) toast(`Одно окно Minecraft завершилось с кодом ${evt.code} — осталось окон: ${left}`, 'error', 6000);
      else toast(`Одно окно Minecraft закрыто — осталось окон: ${left}`, 'info', 2600);
      updateLaunchUI();
      return;
    }
    state.launch.state = 'exited';
    state.launch.exitCode = evt.code;
    state.launch.lastLine = '';
    state.launch.crashFile = evt.crashFile || '';
    updateLaunchUI();
    if (evt.error) toast(`Не удалось запустить игру: ${evt.error}`, 'error', 8000);
    else if (evt.code === 0) toast('Игра закрыта', 'info', 2500);
    else toast(`Игра завершилась с кодом ${evt.code}${evt.crashFile ? `\nКраш-репорт: ${evt.crashFile}` : ''}`, 'error', 8000);
  }
}

/* ---------- Моды ---------- */

const shortName = (file) => String(file || '').replace(/\.jar(\.disabled)?$/i, '');

async function loadMods() {
  const [listRes, countsRes] = await Promise.allSettled([api.mods.list(), api.mods.counts()]);
  state.mods = listRes.status === 'fulfilled' && Array.isArray(listRes.value) ? listRes.value : [];
  state.modCounts = countsRes.status === 'fulfilled' ? countsRes.value : null;
  renderMods();
  if (state.info) renderHome();
}

function modItemHtml(m) {
  const chips = [];
  if (!m.enabled) chips.push('<span class="chip">выключен</span>');
  if (m.version) chips.push(`<span class="chip ok" title="Версия мода">${esc(m.version)}</span>`);
  if (m.loader === 'fabric') chips.push('<span class="chip">Fabric</span>');
  else if (m.loader === 'forge') chips.push('<span class="chip">Forge</span>');
  else if (m.loader === 'neoforge') chips.push('<span class="chip">NeoForge</span>');
  else if (m.loader === 'unknown') chips.push('<span class="chip">без mods.toml</span>');
  if (!m.compat.ok) chips.push(`<span class="chip danger" title="${esc(m.compat.reason)}">Несовместим</span>`);
  const iconHtml = m.logo
    ? `<img src="${esc(m.logo)}" alt="" loading="lazy">`
    : esc((m.name || '?').trim().charAt(0).toUpperCase());
  const desc = m.description || (m.compat.ok ? 'Без описания' : m.compat.reason);
  const meta = [m.fileName, fmtBytes(m.size), m.authors].filter(Boolean).map(esc).join(' · ');
  return `<div class="card mod-item${m.enabled ? '' : ' disabled'}" data-file="${esc(m.fileName)}">
    <button class="mod-icon" data-details title="Подробнее о моде">${iconHtml}</button>
    <div class="mod-info">
      <div class="mod-name-row"><span class="mod-name">${esc(m.name)}</span>${chips.join('')}</div>
      <div class="mod-desc" title="${esc(m.description || '')}">${esc(desc)}</div>
      <div class="mod-meta" title="${esc(m.fileName)}">${meta}</div>
    </div>
    <div class="mod-actions">
      <label class="switch" title="${m.enabled ? 'Выключить мод' : 'Включить мод'}"><input type="checkbox" data-toggle ${m.enabled ? 'checked' : ''}><span></span></label>
      <button class="icon-btn danger" data-delete title="Удалить мод (переместить в корзину)">${icon('trash')}</button>
    </div>
  </div>`;
}

function renderMods() {
  const listEl = $('#modsList');
  const emptyEl = $('#modsEmpty');
  const q = state.modsFilter.trim().toLowerCase();
  const all = state.mods
    .slice()
    .sort((a, b) => (Number(b.enabled) - Number(a.enabled)) || a.name.localeCompare(b.name, 'ru'));
  const list = q
    ? all.filter((m) => `${m.name} ${m.modId} ${m.fileName} ${m.description} ${m.authors}`.toLowerCase().includes(q))
    : all;
  const enabled = state.mods.filter((m) => m.enabled).length;
  const counts = state.modCounts;
  const total = counts ? Math.max(counts.inGame || 0, state.mods.length) : state.mods.length;
  const totalText = total > state.mods.length
    ? `Модов: ${total} (${state.mods.length} файлов + ${total - state.mods.length} встроенных)`
    : `Файлов модов: ${state.mods.length}`;
  $('#modsCountLabel').textContent = state.mods.length
    ? `${totalText} · включено ${enabled}${q ? ` · найдено ${list.length}` : ''}`
    : '';
  const delAllBtn = $('#btnDeleteAllMods');
  if (delAllBtn) delAllBtn.classList.toggle('hidden', !state.mods.length);
  if (!list.length) {
    listEl.innerHTML = '';
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = state.mods.length
      ? 'Ничего не найдено по фильтру.'
      : 'Модов пока нет.<br>Перетащите .jar в окно, выберите файлы или скачайте мод из каталога.';
    return;
  }
  emptyEl.classList.add('hidden');
  listEl.innerHTML = list.map(modItemHtml).join('');
}

function reportPaths(reports) {
  reports = Array.isArray(reports) ? reports : [];
  const added = reports.filter((r) => r.status === 'added');
  const replaced = reports.filter((r) => r.status === 'replaced');
  const unchanged = reports.filter((r) => r.status === 'unchanged');
  const failed = reports.filter((r) => r.status === 'skipped' || r.status === 'error');
  const deps = reports.flatMap((r) => r.extra || []);
  const warnings = reports.flatMap((r) => r.warnings || []);

  const parts = [];
  if (added.length) {
    const names = added.map((r) => r.name).filter(Boolean);
    const tail = names.length ? ` — ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}` : '';
    parts.push(`Добавлено: ${added.length}${tail}`);
  }
  if (replaced.length) {
    const names = replaced.map((r) => r.name).filter(Boolean);
    parts.push(`Обновлено: ${replaced.length}${names.length ? ` — ${names.slice(0, 3).join(', ')}` : ''}`);
  }
  if (deps.length) parts.push(`Зависимости: ${deps.map((d) => d.title).join(', ')}`);
  if (unchanged.length) {
    parts.push(reports.length === 1 && unchanged[0].reason ? unchanged[0].reason : `Уже установлены: ${unchanged.length}`);
  }
  if (failed.length) parts.push(`Пропущено: ${failed.length}`);

  const details = failed
    .slice(0, 4)
    .map((r) => `• ${r.name || r.source || 'файл'}: ${r.reason || 'не подошёл'}`)
    .join('\n');

  if (added.length || replaced.length || deps.length) toast(parts.join('\n'), 'success', 4600);
  else if (unchanged.length && !failed.length) toast(parts.join('\n'), 'info', 3200);
  if (details) toast(details, 'error', 7500);
  if (failed.length > 4) toast(`…и ещё ${failed.length - 4} пропущено`, 'warn', 5000);
  if (warnings.length) toast(warnings.join('\n'), 'warn', 6000);
}

let importingPaths = false;
async function importPaths(paths) {
  if (!paths || !paths.length || importingPaths) return;
  importingPaths = true;
  const b1 = $('#btnPickMods');
  const b2 = $('#btnPickFolder');
  const old = b1.innerHTML;
  b1.disabled = true;
  b2.disabled = true;
  b1.innerHTML = `<span class="spinner"></span><span>Добавляю…</span>`;
  try {
    const reports = await api.mods.importPaths(paths);
    reportPaths(reports);
  } catch (e) {
    toast('Ошибка импорта: ' + e.message, 'error', 7000);
  }
  importingPaths = false;
  b1.disabled = false;
  b2.disabled = false;
  b1.innerHTML = old;
  await loadMods();
}

let importingUrls = false;
async function importUrls(raw) {
  const urls = String(raw || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
  if (!urls.length) {
    toast('Вставьте ссылку на мод', 'warn', 2600);
    return;
  }
  if (importingUrls) return;
  importingUrls = true;
  const btn = $('#btnModUrl');
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span><span>Скачивание…</span>`;
  try {
    const reports = await api.mods.importUrls(urls);
    reportPaths(reports);
    const okAny = reports.some((r) => r.status === 'added' || r.status === 'replaced');
    if (okAny) {
      const left = String(raw).split(/\s+/).filter((u) => u && !reports.some((r) => r.source === u && (r.status === 'added' || r.status === 'replaced')));
      $('#modUrlInput').value = left.length === 1 && reports.length === 1 ? '' : left.join(' ');
    }
  } catch (e) {
    toast(e.message, 'error', 7000);
  }
  importingUrls = false;
  btn.disabled = false;
  btn.innerHTML = old;
  await loadMods();
}

function bindMods() {
  on('#modsFilter', 'input', (e) => {
    state.modsFilter = e.target.value;
    renderMods();
  });
  on('#btnRefreshMods', 'click', async () => {
    await loadMods();
    scheduleBoostRefresh();
    toast('Список модов обновлён', 'info', 1800);
  });
  on('#btnDeleteAllMods', 'click', async () => {
    const n = state.mods.length;
    if (!n) return;
    const okDel = await uiConfirm({
      title: 'Удалить все моды?',
      text: `Все моды (${n}) будут убраны из сборки.`,
      note: 'Файлы перемещаются в корзину — при желании их можно вернуть.',
      confirmText: 'Удалить все',
      icon: 'trash',
    });
    if (!okDel) return;
    const btn = $('#btnDeleteAllMods');
    if (btn) btn.disabled = true;
    try {
      const r = await api.mods.removeAll();
      const removed = Number((r && r.removed) || 0);
      const failed = Array.isArray(r && r.failed) ? r.failed : [];
      if (removed) toast(`Удалено модов: ${removed}`, 'info', 2600);
      if (failed.length) toast(`Не удалось удалить файлов: ${failed.length}`, 'warn', 5000);
    } catch (err) {
      toast(err.message, 'error', 7000);
    } finally {
      if (btn) btn.disabled = false;
    }
    await loadMods();
  });
  on('#btnPickMods', 'click', async () => {
    try {
      const paths = await api.mods.pickFiles();
      if (paths.length) await importPaths(paths);
    } catch (e) { toast(e.message, 'error'); }
  });
  on('#btnPickFolder', 'click', async () => {
    try {
      const paths = await api.mods.pickFolder();
      if (paths.length) await importPaths(paths);
    } catch (e) { toast(e.message, 'error'); }
  });
  on('#btnModUrl', 'click', () => importUrls($('#modUrlInput').value));
  on('#modUrlInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); importUrls(e.target.value); }
  });
  on('#modsList', 'change', async (e) => {
    const cb = e.target.closest('input[data-toggle]');
    if (!cb) return;
    const item = cb.closest('.mod-item');
    const file = item.dataset.file;
    cb.disabled = true;
    try {
      const r = await api.mods.toggle(file);
      toast(r.enabled ? `Мод включён: ${shortName(r.fileName)}` : `Мод выключен: ${shortName(r.fileName)}`, 'info', 2000);
    } catch (err) {
      cb.checked = !cb.checked;
      cb.disabled = false;
      toast(err.message, 'error');
    }
    await loadMods();
  });
  on('#modsList', 'click', async (e) => {
    const det = e.target.closest('[data-details]');
    if (det) {
      const item = det.closest('.mod-item');
      const file = item ? item.dataset.file : '';
      const meta = state.mods.find((m) => m.fileName === file);
      openDetails({ kind: 'mod', fileName: file, projectId: meta && meta.projectId, slug: meta && meta.slug });
      return;
    }
    const btn = e.target.closest('button[data-delete]');
    if (!btn) return;
    const item = btn.closest('.mod-item');
    const file = item.dataset.file;
    const meta = state.mods.find((m) => m.fileName === file);
    const okDel = await uiConfirm({
      title: 'Удалить мод?',
      text: `Мод «${meta?.name || file}» будет убран из сборки.`,
      note: 'Файл перемещается в корзину — при желании его можно вернуть.',
      confirmText: 'Удалить мод',
      icon: 'trash',
    });
    if (!okDel) return;
    btn.disabled = true;
    try {
      await api.mods.remove(file);
      toast(`Мод удалён: ${meta?.name || file}`, 'info', 2400);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
    await loadMods();
  });
}

/* ---------- Каталог Modrinth (моды, шейдеры, ресурс-паки) ---------- */

const loaderName = (l) => (l === 'neoforge' ? 'NeoForge' : l === 'fabric' ? 'Fabric' : l === 'forge' ? 'Forge' : l === 'vanilla' ? '' : l || '');

/** Текущая сборка для динамических подписей: mc, лоадер (ключ и отображаемое имя). */
function buildCtx() {
  const i = (state.info && state.info.info) || {};
  const ok = !!(i.exists && i.mcVersion && i.mcVersion !== '?');
  const loaderKey = ok ? String(i.loader || '').toLowerCase() : '';
  return {
    ok,
    mc: ok ? String(i.mcVersion) : '',
    loaderKey,
    loaderName: ok ? (loaderName(loaderKey) || '') : '',
    loaderVersion: ok ? String(i.loaderVersion || '') : '',
  };
}

function buildLabel(withVersion) {
  const c = buildCtx();
  if (!c.ok) return '';
  const l = c.loaderName ? ` ${c.loaderName}${withVersion && c.loaderVersion ? ' ' + c.loaderVersion : ''}` : '';
  return `Minecraft ${c.mc}${l}`;
}

const catalogBase = (ctx) => {
  const mc = ctx && ctx.mc ? String(ctx.mc) : '';
  const ld = ctx && ctx.loader ? loaderName(String(ctx.loader).toLowerCase()) : '';
  return `Minecraft${mc ? ' ' + mc : ''}${ld ? ' · ' + ld : ''}`;
};

const CATALOG_SOURCE_LABEL = { all: 'Modrinth + CurseForge', modrinth: 'Modrinth', curseforge: 'CurseForge' };

const CATALOG_DEFS = {
  mod: {
    kind: 'mod',
    page: 'catalog',
    title: 'моды',
    titleGen: 'модов',
    loadingText: 'Загружаю моды с Modrinth…',
    base: (ctx) => catalogBase(ctx),
    state: () => state.catalog,
    el: { grid: '#catalogGrid', more: '#btnCatalogMore', summary: '#catalogSummary', input: '#catalogQuery', sort: '#catalogSort', btnSearch: '#btnCatalogSearch', source: '#catalogSource' },
  },
  shader: {
    kind: 'shader',
    page: 'shaders',
    title: 'шейдеры',
    titleGen: 'шейдеров',
    loadingText: 'Загружаю шейдеры с Modrinth…',
    base: (ctx) => `${catalogBase(ctx)} · Iris`,
    state: () => state.catalogs.shader,
    el: { grid: '#shaderGrid', more: '#btnShaderMore', summary: '#shaderSummary', input: '#shaderQuery', sort: '#shaderSort', btnSearch: '#btnShaderSearch' },
  },
  resourcepack: {
    kind: 'resourcepack',
    page: 'packs',
    title: 'ресурс-паки',
    titleGen: 'ресурс-паков',
    loadingText: 'Загружаю ресурс-паки с Modrinth…',
    base: (ctx) => `${catalogBase(ctx)} · ресурс-паки`,
    state: () => state.catalogs.resourcepack,
    el: { grid: '#packGrid', more: '#btnPackMore', summary: '#packSummary', input: '#packQuery', sort: '#packSort', btnSearch: '#btnPackSearch' },
  },
};

/** Динамические подписи: подставляют выбранную версию/лоадер вместо жёстких примеров. */
function applyDynamicTexts() {
  const c = buildCtx();
  const full = buildLabel(true);
  const short = buildLabel(false);
  const modPlaceholder = c.ok
    ? `Найти мод для ${short}: create, jei, backpack…`
    : 'Найти мод: create, jei, backpack…';
  const cq = $('#catalogQuery');
  if (cq) cq.placeholder = modPlaceholder;
  const ib = $('#irisBannerText');
  if (ib) {
    ib.textContent = c.ok
      ? `В сборке его ещё нет. Лаунчер сам скачает Iris под ${short} — или он установится вместе с первым шейдером из каталога.`
      : 'В сборке его ещё нет. Лаунчер сам скачает Iris под вашу сборку — или он установится вместе с первым шейдером из каталога.';
  }
  const bd = $('#boostDesc');
  if (bd) {
    bd.textContent = `Kotomarh Multithread — наш универсальный мод многопотока: настраивает рабочие потоки JVM для любой версии Minecraft и любого ядра, а в экране F3 показывает строку «Kotomarh Multithread: работает X из Y потоков (пул: A из N)»: X — сколько потоков JVM реально работает сейчас, Y — всего живых потоков, A из N — активные задачи пула многопотока. Оптимизации лаунчер подберёт сам ${c.ok ? 'под ' + short : 'под вашу сборку'} и пропустит то, чего для неё нет.`;
  }
  // Стартовые подписи каталогов, пока результаты ещё не загружены
  const ctx = { mc: c.mc, loader: c.loaderKey };
  const initial = (def, loaded) => {
    if (loaded || !$(def.el.summary)) return;
    const base = def.base(ctx);
    setCatalogSummary(def, `${def.title === 'моды' ? 'Популярные моды' : def.title === 'шейдеры' ? 'Популярные шейдеры' : 'Популярные ресурс-паки'} · ${base}`, false);
  };
  initial(CATALOG_DEFS.mod, state.catalog.loaded || state.catalog.loading);
  initial(CATALOG_DEFS.shader, state.catalogs.shader.loaded || state.catalogs.shader.loading);
  initial(CATALOG_DEFS.resourcepack, state.catalogs.resourcepack.loaded || state.catalogs.resourcepack.loading);
  // Приветствие ИИ, пока чат пуст
  if (state.ai && Array.isArray(state.ai.messages) && !state.ai.messages.length) {
    const root = $('#chatMessages');
    if (root) root.innerHTML = welcomeHtml();
  }
}

function setCatalogSummary(def, text, loading) {
  const el = $(def.el.summary);
  if (!el) return;
  el.innerHTML = (loading ? '<span class="spinner" style="vertical-align:-2px;margin-right:6px"></span>' : '') + esc(text || '');
}

function projHtml(def, h) {
  const installing = def.state().installing.has(h.projectId);
  const iconHtml = h.iconUrl
    ? `<img class="proj-icon" src="${esc(h.iconUrl)}" alt="" loading="lazy">`
    : esc((h.title || '?').trim().charAt(0).toUpperCase());
  const extra = def.kind === 'shader' ? ' и включить' : def.kind === 'resourcepack' ? ' и включить в игре' : '';
  const btn = installing
    ? `<button class="btn btn-sm btn-primary" disabled><span class="spinner dark"></span>Ставлю…</button>`
    : h.installed
      ? `<button class="btn btn-sm btn-installed" data-install="${esc(h.projectId)}" title="Нажмите, чтобы обновить, переустановить${extra}">${icon('check')}<span>Установлен</span></button>`
      : `<button class="btn btn-sm btn-primary" data-install="${esc(h.projectId)}" title="Установить${extra}">${icon('download')}<span>Установить</span></button>`;
  const sub = [h.author, h.installed ? (h.installed === 'установлен' ? 'уже установлен' : `стоит ${h.installed}`) : ''].filter(Boolean).join(' · ');
  const srcBadge = h.source === 'curseforge' ? '<span class="proj-src" title="Источник: CurseForge">CurseForge</span>' : '';
  return `<div class="card proj" data-project="${esc(h.projectId)}">
    <div class="proj-top">
      <button class="proj-icon-wrap" data-details title="Подробнее: описание, скриншоты, характеристики">${iconHtml}</button>
      <div class="proj-title-wrap">
        <div class="proj-title" data-details title="${esc(h.title)} — подробнее">${esc(h.title)}${srcBadge}</div>
        <div class="proj-author">${esc(sub)}</div>
      </div>
    </div>
    <p class="proj-desc" data-orig="${esc(h.description || '')}">${esc(h.description || '')}</p>
    <div class="proj-foot">
      <span class="proj-dl" title="Скачиваний: ${fmtNum(h.downloads)}">↓ ${fmtDownloads(h.downloads)}</span>
      ${btn}
    </div>
  </div>`;
}

function renderCatalog(def, res) {
  const c = def.state();
  const grid = $(def.el.grid);
  const more = $(def.el.more);
  const q = c.query.trim();
  const ctx = (res && res.context) || {};
  const srcNote = def.kind === 'mod' ? ` · ${CATALOG_SOURCE_LABEL[ctx.source || c.source || 'all'] || 'Modrinth + CurseForge'}` : '';
  const base = def.base(ctx) + srcNote;
  if (q) setCatalogSummary(def, `Найдено ${fmtNum(c.total)} ${def.titleGen} по запросу «${q}» · ${base}`);
  else setCatalogSummary(def, `Популярные ${def.title} · ${base} · всего ${fmtNum(c.total)}`);
  if (c.warnings && c.warnings.length) toast(c.warnings.join('\n'), 'warn', 6500);
  if (!c.hits.length) {
    grid.innerHTML = '<div class="empty">Ничего не найдено. Попробуйте изменить запрос или сортировку.</div>';
  } else {
    grid.innerHTML = c.hits.map((h) => projHtml(def, h)).join('');
    translateCatalogCards(grid);
  }
  const moreAvailable = res && typeof res.hasMore === 'boolean' ? res.hasMore : c.hits.length < c.total;
  more.classList.toggle('hidden', !moreAvailable || !c.hits.length);
}

async function searchCatalog(def, reset, opts = {}) {
  const c = def.state();
  if (c.loading && !reset) return;
  const grid = $(def.el.grid);
  const more = $(def.el.more);
  if (reset) {
    c.offset = 0;
    c.hits = [];
    if (!opts.silent) {
      grid.innerHTML = `<div class="empty"><span class="spinner" style="margin-right:8px;vertical-align:-2px"></span>${esc(def.loadingText)}</div>`;
      more.classList.add('hidden');
    }
  }
  c.loading = true;
  const seq = ++c.seq;
  if (!opts.silent) setCatalogSummary(def, 'Загрузка каталога…', true);
  try {
    const res = await api.catalog.search({ kind: def.kind, query: c.query, sort: c.sort, source: def.kind === 'mod' ? (c.source || 'all') : 'modrinth', offset: reset ? 0 : c.offset, limit: c.limit });
    if (seq !== c.seq) return;
    c.total = res.total;
    c.hits = reset ? res.hits : c.hits.concat(res.hits);
    c.offset = Number.isFinite(Number(res.nextOffset)) ? Number(res.nextOffset) : c.hits.length;
    c.warnings = Array.isArray(res.warnings) ? res.warnings : [];
    c.loaded = true;
    renderCatalog(def, res);
  } catch (e) {
    if (seq !== c.seq) return;
    setCatalogSummary(def, `Не удалось загрузить каталог: ${e.message}`, false);
    if (!c.hits.length) {
      grid.innerHTML = `<div class="empty">${esc(e.message)}<br>Проверьте подключение к интернету и попробуйте ещё раз.</div>`;
    }
  } finally {
    if (seq === c.seq) c.loading = false;
  }
}

async function onCatalogInstall(def, btn) {
  const c = def.state();
  const pid = btn.dataset.install;
  const hit = c.hits.find((h) => h.projectId === pid);
  if (!hit || c.installing.has(pid)) return;
  c.installing.add(pid);
  const card = btn.closest('.proj');
  if (card) card.outerHTML = projHtml(def, hit);
  let addedFile = '';
  try {
    const res = await api.catalog.install({ projectId: pid, slug: hit.slug, title: hit.title, kind: def.kind, source: hit.source === 'curseforge' ? 'curseforge' : '' });
    const main = res.installed.find((x) => x.projectId === pid);
    if (main) {
      hit.installed = main.versionNumber;
      addedFile = main.fileName || '';
      const deps = res.installed.filter((x) => x.projectId !== pid);
      const kindWord = def.kind === 'shader' ? ' шейдер' : def.kind === 'resourcepack' ? ' ресурс-пак' : '';
      const depsLine = deps.length ? `\nЗависимости: ${deps.map((d) => `${d.title} ${d.versionNumber}`).join(', ')}` : '';
      if (main.versionType === 'beta' || main.versionType === 'alpha') {
        const typeLabel = main.versionType === 'beta' ? 'бета-версия' : 'альфа-версия';
        toast(`Скачана ${typeLabel}: ${hit.title} ${main.versionNumber}${depsLine}`, main.versionType === 'beta' ? 'warn' : 'info', 6500);
      } else {
        toast(`Установлен${kindWord}: ${hit.title} ${main.versionNumber}${depsLine}`, 'success', 4200);
      }
    } else if (res.unchanged && res.unchanged.length) {
      const u = res.unchanged.find((x) => x.projectId === pid) || res.unchanged[0];
      if (u.versionNumber) hit.installed = u.versionNumber;
      toast(`${hit.title} уже установлен${hit.installed ? ` (${hit.installed})` : ''}`, 'info', 2800);
      const inst = def.kind === 'mod' ? null : packsData(def.kind).items.find((x) => x.projectId === pid);
      if (inst) addedFile = inst.fileName || '';
    }
    if (res.iris) {
      if (res.iris.installed) toast(`Iris установлен: ${res.iris.version || ''}`.trim(), 'success', 4200);
      else if (res.iris.error) toast(`Iris не установлен: ${res.iris.error}`, 'warn', 6500);
    }
    if (res.warnings && res.warnings.length) toast(res.warnings.join('\n'), 'warn', 6000);

    // Шейдеры и ресурс-паки сразу подключаем
    if (def.kind !== 'mod' && addedFile) {
      try {
        await api.packs.activate(def.kind, addedFile);
        if (def.kind === 'shader') toast(`Шейдер активирован (Iris): ${hit.title}`, 'success', 4000);
        else toast(`Ресурс-пак включён в игре: ${hit.title}`, 'success', 4000);
      } catch (e) {
        toast(`Установлен, но не включён: ${e.message}`, 'warn', 6500);
      }
    }
  } catch (err) {
    toast(`Не удалось установить «${hit.title}»: ${err.message}`, 'error', 8000);
  } finally {
    c.installing.delete(pid);
    const el = document.querySelector(`.proj[data-project="${CSS.escape(pid)}"]`);
    if (el) el.outerHTML = projHtml(def, hit);
  }
  if (def.kind === 'mod') {
    await loadMods();
    scheduleBoostRefresh();
  } else {
    await loadPacks(def.kind);
  }
  scheduleCatalogRefresh[def.kind]();
}

function packsData(kind) {
  const d = state.packs[kind].data;
  return d && Array.isArray(d.items) ? d : { items: [] };
}

const scheduleCatalogRefresh = {};
for (const key of Object.keys(CATALOG_DEFS)) {
  scheduleCatalogRefresh[key] = debounce(async () => {
    const def = CATALOG_DEFS[key];
    const c = def.state();
    if (state.page !== def.page || !c.loaded) return;
    if (c.installing.size) { scheduleCatalogRefresh[key](); return; }
    await searchCatalog(def, true, { silent: true });
  }, 900);
}

/** Обновляет открытый каталог после смены активной сборки. */
function refreshCatalogIfActive() {
  for (const key of Object.keys(scheduleCatalogRefresh)) {
    try { scheduleCatalogRefresh[key](); } catch {}
  }
}

function bindCatalog(def) {
  const q = $(def.el.input);
  if (!q) return;
  const c = () => def.state();
  const doSearch = () => {
    c().query = q.value.trim();
    searchCatalog(def, true);
  };
  const live = debounce(() => {
    const v = q.value.trim();
    if (v !== c().query) {
      c().query = v;
      searchCatalog(def, true);
    }
  }, 550);
  on(q, 'input', live);
  on(q, 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); live.cancel(); doSearch(); }
  });
  on(def.el.btnSearch, 'click', () => { live.cancel(); doSearch(); });
  on(def.el.sort, 'change', (e) => {
    c().sort = e.target.value;
    searchCatalog(def, true);
  });
  on(def.el.more, 'click', () => searchCatalog(def, false));
  const srcEl = def.el.source ? $(def.el.source) : null;
  if (srcEl) {
    const syncSrc = () => {
      const cur = c().source || 'all';
      srcEl.querySelectorAll('button[data-source]').forEach((b) => b.classList.toggle('active', (b.dataset.source || 'all') === cur));
    };
    syncSrc();
    on(srcEl, 'click', (e) => {
      const b = e.target.closest('button[data-source]');
      if (!b) return;
      const v = b.dataset.source || 'all';
      if ((c().source || 'all') === v) return;
      c().source = v;
      syncSrc();
      searchCatalog(def, true);
    });
  }
  on(def.el.grid, 'click', (e) => {
    const det = e.target.closest('[data-details]');
    if (det) {
      const card = det.closest('.proj');
      const pid = card && card.dataset.project;
      const hit = c().hits.find((h) => h.projectId === pid);
      if (hit) openDetails({ kind: def.kind, projectId: hit.projectId, slug: hit.slug, source: hit.source || 'modrinth' });
      return;
    }
    const btn = e.target.closest('button[data-install]');
    if (btn) onCatalogInstall(def, btn);
  });
}

/* ---------- Сборки с Modrinth (готовые модпаки) ---------- */

const MP_TYPE_ORDER = ['release', 'beta', 'alpha'];
const MP_TYPE_LABELS = { release: 'Релизы', beta: 'Беты', alpha: 'Альфы' };

function mpLoaderText(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = arr.map((l) => {
    const k = String(l || '').toLowerCase();
    if (k === 'quilt') return 'Quilt';
    if (k === 'vanilla') return 'Vanilla';
    if (k === 'minecraft') return 'Minecraft';
    return loaderName(k) || k;
  }).filter(Boolean);
  return out.length ? out.join(', ') : 'Vanilla';
}

function mpVersionsShort(list, max = 3) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!arr.length) return '';
  return arr.length > max ? arr.slice(0, max).join(', ') + ` +${arr.length - max}` : arr.join(', ');
}

function mpTrimBuildName(s) {
  let name = String(s || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name) name = 'Modpack';
  if (name.length > 64) name = name.slice(0, 64).trim().replace(/[. ]+$/g, '');
  if (!name) name = 'Modpack';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name.split('.')[0])) {
    const suffix = ' Pack';
    name = (name.slice(0, 64 - suffix.length).trim().replace(/[. ]+$/g, '') + suffix).trim();
  }
  return name;
}

function mpUniqueBuildName(base) {
  const used = installedVersionIdsLower();
  const root = mpTrimBuildName(base);
  if (!used.has(root.toLowerCase())) return root;
  for (let n = 2; n < 10000; n++) {
    const suffix = ` (${n})`;
    const cut = root.slice(0, Math.max(1, 64 - suffix.length)).trim().replace(/[. ]+$/g, '');
    const cand = (cut + suffix).trim();
    if (!used.has(cand.toLowerCase())) return cand;
  }
  return root;
}

function mpDefaultName(hit, version) {
  const vn = (version && (version.versionNumber || version.versionName)) || '';
  return mpUniqueBuildName(`${(hit && hit.title) || 'Сборка'} ${vn}`.trim());
}

function mpPickDefaultVersion(items) {
  const list = Array.isArray(items) ? items : [];
  return list.find((v) => v.supported && v.versionType === 'release')
    || list.find((v) => v.supported)
    || list[0]
    || null;
}

function modpackCardHtml(h) {
  const builds = Array.isArray(h.installedBuilds) ? h.installedBuilds : [];
  const installed = builds.length > 0;
  const iconHtml = h.iconUrl
    ? `<img class="proj-icon" src="${esc(h.iconUrl)}" alt="" loading="lazy">`
    : esc((h.title || '?').trim().charAt(0).toUpperCase());
  const gv = mpVersionsShort(h.gameVersions, 2);
  const sub = [h.author, installed ? `стоит ${builds[0].versionNumber || builds[0].id}` : ''].filter(Boolean).join(' · ');
  const badges = [];
  if (gv) badges.push(`<span class="mp-badge">MC ${esc(gv)}</span>`);
  if (installed) badges.push(`<span class="mp-badge ok">${icon('check')}Установлена</span>`);
  const btn = `<button class="btn btn-sm ${installed ? 'btn-installed' : 'btn-primary'}" type="button" data-open-modpack="${esc(h.projectId)}" title="${installed ? 'Открыть: выбрать другую версию или установить ещё раз' : 'Выбрать версию и установить сборку'}">${icon(installed ? 'check' : 'download')}<span>${installed ? 'Установлена' : 'Скачать'}</span></button>`;
  return `<div class="card proj mp-card" data-project="${esc(h.projectId)}">
    <div class="proj-top">
      <button class="proj-icon-wrap" type="button" data-open-modpack="${esc(h.projectId)}" title="Открыть сборку: версии и установка">${iconHtml}</button>
      <div class="proj-title-wrap">
        <div class="proj-title" data-open-modpack="${esc(h.projectId)}" title="${esc(h.title)} — открыть">${esc(h.title)}</div>
        <div class="proj-author">${esc(sub)}</div>
      </div>
    </div>
    <p class="proj-desc" data-orig="${esc(h.description || '')}">${esc(h.description || '')}</p>
    <div class="mp-card-badges">${badges.join('')}</div>
    <div class="proj-foot">
      <span class="proj-dl" title="Скачиваний: ${fmtNum(h.downloads)}">↓ ${fmtDownloads(h.downloads)}</span>
      ${btn}
    </div>
  </div>`;
}

function renderModpacks() {
  const c = state.modpacks;
  const grid = $('#modpacksGrid');
  const more = $('#btnModpacksMore');
  const summary = $('#modpacksSummary');
  if (!grid || !more) return;
  const q = c.query.trim();
  const text = q
    ? `Найдено ${fmtNum(c.total)} сборок по запросу «${q}»`
    : `Популярные сборки для Minecraft · всего ${fmtNum(c.total)}`;
  if (summary) summary.textContent = c.error ? `Не удалось загрузить каталог: ${c.error}` : text;
  if (!c.hits.length) {
    if (c.loading) {
      grid.innerHTML = `<div class="mp-loading"><span class="spinner"></span><span>Загружаю сборки с Modrinth…</span></div>`;
    } else if (c.error) {
      grid.innerHTML = `<div class="mp-empty">${icon('alert')}<b>Не удалось загрузить сборки</b><span>${esc(c.error)}<br>Проверьте подключение к интернету и попробуйте ещё раз.</span></div>`;
    } else {
      grid.innerHTML = `<div class="mp-empty">${icon('layers')}<b>Ничего не найдено</b><span>Попробуйте изменить запрос или сортировку.</span></div>`;
    }
    more.classList.add('hidden');
    return;
  }
  grid.innerHTML = c.hits.map(modpackCardHtml).join('');
  translateCatalogCards(grid);
  more.classList.toggle('hidden', c.hits.length >= c.total);
  more.disabled = false;
}

async function searchModpacks(reset, opts = {}) {
  const c = state.modpacks;
  if (c.loading && !reset) return;
  const grid = $('#modpacksGrid');
  const more = $('#btnModpacksMore');
  if (reset) {
    c.offset = 0;
    c.hits = [];
    c.error = '';
    if (!opts.silent && grid) {
      grid.innerHTML = `<div class="mp-loading"><span class="spinner"></span><span>Загружаю сборки с Modrinth…</span></div>`;
      if (more) more.classList.add('hidden');
    }
  } else if (more) {
    more.disabled = true;
  }
  c.loading = true;
  const seq = ++c.seq;
  try {
    const res = await api.modpacks.search({ query: c.query, sort: c.sort, offset: reset ? 0 : c.offset, limit: c.limit });
    if (seq !== c.seq) return;
    const hits = Array.isArray(res && res.hits) ? res.hits : [];
    c.total = Number(res && res.total) || 0;
    c.hits = reset ? hits : c.hits.concat(hits);
    c.offset = c.hits.length;
    c.loaded = true;
    c.error = '';
    renderModpacks();
  } catch (e) {
    if (seq !== c.seq) return;
    c.error = (e && e.message) || String(e);
    if (!opts.silent) {
      if (!c.hits.length) renderModpacks();
      else if ($('#modpacksSummary')) $('#modpacksSummary').textContent = `Не удалось загрузить каталог: ${c.error}`;
    }
  } finally {
    if (seq === c.seq) c.loading = false;
  }
}

const scheduleModpacksRefresh = debounce(async () => {
  const c = state.modpacks;
  if (state.page !== 'modpacks' || !c.loaded || c.loading || c.installing) return;
  await searchModpacks(true, { silent: true });
}, 700);

function mpSelectedVersion() {
  const pm = state.packModal;
  return (pm.versions || []).find((v) => v.versionId === pm.selectedVersionId) || null;
}

function updateModpackProgressUi() {
  const pm = state.packModal;
  const box = $('#mpProgress');
  if (!box) return;
  const p = pm.progress;
  box.classList.toggle('hidden', !p);
  if (!p) return;
  const text = $('#mpProgressText');
  const pct = $('#mpProgressPercent');
  const fill = $('#mpProgressFill');
  const sub = $('#mpProgressSub');
  const percent = Math.max(0, Math.min(100, Number(p.percent) || 0));
  if (text) text.textContent = p.message || 'Установка…';
  if (pct) pct.textContent = Math.round(percent) + '%';
  if (fill) fill.style.width = percent.toFixed(1) + '%';
  if (sub) {
    const parts = [];
    if (p.done != null && p.total != null && Number(p.total) > 0) parts.push(`${p.done} из ${p.total}`);
    if (p.bytesTotal != null && Number(p.bytesTotal) > 0) parts.push(`${fmtBytes(p.bytesDone || 0)} из ${fmtBytes(p.bytesTotal)}`);
    sub.textContent = parts.join(' · ');
  }
}

function updateModpackNameUi() {
  const pm = state.packModal;
  const input = $('#mpNameInput');
  const msg = $('#mpNameMsg');
  const btn = $('#mpInstallBtn');
  const sel = mpSelectedVersion();
  const err = pm.installing ? '' : buildNameError(pm.name);
  if (msg) {
    msg.textContent = err || 'Название папки новой сборки в .versions. Можно изменить.';
    msg.classList.toggle('error', !!err);
  }
  if (btn) {
    const blocked = !!err || !sel || !sel.supported;
    btn.disabled = pm.installing || blocked;
  }
  if (input && input.value !== pm.name && document.activeElement !== input) input.value = pm.name;
}

function mpVersionsBoxHtml(pm, hit) {
  if (pm.versionsLoading) {
    return `<div class="mp-box"><p class="mp-box-title">Версия сборки</p><div class="mp-state"><span class="spinner"></span><span>Загружаю версии с Modrinth…</span></div></div>`;
  }
  if (pm.versionsError) {
    return `<div class="mp-box"><p class="mp-box-title">Версия сборки</p>
      <div class="version-error">${esc(pm.versionsError)}</div>
      <div class="mp-actions" style="margin-top:10px"><button class="btn btn-ghost btn-sm" type="button" data-mp-retry="1">${icon('refresh')}Повторить</button></div>
    </div>`;
  }
  if (!pm.versions.length) {
    return `<div class="mp-box"><p class="mp-box-title">Версия сборки</p><div class="mp-select-state">У этой сборки на Modrinth пока нет версий с файлом .mrpack.</div></div>`;
  }
  const sel = mpSelectedVersion();
  const groups = MP_TYPE_ORDER.map((type) => {
    const list = pm.versions.filter((v) => (v.versionType || 'release') === type);
    if (!list.length) return '';
    return `<optgroup label="${esc(MP_TYPE_LABELS[type])}">${list.map((v) => {
      const title = [v.versionNumber || 'без номера', v.gameVersions && v.gameVersions.length ? 'MC ' + mpVersionsShort(v.gameVersions, 2) : '', mpLoaderText(v.loaders), v.supported ? '' : 'не поддерживается'].filter(Boolean).join(' · ');
      return `<option value="${esc(v.versionId)}"${v.versionId === pm.selectedVersionId ? ' selected' : ''}${v.supported ? '' : ' disabled'}>${esc(title)}</option>`;
    }).join('')}</optgroup>`;
  }).join('');
  let metaHtml = '';
  let warnHtml = '';
  if (sel) {
    const chips = [];
    chips.push(`<span class="chip ok">${esc({ release: 'Релиз', beta: 'Бета', alpha: 'Альфа' }[sel.versionType] || sel.versionType || 'Релиз')}</span>`);
    if (sel.gameVersions && sel.gameVersions.length) chips.push(`<span class="chip">Minecraft ${esc(mpVersionsShort(sel.gameVersions, 4))}</span>`);
    chips.push(`<span class="chip">Ядро: ${esc(mpLoaderText(sel.loaders))}</span>`);
    if (sel.fileSize) chips.push(`<span class="chip">Архив ${esc(fmtBytes(sel.fileSize))}</span>`);
    const d = fmtDateRu(sel.datePublished);
    if (d) chips.push(`<span class="chip">${esc(d)}</span>`);
    metaHtml = `<div class="mp-version-meta">${chips.join('')}</div>`;
    if (!sel.supported) {
      warnHtml = `<div class="mp-version-warn">${esc(sel.unsupportedReason || 'Эта версия использует ядро, которое лаунчер пока не устанавливает. Выберите другую версию.')}</div>`;
    }
  }
  return `<div class="mp-box">
    <p class="mp-box-title">Версия сборки <small>всего ${pm.versions.length} · по умолчанию выбрана свежая релизная</small></p>
    <select class="select mp-version-select" id="mpVersionSelect" title="Версия сборки"${pm.installing ? ' disabled' : ''}>${groups}</select>
    ${metaHtml}
    ${warnHtml}
  </div>`;
}

function mpInstalledBoxHtml(pm, hit) {
  const builds = Array.isArray(hit.installedBuilds) ? hit.installedBuilds : [];
  if (!builds.length) return '';
  const cur = currentVersionId();
  const rows = builds.map((b) => {
    const active = cur && b.id === cur;
    const ver = b.versionNumber ? ` · версия ${b.versionNumber}` : '';
    return `<div class="mp-installed-row">
      <span><b>${esc(b.id)}</b>${esc(ver)}</span>
      ${active ? '<span class="chip ok">активна</span>' : `<button class="btn btn-ghost btn-sm" type="button" data-mp-select-build="${esc(b.id)}"${pm.installing ? ' disabled' : ''}>Выбрать</button>`}
    </div>`;
  }).join('');
  return `<div class="mp-box">
    <p class="mp-box-title">Уже установлено <small>${builds.length} ${builds.length === 1 ? 'сборка' : builds.length < 5 ? 'сборки' : 'сборок'} из этой коллекции</small></p>
    ${rows}
  </div>`;
}

function renderModpackModal() {
  const pm = state.packModal;
  const body = $('#modpackModalBody');
  if (!body) return;
  const hit = pm.hit;
  if (!hit) { body.innerHTML = ''; return; }
  const card = body.closest('.modpack-card');
  const keepScroll = card ? card.scrollTop : 0;
  const iconHtml = hit.iconUrl
    ? `<img class="details-icon" src="${esc(hit.iconUrl)}" alt="" loading="lazy">`
    : esc((hit.title || '?').trim().charAt(0).toUpperCase());
  const chips = [`<span class="chip ok">Сборка Modrinth</span>`];
  if (Number(hit.downloads) > 0) chips.push(`<span class="chip" title="Скачиваний">↓ ${fmtNum(hit.downloads)}</span>`);
  if (Array.isArray(hit.categories) && hit.categories.length) {
    hit.categories.slice(0, 4).forEach((c) => chips.push(`<span class="chip">${esc(c)}</span>`));
  }
  const sel = mpSelectedVersion();
  const nameErr = pm.installing ? '' : buildNameError(pm.name);
  const blocked = pm.installing || !sel || !sel.supported || !!nameErr;
  const p = pm.progress;
  let installBtn;
  if (pm.installing) {
    installBtn = `<button class="btn btn-primary" id="mpInstallBtn" type="button" disabled><span class="spinner dark"></span><span>Устанавливаю…</span></button>`;
  } else {
    installBtn = `<button class="btn btn-primary" id="mpInstallBtn" type="button" data-mp-install="1"${blocked ? ' disabled' : ''}>${icon('download')}<span>${hit.installedBuilds && hit.installedBuilds.length ? 'Установить ещё раз' : 'Скачать и установить'}</span></button>`;
  }
  body.innerHTML = `
    <div class="details-head">
      <div class="details-icon-wrap">${iconHtml}</div>
      <div class="details-head-info">
        <h2 id="modpackTitle">${esc(hit.title || 'Сборка')}</h2>
        ${hit.author ? `<div class="details-sub">${esc(hit.author)}</div>` : ''}
        <div class="details-chips">${chips.join('')}</div>
      </div>
    </div>
    ${hit.description ? `<p class="mp-desc">${esc(hit.description)}</p>` : ''}
    ${mpInstalledBoxHtml(pm, hit)}
    ${mpVersionsBoxHtml(pm, hit)}
    <div class="mp-box">
      <label class="mp-name-label" for="mpNameInput"><span>Название новой сборки</span><small>до 64 символов</small></label>
      <input class="input mp-name-input" id="mpNameInput" type="text" maxlength="64" value="${esc(pm.name)}" autocomplete="off" spellcheck="false"${pm.installing ? ' disabled' : ''}>
      <div class="mp-name-hint${nameErr ? ' error' : ''}" id="mpNameMsg">${esc(nameErr || 'Название папки новой сборки в .versions. Можно изменить.')}</div>
    </div>
    <div class="version-progress mp-progress${p ? '' : ' hidden'}" id="mpProgress">
      <div class="version-progress-head"><span class="spinner"></span><span id="mpProgressText">${esc((p && p.message) || 'Подготовка…')}</span><b id="mpProgressPercent">${Math.round(Number(p && p.percent) || 0)}%</b></div>
      <div class="version-progress-bar"><div class="version-progress-fill" id="mpProgressFill" style="width:${Math.max(0, Math.min(100, Number(p && p.percent) || 0))}%"></div></div>
      <div class="version-progress-sub" id="mpProgressSub"></div>
    </div>
    <div class="version-error mp-error${pm.installError ? '' : ' hidden'}" id="mpInstallError">${esc(pm.installError || '')}</div>
    <div class="mp-actions">
      <span class="mp-note">${pm.installing ? 'Не закрывайте лаунчер: сборка скачивается в новую отдельную папку, текущая сборка не изменится.' : 'Лаунчер сам скачает нужный Minecraft, ядро, моды, конфиги и ресурсы в новую сборку. После установки она станет активной.'}</span>
      <button class="btn btn-ghost" id="mpCancelBtn" type="button"${pm.installing ? ' disabled' : ''}>${pm.installing ? 'Идёт установка…' : 'Отмена'}</button>
      ${installBtn}
    </div>
  `;
  updateModpackProgressUi();
  if (card) card.scrollTop = keepScroll;
}

function closeModpackModal(force) {
  const pm = state.packModal;
  if (pm.installing && !force) {
    toast('Идёт установка сборки — дождитесь окончания', 'info', 2600);
    return;
  }
  pm.open = false;
  pm.reqSeq++;
  pm.installing = false;
  pm.progress = null;
  const m = $('#modpackModal');
  if (m) m.classList.add('hidden');
}

async function loadModpackVersions() {
  const pm = state.packModal;
  const hit = pm.hit;
  if (!hit) return;
  const req = ++pm.reqSeq;
  pm.versions = [];
  pm.selectedVersionId = '';
  pm.versionsError = '';
  pm.versionsLoading = true;
  renderModpackModal();
  try {
    const res = await api.modpacks.versions(hit.projectId);
    if (req !== pm.reqSeq || !pm.open || pm.hit !== hit) return;
    pm.versions = Array.isArray(res && res.items) ? res.items : [];
    pm.versionsLoading = false;
    const sel = mpPickDefaultVersion(pm.versions);
    pm.selectedVersionId = sel ? sel.versionId : '';
    if (!pm.nameTouched) pm.name = sel ? mpDefaultName(hit, sel) : mpUniqueBuildName((hit.title || 'Сборка'));
    renderModpackModal();
  } catch (e) {
    if (req !== pm.reqSeq || !pm.open || pm.hit !== hit) return;
    pm.versionsLoading = false;
    pm.versionsError = (e && e.message) || String(e);
    renderModpackModal();
  }
}

function openModpackModal(projectId) {
  const hit = state.modpacks.hits.find((h) => h.projectId === projectId);
  if (!hit) return;
  if (state.packModal.installing) {
    toast('Идёт установка сборки — дождитесь окончания', 'info', 2600);
    return;
  }
  try { closeProfilePopover(); } catch {}
  const pm = state.packModal;
  pm.open = true;
  pm.hit = hit;
  pm.versions = [];
  pm.versionsLoading = true;
  pm.versionsError = '';
  pm.selectedVersionId = '';
  pm.name = mpUniqueBuildName(hit.title || 'Сборка');
  pm.nameTouched = false;
  pm.installError = '';
  pm.progress = null;
  pm.taskId = '';
  hit.installedBuilds = Array.isArray(hit.installedBuilds) ? hit.installedBuilds : [];
  const modal = $('#modpackModal');
  if (modal) modal.classList.remove('hidden');
  renderModpackModal();
  const card = document.querySelector('#modpackModal .modpack-card');
  if (card) card.scrollTop = 0;
  loadModpackVersions();
}

async function installModpackFromModal() {
  const pm = state.packModal;
  const hit = pm.hit;
  if (!hit || pm.installing) return;
  const sel = mpSelectedVersion();
  if (!sel) { toast('Выберите версию сборки', 'warn', 3000); return; }
  if (!sel.supported) { toast(sel.unsupportedReason || 'Эта версия использует неподдерживаемое ядро', 'warn', 4500); return; }
  const name = String(pm.name || '').trim();
  const err = buildNameError(name);
  if (err) { toast(err, 'warn', 4000); updateModpackNameUi(); return; }
  pm.installing = true;
  pm.taskId = 'modpack-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  pm.progress = { taskId: pm.taskId, phase: 'prepare', message: 'Готовлю установку сборки…', percent: 1 };
  pm.installError = '';
  renderModpackModal();
  try {
    const res = await api.modpacks.install({
      projectId: hit.projectId,
      slug: hit.slug,
      title: hit.title,
      versionId: sel.versionId,
      versionNumber: sel.versionNumber,
      mcVersion: (sel.gameVersions && sel.gameVersions[0]) || '',
      loader: (sel.loaders && sel.loaders[0]) || '',
      loaderVersion: '',
      name,
      taskId: pm.taskId,
    });
    pm.installing = false;
    pm.progress = null;
    pm.open = false;
    pm.reqSeq++;
    const modal = $('#modpackModal');
    if (modal) modal.classList.add('hidden');
    const build = (res && res.buildName) || name;
    const buildItem = {
      id: build, versionId: sel.versionId, versionNumber: sel.versionNumber || '', versionType: sel.versionType || '',
      title: hit.title || '', installedAt: new Date().toISOString(),
    };
    hit.installedBuilds = [buildItem].concat((hit.installedBuilds || []).filter((b) => b.id !== build));
    hit.installed = buildItem.versionNumber || build;
    toast(`Сборка «${hit.title}» установлена: ${build}. Делаю её активной…`, 'success', 5000);
    try { await refreshInfo(); } catch {}
    try { await selectVersion((res && res.id) || build); } catch (e) { toast('Сборка установлена, но не удалось выбрать её активной: ' + ((e && e.message) || e), 'warn', 7000); }
    if (state.modpacks.loaded) {
      renderModpacks();
      scheduleModpacksRefresh();
    }
    try { await loadMods(); scheduleBoostRefresh(); } catch {}
  } catch (e) {
    pm.installing = false;
    pm.progress = null;
    pm.installError = 'Не удалось установить сборку: ' + ((e && e.message) || String(e));
    renderModpackModal();
    toast(pm.installError, 'error', 8500);
  }
}

function handleModpackProgress(p) {
  if (!p) return;
  const pm = state.packModal;
  if (!pm.installing) return;
  if (String(p.taskId || '') !== String(pm.taskId || '')) return;
  pm.progress = p;
  updateModpackProgressUi();
}

async function selectModpackBuild(id) {
  const pm = state.packModal;
  if (!id || pm.installing) return;
  try {
    await selectVersion(id);
    const hit = pm.hit;
    if (hit) {
      hit.installedBuilds.forEach((b) => { if (b.id === id) hit.installed = b.versionNumber || b.id; });
      /* активная сборка могла быть установлена из другого окна — обновим её состав после выбора */
      renderModpackModal();
    }
  } catch (e) {
    toast('Не удалось выбрать сборку: ' + ((e && e.message) || e), 'error', 6500);
  }
}

function bindModpacks() {
  const q = $('#modpacksQuery');
  const sort = $('#modpacksSort');
  const btnSearch = $('#btnModpacksSearch');
  const more = $('#btnModpacksMore');
  const grid = $('#modpacksGrid');
  const modal = $('#modpackModal');
  const c = () => state.modpacks;
  const doSearch = () => {
    if (q) c().query = q.value.trim();
    if (sort) c().sort = sort.value;
    searchModpacks(true);
  };
  const live = debounce(() => {
    if (!q) return;
    const v = q.value.trim();
    if (v !== c().query) {
      c().query = v;
      searchModpacks(true);
    }
  }, 550);
  on(q, 'input', live);
  on(q, 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); live.cancel(); doSearch(); }
  });
  on(btnSearch, 'click', () => { live.cancel(); doSearch(); });
  on(sort, 'change', () => { if (q) c().query = q.value.trim(); c().sort = sort.value; searchModpacks(true); });
  on(more, 'click', () => searchModpacks(false));
  on(grid, 'click', (e) => {
    const card = e.target.closest('.proj[data-project]');
    if (!card) return;
    const pid = card.dataset.project;
    if (!pid) return;
    const hit = c().hits.find((h) => h.projectId === pid);
    if (!hit) return;
    openModpackModal(pid);
  });
  on('#modpackModalClose', 'click', () => closeModpackModal());
  on(modal, 'click', (e) => {
    if (e.target === modal) closeModpackModal();
  });
  const body = $('#modpackModalBody');
  on(body, 'click', (e) => {
    const pm = state.packModal;
    if (e.target.closest('[data-mp-retry]')) { loadModpackVersions(); return; }
    if (e.target.closest('#mpCancelBtn')) { closeModpackModal(); return; }
    if (e.target.closest('[data-mp-install]') || e.target.closest('#mpInstallBtn')) { installModpackFromModal(); return; }
    const pick = e.target.closest('[data-mp-select-build]');
    if (pick) { selectModpackBuild(pick.dataset.mpSelectBuild); return; }
    if (pm.installing) return;
  });
  on(body, 'change', (e) => {
    const pm = state.packModal;
    if (pm.installing) return;
    if (e.target && e.target.id === 'mpVersionSelect') {
      pm.selectedVersionId = e.target.value || '';
      if (!pm.nameTouched) {
        const sel = mpSelectedVersion();
        pm.name = sel ? mpDefaultName(pm.hit, sel) : mpUniqueBuildName((pm.hit && pm.hit.title) || 'Сборка');
      }
      renderModpackModal();
    }
  });
  on(body, 'input', (e) => {
    const pm = state.packModal;
    if (pm.installing) return;
    if (e.target && e.target.id === 'mpNameInput') {
      pm.name = e.target.value;
      pm.nameTouched = true;
      updateModpackNameUi();
    }
  });
}

/* ---------- Установленные шейдеры и ресурс-паки ---------- */

const PACK_META = {
  shader: {
    kind: 'shader',
    noun: 'шейдер-пак',
    nounCap: 'Шейдер-пак',
    icon: 'sun',
    list: '#shadersList',
    empty: '#shadersEmpty',
    count: '#shadersCountLabel',
    filter: '#shadersFilter',
    badge: '#navShadersCount',
    urlInput: '#shaderUrlInput',
    urlBtn: '#btnShaderUrl',
    pickBtn: '#btnPickShaders',
    page: 'shaders',
    emptyText: 'Шейдер-паков пока нет.<br>Перетащите .zip с папкой shaders/ в окно, выберите файлы, вставьте ссылку или скачайте из каталога ниже.',
  },
  resourcepack: {
    kind: 'resourcepack',
    noun: 'ресурс-пак',
    nounCap: 'Ресурс-пак',
    icon: 'image',
    list: '#packsList',
    empty: '#packsEmpty',
    count: '#packsCountLabel',
    filter: '#packsFilter',
    badge: '#navPacksCount',
    urlInput: '#packsUrlInput',
    urlBtn: '#btnPacksUrl',
    pickBtn: '#btnPickPacks',
    page: 'packs',
    emptyText: 'Ресурс-паков пока нет.<br>Перетащите .zip с pack.mcmeta в окно, выберите файлы, вставьте ссылку или скачайте из каталога ниже.',
  },
};

function packItemHtml(kind, m, data) {
  const meta = PACK_META[kind];
  const chips = [];
  if (kind === 'shader') {
    if (m.active) chips.push('<span class="chip ok" title="Активный шейдер в Iris">активен</span>');
    else if (!m.enabled) chips.push('<span class="chip">выключен</span>');
    else if (data && data.shaderPack === m.realName && !data.shaderEnabled) chips.push('<span class="chip" title="Записан в iris.properties, но шейдеры выключены">на паузе</span>');
  } else {
    if (m.inGame) chips.push('<span class="chip ok" title="Включён в options.txt">в игре</span>');
    if (!m.enabled) chips.push('<span class="chip">выключен</span>');
    if (m.compat === false) chips.push(`<span class="chip danger" title="${esc(m.reason || 'pack_format не совпадает с версией игры')}">другой формат</span>`);
  }
  if (m.version) chips.push(`<span class="chip ok" title="Версия из Modrinth">${esc(m.version)}</span>`);
  if (!m.valid) chips.push('<span class="chip danger">не подходит</span>');

  const logoSrc = m.logo || m.iconUrl || '';
  const iconHtml = logoSrc ? `<img src="${esc(logoSrc)}" alt="" loading="lazy">` : icon(meta.icon);

  let desc = m.description || '';
  if (!m.valid) desc = m.reason || 'Файл не подходит';
  else if (!desc) desc = kind === 'shader' ? 'Шейдер-пак для Iris / OptiFine' : 'Ресурс-пак Minecraft';
  const metaParts = [m.fileName, fmtBytes(m.size)];
  if (kind === 'shader' && Array.isArray(m.profiles) && m.profiles.length) metaParts.push('профили: ' + m.profiles.slice(0, 6).join(', '));
  if (kind === 'resourcepack' && m.packFormat != null) metaParts.push('pack_format ' + m.packFormat);
  if (!m.enabled) metaParts.push('файл .disabled — игра его не видит');

  let actBtn = '';
  if (m.valid && m.enabled) {
    if (kind === 'shader') {
      if (m.active) actBtn = `<button class="btn btn-sm btn-ghost" data-activate="off" title="Выключить шейдеры в Iris (enableShaders=false)">${icon('stop', 'ic fill')}<span>Выключить</span></button>`;
      else actBtn = `<button class="btn btn-sm btn-primary" data-activate="on" title="Сделать шейдер активным (config/iris.properties)">${icon('play', 'ic fill')}<span>Включить</span></button>`;
    } else if (m.inGame) {
      actBtn = `<button class="btn btn-sm btn-ghost" data-activate="off" title="Убрать пак из resourcePacks в options.txt">${icon('x')}<span>Убрать</span></button>`;
    } else {
      actBtn = `<button class="btn btn-sm btn-primary" data-activate="on" title="Добавить пак в resourcePacks в options.txt">${icon('check')}<span>Включить</span></button>`;
    }
  }
  const disabledAttr = m.valid ? '' : ' disabled';
  return `<div class="card mod-item${m.enabled ? '' : ' disabled'}${m.active || m.inGame ? ' is-active' : ''}" data-file="${esc(m.fileName)}">
    <button class="mod-icon" data-details title="Подробнее: ${esc(meta.noun)}">${iconHtml}</button>
    <div class="mod-info">
      <div class="mod-name-row"><span class="mod-name">${esc(m.name)}</span>${chips.join('')}</div>
      <div class="mod-desc" title="${esc(desc)}">${esc(desc)}</div>
      <div class="mod-meta" title="${esc(metaParts.join(' · '))}">${esc(metaParts.join(' · '))}</div>
    </div>
    <div class="mod-actions">
      ${actBtn}
      <label class="switch" title="${m.enabled ? 'Выключить (переименовать в .disabled)' : 'Включить (убрать .disabled)'}"><input type="checkbox" data-toggle ${m.enabled ? 'checked' : ''}${disabledAttr}><span></span></label>
      <button class="icon-btn danger" data-delete title="Удалить (переместить в корзину)">${icon('trash')}</button>
    </div>
  </div>`;
}

function renderPacks(kind) {
  const meta = PACK_META[kind];
  const st = state.packs[kind];
  const data = st.data;
  const listEl = $(meta.list);
  const emptyEl = $(meta.empty);
  const badge = $(meta.badge);
  if (!listEl) return;
  if (!data) return;
  const items = data.items || [];
  const total = items.length;
  if (badge) badge.textContent = total ? String(total) : '';
  if (kind === 'shader') {
    const banner = $('#irisBanner');
    if (banner) banner.classList.toggle('hidden', !!(data.iris && data.iris.installed));
  }
  const q = (st.filter || '').trim().toLowerCase();
  const list = q
    ? items.filter((m) =>
        `${m.name} ${m.realName} ${m.fileName} ${m.description || ''} ${m.version || ''} ${m.slug || ''} ${m.reason || ''} ${(m.profiles || []).join(' ')}`.toLowerCase().includes(q)
      )
    : items;
  let countText = '';
  if (total) {
    if (kind === 'shader') {
      const activeItem = items.find((m) => m.active);
      countText = `Всего ${total} · ${activeItem ? `активен: ${activeItem.name}` : data.shaderEnabled ? 'активный шейдер не найден' : 'шейдеры выключены'}`;
    } else {
      const inGame = items.filter((m) => m.inGame).length;
      countText = `Всего ${total} · в игре ${inGame}`;
    }
    if (q) countText += ` · найдено ${list.length}`;
  }
  const countEl = $(meta.count);
  if (countEl) countEl.textContent = countText;
  if (!list.length) {
    listEl.innerHTML = '';
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = total ? 'Ничего не найдено по фильтру.' : meta.emptyText;
    return;
  }
  emptyEl.classList.add('hidden');
  listEl.innerHTML = list.map((m) => packItemHtml(kind, m, data)).join('');
}

async function loadPacks(kind) {
  try {
    const data = await api.packs.list(kind);
    state.packs[kind].data = data;
  } catch (e) {
    if (!state.packs[kind].data) {
      state.packs[kind].data = { kind, items: [], iris: { installed: true } };
    }
  }
  renderPacks(kind);
  if (kind === 'shader' && !state.shaderBuiltin.info) await loadShaderBuiltin();
}

/* ---------- Встроенный шейдер-пак Kotomarh Shaders ---------- */

function renderShaderBuiltin() {
  const st = state.shaderBuiltin;
  const info = st.info;
  const hint = $('#shaderBuiltinHint');
  const installBtn = $('#btnShaderInstallBuiltin');
  const downloadBtn = $('#btnShaderDownloadBuiltin');
  const installText = $('#btnShaderInstallBuiltinText');
  const downloadText = $('#btnShaderDownloadBuiltinText');
  const unavailable = !info || info.available === false;
  if (hint) {
    if (info && info.available === false) {
      hint.textContent = 'Встроенный шейдер-пак не найден — переустановите лаунчер или обновитесь до новой версии.';
    } else if (info) {
      const kb = info.size ? ' · ' + fmtBytes(info.size) : '';
      const prof = Array.isArray(info.profiles) && info.profiles.length ? ' · профили: ' + info.profiles.join(', ') : '';
      hint.textContent = `Файл: ${info.fileName}${info.version ? ' · v' + info.version : ''}${kb}${prof} · уже встроен в лаунчер`;
    }
  }
  if (installBtn) installBtn.disabled = unavailable || !!st.installBusy;
  if (downloadBtn) downloadBtn.disabled = unavailable || !!st.downloadBusy;
  if (installText) installText.textContent = st.installBusy ? 'Устанавливаю…' : 'Установить и включить';
  if (downloadText) downloadText.textContent = st.downloadBusy ? 'Сохраняю…' : 'Скачать .zip';
}

async function loadShaderBuiltin() {
  try {
    const info = await api.packs.builtinShaderInfo();
    state.shaderBuiltin.info = info;
  } catch (e) {
    state.shaderBuiltin.info = { available: false, error: e.message };
  }
  renderShaderBuiltin();
}

async function installBuiltinShader() {
  const st = state.shaderBuiltin;
  if (st.installBusy) return;
  st.installBusy = true;
  const btn = $('#btnShaderInstallBuiltin');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span><span>Устанавливаю…</span>'; }
  try {
    const res = await api.packs.installBuiltinShader();
    if (!res || !res.ok) {
      const reason = (res && res.report && res.report.reason) || 'Не удалось установить встроенный шейдер-пак';
      toast(reason, 'error', 7500);
    } else {
      const report = res.report || {};
      const name = report.name || 'Kotomarh Shaders';
      const installedNote = report.status === 'unchanged' ? 'уже был установлен' : 'установлен';
      if (res.activated) toast(`Шейдер «${name}» ${installedNote} и включён`, 'success', 5200);
      else toast(`Шейдер «${name}» ${installedNote}, но включить его не удалось${res.activateError ? ': ' + res.activateError : ''}`, 'warn', 8000);
      if (res.iris) {
        if (res.iris.installed) toast(`Iris установлен${res.iris.version ? ': ' + res.iris.version : ''}`, 'success', 4600);
        else if (res.iris.error) toast(`Iris не установлен: ${res.iris.error}`, 'warn', 7500);
        else if (res.iris.enabledNow) toast('Iris был выключен в mods — включён', 'success', 4600);
        if (res.iris.warnings && res.iris.warnings.length) toast(res.iris.warnings.join('\n'), 'warn', 6000);
      }
    }
  } catch (e) {
    toast('Не удалось установить шейдер: ' + (e && e.message ? e.message : e), 'error', 8500);
  } finally {
    st.installBusy = false;
    if (btn && btn.isConnected) btn.innerHTML = old;
    await loadMods();
    await loadPacks('shader');
    renderShaderBuiltin();
    scheduleBoostRefresh();
  }
}

async function downloadBuiltinShader() {
  const st = state.shaderBuiltin;
  if (st.downloadBusy) return;
  const btn = $('#btnShaderDownloadBuiltin');
  if (btn && btn.disabled) return;
  st.downloadBusy = true;
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span><span>Сохраняю…</span>'; }
  try {
    const res = await api.packs.exportBuiltinShader();
    if (res && !res.canceled) {
      toast(`Шейдер-пак сохранён: ${res.path}\nПоложите ${res.fileName || 'Kotomarh Shaders.zip'} в папку shaderpacks своей сборки — или отправьте друзьям.`, 'success', 10000);
    }
  } catch (e) {
    toast('Не удалось скачать шейдер-пак: ' + (e && e.message ? e.message : e), 'error', 8500);
  } finally {
    st.downloadBusy = false;
    if (btn) btn.innerHTML = old;
    renderShaderBuiltin();
  }
}

async function activatePackWithToast(kind, fileName, displayName, verb) {
  try {
    await api.packs.activate(kind, fileName);
    if (kind === 'shader') toast(`Шейдер активирован${verb ? ' (' + verb + ')' : ''}: ${displayName}`, 'success', 3600);
    else toast(`Ресурс-пак включён в игре: ${displayName}`, 'success', 3600);
    return true;
  } catch (e) {
    toast(`${verb === 'импорт' ? 'Добавлен' : 'Установлен'}, но не включён: ${e.message}`, 'warn', 6500);
    return false;
  }
}

let importingPack = false;
async function importPackPaths(kind, paths) {
  if (!paths || !paths.length || importingPack) return null;
  importingPack = true;
  const meta = kind && PACK_META[kind] ? PACK_META[kind] : null;
  const btn = meta ? $(meta.pickBtn) : null;
  const old = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span><span>Добавляю…</span>';
  }
  let res = null;
  try {
    res = await api.packs.importPaths(paths, kind || 'auto');
    const reports = (res && res.reports) || [];
    reportPaths(reports);
    for (const r of reports) if (r.note) toast(r.note, 'info', 4600);
    if (res && res.iris && res.iris.installed) toast(`Iris установлен: ${res.iris.version || ''}`.trim(), 'success', 4200);
    else if (res && res.iris && res.iris.error && reports.some((r) => r.kind === 'shader' && (r.status === 'added' || r.status === 'replaced'))) {
      toast(`Iris не установлен: ${res.iris.error}`, 'warn', 7000);
    }
    for (const r of reports) {
      if ((r.status === 'added' || r.status === 'replaced') && (r.kind === 'shader' || r.kind === 'resourcepack') && r.file) {
        await activatePackWithToast(r.kind, r.file, r.name || r.file, 'импорт');
      }
    }
  } catch (e) {
    toast('Ошибка импорта: ' + e.message, 'error', 7000);
  }
  importingPack = false;
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = old;
  }
  await loadPacks('shader');
  await loadPacks('resourcepack');
  return res;
}

let importingPackUrls = false;
async function importPackUrls(kind, raw) {
  const meta = kind && PACK_META[kind] ? PACK_META[kind] : null;
  const urls = String(raw || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
  if (!urls.length) {
    toast('Вставьте ссылку на шейдер-пак или ресурс-пак', 'warn', 2600);
    return;
  }
  if (importingPackUrls) return;
  importingPackUrls = true;
  const btn = meta ? $(meta.urlBtn) : null;
  const input = meta ? $(meta.urlInput) : null;
  const old = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span><span>Скачивание…</span>';
  }
  try {
    const res = await api.packs.importUrls(urls, kind || 'auto');
    const reports = (res && res.reports) || [];
    reportPaths(reports);
    for (const r of reports) if (r.note) toast(r.note, 'info', 4600);
    if (res && res.iris && res.iris.installed) toast(`Iris установлен: ${res.iris.version || ''}`.trim(), 'success', 4200);
    const okReports = reports.filter((r) => (r.status === 'added' || r.status === 'replaced') && (r.kind === 'shader' || r.kind === 'resourcepack') && r.file);
    for (const r of okReports) {
      await activatePackWithToast(r.kind, r.file, r.name || r.file, 'импорт');
    }
    if (okReports.length && input) input.value = '';
    const lastKind = okReports.length ? okReports[okReports.length - 1].kind : '';
    if (lastKind && PACK_META[lastKind] && state.page !== PACK_META[lastKind].page) navigate(PACK_META[lastKind].page);
  } catch (e) {
    toast(e.message, 'error', 7000);
  }
  importingPackUrls = false;
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = old;
  }
  await loadPacks('shader');
  await loadPacks('resourcepack');
}

function bindPacks(kind) {
  const meta = PACK_META[kind];
  const listEl = $(meta.list);

  on(meta.filter, 'input', (e) => {
    state.packs[kind].filter = e.target.value;
    renderPacks(kind);
  });

  on(meta.pickBtn, 'click', async () => {
    try {
      const paths = await api.packs.pickFiles(kind);
      if (paths.length) await importPackPaths(kind, paths);
    } catch (e) { toast(e.message, 'error'); }
  });

  on(meta.urlBtn, 'click', () => importPackUrls(kind, $(meta.urlInput).value));
  on(meta.urlInput, 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); importPackUrls(kind, e.target.value); }
  });

  on(kind === 'shader' ? '#btnRefreshShaders' : '#btnRefreshPacks', 'click', async () => {
    await loadPacks(kind);
    toast('Список обновлён', 'info', 1800);
  });

  on(listEl, 'change', async (e) => {
    const cb = e.target.closest('input[data-toggle]');
    if (!cb) return;
    const item = cb.closest('.mod-item');
    const file = item.dataset.file;
    cb.disabled = true;
    try {
      const r = await api.packs.toggle(kind, file);
      const nm = file.replace(/\.disabled$/i, '');
      toast(r.enabled ? `${meta.nounCap} включён: ${nm}` : `${meta.nounCap} выключен: ${nm}`, 'info', 2400);
    } catch (err) {
      cb.checked = !cb.checked;
      cb.disabled = false;
      toast(err.message, 'error', 6000);
    }
    await loadPacks(kind);
  });

  on(listEl, 'click', async (e) => {
    const act = e.target.closest('button[data-activate]');
    if (act) {
      const item = act.closest('.mod-item');
      const file = item.dataset.file;
      const m = (packsData(kind).items || []).find((x) => x.fileName === file);
      act.disabled = true;
      try {
        if (act.dataset.activate === 'on') {
          await api.packs.activate(kind, file);
          if (kind === 'shader') toast(`Шейдер активирован: ${m?.name || file}`, 'success', 3600);
          else {
            toast(`Ресурс-пак включён в игре: ${m?.name || file}`, 'success', 3600);
            if (m && m.compat === false) {
              toast('Пак сделан для другой версии игры — Minecraft покажет предупреждение о несовместимости (incompatibleResourcePacks).', 'info', 5600);
            }
          }
        } else {
          await api.packs.deactivate(kind, file);
          if (kind === 'shader') toast('Шейдеры выключены', 'info', 2800);
          else toast(`Ресурс-пак убран из игры: ${m?.name || file}`, 'info', 3200);
        }
      } catch (err) {
        toast(err.message, 'error', 6500);
      }
      await loadPacks(kind);
      return;
    }
    const det = e.target.closest('[data-details]');
    if (det) {
      const item = det.closest('.mod-item');
      const file = item ? item.dataset.file : '';
      const m = (packsData(kind).items || []).find((x) => x.fileName === file);
      openDetails({ kind, fileName: file, projectId: m && m.projectId, slug: m && m.slug });
      return;
    }
    const btn = e.target.closest('button[data-delete]');
    if (!btn) return;
    const item = btn.closest('.mod-item');
    const file = item.dataset.file;
    const m = (packsData(kind).items || []).find((x) => x.fileName === file);
    const okDel = await uiConfirm({
      title: `Удалить ${meta.noun}?`,
      text: `«${m?.name || file}» будет убран из сборки.`,
      note: 'Файл перемещается в корзину — при желании его можно вернуть.',
      confirmText: 'Удалить',
      icon: 'trash',
    });
    if (!okDel) return;
    btn.disabled = true;
    try {
      await api.packs.remove(kind, file);
      toast(`${meta.nounCap} удалён: ${m?.name || file}`, 'info', 2600);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
    await loadPacks(kind);
  });

  if (kind === 'shader') {
    on('#btnShaderInstallBuiltin', 'click', () => installBuiltinShader());
    on('#btnShaderDownloadBuiltin', 'click', () => downloadBuiltinShader());

    on('#btnInstallIris', 'click', async () => {
      const btn = $('#btnInstallIris');
      const old = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>Устанавливаю Iris…</span>';
      try {
        const r = await api.packs.ensureIris();
        if (r.installed || r.already) {
          toast(r.enabledNow ? 'Iris был выключен в mods — включён' : `Iris готов${r.version ? `: ${r.version}` : ''}`, 'success', 4200);
        } else {
          toast('Iris установить не удалось — попробуйте ещё раз', 'warn', 5000);
        }
        if (r.warnings && r.warnings.length) toast(r.warnings.join('\n'), 'warn', 6000);
      } catch (e) {
        toast('Не удалось установить Iris: ' + e.message, 'error', 8000);
      }
      btn.disabled = false;
      btn.innerHTML = old;
      await loadMods();
      await loadPacks('shader');
      scheduleBoostRefresh();
    });
  }
}

/* ---------- Многопоток ---------- */

const bpRows = new Map();

function compHtml(item) {
  let cls = '';
  let badge = '';
  let right = '';
  const reason = item.unavailableReason || item.latestError || '';
  const own = item.isOwn ? '<span class="badge cyan">Наш мод</span>' : '';
  if (item.installed && item.state === 'update') {
    cls = 'update';
    right = `<div class="comp-ver" title="Установлено: ${esc(item.installed.version || '')}">→ ${esc(item.latest?.version || '')}</div>`;
    badge = '<span class="badge warn">Обновить</span>';
  } else if (item.installed && item.state === 'repair') {
    cls = 'update';
    right = `<div class="comp-ver" title="Установлено: ${esc(item.installed.version || '')}">${esc(item.installed.version || '')} → ${esc(item.latest?.version || '')}</div>`;
    badge = `<span class="badge warn" title="${esc(item.installed.brokenReason || '')}">Заменить</span>`;
  } else if (item.installed && item.state === 'broken') {
    cls = 'error';
    right = `<div class="comp-ver" title="${esc(item.installed.brokenReason || '')}">${esc(item.installed.version || '')}</div>`;
    badge = `<span class="badge err" title="${esc(item.installed.brokenReason || '')}">Не подходит</span>`;
  } else if (item.installed) {
    cls = 'ok';
    right = `<div class="comp-ver" title="${esc(item.installed.fileName || '')}">${esc(item.installed.version || '')}</div>`;
    badge = item.isOwn ? '<span class="badge ok">Установлен</span>' : '<span class="badge ok" title="Версия не обновляется автоматически">Установлен · закреплён</span>';
  } else if (!item.available || item.state === 'unavailable') {
    cls = 'error';
    const noVer = /^У мода нет версии/.test(reason);
    right = `<div class="comp-ver" title="${esc(reason)}">—</div>`;
    badge = `<span class="badge err" title="${esc(reason)}">${noVer ? 'Нет версии' : 'Недоступно'}</span>`;
  } else {
    right = `<div class="comp-ver">${esc(item.latest?.version || '')}</div>`;
    badge = '<span class="badge cyan">Будет установлен</span>';
  }
  return `<div class="comp" data-comp="${esc(item.key)}">
    <span class="comp-dot ${cls}"></span>
    <div class="comp-info"><b>${esc(item.title)}</b><span>${esc(item.why)}</span></div>
    <div class="comp-right">${own}${right}${badge}</div>
  </div>`;
}

function backupHtml(b) {
  const parts = [];
  if (b.added && b.added.length) parts.push(`добавлено: ${b.added.join(', ')}`);
  if (b.updated && b.updated.length) parts.push(`обновлено: ${b.updated.join(', ')}`);
  if (b.errors && b.errors.length) parts.push(`ошибок: ${b.errors.length}`);
  const info = `${parts.join(' · ') || 'файлы не менялись'}${b.threads ? ` · потоков: ${b.threads}` : ''}`;
  const right = b.rolledBackAt
    ? '<span class="badge">Откатан</span>'
    : `<button class="btn btn-ghost btn-sm" data-rollback="${esc(b.id)}">${icon('back')}<span>Откатить</span></button>`;
  return `<div class="backup-row">
    <div class="backup-info"><b>${esc(fmtStamp(b.createdLabel || b.id.replace(/^boost-/, '')))}</b><span>${esc(info)}</span></div>
    ${right}
  </div>`;
}

function setBoostButtons() {
  const st = state.boost;
  const applyBtn = $('#btnBoostApply');
  if (state.boostApplying) {
    applyBtn.disabled = true;
    applyBtn.innerHTML = `<span class="spinner dark"></span><span>Настраиваю…</span>`;
  } else {
    applyBtn.disabled = false;
    const label = st && st.enabled ? 'Проверить и дополнить' : 'Включить многопоток';
    applyBtn.innerHTML = `${icon('zap', 'ic fill')}<span id="btnBoostApplyText">${esc(label)}</span>`;
  }
  const roll = $('#btnBoostRollback');
  const active = st ? (st.backups || []).find((b) => !b.rolledBackAt) : null;
  roll.classList.toggle('hidden', !active);
  if (state.boostRollingBack) {
    roll.disabled = true;
    roll.innerHTML = `<span class="spinner"></span><span>Откатываю…</span>`;
  } else {
    roll.disabled = false;
    roll.innerHTML = `${icon('back')}<span>Откатить изменения</span>`;
  }
}

function renderBoost() {
  const st = state.boost;
  if (!st) return;
  const manual = !!(state.info && state.info.settings.boostThreads);
  const cores = st.cpu.physical && st.cpu.physical * 2 === st.cpu.logical ? ` (${st.cpu.physical} ядер / ${st.cpu.logical} потоков)` : ` (${st.cpu.logical} потоков)`;
  const threadsText = `Kotomarh Multithread получит <b>${st.threads} рабочих потоков</b>${manual ? ' (выбрано вручную)' : ' (авто: половина потоков CPU)'}`;
  $('#boostCpu').innerHTML = `${icon('cpu')}<span><b>${esc(st.cpu.model)}</b>${cores} → ${threadsText}</span>`;
  const un = $('#boostUnavailable');
  if (un) {
    if (st.legacyC2me) {
      un.classList.remove('hidden');
      un.classList.add('info');
      un.innerHTML = `${icon('info')}<span><b>В сборке остался старый C2ME.</b> Он больше не входит в «Многопоток»: наш мод заменяет его и работает для любой версии. C2ME можно удалить на вкладке «Моды».</span>`;
    } else {
      un.classList.add('hidden');
      un.classList.remove('info');
      un.innerHTML = '';
    }
  }
  $('#boostRing').classList.toggle('on', !!st.enabled);
  $('#boostRingState').textContent = st.enabled ? 'Вкл' : 'Выкл';
  $('#boostTitle').textContent = st.enabled ? `Многопоток включён · ${st.threads} потоков` : 'Kotomarh Multithread';
  const target = st.target && st.target.loader && st.target.loader !== '?'
    ? ` · ${st.target.loader}${st.target.mcVersion && st.target.mcVersion !== '?' ? ' ' + st.target.mcVersion : ''}`
    : '';
  $('#boostInstalledLabel').textContent = st.total
    ? `Установлено ${st.installedCount} из ${st.total}${target}${st.unavailableCount ? ` · пропущено для сборки: ${st.unavailableCount}` : ''}`
    : 'Для этой сборки нет подходящих компонентов';
  $('#boostComponents').innerHTML = st.items.map(compHtml).join('');
  const backups = st.backups || [];
  $('#boostBackups').innerHTML = backups.length
    ? backups.map(backupHtml).join('')
    : '<div class="muted" style="padding:6px 2px">Пока нет бэкапов многопотока. Перед первым применением лаунчер сам сохранит заменяемые файлы и настройки нашего мода в папку launcher-backups.</div>';
  setBoostButtons();
  renderHomeBoost();
}

async function refreshBoost() {
  if (state.boostRefreshing) {
    state.boostRefreshAgain = true;
    return;
  }
  state.boostRefreshing = true;
  try {
    const st = await api.boost.status();
    state.boost = st;
    renderBoost();
  } catch (e) {
    if (!state.boost) {
      const badge = $('#homeBoostBadge');
      if (badge) { badge.textContent = 'Не удалось проверить'; badge.className = 'badge warn'; }
      if (state.page === 'boost') toast(`Не удалось проверить многопоток: ${e.message}`, 'error', 6000);
    }
  } finally {
    state.boostRefreshing = false;
    if (state.boostRefreshAgain) {
      state.boostRefreshAgain = false;
      refreshBoost();
    }
  }
}

const scheduleBoostRefresh = debounce(() => refreshBoost(), 1500);

function handleBoostProgress(p) {
  if (!p) return;
  const card = $('#boostProgressCard');
  const listEl = $('#boostProgressList');
  if (!card) return;
  card.classList.remove('hidden');
  const setPct = (v) => {
    if (typeof v !== 'number') return;
    const val = Math.max(0, Math.min(100, v));
    $('#boostProgressFill').style.width = `${val}%`;
    $('#boostProgressPercent').textContent = `${Math.round(val)}%`;
  };
  if (p.stage === 'start') {
    $('#boostProgressTitle').textContent = p.text || 'Подготовка…';
    setPct(0);
  } else if (p.stage === 'rollback') {
    $('#boostProgressTitle').textContent = p.text || 'Откат изменений…';
    bpRows.clear();
    listEl.innerHTML = '';
    setPct(p.percent);
  } else if (p.stage === 'config') {
    $('#boostProgressTitle').textContent = p.text || 'Установка Kotomarh Multithread…';
    setPct(p.percent);
  } else if (p.stage === 'verify') {
    $('#boostProgressTitle').textContent = p.text || 'Тихая проверка запуска игры…';
    setPct(p.percent);
    let row = bpRows.get('verify');
    if (!row) {
      row = document.createElement('div');
      row.className = 'bp-row';
      listEl.appendChild(row);
      bpRows.set('verify', row);
    }
    row.innerHTML = `<span class="spinner"></span><span>${esc(p.text || 'Проверка запуска…')}</span>`;
  } else if (p.stage === 'done') {
    setPct(100);
  } else if (p.stage === 'item') {
    setPct(p.percent);
    let row = bpRows.get(p.key);
    if (!row) {
      row = document.createElement('div');
      row.className = 'bp-row';
      listEl.appendChild(row);
      bpRows.set(p.key, row);
    }
    row.className = 'bp-row ' + (p.status === 'ok' ? 'ok' : p.status === 'error' ? 'error' : '');
    const ic = p.status === 'working'
      ? '<span class="spinner"></span>'
      : icon(p.status === 'ok' ? 'check' : p.status === 'error' ? 'x' : 'info');
    row.innerHTML = `${ic}<span>${esc(p.text || '')}</span>`;
  }
}

async function applyBoost() {
  if (state.boostApplying || state.boostRollingBack) return;
  state.boostApplying = true;
  setBoostButtons();
  bpRows.clear();
  $('#boostProgressCard').classList.remove('hidden');
  $('#boostProgressTitle').textContent = 'Настройка многопотока…';
  $('#boostProgressPercent').textContent = '0%';
  $('#boostProgressFill').style.width = '0%';
  $('#boostProgressList').innerHTML = '';
  try {
    const r = await api.boost.apply();
    $('#boostProgressFill').style.width = '100%';
    $('#boostProgressPercent').textContent = '100%';
    if (r && r.ok === false) {
      $('#boostProgressTitle').textContent = r.rolledBack
        ? 'Игра не запустилась — изменения откачены'
        : 'Игра не запустилась с новыми модами';
      const why = (r.verify && r.verify.reason) || 'проверка запуска не пройдена';
      if (r.rolledBack) {
        toast(`Тихая проверка запуска не прошла — изменения откачены, сборка осталась как была.\n${why}`, 'error', 10000);
      } else {
        toast(`Тихая проверка запуска не прошла, но откатить автоматически не удалось.\n${why}`, 'error', 10000);
      }
    } else {
      const parts = [];
      if (r.agent && r.agent.ok) parts.push(r.agent.updated ? 'мод многопотока обновлён' : 'мод многопотока включён');
      if (r.added.length) parts.push(`установлено ${r.added.length}`);
      if (r.updated.length) parts.push(`заменено ${r.updated.length}`);
      if (r.skipped.length) parts.push(`оставлено без изменений ${r.skipped.length}`);
      if (r.unavailable && r.unavailable.length) parts.push(`недоступно ${r.unavailable.length}`);
      if (r.errors.length) parts.push(`ошибок ${r.errors.length}`);
      if (r.verify && r.verify.attempted && r.verify.ok) parts.push('проверка запуска пройдена');
      if (r.verify && r.verify.skipped) parts.push('проверка запуска пропущена');
      $('#boostProgressTitle').textContent = `Готово: ${parts.join(', ') || 'без изменений'}`;
      if (r.errors.length) toast(`Многопоток настроен, но не всё гладко:\n${r.errors.join('\n')}`, 'warn', 8000);
      else if (r.unavailable && r.unavailable.length) toast(`Многопоток включён: Kotomarh Multithread · ${r.threads} потоков. Недоступно для этой сборки: ${r.unavailable.length} — пропущено.`, 'success', 5200);
      else if ((r.agent && (r.agent.added || r.agent.updated)) || r.added.length || r.updated.length) toast(`Многопоток включён: Kotomarh Multithread · ${r.threads} потоков`, 'success', 4600);
      else toast(`Всё уже установлено — Kotomarh Multithread на ${r.threads} потоков`, 'success', 3600);
      if (r.verify && r.verify.attempted && r.verify.ok === false && r.errors && r.errors.length) {
        // ошибки уже показаны в тосте выше
      }
    }
  } catch (e) {
    $('#boostProgressTitle').textContent = 'Не удалось настроить многопоток';
    toast(e.message, 'error', 8000);
  }
  state.boostApplying = false;
  await refreshBoost();
  await loadMods();
  setBoostButtons();
}

async function doRollback(id) {
  if (state.boostRollingBack || state.boostApplying) return;
  const okRollback = await uiConfirm({
    title: 'Откатить изменения многопотока?',
    text: 'Наш мод многопотока будет выключен, добавленные оптимизации удалены, заменённые — восстановлены.',
    note: 'Настройки игры и мира не затрагиваются.',
    confirmText: 'Откатить',
    icon: 'refresh',
  });
  if (!okRollback) return;
  state.boostRollingBack = true;
  setBoostButtons();
  bpRows.clear();
  $('#boostProgressCard').classList.remove('hidden');
  $('#boostProgressList').innerHTML = '';
  $('#boostProgressTitle').textContent = 'Откат изменений…';
  $('#boostProgressFill').style.width = '0%';
  $('#boostProgressPercent').textContent = '0%';
  try {
    const r = await api.boost.rollback(id);
    const parts = [];
    if (r.agentRestored) parts.push('наш мод возвращён как было');
    if (r.removed.length) parts.push(`удалено: ${r.removed.length}`);
    if (r.restored.length) parts.push(`восстановлено: ${r.restored.length}`);
    $('#boostProgressTitle').textContent = `Откат выполнен${parts.length ? ' · ' + parts.join(', ') : ''}`;
    $('#boostProgressFill').style.width = '100%';
    $('#boostProgressPercent').textContent = '100%';
    toast('Изменения многопотока отменены', 'success', 3600);
  } catch (e) {
    $('#boostProgressTitle').textContent = 'Откат не удался';
    toast(e.message, 'error', 7500);
  }
  state.boostRollingBack = false;
  await refreshBoost();
  await loadMods();
  setBoostButtons();
}

function bindBoost() {
  on('#btnBoostApply', 'click', () => applyBoost());
  on('#btnBoostRollback', 'click', () => {
    const active = state.boost ? (state.boost.backups || []).find((b) => !b.rolledBackAt) : null;
    if (active) doRollback(active.id);
  });
  on('#boostBackups', 'click', (e) => {
    const btn = e.target.closest('button[data-rollback]');
    if (btn) doRollback(btn.dataset.rollback);
  });
  on('#btnHomeBoost', 'click', () => navigate('boost'));
  on('#btnHomeAi', 'click', () => navigate('ai'));
  on('#btnFpsApply', 'click', () => applyFpsPreset());
  on('#btnFpsRollback', 'click', () => {
    const active = state.fps ? (state.fps.backups || []).find((b) => !b.rolledBackAt) : null;
    if (active) rollbackFpsPreset(active.id);
  });
  on('#fpsBackups', 'click', (e) => {
    const btn = e.target.closest('button[data-fps-rollback]');
    if (btn) rollbackFpsPreset(btn.dataset.fpsRollback);
  });
}

/* ---------- FPS-пресет под частоту монитора ---------- */

async function refreshFps() {
  try {
    state.fps = await api.boost.fpsStatus();
  } catch (e) {
    state.fps = null;
    toast('Не удалось проверить настройки FPS: ' + e.message, 'error', 5000);
  }
  renderFps();
}

function fpsCell(label, value, tone) {
  return `<div class="fps-cell${tone ? ' ' + tone : ''}"><span class="fps-cell-label">${esc(label)}</span><b class="fps-cell-value">${esc(value)}</b></div>`;
}

function renderFps() {
  const st = state.fps;
  const badge = $('#fpsBadge');
  const grid = $('#fpsStatus');
  const backupsEl = $('#fpsBackups');
  const applyBtn = $('#btnFpsApply');
  const rollBtn = $('#btnFpsRollback');
  if (!badge || !grid) return;
  const target = st && Number(st.target) > 0 ? Number(st.target) : 0;
  const fpsTitle = $('#fpsTitle');
  const fpsDesc = $('#fpsDesc');
  const fpsBtnText = $('#btnFpsApplyText');
  if (target) {
    if (fpsTitle) fpsTitle.textContent = `Пресет ${target} Гц`;
    if (fpsDesc) fpsDesc.textContent = `Поднимает целевой FPS до ${target} (частота вашего монитора), отключает vsync и слегка снижает дистанцию симуляции и сущностей. Дальность прорисовки не повышается. Упор обычно в главный поток CPU (тик мира), поэтому ${target} FPS не гарантированы.`;
    if (fpsBtnText) fpsBtnText.textContent = `Применить пресет ${target} Гц`;
  } else {
    if (fpsTitle) fpsTitle.textContent = 'Пресет FPS под ваш монитор';
    if (fpsDesc) fpsDesc.textContent = 'Поднимает целевой FPS до частоты вашего монитора, отключает vsync и слегка снижает дистанцию симуляции и сущностей. Дальность прорисовки не повышается. Упор обычно в главный поток CPU (тик мира), поэтому максимальный FPS не гарантирован.';
    if (fpsBtnText) fpsBtnText.textContent = 'Применить пресет FPS';
  }
  badge.className = 'badge';
  backupsEl.innerHTML = '';
  if (!st || !st.exists) {
    badge.textContent = 'нет options.txt';
    badge.classList.add('warn');
    grid.innerHTML = '<div class="fps-empty">Файл <code>options.txt</code> не найден. Запустите игру хотя бы один раз, чтобы она создала настройки, затем вернитесь сюда.</div>';
    applyBtn.disabled = true;
    rollBtn.classList.add('hidden');
    return;
  }
  if (st.presetActive) {
    badge.textContent = 'пресет активен';
    badge.classList.add('ok');
  } else {
    badge.textContent = 'не применён';
  }
  const simVal = st.simulationDistance == null ? '—' : String(st.simulationDistance);
  const entVal = st.entityDistanceScaling == null ? '—' : String(st.entityDistanceScaling);
  const rdVal = st.renderDistance == null ? '—' : String(st.renderDistance);
  const cells = [
    fpsCell('Лимит FPS (maxFps)', st.maxFps == null ? '—' : String(st.maxFps), st.maxFps === st.target ? 'ok' : ''),
    fpsCell('VSync', st.vsync ? 'вкл' : 'выкл', st.vsync ? '' : 'ok'),
    fpsCell('Цель FPS-оптимизатора', st.targetFps == null ? '—' : String(st.targetFps), st.targetFps >= st.target ? 'ok' : ''),
    fpsCell('FPS-оптимизатор', st.optimizerEnabled == null ? 'нет файла' : st.optimizerEnabled ? 'вкл' : 'выкл', st.optimizerEnabled ? 'ok' : ''),
    fpsCell('Дальность симуляции', simVal, st.simulationDistance != null && st.simulationDistance <= 6 ? 'ok' : ''),
    fpsCell('Дальность сущностей', entVal, st.entityDistanceScaling != null && st.entityDistanceScaling <= 0.75 ? 'ok' : ''),
    fpsCell('Дальность прорисовки', rdVal, ''),
  ];
  grid.innerHTML = cells.join('');
  applyBtn.disabled = state.fpsBusy;
  applyBtn.classList.toggle('hidden', !!st.presetActive);
  const active = (st.backups || []).find((b) => !b.rolledBackAt);
  rollBtn.classList.toggle('hidden', !active);
  rollBtn.disabled = state.fpsBusy;
  if (active) {
    backupsEl.innerHTML = `<div class="fps-backup-row"><span>Резервная копия от ${esc(fmtStamp(active.id.replace(/^fps-/, '')))} — откат вернёт прежние <code>options.txt</code> и <code>createfpsoptimizer-client.toml</code></span><button class="btn btn-ghost btn-sm" data-fps-rollback="${esc(active.id)}">${icon('back')}Откатить</button></div>`;
  }
}

async function applyFpsPreset() {
  if (state.fpsBusy) return;
  state.fpsBusy = true;
  renderFps();
  try {
    const res = await api.boost.fpsApply();
    state.fps = res.status;
    const targetLabel = `Пресет ${(res.status && res.status.target) || 60} Гц`;
    const changes = (res.changes || []).map((c) => `${c.label}: ${c.from} → ${c.to}`);
    const tchanges = (res.tomlChanges || []).map((c) => `${c.key}: ${c.from} → ${c.to}`);
    const all = changes.concat(tchanges);
    if (all.length) toast(`${targetLabel} применён:\n` + all.join('\n'), 'success', 6500);
    else toast(`${targetLabel} уже применён — менять нечего`, 'info', 3500);
    if (all.length) toast('Настройки вступят в силу после перезапуска игры. Реальный FPS проверяйте в игре (F3).', 'info', 6000);
  } catch (e) {
    toast('Не удалось применить пресет: ' + e.message, 'error', 8000);
  }
  state.fpsBusy = false;
  if (!state.fps) await refreshFps();
  else renderFps();
}

async function rollbackFpsPreset(id) {
  if (state.fpsBusy) return;
  state.fpsBusy = true;
  renderFps();
  try {
    const res = await api.boost.fpsRollback(id);
    state.fps = res.status;
    toast('Настройки FPS возвращены к прежним значениям', 'success', 4200);
  } catch (e) {
    toast('Не удалось откатить пресет: ' + e.message, 'error', 8000);
    if (state.fps) renderFps();
  }
  state.fpsBusy = false;
  if (!state.fps) await refreshFps();
  else renderFps();
}

/* ---------- ИИ-помощник ---------- */

function aiSuggestions() {
  const target = buildLabel(false) || 'Minecraft';
  return [
    'Проверь логи и краш-репорты — всё ли в порядке?',
    'Почему сборка может лагать? Посмотри конфиги и внеси правки',
    `Подбери и установи мод на миникарту для ${target}`,
    'Расскажи, какие моды стоят в сборке и что они делают',
  ];
}

function welcomeHtml() {
  const nick = (state.info && state.info.settings.nickname) || 'игрок';
  const build = buildLabel(false) || 'Minecraft';
  return `<div class="msg assistant">
    <div class="msg-avatar">${icon('sparkles')}</div>
    <div class="msg-body"><div class="bubble">
      <p>Привет, ${esc(nick)}! Я ИИ-помощник твоей сборки <b>${esc(build)}</b>.</p>
      <p>Могу починить краш по логам, поправить конфиги, включить, выключить или установить моды, объяснить, что происходит в сборке. Просто напиши, что нужно сделать — я реально изменю файлы.</p>
      <p class="muted" style="font-size:12.5px">Перед первым изменением автоматически создам резервную копию модов и конфигов в папке <code>launcher-backups</code>.</p>
      <div class="suggestions">${aiSuggestions().map((s) => `<button class="sugg" data-sugg="${esc(s)}">${esc(s)}</button>`).join('')}</div>
    </div></div>
  </div>`;
}

function msgHtml(m) {
  if (m.role === 'user') {
    const ch = ((state.info && state.info.settings.nickname) || 'Я').trim().charAt(0).toUpperCase() || 'Я';
    return `<div class="msg user">
      <div class="msg-avatar">${esc(ch)}</div>
      <div class="msg-body"><div class="bubble">${esc(m.text).replace(/\n/g, '<br>')}</div></div>
    </div>`;
  }
  const isStream = !!m.streaming;
  let bubbleInner;
  if (isStream) {
    bubbleInner = m.text ? renderMarkdown(m.text) : '<span class="typing"><i></i><i></i><i></i></span>';
  } else {
    bubbleInner = renderMarkdown(m.text || '');
  }
  const notices = `<div class="msg-notices">${(m.notices || []).map((n) => `<div class="msg-notice">${esc(n)}</div>`).join('')}</div>`;
  let status = '';
  if (isStream) {
    const label = [m.status, m.tool ? `Инструмент: ${m.tool}` : ''].filter(Boolean).join(' · ') || 'Думаю…';
    status = `<div class="msg-status"><span class="spinner"></span><span>${esc(label)}</span></div>`;
  } else if (m.backup) {
    status = `<div class="msg-status">${icon('archive')}<span>Бэкап: ${esc(m.backup)}</span></div>`;
  }
  return `<div class="msg assistant${isStream ? ' stream' : ''}" data-id="${esc(m.id || '')}">
    <div class="msg-avatar">${icon('sparkles')}</div>
    <div class="msg-body">
      <div class="bubble" data-bubble>${bubbleInner}</div>
      ${notices}
      ${status}
    </div>
  </div>`;
}

function renderChat() {
  const root = $('#chatMessages');
  const msgs = state.ai.messages;
  if (!msgs.length) {
    root.innerHTML = welcomeHtml();
    return;
  }
  root.innerHTML = msgs.map(msgHtml).join('');
  scrollChat(true);
}

function scrollChat(force) {
  const root = $('#chatMessages');
  if (!root) return;
  const near = root.scrollHeight - root.scrollTop - root.clientHeight < 160;
  if (force || near) root.scrollTop = root.scrollHeight;
}

function updateStreamUi() {
  const s = state.ai.stream;
  if (!s) return;
  const root = $('#chatMessages');
  const node = root.querySelector('.msg.stream');
  if (!node) {
    renderChat();
    return;
  }
  const bubble = node.querySelector('[data-bubble]');
  if (bubble) {
    bubble.innerHTML = s.text ? renderMarkdown(s.text) : '<span class="typing"><i></i><i></i><i></i></span>';
  }
  const st = node.querySelector('.msg-status');
  if (st) {
    const label = [s.status, s.tool ? `Инструмент: ${s.tool}` : ''].filter(Boolean).join(' · ') || 'Думаю…';
    st.innerHTML = `<span class="spinner"></span><span>${esc(label)}</span>`;
  }
  const notices = node.querySelector('.msg-notices');
  if (notices) {
    notices.innerHTML = (s.notices || []).map((n) => `<div class="msg-notice">${esc(n)}</div>`).join('');
  }
  scrollChat(false);
}

function setAiBusy(busy) {
  state.ai.busy = busy;
  const btn = $('#btnAiSend');
  if (!btn) return;
  btn.classList.toggle('stop', busy);
  btn.title = busy ? 'Остановить' : 'Отправить';
  btn.innerHTML = icon(busy ? 'stop' : 'send', busy ? 'ic fill' : 'ic');
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(150, el.scrollHeight) + 'px';
}

async function loadAiHistory() {
  try {
    const h = await api.ai.history();
    state.ai.messages = h.messages || [];
    state.ai.busy = !!h.busy;
    state.ai.stream = null;
  } catch {
    state.ai.messages = [];
  }
  setAiBusy(state.ai.busy);
  renderChat();
}

async function sendAi(rawText) {
  const text = String(rawText ?? '').trim();
  const a = state.ai;
  if (!text || a.busy) return;
  // Без OpenCode нейросеть не работает: предлагаем скачать его, текст запроса не теряем.
  if (!opencodeInfo().cli) {
    let st = null;
    try { st = await api.ai.openCodeStatus(); } catch {}
    if (st && st.installed) {
      try { await refreshInfo(); } catch {}
    } else {
      if (st) {
        try {
          if (!state.info.ai) state.info.ai = {};
          state.info.ai.cli = '';
          state.info.ai.setup = st;
        } catch {}
      }
      renderOpenCodeUi();
      const box = $('#aiSetup');
      if (box) {
        box.classList.remove('flash');
        void box.offsetWidth;
        box.classList.add('flash');
      }
      toast('Сначала скачайте OpenCode — без него нейросеть не работает', 'warn', 5500);
      return;
    }
  }
  const input = $('#aiInput');
  a.busy = true;
  setAiBusy(true);
  const userMsg = { id: 'u-local-' + Date.now(), role: 'user', text, ts: Date.now() };
  const streamMsg = { id: 'stream', role: 'assistant', text: '', streaming: true, notices: [], status: 'Думаю…', tool: '' };
  a.stream = streamMsg;
  a.blocks = new Map();
  a.messages.push(userMsg, streamMsg);
  input.value = '';
  autoGrow(input);
  renderChat();
  scrollChat(true);
  try {
    await api.ai.send(text);
  } catch (e) {
    toast(e.message, 'error', 8000);
  }
  // Если событие done почему-то не пришло — синхронизируемся с историей в main
  if (a.busy) {
    a.busy = false;
    a.stream = null;
    setAiBusy(false);
    try {
      const h = await api.ai.history();
      a.messages = h.messages || [];
    } catch {}
    renderChat();
  }
}

async function handleAiEvent(evt) {
  if (!evt) return;
  const a = state.ai;
  if (evt.type === 'start') {
    a.busy = true;
    a.blocks = new Map();
    let s = a.messages.find((m) => m.streaming);
    if (!s) {
      s = { id: 'stream', role: 'assistant', text: '', streaming: true, notices: [], status: 'Думаю…', tool: '' };
      a.messages.push(s);
      renderChat();
    }
    a.stream = s;
    setAiBusy(true);
  } else if (evt.type === 'status') {
    if (!a.stream) return;
    a.stream.status = evt.text || a.stream.status;
    updateStreamUi();
  } else if (evt.type === 'text') {
    if (!a.stream) return;
    a.blocks.set(evt.id || 'main', evt.text || '');
    a.stream.text = Array.from(a.blocks.values()).filter(Boolean).join('\n\n').trim();
    a.stream.status = 'Пишет ответ…';
    updateStreamUi();
  } else if (evt.type === 'tool') {
    if (!a.stream) return;
    a.stream.tool = evt.name || 'инструмент';
    a.stream.status = evt.status === 'completed' || evt.status === 'done' || evt.status === 'error'
      ? 'Продолжаю…'
      : 'Работаю с файлами…';
    updateStreamUi();
  } else if (evt.type === 'notice') {
    if (!a.stream) return;
    a.stream.notices.push(evt.text || 'Ошибка ИИ');
    updateStreamUi();
  } else if (evt.type === 'done') {
    a.busy = false;
    a.stream = null;
    setAiBusy(false);
    try {
      const h = await api.ai.history();
      a.messages = h.messages || [];
    } catch {}
    renderChat();
  }
}

function bindAi() {
  const input = $('#aiInput');
  on(input, 'input', () => autoGrow(input));
  on(input, 'keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!state.ai.busy) sendAi(input.value);
    }
  });
  on('#btnAiSend', 'click', () => {
    if (state.ai.busy) {
      api.ai.stop().catch(() => {});
      return;
    }
    sendAi(input.value);
  });
  on('#chatMessages', 'click', (e) => {
    const s = e.target.closest('.sugg');
    if (!s || state.ai.busy) return;
    sendAi(s.dataset.sugg);
  });
  on('#btnAiNew', 'click', async () => {
    if (state.ai.busy) {
      const okStop = await uiConfirm({
        title: 'ИИ ещё отвечает',
        text: 'Остановить текущий ответ и начать новый чат?',
        confirmText: 'Остановить и начать',
        danger: false,
        icon: 'sparkles',
      });
      if (!okStop) return;
    } else if (state.ai.messages.length) {
      const okNew = await uiConfirm({
        title: 'Начать новый чат?',
        text: 'История переписки очистится. Файлы сборки не тронутся.',
        confirmText: 'Новый чат',
        danger: false,
        icon: 'sparkles',
      });
      if (!okNew) return;
    }
    try {
      const h = await api.ai.newChat();
      state.ai.messages = h.messages || [];
      state.ai.busy = false;
      state.ai.stream = null;
      setAiBusy(false);
      renderChat();
      input.focus();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
}

/* ---------- OpenCode: загрузчик нейросети для ИИ-помощника ---------- */

const OPENCODE_SUBTITLE_OK = 'Правит сборку словами: моды, шейдеры, ресурс-паки, конфиги';

function opencodeInfo() {
  const a = (state.info && state.info.ai) || {};
  const s = a.setup || {};
  return {
    cli: a.cli || '',
    setup: {
      installed: !!(a.cli || s.installed),
      path: a.cli || s.path || '',
      busy: !!s.busy,
      promptDone: !!s.promptDone,
      dir: s.dir || '',
    },
  };
}

function opencodeMb(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 10485760) return Math.round(n / 1048576) + ' МБ';
  return (n / 1048576).toFixed(1).replace('.', ',') + ' МБ';
}

function opencodeProgressText(p) {
  if (!p) return 'Подготовка…';
  if (p.stage === 'download') {
    const dl = Number(p.downloaded) || 0;
    const tot = Number(p.total) || 0;
    if (tot > 0 && dl > 0) return `Скачиваю OpenCode… ${opencodeMb(dl)} из ${opencodeMb(tot)}`;
    if (dl > 0) return `Скачиваю OpenCode… ${opencodeMb(dl)}`;
    return p.text || 'Скачиваю OpenCode…';
  }
  return p.text || 'Устанавливаю OpenCode…';
}

/** Обновляет подзаголовок ИИ-чата, баннер на странице ИИ и стартовую модалку OpenCode. */
function renderOpenCodeUi() {
  const { cli } = opencodeInfo();
  const oc = state.opencode;
  const installed = !!cli;
  const busy = !!oc.busy;
  const prog = oc.progress || null;
  const pct = prog ? Math.max(0, Math.min(100, Math.round(Number(prog.percent) || 0))) : 0;
  const text = busy ? opencodeProgressText(prog) : '';
  const btnLabel = busy
    ? (pct >= 88 ? 'Устанавливаю…' : (pct > 0 ? `Скачиваю… ${pct}%` : 'Скачиваю…'))
    : (oc.error ? 'Повторить' : 'Скачать OpenCode');

  const sub = $('#aiSubtitle');
  if (sub) {
    sub.textContent = installed ? OPENCODE_SUBTITLE_OK : 'Нейросеть не подключена — нужен OpenCode';
    sub.classList.toggle('ai-off', !installed);
  }

  // Баннер на странице ИИ-помощника
  const box = $('#aiSetup');
  if (box) {
    box.classList.toggle('hidden', installed);
    box.classList.toggle('busy', busy);
    const btn = $('#btnAiDownloadOpenCode');
    const btnText = $('#btnAiDownloadOpenCodeText');
    if (btn) btn.disabled = busy;
    if (btnText) btnText.textContent = btnLabel;
    const pWrap = $('#aiSetupProgress');
    if (pWrap) pWrap.classList.toggle('hidden', !busy);
    const fill = $('#aiSetupFill');
    if (fill) fill.style.width = pct + '%';
    const pt = $('#aiSetupProgressText');
    if (pt) pt.textContent = text;
    const err = $('#aiSetupError');
    if (err) {
      err.textContent = (!busy && oc.error) ? oc.error : '';
      err.classList.toggle('hidden', busy || !oc.error);
    }
  }

  // Модалка стартового предложения
  const skip = $('#opencodeSkip');
  const install = $('#opencodeInstall');
  const installText = $('#opencodeInstallText');
  const mProg = $('#opencodeProgress');
  const mFill = $('#opencodeFill');
  const mText = $('#opencodeProgressText');
  const mPct = $('#opencodeProgressPercent');
  const mErr = $('#opencodeError');
  if (skip) skip.disabled = busy;
  if (install) install.disabled = busy;
  if (installText) installText.textContent = busy ? (pct >= 88 ? 'Устанавливаю…' : 'Скачиваю…') : (oc.error ? 'Повторить' : 'Скачать OpenCode');
  if (mProg) mProg.classList.toggle('hidden', !busy);
  if (mFill) mFill.style.width = pct + '%';
  if (mText) mText.textContent = text || 'Скачиваю OpenCode…';
  if (mPct) mPct.textContent = pct + '%';
  if (mErr) {
    mErr.textContent = (!busy && oc.error) ? oc.error : '';
    mErr.classList.toggle('hidden', busy || !oc.error);
  }

  const modal = $('#opencodeModal');
  if (modal) modal.classList.toggle('hidden', !oc.modalOpen);
}

function closeOpenCodeModal() {
  state.opencode.modalOpen = false;
  const modal = $('#opencodeModal');
  if (modal) modal.classList.add('hidden');
}

function openOpenCodeModal() {
  const oc = state.opencode;
  if (oc.busy) return;
  oc.error = '';
  oc.progress = null;
  oc.modalOpen = true;
  renderOpenCodeUi();
  setTimeout(() => { try { $('#opencodeInstall').focus(); } catch {} }, 50);
}

/** Стартовый вопрос про OpenCode: только если CLI не найден и пользователь ещё не отказался. */
function maybeShowOpenCodePrompt() {
  const { cli, setup } = opencodeInfo();
  const oc = state.opencode;
  if (cli || oc.prompted || oc.busy) return;
  if (setup.promptDone) return;
  oc.prompted = true;
  openOpenCodeModal();
}

/** «Не нужно»: сохраняем отказ навсегда, больше вопрос не показываем (кнопка на странице ИИ остаётся). */
async function skipOpenCodePrompt() {
  const oc = state.opencode;
  if (oc.busy) return;
  closeOpenCodeModal();
  try {
    const info = await api.settings.update({ opencodePromptDone: true });
    if (info) state.info = info;
  } catch (e) {
    toast('Не удалось сохранить выбор: ' + e.message, 'warn', 5000);
  }
  renderOpenCodeUi();
  toast('Хорошо, больше не спрашиваем. Скачать OpenCode можно на странице «ИИ-помощник»', 'info', 5600);
}

async function startOpenCodeDownload() {
  const oc = state.opencode;
  if (oc.busy) return;
  if (opencodeInfo().cli) {
    renderOpenCodeUi();
    return;
  }
  oc.busy = true;
  oc.error = '';
  oc.progress = { stage: 'prepare', text: 'Получаю информацию о последней версии OpenCode…', percent: 1 };
  renderOpenCodeUi();
  try {
    const res = await api.ai.downloadOpenCode();
    oc.busy = false;
    oc.progress = null;
    oc.error = '';
    try { await refreshInfo(); } catch {}
    renderOpenCodeUi();
    closeOpenCodeModal();
    toast(res && res.already ? 'OpenCode уже установлен — ИИ-помощник готов' : 'OpenCode установлен — ИИ-помощник готов к работе', 'success', 5500);
    if (state.page === 'ai') setTimeout(() => { try { $('#aiInput').focus(); } catch {} }, 80);
  } catch (e) {
    oc.busy = false;
    oc.progress = null;
    oc.error = (e && e.message) ? e.message : 'Не удалось скачать OpenCode';
    renderOpenCodeUi();
    toast('Не удалось скачать OpenCode: ' + oc.error, 'error', 8000);
  }
}

function bindOpenCode() {
  on('#opencodeSkip', 'click', () => { skipOpenCodePrompt(); });
  on('#opencodeInstall', 'click', () => { startOpenCodeDownload(); });
  on('#btnAiDownloadOpenCode', 'click', () => { startOpenCodeDownload(); });
  on('#opencodeModal', 'click', (e) => {
    if (e.target && e.target.id === 'opencodeModal' && !state.opencode.busy) closeOpenCodeModal();
  });
  on('#opencodeModal', 'keydown', (e) => {
    if (e.key === 'Escape' && !state.opencode.busy) {
      e.preventDefault();
      e.stopPropagation();
      closeOpenCodeModal();
    }
  });
}

/* ---------- Обновления лаунчера (GitHub Releases) ---------- */

function fmtUpdDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return d.toLocaleString();
  }
}

async function loadUpdates() {
  const st = await api.updates.state();
  state.updates.state = st;
  state.updates.loaded = true;
  renderUpdatesUi();
  return st;
}

function openReleasesPage() {
  const st = state.updates.state;
  const url = (st && st.releasesUrl) || 'https://github.com/kotomarh/kotomarh-launcher/releases';
  Promise.resolve(api.shell.openExternal(url)).catch((e) => toast(e.message, 'error', 6000));
}

function renderUpdatesUi() {
  const st = state.updates.state;
  const pill = $('#updPill');
  const banner = $('#updBanner');
  if (!st) {
    if (pill) pill.classList.add('hidden');
    if (banner) banner.classList.add('hidden');
    return;
  }
  const cur = Number(st.currentBuild) || 0;
  const latest = st.latest || null;
  const lb = latest ? Number(latest.build) || 0 : 0;
  const newer = !!(latest && lb > cur);
  const phase = st.phase || 'idle';
  const downloading = phase === 'downloading' || !!st.downloading;
  const ready = !!st.ready;
  const installing = phase === 'installing';
  const publishing = phase === 'publishing';
  const checking = phase === 'checking' || !!st.checking;
  const pct = Math.max(0, Math.min(100, Math.round(Number(st.progress) || 0)));
  const err = String(st.error || '');

  // Бейдж в карточке настроек
  const badge = $('#updBadge');
  if (badge) {
    badge.textContent = `Сборка №${cur}`;
    badge.className = 'badge ' + (newer ? 'warn' : 'ok');
  }

  // Строка состояния
  const status = $('#updStatus');
  if (status) {
    let text = '';
    let cls = 'upd-status';
    if (checking && !downloading) text = 'Проверяю обновления на GitHub…';
    else if (downloading) text = `Скачиваю сборку №${lb}… ${pct}%`;
    else if (installing) text = 'Заменяю EXE лаунчера и перезапускаю…';
    else if (publishing) text = st.publishStep || 'Публикую сборку на GitHub…';
    else if (newer && ready) { text = `Сборка №${lb}${latest.version ? ` (версия ${latest.version})` : ''} скачана и проверена — можно обновляться.`; cls += ' ok'; }
    else if (newer && phase === 'error') { text = `Сборка №${lb} доступна, но последняя попытка не удалась: ${err || 'неизвестная ошибка'}`; cls += ' err'; }
    else if (newer) { text = `Доступна новая сборка №${lb}${latest.version ? ` (версия ${latest.version})` : ''}.`; cls += ' warn'; }
    else if (latest) { text = `Установлена последняя сборка №${cur}.`; cls += ' ok'; }
    else if (phase === 'error' && err) { text = `Не удалось проверить обновления: ${err}`; cls += ' err'; }
    else text = 'Релизы на GitHub пока не опубликованы — проверьте позже.';
    if (newer && !st.canSelfUpdate && (downloading || ready || phase === 'idle')) {
      text += ' Установка EXE доступна только в portable или установленной версии лаунчера.';
    }
    if (st.lastCheckAt && !checking && !publishing && !downloading && !installing) {
      const d = fmtUpdDate(new Date(st.lastCheckAt).toISOString());
      if (d) text += ` Проверено: ${d}.`;
    }
    status.textContent = text;
    status.className = cls;
  }

  // Полоса прогресса скачивания
  const prog = $('#updProgress');
  const bar = $('#updProgressBar');
  if (prog) prog.classList.toggle('hidden', !downloading);
  if (bar) bar.style.width = `${downloading ? pct : 0}%`;

  // Что нового
  const notesBox = $('#updNotesBox');
  if (notesBox) {
    const notes = newer && latest && latest.notes ? String(latest.notes).trim() : '';
    notesBox.classList.toggle('hidden', !notes);
    if (notes) {
      notesBox.innerHTML = `<b>Что нового в сборке №${lb}:</b><div class="upd-notes-text">${esc(notes).replace(/\n/g, '<br>')}</div>`;
    } else {
      notesBox.innerHTML = '';
    }
  }

  // Кнопка установки/скачивания
  const btnInstall = $('#btnUpdInstall');
  const btnInstallText = $('#btnUpdInstallText');
  if (btnInstall) {
    btnInstall.classList.toggle('hidden', !(newer && !installing));
    btnInstall.disabled = downloading || publishing || installing;
    if (btnInstallText) {
      btnInstallText.textContent = downloading ? `Скачивается… ${pct}%`
        : ready ? 'Обновить и перезапустить'
          : st.canSelfUpdate ? 'Скачать и обновить' : 'Открыть релизы на GitHub';
    }
    btnInstall.title = st.canSelfUpdate ? '' : 'Установка EXE доступна только в portable или установленной версии лаунчера';
  }

  const btnCheck = $('#btnUpdCheck');
  if (btnCheck) {
    btnCheck.disabled = checking || downloading || installing || publishing;
    btnCheck.innerHTML = checking ? '<span class="spinner"></span>Проверяю…' : `${icon('refresh')}Проверить обновления`;
  }

  const btnLater = $('#btnUpdPostpone');
  if (btnLater) btnLater.classList.toggle('hidden', !(newer && ready && !st.postponed));

  // Индикатор в шапке
  if (pill) {
    pill.classList.toggle('hidden', !(newer && !installing));
    const pt = $('#updPillText');
    if (pt) pt.textContent = downloading ? `Обновление №${lb}: ${pct}%` : ready ? `Обновление №${lb} готово` : `Доступно обновление №${lb}`;
    pill.classList.toggle('ready', ready);
  }

  // Баннер над содержимым
  if (banner) {
    const showBanner = newer && !st.postponed && !installing && !publishing;
    banner.classList.toggle('hidden', !showBanner);
    if (showBanner) {
      const bt = $('#updBannerTitle');
      const bs = $('#updBannerSub');
      const ba = $('#btnUpdBannerAction');
      const bl = $('#btnUpdBannerLater');
      if (bt) bt.textContent = downloading ? `Скачивается обновление №${lb}… ${pct}%` : ready ? `Обновление №${lb} готово к установке` : `Доступно обновление №${lb}`;
      if (bs) {
        const ver = latest && latest.version ? `Версия ${latest.version} · ` : '';
        const noteLine = latest && latest.notes ? String(latest.notes).replace(/\s+/g, ' ').trim().slice(0, 140) : '';
        bs.textContent = ver + (ready ? 'Лаунчер перезапустится и заменит свой EXE.' : downloading ? 'После скачивания можно обновить лаунчер в один клик.' : (noteLine || 'Нажмите «Скачать и обновить», чтобы загрузить новую сборку.'));
      }
      if (ba) {
        ba.disabled = downloading || installing;
        ba.textContent = downloading ? `Скачивается… ${pct}%` : ready ? 'Перезапустить и обновить' : st.canSelfUpdate ? 'Скачать и обновить' : 'Открыть релизы';
      }
      if (bl) bl.classList.toggle('hidden', !st.canSelfUpdate && !ready);
    }
  }

  // Автообновления
  const auto = $('#updAuto');
  if (auto) auto.checked = st.autoUpdate !== false;
}

async function startUpdateInstall() {
  const st = state.updates.state;
  if (!st || !st.latest) return;
  const lb = Number(st.latest.build) || 0;
  if (!st.canSelfUpdate) {
    toast('Установка EXE доступна только в portable или установленной версии лаунчера — открываю релизы на GitHub.', 'info', 5200);
    openReleasesPage();
    return;
  }
  const downloading = st.phase === 'downloading' || !!st.downloading;
  if (downloading || st.phase === 'installing') return;
  if (st.ready || (st.downloadedBuild && Number(st.downloadedBuild) === lb && st.phase !== 'error')) {
    const ok = await uiConfirm({
      title: 'Обновить лаунчер?',
      text: `Сборка №${lb}${st.latest.version ? ` (версия ${st.latest.version})` : ''} уже скачана. Лаунчер закроется, заменит свой EXE и запустится заново.`,
      note: 'Все открытые окна лаунчера закроются. Игра и сервер для друзей продолжат работать.',
      confirmText: 'Обновить и перезапустить',
      icon: 'download',
      danger: false,
    });
    if (!ok) return;
    try {
      const s = await api.updates.install();
      if (s) state.updates.state = s;
      renderUpdatesUi();
      toast('Лаунчер перезапускается для установки обновления…', 'info', 3200);
    } catch (e) {
      toast(e.message, 'error', 8000);
      try { await loadUpdates(); } catch {}
    }
    return;
  }
  // Скачиваем, затем сразу предлагаем установить
  state.updates.state = { ...st, phase: 'downloading', downloading: true, busy: true, progress: 0, error: '' };
  renderUpdatesUi();
  try {
    const s = await api.updates.download();
    if (s) state.updates.state = s;
    renderUpdatesUi();
    if (s && s.error) { toast(s.error, 'error', 8500); return; }
    if (s && s.ready) await startUpdateInstall();
  } catch (e) {
    toast('Не удалось скачать обновление: ' + e.message, 'error', 8500);
    try { await loadUpdates(); } catch {}
  }
}

async function postponeUpdate() {
  try {
    const s = await api.updates.postpone();
    if (s) state.updates.state = s;
    renderUpdatesUi();
  } catch (e) { toast(e.message, 'error', 5000); }
}

function bindUpdates() {
  on('#btnUpdCheck', 'click', async () => {
    const btn = $('#btnUpdCheck');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Проверяю…'; }
    try {
      const st = await api.updates.check();
      if (st) state.updates.state = st;
      renderUpdatesUi();
      if (st && st.error) toast('Не удалось проверить обновления: ' + st.error, 'error', 8000);
      else if (st && st.updateAvailable) toast(`Найдена сборка №${st.latest.build}${st.autoUpdate !== false && st.downloading ? ' — скачиваю в фоне…' : ''}`, 'info', 4200);
      else toast('У вас последняя сборка — обновлений нет', 'success', 3600);
    } catch (e) {
      toast('Не удалось проверить обновления: ' + e.message, 'error', 8000);
      try { await loadUpdates(); } catch {}
    } finally {
      renderUpdatesUi();
    }
  });

  on('#btnUpdInstall', 'click', startUpdateInstall);
  on('#btnUpdBannerAction', 'click', startUpdateInstall);
  on('#btnUpdBannerLater', 'click', postponeUpdate);
  on('#btnUpdPostpone', 'click', postponeUpdate);

  on('#updPill', 'click', () => {
    navigate('settings');
    setTimeout(() => {
      const c = $('#updCard');
      if (c) c.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  });

  on('#btnUpdReleases', 'click', openReleasesPage);

  on('#updAuto', 'change', async (e) => {
    const onNow = !!e.target.checked;
    try {
      const info = await api.settings.update({ autoUpdate: onNow });
      if (info) state.info = info;
      toast(onNow ? 'Автообновления включены' : 'Автообновления выключены', 'info', 2600);
      try { await loadUpdates(); } catch {}
    } catch (err) {
      e.target.checked = !onNow;
      toast(err.message, 'error', 6500);
    }
  });
}

/* ---------- Настройки ---------- */

function bindSettings() {
  // Мгновенный предпросмотр оформления до сохранения на диск
  const previewUi = (patch) => {
    if (!state.info) return;
    applyUiTheme({ ...state.info.settings, ...patch });
  };
  const saveUi = async (patch, okText) => {
    previewUi(patch);
    try {
      const info = await api.settings.update(patch);
      if (info) {
        state.info = info;
        applyUiTheme(info.settings);
      }
      if (okText) toast(okText, 'success', 1700);
    } catch (err) { toast(err.message, 'error'); }
  };

  on('#uiThemes', 'click', (e) => {
    const card = e.target.closest('.theme-card');
    if (!card) return;
    const key = card.dataset.theme;
    if (!UI_THEMES[key]) return;
    saveUi({ uiTheme: key, uiAccent: '' }, `Тема оформления: ${UI_THEMES[key].name}`);
  });
  on('#uiAccent', 'input', (e) => {
    if (!HEX_RE.test(e.target.value)) return;
    previewUi({ uiAccent: e.target.value });
  });
  on('#uiAccent', 'change', (e) => {
    if (!HEX_RE.test(e.target.value)) return;
    saveUi({ uiAccent: e.target.value });
  });
  on('#btnResetAccent', 'click', () => saveUi({ uiAccent: '' }, 'Цвет сброшен к теме'));
  on('#uiGlass', 'input', (e) => previewUi({ uiGlass: Number(e.target.value) }));
  on('#uiGlass', 'change', (e) => saveUi({ uiGlass: Number(e.target.value) }));
  on('#uiTransparentIcons', 'change', (e) => saveUi({ uiTransparentIcons: e.target.checked }));
  on('#uiCompactSidebar', 'change', (e) => saveUi({ uiCompactSidebar: e.target.checked }));
  on('#uiGlassHover', 'change', (e) => saveUi({ uiGlassHover: e.target.checked }));

  on('#setNickname', 'change', async (e) => {
    const v = e.target.value.trim() || 'Player';
    try {
      await api.settings.update({ nickname: v });
      await refreshInfo();
      toast(`Ник: ${v}`, 'success', 2000);
    } catch (err) { toast(err.message, 'error'); }
  });

  on('#setVpnEnabled', 'change', async (e) => {
    const want = !!e.target.checked;
    const st = state.vpn;
    if (!st || !state.vpnUi.loaded) {
      e.target.checked = false;
      await refreshVpnState(false);
    }
    const cur = state.vpn;
    if (want && (!cur || !cur.account)) {
      e.target.checked = false;
      openVpnPanel();
      const em = $('#vpnEmail');
      if (em) em.focus();
      renderVpnSettings();
      return;
    }
    await vpnTogglePower(want);
    renderVpnSettings();
  });
  on('#btnVpnOpenPanel', 'click', () => {
    if (state.vpnUi.open) closeVpnPanel();
    else openVpnPanel();
  });
  on('#setRam', 'input', (e) => { $('#setRamLabel').textContent = ramLabel(Number(e.target.value)); });
  on('#setRam', 'change', async (e) => {
    try {
      await api.settings.update({ ramMb: Number(e.target.value) });
      await refreshInfo();
      toast('Память сохранена', 'success', 2000);
    } catch (err) { toast(err.message, 'error'); }
  });

  on('#btnPickJava', 'click', async () => {
    try {
      const res = await api.settings.pickJava();
      if (res.canceled) return;
      await refreshInfo();
      toast('Java выбрана', 'success', 2000);
    } catch (e) { toast(e.message, 'error'); }
  });
  on('#btnResetJava', 'click', async () => {
    try {
      await api.settings.update({ javaPath: '' });
      await refreshInfo();
      toast('Java подобрана автоматически', 'success', 2200);
    } catch (e) { toast(e.message, 'error'); }
  });

  on('#btnPickMcDir', 'click', async () => {
    try {
      const res = await api.settings.pickMcDir();
      if (res.canceled) return;
      await refreshInfo();
      await loadMods();
      state.boost = null;
      refreshBoost();
      state.catalog.loaded = false;
      state.catalogs.shader.loaded = false;
      state.catalogs.resourcepack.loaded = false;
      await loadPacks('shader');
      await loadPacks('resourcepack');
      toast('Папка .minecraft изменена', 'success', 2400);
    } catch (e) { toast(e.message, 'error', 6000); }
  });

  on('#setVersion', 'change', async (e) => {
    try { await selectVersion(e.target.value); } catch (err) { toast(err.message, 'error'); }
  });
  on('#versionClose', 'click', () => closeVersionModal());
  on('#versionToSettings', 'click', () => { closeVersionModal(); navigate('settings'); });
  on('#versionDownloadToggle', 'click', () => toggleVersionBrowser());
  on('#versionRenameHome', 'click', () => openRenameModal(currentVersionId()));
  on('#versionSearch', 'input', (e) => {
    state.versions.query = e.target.value || '';
    state.versions.limit = 80;
    renderVersionBrowser();
  });
  // Правый клик по строке сборки — контекстное меню действий.
  on('#versionList', 'contextmenu', (e) => {
    const row = e.target.closest('[data-version-row]');
    if (!row) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    openVersionMenu(row.dataset.versionRow || '', e.clientX || r.left, e.clientY || r.bottom);
  });
  on('#versionMenu', 'click', async (e) => {
    const btn = e.target.closest('[data-version-menu]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.versionMenu || '';
    const id = btn.dataset.versionMenuId || '';
    closeVersionMenu();
    if (action === 'pick') {
      if (id && id !== currentVersionId()) {
        try { await selectVersion(id); closeVersionModal(); }
        catch (err) { toast('Не удалось выбрать версию: ' + ((err && err.message) || String(err)), 'error', 6500); }
      }
    } else if (action === 'rename') {
      openRenameModal(id);
    } else if (action === 'delete') {
      await deleteVersion(id);
    }
  });
  on('#versionModal', 'click', async (e) => {
    if (e.target === e.currentTarget) { closeVersionModal(); return; }
    const delBtn = e.target.closest('[data-version-delete]');
    if (delBtn) {
      if (!delBtn.disabled) await deleteVersion(delBtn.dataset.versionDelete || '');
      return;
    }
    const typeBtn = e.target.closest('[data-version-type]');
    if (typeBtn) {
      state.versions.type = typeBtn.dataset.versionType || 'all';
      state.versions.limit = 80;
      renderVersionBrowser();
      return;
    }
    const moreBtn = e.target.closest('[data-version-more]');
    if (moreBtn) {
      state.versions.limit = (Number(state.versions.limit) || 80) + 80;
      renderVersionBrowser();
      return;
    }
    const retryBtn = e.target.closest('[data-version-retry]');
    if (retryBtn) { loadVersionManifest(true); return; }
    const loaderBack = e.target.closest('[data-loader-back]');
    if (loaderBack) {
      if (!state.versions.installing) {
        state.versions.pick = null;
        state.versions.installError = '';
        renderVersionModal();
      }
      return;
    }
    const loaderCore = e.target.closest('[data-loader-core]');
    if (loaderCore) {
      if (!loaderCore.disabled) chooseLoaderCore(loaderCore.dataset.loaderCore || 'vanilla');
      return;
    }
    const loaderRetry = e.target.closest('[data-loader-retry]');
    if (loaderRetry) { retryLoaderList(); return; }
    const loaderInstall = e.target.closest('[data-loader-install]');
    if (loaderInstall) {
      if (!loaderInstall.disabled) await startLoaderInstall();
      return;
    }
    const dlBtn = e.target.closest('[data-version-download]');
    if (dlBtn) {
      if (!dlBtn.disabled) startVersionInstall(dlBtn.dataset.versionDownload || '');
      return;
    }
    const renBtn = e.target.closest('[data-version-rename]');
    if (renBtn) {
      if (!renBtn.disabled) openRenameModal(renBtn.dataset.versionRename || '');
      return;
    }
    const b = e.target.closest('[data-version-pick]');
    if (b) {
      if (b.disabled) return;
      const v = b.dataset.versionPick || '';
      const cur = currentVersionId();
      if (v === cur) { closeVersionModal(); return; }
      const buttons = $$('#versionModal [data-version-pick]');
      buttons.forEach((x) => { x.disabled = true; });
      b.classList.add('busy');
      try {
        await selectVersion(v);
        closeVersionModal();
      } catch (err) {
        buttons.forEach((x) => { x.disabled = false; });
        b.classList.remove('busy');
        toast('Не удалось выбрать версию: ' + ((err && err.message) || String(err)), 'error', 6500);
      }
      return;
    }
    const chooseBtn = e.target.closest('[data-version-choose]');
    if (chooseBtn) {
      if (!chooseBtn.disabled && !state.versions.installing) openVersionPicker(chooseBtn.dataset.versionChoose || '');
      return;
    }
  });
  on('#versionModal', 'change', (e) => {
    if (!e.target || e.target.id !== 'loaderVersionSelect') return;
    const p = state.versions.pick;
    if (!p || state.versions.installing) return;
    p.selectedVersion = e.target.value || '';
    if (!p.nameTouched) p.name = suggestBuildName(p);
    renderVersionPicker();
  });
  on('#versionModal', 'input', (e) => {
    if (!e.target || e.target.id !== 'buildNameInput') return;
    const p = state.versions.pick;
    if (!p || state.versions.installing) return;
    p.name = e.target.value;
    p.nameTouched = true;
    updateBuildNameUi();
  });
  on('#versionModal', 'keydown', (e) => {
    if (!e.target || e.target.id !== 'buildNameInput' || e.key !== 'Enter') return;
    e.preventDefault();
    const btn = document.querySelector('#versionPicker [data-loader-install]');
    if (btn && !btn.disabled) startLoaderInstall();
  });
  on('#renameClose', 'click', () => closeRenameModal(false));
  on('#renameCancel', 'click', () => closeRenameModal(false));
  on('#renameModal', 'click', (e) => { if (e.target === e.currentTarget) closeRenameModal(false); });
  on('#renameSave', 'click', () => submitRename());
  on('#renameInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitRename(); }
  });
  on('#renameInput', 'input', () => {
    const err = $('#renameError');
    if (err) { err.classList.add('hidden'); err.textContent = ''; }
  });

  on('#setBoostThreads', 'change', async (e) => {
    try {
      await api.settings.update({ boostThreads: Number(e.target.value) || 0 });
      await refreshInfo();
      await refreshBoost();
      toast('Сохранено. Применится при следующем нажатии «Включить многопоток»', 'info', 3400);
    } catch (err) { toast(err.message, 'error'); }
  });

  on('#btnIntegrity', 'click', async () => {
    const btn = $('#btnIntegrity');
    const box = $('#integrityResult');
    const old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span><span>Проверка…</span>`;
    box.classList.add('hidden');
    try {
      const r = await api.integrity.check();
      box.className = 'integrity-result' + (r.ok ? '' : ' err');
      const lines = [
        r.ok ? 'Проверка пройдена' : 'Есть проблемы',
        `Библиотеки: ${r.libsTotal} шт., докачано ${r.downloaded.length}${r.missing.length ? `, не хватает ${r.missing.length}` : ''}`,
        `Клиентский jar: ${r.clientJar} · лог-конфиг: ${r.logConfig} · индекс ассетов: ${r.assetsIndex}`,
        `Java: ${r.java || 'не найдена'}`,
      ];
      if (r.missing.length) lines.push('Не хватает:', ...r.missing.slice(0, 8));
      box.textContent = lines.join('\n');
      box.classList.remove('hidden');
    } catch (e) {
      box.className = 'integrity-result err';
      box.textContent = e.message;
      box.classList.remove('hidden');
    }
    btn.disabled = false;
    btn.innerHTML = old;
  });
}

/* ---------- Перенос из другого лаунчера ---------- */

function migrationSelectedSource() {
  const st = state.migration;
  return (st.sources || []).find((s) => s.id === st.selectedId) || null;
}

function renderMigration() {
  const st = state.migration;
  const badge = $('#migrationBadge');
  const stateEl = $('#migrationState');
  const sourcesEl = $('#migrationSources');
  const resultEl = $('#migrationResult');
  const btn = $('#btnMigrationDetect');
  const btnText = $('#btnMigrationDetectText');
  if (!stateEl || !sourcesEl || !resultEl) return;
  if (btn) btn.disabled = st.loading || st.transferring || st.deleting;
  if (btnText) btnText.textContent = st.loading ? 'Ищу лаунчеры…' : (st.attempted ? 'Искать ещё раз' : 'Найти другие лаунчеры');
  if (badge) {
    badge.textContent = st.loading ? 'поиск…' : !st.attempted ? 'не проверялось' : st.error ? 'ошибка' : (st.sources.length ? `найдено: ${st.sources.length}` : 'не найдено');
    badge.className = 'badge' + (st.attempted && !st.loading && !st.error && st.sources.length ? ' ok' : (st.error ? ' err' : ''));
  }

  let stateHtml = '';
  if (st.loading) {
    stateHtml = `<div class="migration-progress"><span class="spinner"></span><span id="migrationProgressText">Ищу другие лаунчеры на этом компьютере…</span></div>`;
  } else if (st.error) {
    stateHtml = `<div class="migration-error">${icon('alert')}<span>${esc(st.error)}</span></div>`;
  } else if (st.transferring) {
    stateHtml = `<div class="migration-progress"><span class="spinner"></span><span id="migrationProgressText">${esc((st.progress && st.progress.text) || 'Переношу данные…')}</span></div>`;
  } else if (st.attempted && !st.sources.length) {
    stateHtml = `<div class="migration-empty">Других лаунчеров Minecraft не найдено. Если другой лаунчер установлен в нестандартную папку, перенесите его данные вручную.</div>`;
  } else if (!st.attempted) {
    stateHtml = `<div class="migration-empty">Нажмите «Найти другие лаунчеры» — проверим стандартные папки и покажем, какие аккаунты и миры можно перенести.</div>`;
  }
  stateEl.innerHTML = stateHtml;

  if (!st.sources.length) {
    sourcesEl.classList.add('hidden');
    sourcesEl.innerHTML = '';
  } else {
    sourcesEl.classList.remove('hidden');
    const sel = migrationSelectedSource();
    const busy = st.transferring || st.deleting;
    const cards = st.sources.map((s) => {
      const off = s.accounts.filter((a) => a.type !== 'microsoft').length;
      const ms = s.accounts.filter((a) => a.type === 'microsoft').length;
      const active = s.id === st.selectedId;
      return `<button class="migration-source${active ? ' selected' : ''}${s.deleted ? ' deleted' : ''}" type="button" role="radio" aria-checked="${active}" data-migration-pick="${esc(s.id)}"${busy ? ' disabled' : ''}>
        <span class="migration-radio" aria-hidden="true"></span>
        <span class="migration-source-main">
          <b>${esc(s.title)}${s.deleted ? ' · удалён' : ''}</b>
          <small title="${esc(s.root)}">${esc(s.root)}</small>
          <span class="migration-meta">
            <span class="chip">Аккаунты: ${s.accounts.length}</span>
            <span class="chip">Миры: ${s.worlds.length}</span>
            ${off ? `<span class="chip ok">офлайн: ${off}</span>` : ''}
            ${ms ? `<span class="chip">официальных: ${ms}</span>` : ''}
            ${s.deletable ? '' : '<span class="chip">удаление вручную</span>'}
          </span>
        </span>
      </button>`;
    }).join('');
    let detailHtml = '';
    if (sel) {
      const msAccounts = sel.accounts.filter((a) => a.type === 'microsoft');
      const accHtml = sel.accounts.length
        ? `<div class="migration-chips">${sel.accounts.map((a) => `<span class="chip${a.type === 'microsoft' ? ' migration-ms-chip' : ''}" title="${a.type === 'microsoft' ? 'Официальный аккаунт: нужно войти через Майкрософт заново' : 'Офлайн-аккаунт: ник будет добавлен в список'}">${esc(a.nick)}${a.type === 'microsoft' ? ' · Майкрософт' : ' · офлайн'}</span>`).join('')}</div>`
        : '<div class="migration-none">Аккаунтов не найдено.</div>';
      const worldsHtml = sel.worlds.length
        ? `<div class="migration-world-list">${sel.worlds.map((w) => `<span class="chip" title="${esc(w.path)}">${esc(w.name)}${w.instance ? ` · ${esc(w.instance)}` : ''}</span>`).join('')}</div>`
        : '<div class="migration-none">Миров не найдено.</div>';
      const hasContent = sel.accounts.length + sel.worlds.length > 0;
      const alreadyDone = !!(st.result && st.result.source && st.result.source.id === sel.id);
      detailHtml = `<div class="migration-details">
        <div class="migration-detail-grid">
          <div class="migration-detail">
            <h5>Аккаунты <span class="badge">${sel.accounts.length}</span></h5>
            ${accHtml}
            ${msAccounts.length ? `<p class="field-hint">Официальные аккаунты (${msAccounts.map((a) => esc(a.nick)).join(', ')}) с токеном не переносятся: токены Майкрософт защищены и принадлежат другому лаунчеру. После переноса войдите в них через Майкрософт в окне «Аккаунты» — профиль и UUID подтянутся с сайта Minecraft.</p>` : ''}
          </div>
          <div class="migration-detail">
            <h5>Миры <span class="badge">${sel.worlds.length}</span></h5>
            ${worldsHtml}
          </div>
        </div>
        <div class="migration-actions">
          <button class="btn btn-accent" type="button" data-migration-transfer="${esc(sel.id)}"${!hasContent || busy || sel.deleted || alreadyDone ? ' disabled' : ''}>${st.transferring ? '<span class="spinner dark"></span><span>Переношу…</span>' : `${icon('download')}<span>${alreadyDone ? 'Уже перенесено' : 'Перенести аккаунты и миры'}</span>`}</button>
          ${!hasContent ? '<span class="field-hint">У этого лаунчера нет аккаунтов и миров для переноса.</span>' : ''}
          ${hasContent && !alreadyDone ? `<span class="field-hint">Будут скопированы все найденные миры и добавлены офлайн-аккаунты. Аккаунты и миры этого лаунчера не изменяются и не перезаписываются.</span>` : ''}
        </div>
      </div>`;
    }
    sourcesEl.innerHTML = `<div class="migration-source-list" role="radiogroup" aria-label="Найденные лаунчеры">${cards}</div>${detailHtml}`;
  }

  if (!st.result) {
    resultEl.classList.add('hidden');
    resultEl.innerHTML = '';
    return;
  }
  resultEl.classList.remove('hidden');
  const r = st.result;
  const acc = r.accounts || {};
  const wr = r.worlds || {};
  const added = acc.added || [];
  const accSkipped = acc.skipped || [];
  const official = acc.official || [];
  const copied = wr.copied || [];
  const wSkipped = wr.skipped || [];
  const accLine = added.length
    ? `добавлено ${added.length}: ${esc(added.map((a) => a.nick).join(', '))}`
    : 'новых офлайн-аккаунтов нет';
  const skipLine = accSkipped.length ? ` · пропущено: ${esc(accSkipped.map((x) => `${x.nick} (${x.reason})`).join(', '))}` : '';
  const wLine = copied.length
    ? `скопировано ${copied.length}: ${esc(copied.map((w) => (w.toName && w.toName !== w.name ? `${w.name} → ${w.toName}` : w.name)).join(', '))}`
    : 'новых миров нет';
  const wSkipLine = wSkipped.length ? ` · пропущено: ${esc(wSkipped.map((x) => `${x.name} (${x.reason})`).join(', '))}` : '';
  const deleted = st.deleteDone || '';
  const src = r.source || {};
  let deleteZone = '';
  if (deleted) {
    deleteZone = `<div class="migration-deleted">${icon('check')}<span>Лаунчер «${esc(deleted)}» удалён — его папка перемещена в Корзину Windows. Если что-то понадобится, её можно восстановить из Корзины.</span></div>`;
  } else if (src.deletable) {
    deleteZone = `<div class="migration-delete-zone">
      <div>
        <h5>Другой лаунчер больше не нужен?</h5>
        <p class="field-hint">Аккаунты и миры уже перенесены. Нажмите кнопку — папка «${esc(src.title)}» будет перемещена в Корзину Windows. Это можно отменить, восстановив её из Корзины.</p>
      </div>
      <button class="btn migration-delete-btn" id="btnMigrationDelete" type="button"${st.deleting ? ' disabled' : ''}>${st.deleting ? '<span class="spinner"></span><span>Удаляю…</span>' : `${icon('trash')}<span>Удалить ${esc(src.title)}</span>`}</button>
    </div>`;
  } else {
    deleteZone = `<div class="migration-delete-zone blocked">
      <div>
        <h5>Удалить «${esc(src.title)}» автоматически нельзя</h5>
        <p class="field-hint">${esc(src.deleteBlockReason || 'Удалите этот лаунчер вручную.')}</p>
      </div>
      <button class="btn migration-delete-btn" type="button" disabled>${icon('trash')}<span>Удалить автоматически нельзя</span></button>
    </div>`;
  }
  resultEl.innerHTML = `<div class="migration-result-card">
    <div class="migration-result-head">
      <span class="migration-ok-ic">${icon('check')}</span>
      <div>
        <h4>Перенос завершён</h4>
        <p>Данные из «${esc(src.title || '')}» перенесены в текущую сборку${r.targetDir ? ` (<code>${esc(r.targetDir)}</code>)` : ''}.</p>
      </div>
    </div>
    <ul class="migration-summary">
      <li><b>Аккаунты:</b> ${accLine}${skipLine}</li>
      ${official.length ? `<li><b>Официальные аккаунты:</b> ${esc(official.map((a) => a.nick).join(', '))} — токены не переносятся. Войдите в них через Майкрософт в окне «Аккаунты».</li>` : ''}
      <li><b>Миры:</b> ${wLine}${wSkipLine}</li>
      ${r.warnings && r.warnings.length ? `<li class="migration-warn"><b>Предупреждения:</b> ${esc(r.warnings.join('; '))}</li>` : ''}
    </ul>
    ${deleteZone}
  </div>`;
}

async function detectLaunchers() {
  const st = state.migration;
  if (st.loading || st.transferring || st.deleting) return;
  st.attempted = true;
  st.loading = true;
  st.error = '';
  st.detected = false;
  st.sources = [];
  st.selectedId = '';
  st.progress = null;
  st.result = null;
  st.deleteDone = '';
  renderMigration();
  try {
    const list = await api.migration.detect();
    st.sources = Array.isArray(list) ? list : [];
    st.detected = true;
    const withContent = st.sources.find((s) => (s.accounts.length + s.worlds.length) > 0);
    st.selectedId = (withContent || st.sources[0] || {}).id || '';
  } catch (e) {
    st.error = 'Не удалось выполнить поиск: ' + ((e && e.message) || String(e));
    st.detected = true;
  } finally {
    st.loading = false;
    renderMigration();
  }
}

async function startMigrationTransfer(sourceId) {
  const st = state.migration;
  if (st.transferring || st.deleting) return;
  const src = st.sources.find((s) => s.id === sourceId);
  if (!src) return;
  st.transferring = true;
  st.progress = { text: `Начинаю перенос из ${src.title}…` };
  st.error = '';
  st.result = null;
  st.deleteDone = '';
  renderMigration();
  try {
    const report = await api.migration.transfer(sourceId);
    st.result = report;
    st.transferring = false;
    st.progress = null;
    // Обновляем аккаунты в интерфейсе (новые офлайн-ники появляются в списке, активный не меняется).
    try { await refreshInfo(); } catch {}
    renderMigration();
    const addedN = (report.accounts && report.accounts.added ? report.accounts.added.length : 0);
    const copiedN = (report.worlds && report.worlds.copied ? report.worlds.copied.length : 0);
    toast(`Перенос завершён: аккаунтов добавлено ${addedN}, миров скопировано ${copiedN}`, 'success', 6000);
  } catch (e) {
    st.transferring = false;
    st.progress = null;
    st.error = 'Не удалось перенести данные: ' + ((e && e.message) || String(e));
    renderMigration();
    toast(st.error, 'error', 8500);
  }
}

async function deleteOtherLauncher() {
  const st = state.migration;
  const r = st.result;
  if (!r || !r.source || st.deleting) return;
  if (!r.source.deletable) return;
  const src = r.source;
  const ok = await uiConfirm({
    title: `Удалить ${src.title}?`,
    text: `Папка «${src.root}» вместе с данными этого лаунчера будет перемещена в Корзину Windows. Аккаунты и миры, которые вы уже перенесли, останутся в этом лаунчере.`,
    note: 'Если передумаете — папку можно восстановить из Корзины. Перед удалением закройте другой лаунчер.',
    confirmText: 'Переместить в корзину',
    cancelText: 'Оставить',
    danger: true,
    icon: 'trash',
  });
  if (!ok) return;
  st.deleting = true;
  renderMigration();
  try {
    await api.migration.deleteLauncher(src.id);
    st.deleting = false;
    st.deleteDone = src.title;
    const s = st.sources.find((x) => x.id === src.id);
    if (s) { s.deleted = true; s.deletable = false; }
    renderMigration();
    toast(`«${src.title}» перемещён в Корзину Windows`, 'success', 5500);
  } catch (e) {
    st.deleting = false;
    renderMigration();
    toast('Не удалось удалить лаунчер: ' + ((e && e.message) || String(e)), 'error', 9000);
  }
}

function bindMigration() {
  on('#btnMigrationDetect', 'click', () => detectLaunchers());
  on('#migrationSources', 'click', (e) => {
    const pick = e.target.closest('[data-migration-pick]');
    if (pick) {
      const st = state.migration;
      if (st.transferring || st.deleting) return;
      const id = pick.dataset.migrationPick || '';
      if (id && id !== st.selectedId) {
        st.selectedId = id;
        st.result = null;
        st.deleteDone = '';
        st.error = '';
        renderMigration();
      }
      return;
    }
    const tr = e.target.closest('[data-migration-transfer]');
    if (tr) {
      if (!tr.disabled) startMigrationTransfer(tr.dataset.migrationTransfer || '');
    }
  });
  on('#migrationResult', 'click', (e) => {
    if (e.target.closest('#btnMigrationDelete')) deleteOtherLauncher();
  });
}

/* ---------- Глобальные действия, drag&drop, бэкапы ---------- */

let backupBusy = false;

async function makeBackup(btn) {
  if (backupBusy) return;
  backupBusy = true;
  const old = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span><span>Бэкап…</span>`;
  }
  try {
    const b = await api.backup.create();
    const packBits = [];
    if (b.shadersCount) packBits.push(`шейдеров: ${b.shadersCount}`);
    if (b.packsCount) packBits.push(`ресурс-паков: ${b.packsCount}`);
    if (b.skippedBig) packBits.push(`крупных файлов пропущено: ${b.skippedBig}`);
    toast(
      `Бэкап создан: ${b.name}\nМодов: ${b.modsCount}${packBits.length ? `, ${packBits.join(', ')}` : ''}, файлов конфигов: ${b.configFiles}, размер ${fmtBytes(b.size)}`,
      'success',
      5200
    );
    refreshInfo().catch(() => {});
  } catch (e) {
    toast(`Не удалось сделать бэкап: ${e.message}`, 'error', 7500);
  }
  backupBusy = false;
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

async function handleAction(btn) {
  const a = btn.dataset.action;
  const open = async (kind) => {
    try { await api.shell.open(kind); } catch (e) { toast(e.message, 'error', 4500); }
  };
  if (a === 'open-mods') open('mods');
  else if (a === 'open-logs') open('logs');
  else if (a === 'open-crashes') open('crashes');
  else if (a === 'backup') makeBackup(btn);
  else if (a === 'pick-version') openVersionModal();
  else if (a === 'rename-version') openRenameModal(currentVersionId());
}

function bindGlobal() {
  // Анимации интерфейса работают только когда окно в фокусе (см. html.win-inactive в styles.css)
  const syncWinActive = () => {
    try { document.documentElement.classList.toggle('win-inactive', !document.hasFocus()); } catch {}
  };
  window.addEventListener('focus', syncWinActive);
  window.addEventListener('blur', () => setTimeout(syncWinActive, 40));
  document.addEventListener('visibilitychange', syncWinActive);
  syncWinActive();

  $$('.nav-item').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.page)));

  on('#btnPlay', 'click', () => startGame());
  on('#btnExtraGame', 'click', () => startExtraWindow());
  on('#btnStopGame', 'click', async () => {
    try { await api.launch.stop(); } catch (e) { toast(e.message, 'error'); }
  });

  document.addEventListener('click', (e) => {
    const vmenu = $('#versionMenu');
    if (vmenu && !vmenu.classList.contains('hidden')
        && !e.target.closest('#versionMenu') && !e.target.closest('[data-version-row]') && !e.target.closest('[data-version-delete]')) {
      closeVersionMenu();
    }
    const goto = e.target.closest('[data-goto]');
    if (goto) { navigate(goto.dataset.goto); return; }
    const openBtn = e.target.closest('[data-open]');
    if (openBtn) {
      api.shell.open(openBtn.dataset.open).catch((err) => toast(err.message, 'error', 4500));
      return;
    }
    const act = e.target.closest('[data-action]');
    if (act) handleAction(act);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const cf = $('#confirmModal');
    if (cf && !cf.classList.contains('hidden')) { closeConfirm(false); return; }
    const rm = $('#renameModal');
    if (rm && !rm.classList.contains('hidden')) { closeRenameModal(false); return; }
    const vmenu = $('#versionMenu');
    if (vmenu && !vmenu.classList.contains('hidden')) { closeVersionMenu(); return; }
    const mpm = $('#modpackModal');
    if (mpm && !mpm.classList.contains('hidden')) { closeModpackModal(); return; }
    const vm = $('#versionModal');
    if (vm && !vm.classList.contains('hidden')) { closeVersionModal(); return; }
    const modal = $('#detailsModal');
    if (modal && !modal.classList.contains('hidden')) { closeDetails(); return; }
    const sheet = $('#skinCatalogSheet');
    if (sheet && !sheet.classList.contains('hidden')) { closeSkinCatalog(); return; }
    const gen = $('#skinGenModal');
    if (gen && !gen.classList.contains('hidden')) { closeSkinGen(); return; }
    const am = $('#accountMenu');
    if (am && !am.classList.contains('hidden')) { closeAccountMenu(); return; }
    const fm = $('#friendMenu');
    if (fm && !fm.classList.contains('hidden')) { closeFriendMenu(); return; }
    const jm = $('#joinModal');
    if (jm && !jm.classList.contains('hidden')) { closeJoinModal(); return; }
    const cm = $('#chatModal');
    if (cm && !cm.classList.contains('hidden')) { closeChatModal(); return; }
    const fmod = $('#friendModal');
    if (fmod && !fmod.classList.contains('hidden')) { closeFriendModal(); return; }
    const amod = $('#accountModal');
    if (amod && !amod.classList.contains('hidden')) { closeAccountModal(); return; }
    const pop = $('#profilePopover');
    if (pop && !pop.classList.contains('hidden')) closeProfilePopover();
  });

  // Drag & drop файлов на всё окно
  let dragDepth = 0;
  const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  const overlay = $('#dropOverlay');
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (!hasFiles(e)) return;
    dragDepth++;
    overlay.classList.add('show');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.classList.remove('show');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.remove('show');
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = Array.from(dt.files || []);
    if (files.length) {
      let paths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
      if (!paths.length) {
        toast('Не удалось определить путь к перетащенным файлам', 'error');
        return;
      }
      if (paths.length < files.length) toast('У части файлов не удалось определить путь — они пропущены', 'warn');
      // На странице скинов принимаем PNG, JPG и WebP (скины и картинки персонажей)
      if (state.page === 'skins') {
        const images = paths.filter((p) => /\.(png|jpe?g|webp)$/i.test(p));
        if (images.length < paths.length) toast('На странице скинов принимаются PNG, JPG и WebP — остальные файлы пропущены', 'warn', 4500);
        if (images.length) await importSkinPaths(images);
        return;
      }
      // На страницах шейдеров/ресурс-паков всё падает в свой раздел
      if (state.page === 'shaders') {
        const packs = paths.filter((p) => !/\.jar$/i.test(p));
        if (packs.length < paths.length) toast('Файлы .jar — это моды; на странице шейдеров они пропущены', 'warn', 4000);
        if (packs.length) await importPackPaths('shader', packs);
        return;
      }
      if (state.page === 'packs') {
        const packs = paths.filter((p) => !/\.jar$/i.test(p));
        if (packs.length < paths.length) toast('Файлы .jar — это моды; на странице ресурс-паков они пропущены', 'warn', 4000);
        if (packs.length) await importPackPaths('resourcepack', packs);
        return;
      }
      const jars = paths.filter((p) => /\.jar$/i.test(p));
      const rest = paths.filter((p) => !/\.jar$/i.test(p));
      const images = rest.filter((p) => /\.(png|jpe?g|webp)$/i.test(p));
      const packFiles = rest.filter((p) => !/\.(png|jpe?g|webp)$/i.test(p));
      if (jars.length) await importPaths(jars);
      if (images.length) await importSkinPaths(images);
      if (packFiles.length) {
        // .zip: шейдер или ресурс-пак — вид определяется по содержимому архива
        const before = state.page;
        const res = await importPackPaths('auto', packFiles);
        const reports = (res && res.reports) || [];
        const ok = reports.filter((r) => (r.status === 'added' || r.status === 'replaced' || r.status === 'unchanged') && r.kind);
        if (!jars.length && ok.length && ok.every((r) => r.kind === ok[0].kind)) {
          const targetPage = PACK_META[ok[0].kind].page;
          if (before !== targetPage) navigate(targetPage);
        }
      }
      return;
    }
    const text = `${dt.getData('text/uri-list') || ''}\n${dt.getData('text/plain') || ''}`;
    const urls = Array.from(new Set(text.split(/\s+/).filter((s) => /^https?:\/\//i.test(s))));
    if (urls.length) {
      const isPackUrl = (u) => /modrinth\.com\/(shader|shaderpack|resourcepack)s?\//i.test(u) || /\.zip(?:[?#]|$)/i.test(u);
      if (state.page === 'shaders') {
        importPackUrls('shader', urls.join(' '));
        return;
      }
      if (state.page === 'packs') {
        importPackUrls('resourcepack', urls.join(' '));
        return;
      }
      const packUrls = urls.filter(isPackUrl);
      const modUrls = urls.filter((u) => !isPackUrl(u));
      if (modUrls.length) importUrls(modUrls.join(' '));
      if (packUrls.length) importPackUrls('auto', packUrls.join(' '));
    }
  });
}

/* ---------- Markdown для ответов ИИ ---------- */

function inlineMd(s) {
  let out = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(«"])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return out;
}

function renderMarkdown(src) {
  const stash = [];
  const put = (html) => { stash.push(html); return `\u0000${stash.length - 1}\u0000`; };
  let text = String(src ?? '').replace(/\r\n?/g, '\n');
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code) => put(`<pre><code>${esc(code.replace(/\n+$/, ''))}</code></pre>`));
  text = text.replace(/`([^`\n]+)`/g, (_, code) => put(`<code>${esc(code)}</code>`));
  text = esc(text);

  const lines = text.split('\n');
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inlineMd(para.join('\n'))}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  for (const line of lines) {
    const t = line.trim();
    if (/^\u0000\d+\u0000$/.test(t)) { flushPara(); closeList(); out.push(t); continue; }
    if (!t) { flushPara(); closeList(); continue; }
    let m;
    if ((m = t.match(/^#{1,6}\s+(.*)$/))) { flushPara(); closeList(); out.push(`<p><strong>${inlineMd(m[1])}</strong></p>`); continue; }
    if ((m = t.match(/^(?:[-*•])\s+(.*)$/))) {
      flushPara();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
      continue;
    }
    if ((m = t.match(/^\d+[.)]\s+(.*)$/))) {
      flushPara();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inlineMd(m[1])}</li>`);
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(t)) { flushPara(); closeList(); continue; }
    closeList();
    para.push(t);
  }
  flushPara();
  closeList();
  return out.join('\n').replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)] ?? '');
}

/* ---------- Аналитика нагрузки (CPU / GPU) ---------- */

const PERF_LIVE_POINTS = 90;

function pluralRu(n, one, few, many) {
  const a = Math.abs(Number(n)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

const perfIsNum = (v) => typeof v === 'number' && Number.isFinite(v);
const perfClamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));
const perfPct = (v) => (perfIsNum(v) ? `${Math.round(v)}%` : '—');

function perfDur(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

function perfDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function perfClock(ts) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function mbToGb(mb) {
  return (Number(mb) / 1024).toFixed(1).replace('.', ',');
}

function summarizePerfSamples(samples, durationMs) {
  const list = Array.isArray(samples) ? samples : [];
  const nums = (arr) => arr.filter(perfIsNum);
  const cpu = nums(list.map((s) => s.cpu));
  const gList = list.filter((s) => s.gpu && s.gpu.available && perfIsNum(s.gpu.util));
  const gpu = gList.map((s) => s.gpu.util);
  const temps = nums(gList.map((s) => s.gpu.tempC));
  const vrams = nums(gList.map((s) => s.gpu.memUsedMb));
  const rams = nums(list.map((s) => s.ramPct));
  const gameCount = list.filter((s) => s.gameRunning).length;
  const vramTotal = gList.map((s) => s.gpu.memTotalMb).find(perfIsNum);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const r1 = (v) => (perfIsNum(v) ? Math.round(v * 10) / 10 : null);
  return {
    sampleCount: list.length,
    durationMs: Math.max(0, Math.round(durationMs || 0)),
    cpuAvg: r1(avg(cpu)),
    cpuMax: cpu.length ? r1(Math.max(...cpu)) : null,
    gpuAvg: r1(avg(gpu)),
    gpuMax: gpu.length ? r1(Math.max(...gpu)) : null,
    gpuSamples: gpu.length,
    gpuTempMax: temps.length ? r1(Math.max(...temps)) : null,
    vramMaxMb: vrams.length ? Math.round(Math.max(...vrams)) : null,
    vramTotalMb: perfIsNum(vramTotal) ? Math.round(vramTotal) : null,
    ramAvgPct: r1(avg(rams)),
    ramMaxPct: rams.length ? r1(Math.max(...rams)) : null,
    gameShare: list.length ? Math.round((gameCount / list.length) * 100) : 0,
  };
}

function perfVerdict(s) {
  if (!s || !s.sampleCount) return 'Замеров пока нет.';
  const cpu = s.cpuMax;
  const cpuAvg = s.cpuAvg;
  const gpu = s.gpuMax;
  const gpuAvg = s.gpuAvg;
  const gpuKnown = s.gpuSamples > 0 && perfIsNum(gpu) && perfIsNum(gpuAvg);
  const parts = [];
  if (gpuKnown) {
    if (gpu >= 92 && (!perfIsNum(cpu) || cpu < 82)) {
      parts.push(`<b>Упор в видеокарту:</b> GPU на пике ${perfPct(gpu)} (в среднем ${perfPct(gpuAvg)}). Сборка упирается в графику — помогут более лёгкие шейдеры или снижение настроек.`);
    } else if (perfIsNum(cpu) && cpu >= 90 && gpuAvg < 85) {
      parts.push(`<b>Упор в процессор:</b> CPU на пике ${perfPct(cpu)} (в среднем ${perfPct(cpuAvg)}), а GPU в среднем ${perfPct(gpuAvg)}. Узкое место — главный поток игры и моды; помогут оптимизации и наш мод многопотока.`);
    } else if (perfIsNum(cpu) && cpuAvg >= 70 && gpuAvg >= 70) {
      parts.push(`<b>Обе нагрузки высокие:</b> CPU в среднем ${perfPct(cpuAvg)} (пик ${perfPct(cpu)}), GPU в среднем ${perfPct(gpuAvg)} (пик ${perfPct(gpu)}). Запас небольшой.`);
    } else if (perfIsNum(cpu) && cpuAvg < 55 && gpuAvg < 55) {
      parts.push(`<b>Запас есть:</b> в среднем CPU ${perfPct(cpuAvg)} и GPU ${perfPct(gpuAvg)} (пики ${perfPct(cpu)} и ${perfPct(gpu)}). Сборка использует ресурсы умеренно.`);
    } else {
      parts.push(`<b>Смешанная нагрузка:</b> CPU в среднем ${perfPct(cpuAvg)} (пик ${perfPct(cpu)}), GPU в среднем ${perfPct(gpuAvg)} (пик ${perfPct(gpu)}).`);
    }
  } else if (perfIsNum(cpu)) {
    if (cpu >= 85) parts.push(`<b>Процессор загружен сильно:</b> пик ${perfPct(cpu)} (в среднем ${perfPct(cpuAvg)}). Данных по GPU нет — проверьте драйвер NVIDIA.`);
    else parts.push(`<b>Процессор:</b> в среднем ${perfPct(cpuAvg)}, пик ${perfPct(cpu)}. Данных по GPU нет — нужна видеокарта NVIDIA и рабочий nvidia-smi.`);
  }
  if (perfIsNum(s.gameShare) && s.gameShare < 10 && s.durationMs > 5000) {
    parts.push('Большую часть записи игра не была запущена — для оценки сборки запускайте запись вместе с игрой или включите автозапись.');
  }
  return parts.join(' ') || 'Замеров пока нет.';
}

function perfSummaryHtml(s) {
  if (!s || !s.sampleCount) return '<div class="perf-summary-empty">Замеров пока нет.</div>';
  const gpuKnown = s.gpuSamples > 0 && perfIsNum(s.gpuMax);
  const vram = perfIsNum(s.vramMaxMb) ? `${mbToGb(s.vramMaxMb)}${s.vramTotalMb ? ' / ' + mbToGb(s.vramTotalMb) : ''} ГБ` : '—';
  const gameText = s.gameShare >= 80 ? 'игра запущена' : s.gameShare > 0 ? `игра ${s.gameShare}% времени` : 'без запущенной игры';
  return `
    <div class="perf-sum-duration">Длительность <b>${perfDur(s.durationMs)}</b> · замеров <b>${s.sampleCount}</b> · ${esc(gameText)}</div>
    <div class="perf-sum-grid">
      <div class="perf-sum-item cpu"><div class="k">CPU средняя</div><div class="v">${perfPct(s.cpuAvg)}</div><div class="s">пик ${perfPct(s.cpuMax)}</div></div>
      <div class="perf-sum-item gpu"><div class="k">GPU средняя</div><div class="v">${gpuKnown ? perfPct(s.gpuAvg) : '—'}</div><div class="s">${gpuKnown ? 'пик ' + perfPct(s.gpuMax) : 'нет данных nvidia-smi'}</div></div>
      <div class="perf-sum-item temp"><div class="k">Температура GPU</div><div class="v">${perfIsNum(s.gpuTempMax) ? Math.round(s.gpuTempMax) + '°C' : '—'}</div><div class="s">VRAM ${vram}</div></div>
      <div class="perf-sum-item ram"><div class="k">ОЗУ системы</div><div class="v">${perfPct(s.ramAvgPct)}</div><div class="s">пик ${perfPct(s.ramMaxPct)}</div></div>
    </div>
    <p class="perf-verdict">${perfVerdict(s)}</p>`;
}

function perfSetBadge(el, v, noneText) {
  if (!el) return;
  if (!perfIsNum(v)) {
    el.textContent = noneText || '—';
    el.className = 'badge';
    return;
  }
  let text = 'норма';
  let cls = 'ok';
  if (v >= 92) { text = 'на пределе'; cls = 'err'; }
  else if (v >= 80) { text = 'высокая'; cls = 'warn'; }
  else if (v >= 55) { text = 'активно'; cls = 'cyan'; }
  el.textContent = text;
  el.className = 'badge ' + cls;
}

function perfLinePath(vals, xOf, W, H, single) {
  const segs = [];
  let cur = [];
  vals.forEach((v, i) => {
    if (v == null) {
      if (cur.length) { segs.push(cur); cur = []; }
      return;
    }
    cur.push([xOf(i, vals.length), H - (perfClamp(v) / 100) * H]);
  });
  if (cur.length) segs.push(cur);
  let d = '';
  for (const seg of segs) {
    if (seg.length === 1) {
      const [x, y] = seg[0];
      if (single === 'full') d += `M0 ${y.toFixed(1)} L${W} ${y.toFixed(1)} `;
      else if (single === 'stub') d += `M${Math.max(0, x - 16).toFixed(1)} ${y.toFixed(1)} L${x.toFixed(1)} ${y.toFixed(1)} `;
      continue;
    }
    d += seg.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') + ' ';
  }
  return d.trim();
}

function renderPerfZone() {
  const zone = $('#perfZone');
  if (!zone) return;
  const st = state.perf.status || {};
  const live = !!st.live;
  const rec = !!st.recording;
  const s = state.perf.lastSample;
  const cpu = s && perfIsNum(s.cpu) ? `${Math.round(s.cpu)}%` : '—';
  const gpu = s && s.gpu && s.gpu.available && perfIsNum(s.gpu.util) ? `${Math.round(s.gpu.util)}%` : '—';
  zone.classList.toggle('live', live);
  zone.classList.toggle('recording', rec);
  let label = 'Запись аналитики';
  if (rec) label = `Запись ${perfDur(state.perf.elapsedMs || st.recordingElapsedMs || 0)}`;
  else if (live) label = 'Онлайн';
  const vals = live ? `<span class="perf-zone-vals">CPU <b>${cpu}</b> · GPU <b>${gpu}</b></span>` : '';
  zone.innerHTML = `<span class="perf-zone-dot"></span><span class="perf-zone-text">${esc(label)}</span>${vals}`;
  const dot = $('#navPerfDot');
  if (dot) {
    dot.classList.toggle('hidden', !live);
    dot.classList.toggle('live', live && !rec);
    dot.classList.toggle('rec', rec);
  }
}

function renderPerfButtons() {
  const st = state.perf.status || {};
  const rec = !!st.recording;
  const btn = $('#btnPerfRecord');
  if (btn) {
    btn.classList.toggle('recording', rec);
    btn.disabled = !!state.perf.busy;
  }
  const txt = $('#btnPerfRecordText');
  if (txt) txt.textContent = rec ? 'Остановить запись' : 'Начать запись';
  const ov = $('#btnPerfOverlayText');
  if (ov) ov.textContent = st.overlay ? 'Скрыть оверлей' : 'Показать оверлей';
  const zone = $('#perfZone');
  if (zone) zone.disabled = !!state.perf.busy;
}

function renderPerfTabs() {
  const liveTab = $('#perfChartTabLive');
  const recTab = $('#perfChartTabRec');
  if (liveTab) liveTab.classList.toggle('active', state.perf.view === 'live');
  const rec = state.perf.viewRecord;
  if (recTab) {
    recTab.classList.toggle('hidden', !rec);
    recTab.classList.toggle('active', state.perf.view === 'record' && !!rec);
    if (rec) recTab.textContent = `Итог записи · ${perfDur(rec.durationMs)}`;
  }
}

function renderPerfHero() {
  const st = state.perf.status || {};
  const s = state.perf.lastSample;
  const rec = !!st.recording;
  const live = !!st.live;
  const gpuOk = !!(s && s.gpu && s.gpu.available && perfIsNum(s.gpu.util));
  const he = $('#perfHeroCpu');
  const hg = $('#perfHeroGpu');
  if (he) he.textContent = s && perfIsNum(s.cpu) ? perfPct(s.cpu) : '—';
  if (hg) hg.textContent = gpuOk ? perfPct(s.gpu.util) : '—';
  const sub = $('#perfHeroSub');
  if (sub) {
    sub.textContent = rec
      ? `● Запись ${perfDur(state.perf.elapsedMs || st.recordingElapsedMs || 0)}`
      : live
        ? 'Мониторинг включён'
        : 'Запись не идёт';
    sub.className = 'perf-now-sub' + (rec ? ' rec' : live ? ' live' : '');
  }
}

function renderPerfMetrics() {
  const st = state.perf.status || {};
  const s = state.perf.lastSample;
  const live = !!st.live;
  const sys = st.system || {};

  const cpuName = $('#perfCpuName');
  if (cpuName) cpuName.textContent = sys.cpuModel || (state.info && state.info.cpuModel) || '—';
  const gpuName = $('#perfGpuName');
  if (gpuName) gpuName.textContent = (st.gpu && st.gpu.name) || (s && s.gpu && s.gpu.name) || 'NVIDIA (nvidia-smi)';
  const ramName = $('#perfRamName');
  if (ramName) ramName.textContent = sys.ramTotalMb ? `${mbToGb(sys.ramTotalMb)} ГБ всего` : 'вся система';

  // CPU
  const cpu = s && perfIsNum(s.cpu) ? s.cpu : null;
  $('#perfCpuVal').textContent = cpu == null ? '—' : String(Math.round(cpu));
  $('#perfCpuBar').style.width = `${perfClamp(cpu)}%`;
  $('#perfCpuBar').classList.toggle('hot', cpu != null && cpu >= 85);
  perfSetBadge($('#perfCpuBadge'), cpu, 'нет данных');
  $('#perfCpuMeta').textContent = live
    ? cpu == null
      ? 'Первый замер…'
      : `${sys.cores || '—'} логических потоков · нагрузка всей системы`
    : 'Мониторинг выключен — нажмите «Начать запись»';

  // GPU
  const g = s && s.gpu ? s.gpu : null;
  const gpuOk = !!(g && g.available && perfIsNum(g.util));
  $('#perfGpuVal').textContent = gpuOk ? String(Math.round(g.util)) : '—';
  $('#perfGpuBar').style.width = gpuOk ? `${perfClamp(g.util)}%` : '0%';
  $('#perfGpuBar').classList.toggle('hot', gpuOk && g.util >= 90);
  if (gpuOk) {
    perfSetBadge($('#perfGpuBadge'), g.util, '');
    const bits = [];
    if (perfIsNum(g.tempC)) bits.push(`${Math.round(g.tempC)}°C`);
    if (perfIsNum(g.memUsedMb) && perfIsNum(g.memTotalMb)) bits.push(`VRAM ${mbToGb(g.memUsedMb)} / ${mbToGb(g.memTotalMb)} ГБ`);
    if (perfIsNum(g.powerW)) bits.push(`${Math.round(g.powerW)} Вт`);
    $('#perfGpuMeta').textContent = bits.join(' · ') || 'Видеокарта NVIDIA';
  } else if (live && !s) {
    perfSetBadge($('#perfGpuBadge'), null, 'первый замер');
    $('#perfGpuMeta').textContent = 'Ожидание данных nvidia-smi…';
  } else if (live) {
    perfSetBadge($('#perfGpuBadge'), null, 'нет данных');
    $('#perfGpuMeta').textContent = `${(g && g.error) || 'nvidia-smi недоступен'} — нагрузка GPU доступна только для видеокарт NVIDIA.`;
  } else {
    perfSetBadge($('#perfGpuBadge'), null, '—');
    $('#perfGpuMeta').textContent = 'Нагрузка GPU доступна для видеокарт NVIDIA (через nvidia-smi)';
  }

  // ОЗУ
  const ramPct = s && perfIsNum(s.ramPct) ? s.ramPct : null;
  $('#perfRamVal').textContent = ramPct == null ? '—' : String(Math.round(ramPct));
  $('#perfRamBar').style.width = `${perfClamp(ramPct)}%`;
  $('#perfRamBar').classList.toggle('hot', ramPct != null && ramPct >= 90);
  perfSetBadge($('#perfRamBadge'), ramPct, 'ОЗУ');
  $('#perfRamMeta').textContent = s && perfIsNum(s.ramUsedMb) && perfIsNum(s.ramTotalMb)
    ? `${mbToGb(s.ramUsedMb)} / ${mbToGb(s.ramTotalMb)} ГБ занято системой`
    : '—';
}

function renderPerfChart() {
  const svg = $('#perfChart');
  const empty = $('#perfChartEmpty');
  if (!svg) return;
  const st = state.perf.status || {};
  const W = 720;
  const H = 200;
  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const y = (H * i) / 4;
    grid += `<line class="perf-grid-line${i === 2 ? ' mid' : ''}" x1="0" y1="${y}" x2="${W}" y2="${y}"/>`;
  }

  let samples = state.perf.live;
  let mode = 'live';
  let title = 'График нагрузки · реальное время';
  if (state.perf.view === 'record' && state.perf.viewRecord) {
    samples = state.perf.viewRecord.samples || [];
    mode = 'record';
    title = `Запись от ${perfDateTime(state.perf.viewRecord.createdAt)}`;
  } else if (st.recording) {
    samples = state.perf.rec;
    mode = 'record';
    title = 'График нагрузки · идёт запись';
  }
  const titleEl = $('#perfChartTitle');
  if (titleEl) titleEl.textContent = title;

  // Прореживаем длинные записи, чтобы график оставался быстрым
  let data = samples || [];
  if (data.length > 600) {
    const step = Math.ceil(data.length / 600);
    data = data.filter((_, i) => i % step === 0 || i === data.length - 1);
  }

  const n = data.length;
  const cpuVals = data.map((s) => (perfIsNum(s.cpu) ? s.cpu : null));
  const gpuVals = data.map((s) => (s.gpu && s.gpu.available && perfIsNum(s.gpu.util) ? s.gpu.util : null));
  const hasCpu = cpuVals.some((v) => v != null);
  const hasGpu = gpuVals.some((v) => v != null);

  let xOf;
  if (mode === 'live') {
    const slots = PERF_LIVE_POINTS;
    xOf = (i, len) => (W * (slots - len + i)) / (slots - 1);
  } else {
    xOf = (i, len) => (len <= 1 ? W : (W * i) / (len - 1));
  }

  let body = grid;
  const singleMode = mode === 'live' ? 'stub' : 'full';
  if (hasCpu) body += `<path class="perf-line cpu" d="${perfLinePath(cpuVals, xOf, W, H, singleMode)}"/>`;
  if (hasGpu) body += `<path class="perf-line gpu" d="${perfLinePath(gpuVals, xOf, W, H, singleMode)}"/>`;
  svg.innerHTML = body;

  const showEmpty = !hasCpu && !hasGpu;
  if (empty) {
    empty.classList.toggle('hidden', !showEmpty);
    if (showEmpty) {
      if (state.perf.view === 'record' && state.perf.viewRecord) empty.textContent = 'В этой записи нет замеров.';
      else if (st.recording) empty.textContent = 'Ждём первый замер…';
      else if (st.live) empty.textContent = 'Мониторинг включён — первые замеры появятся через секунду…';
      else empty.textContent = 'Нажмите «Начать запись» или включите оверлей — здесь появится график нагрузки CPU и GPU.';
    }
  }

  const first = data[0];
  const last = data[n - 1];
  const startEl = $('#perfChartStart');
  const endEl = $('#perfChartEnd');
  const badgeEl = $('#perfChartBadge');
  if (mode === 'live') {
    if (startEl) startEl.textContent = '−90 с';
    if (endEl) endEl.textContent = st.live ? 'сейчас' : '—';
    if (badgeEl) {
      badgeEl.textContent = st.live ? 'онлайн' : 'ожидание';
      badgeEl.className = 'badge' + (st.live ? ' ok' : '');
    }
  } else {
    if (startEl) startEl.textContent = first ? `старт ${perfClock(first.t)}` : '—';
    if (endEl) endEl.textContent = last ? `конец ${perfClock(last.t)}` : '—';
    const durMs = state.perf.view === 'record' && state.perf.viewRecord
      ? state.perf.viewRecord.durationMs
      : state.perf.elapsedMs || st.recordingElapsedMs || 0;
    if (badgeEl) {
      badgeEl.textContent = `запись · ${perfDur(durMs)}`;
      badgeEl.className = 'badge warn';
    }
  }
}

function renderPerfSummary() {
  const badge = $('#perfSummaryBadge');
  const body = $('#perfSummaryBody');
  if (!badge || !body) return;
  const st = state.perf.status || {};
  if (st.recording) {
    const sum = summarizePerfSamples(state.perf.rec, state.perf.elapsedMs || st.recordingElapsedMs || 0);
    badge.textContent = 'идёт запись';
    badge.className = 'badge warn';
    body.innerHTML = perfSummaryHtml(sum);
    return;
  }
  if (state.perf.view === 'record' && state.perf.viewRecord) {
    const rec = state.perf.viewRecord;
    badge.textContent = 'запись · ' + perfDur(rec.durationMs);
    badge.className = 'badge ok';
    body.innerHTML = perfSummaryHtml(rec.summary);
    return;
  }
  const latest = state.perf.records[0];
  if (latest) {
    badge.textContent = 'последняя · ' + perfDur(latest.durationMs);
    badge.className = 'badge';
    body.innerHTML = perfSummaryHtml(latest.summary);
    return;
  }
  badge.textContent = '—';
  badge.className = 'badge';
  body.innerHTML = '<div class="perf-summary-empty">Пока нет записей. Во время игры видно, что упирается в потолок — процессор или видеокарта, — и сколько ресурсов сборка ест в среднем и на пике.</div>';
}

function renderPerfSwitches() {
  const st = state.perf.status || {};
  const ov = $('#perfOverlayToggle');
  if (ov) ov.checked = !!st.overlay;
  const ar = $('#perfAutoRecord');
  if (ar) ar.checked = !!(state.info && state.info.settings && state.info.settings.perfAutoRecord);
}

function renderPerfLive() {
  renderPerfZone();
  renderPerfButtons();
  renderPerfTabs();
  renderPerfHero();
  renderPerfMetrics();
  renderPerfChart();
  renderPerfSummary();
  renderPerfSwitches();
}

function renderPerfRecords() {
  const root = $('#perfRecords');
  const cnt = $('#perfRecordsCount');
  if (!root) return;
  const list = state.perf.records || [];
  if (cnt) cnt.textContent = list.length ? `${list.length} ${pluralRu(list.length, 'запись', 'записи', 'записей')}` : '';
  if (!list.length) {
    root.innerHTML = '<div class="perf-records-empty">Записей пока нет. Нажмите «Начать запись» — после остановки запись появится здесь.</div>';
    return;
  }
  const activeId = state.perf.view === 'record' && state.perf.viewRecord ? state.perf.viewRecord.id : '';
  root.innerHTML = list
    .map((r) => {
      const s = r.summary || {};
      const gpuKnown = s.gpuSamples > 0 && perfIsNum(s.gpuMax);
      return `<div class="perf-record${r.id === activeId ? ' active' : ''}">
        <div class="perf-record-main"><b>${esc(perfDateTime(r.createdAt))}</b><span>${perfDur(r.durationMs)} · ${s.sampleCount || 0} замеров${s.gameShare ? '' : ' · без игры'}</span></div>
        <div class="perf-record-stats">
          <span class="perf-chip cpu">CPU ${perfPct(s.cpuAvg)} / пик ${perfPct(s.cpuMax)}</span>
          <span class="perf-chip gpu">GPU ${gpuKnown ? perfPct(s.gpuAvg) + ' / пик ' + perfPct(s.gpuMax) : '—'}</span>
          ${perfIsNum(s.gpuTempMax) ? `<span class="perf-chip">${Math.round(s.gpuTempMax)}°C</span>` : ''}
          ${s.gameShare >= 50 ? '<span class="perf-chip game">с игрой</span>' : ''}
        </div>
        <div class="perf-record-actions">
          <button class="btn btn-ghost btn-sm" data-perf-open="${esc(r.id)}">Открыть</button>
          <button class="icon-btn danger" data-perf-del="${esc(r.id)}" title="Удалить запись">${icon('trash')}</button>
        </div>
      </div>`;
    })
    .join('');
}

function renderPerf() {
  renderPerfLive();
  renderPerfRecords();
}

async function loadPerfRecords() {
  try {
    state.perf.records = await api.perf.list();
    state.perf.recordsLoaded = true;
    renderPerfRecords();
    renderPerfSummary();
  } catch {}
}

async function refreshPerf() {
  try {
    const st = await api.perf.status();
    applyPerfStatus(st, { full: true });
    await loadPerfRecords();
    renderPerf();
  } catch (e) {
    toast('Не удалось получить данные аналитики: ' + e.message, 'error', 6000);
  }
}

function applyPerfStatus(st, opts = {}) {
  if (!st) return;
  const prev = state.perf.status;
  const wasRec = !!(prev && prev.recording);
  const sameRec = !!(prev && prev.recording && st.recording && prev.recordStartedAt === st.recordStartedAt);
  state.perf.status = st;
  if (st.lastSample) state.perf.lastSample = st.lastSample;
  if (st.recording) state.perf.elapsedMs = st.recordingElapsedMs || 0;

  if (st.live || st.recording) {
    if (!prev || !prev.live || !sameRec || opts.full) {
      state.perf.live = (st.liveSamples || []).slice(-PERF_LIVE_POINTS);
    }
  } else {
    state.perf.live = [];
  }

  if (st.recording) {
    if (!sameRec || opts.full) {
      state.perf.rec = (st.recordSamples || []).slice();
      state.perf.view = 'live';
      state.perf.viewRecord = null;
    }
  } else {
    state.perf.rec = [];
    if (wasRec) state.perf.view = 'record'; // сейчас придёт perf:saved с готовой записью
  }
  renderPerf();
}

function onPerfSample(evt) {
  if (!evt || !evt.sample) return;
  state.perf.lastSample = evt.sample;
  if (evt.live) {
    state.perf.live.push(evt.sample);
    if (state.perf.live.length > PERF_LIVE_POINTS) state.perf.live.splice(0, state.perf.live.length - PERF_LIVE_POINTS);
  }
  if (evt.recording) {
    state.perf.rec.push(evt.sample);
    state.perf.elapsedMs = evt.recordingElapsedMs || 0;
    if (state.perf.status) {
      state.perf.status.recordingElapsedMs = state.perf.elapsedMs;
      state.perf.status.live = true;
      state.perf.status.recording = true;
    }
  }
  // Свёрнутое окно не перерисовываем на каждый замер — обновим всё при возврате
  if (document.hidden) return;
  if (state.page === 'analytics') renderPerfLive();
  else renderPerfZone();
}

function onPerfState(st) {
  try {
    applyPerfStatus(st);
  } catch {}
}

async function onPerfSaved(saved) {
  if (!saved || !saved.id) return;
  await loadPerfRecords();
  try {
    const rec = await api.perf.get(saved.id);
    state.perf.viewRecord = rec;
    state.perf.view = 'record';
  } catch {}
  renderPerf();
  toast(`Запись аналитики сохранена: ${perfDur(saved.durationMs)}`, 'success', 3600);
}

async function togglePerfRecord() {
  if (state.perf.busy) return;
  const st = state.perf.status || {};
  state.perf.busy = true;
  renderPerfButtons();
  try {
    if (st.recording) {
      await api.perf.stopRecord();
    } else {
      const next = await api.perf.startRecord();
      applyPerfStatus(next, { full: true });
      if (state.page !== 'analytics') navigate('analytics');
      toast('Запись аналитики начата — оверлей в левом верхнем углу экрана', 'success', 4200);
    }
  } catch (e) {
    toast(e.message || 'Не удалось изменить запись', 'error');
  } finally {
    state.perf.busy = false;
    renderPerfLive();
  }
}

async function openPerfRecord(id) {
  try {
    const rec = await api.perf.get(id);
    state.perf.viewRecord = rec;
    state.perf.view = 'record';
    renderPerf();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function deletePerfRecord(id) {
  try {
    const list = await api.perf.remove(id);
    state.perf.records = list || [];
    if (state.perf.viewRecord && state.perf.viewRecord.id === id) {
      state.perf.viewRecord = null;
      state.perf.view = 'live';
    }
    renderPerf();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function initPerf() {
  try {
    const st = await api.perf.status();
    applyPerfStatus(st, { full: true });
  } catch {}
  renderPerfZone();
}

function bindPerf() {
  on('#perfZone', 'click', togglePerfRecord);
  on('#btnPerfRecord', 'click', togglePerfRecord);
  on('#btnPerfOverlay', 'click', async () => {
    const st = state.perf.status || {};
    try {
      const next = await api.perf.setOverlay(!st.overlay);
      applyPerfStatus(next, { full: true });
    } catch (e) { toast(e.message, 'error'); }
  });
  on('#perfOverlayToggle', 'change', async (e) => {
    try {
      const next = await api.perf.setOverlay(!!e.target.checked);
      applyPerfStatus(next, { full: true });
    } catch (err) {
      toast(err.message, 'error');
      renderPerfLive();
    }
  });
  on('#perfAutoRecord', 'change', async (e) => {
    try {
      const info = await api.settings.update({ perfAutoRecord: !!e.target.checked });
      if (info) state.info = info;
      toast(e.target.checked ? 'Автозапись включена: запись и оверлей стартуют вместе с игрой' : 'Автозапись выключена', 'info', 3200);
    } catch (err) {
      toast(err.message, 'error');
    }
    renderPerfLive();
  });
  on('#btnPerfFolder', 'click', () => api.shell.open('perf').catch((e) => toast(e.message, 'error')));
  on('#perfChartTabLive', 'click', () => { state.perf.view = 'live'; renderPerfLive(); });
  on('#perfChartTabRec', 'click', () => {
    if (state.perf.viewRecord) { state.perf.view = 'record'; renderPerfLive(); }
  });
  on('#perfRecords', 'click', (e) => {
    const openBtn = e.target.closest('[data-perf-open]');
    if (openBtn) { openPerfRecord(openBtn.dataset.perfOpen); return; }
    const delBtn = e.target.closest('[data-perf-del]');
    if (delBtn) deletePerfRecord(delBtn.dataset.perfDel);
  });
}

/* ---------- События из main ---------- */

const onModsChanged = debounce(async () => {
  await loadMods();
  await loadPacks('shader');
  await loadPacks('resourcepack');
  scheduleBoostRefresh();
  scheduleCatalogRefresh.mod();
  scheduleCatalogRefresh.shader();
  scheduleCatalogRefresh.resourcepack();
}, 250);

const onPacksIdentified = debounce(async () => {
  await loadPacks('shader');
  await loadPacks('resourcepack');
  scheduleCatalogRefresh.shader();
  scheduleCatalogRefresh.resourcepack();
}, 350);

function bindAppEvents() {
  api.on('mods:changed', onModsChanged);
  api.on('packs:identified', onPacksIdentified);
  api.on('catalog:progress', (p) => {
    if (!p) return;
    const def = CATALOG_DEFS[p.kind || 'mod'];
    if (!def) return;
    if (state.page === def.page && def.state().installing.size) {
      const busy = p.stage === 'resolving' || p.stage === 'downloading';
      setCatalogSummary(def, `${p.text || 'Установка…'}${busy ? '…' : ''}`, busy);
    }
  });
  api.on('boost:progress', handleBoostProgress);
  api.on('versions:progress', handleVersionProgress);
  api.on('modpacks:progress', handleModpackProgress);
  api.on('migration:progress', (p) => {
    const st = state.migration;
    if (!st.transferring) return;
    st.progress = p || null;
    const t = $('#migrationProgressText');
    if (t) t.textContent = (p && p.text) || 'Переношу данные…';
    else renderMigration();
  });
  api.on('ai:event', handleAiEvent);
  api.on('ai:setupProgress', (p) => {
    const oc = state.opencode;
    if (!oc.busy || !p) return;
    oc.progress = p;
    renderOpenCodeUi();
  });
  api.on('social:event', handleSocialEvent);
  api.on('groups:changed', handleGroupsChanged);
  api.on('perf:sample', onPerfSample);
  api.on('perf:state', onPerfState);
  api.on('perf:saved', onPerfSaved);
  api.on('versions:changed', scheduleVersionsRefresh);
  api.on('versions:changed', scheduleModpacksRefresh);
  window.addEventListener('focus', scheduleVersionsRefresh);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.page === 'analytics') renderPerfLive();
    else renderPerfZone();
    scheduleVersionsRefresh();
  });
  let serverSocialTimer = null;
  api.on('server:changed', (p) => {
    if (p) state.server.status = { ...(state.server.status || {}), ...p };
    renderHomeServer();
    if (serverSocialTimer) clearTimeout(serverSocialTimer);
    serverSocialTimer = setTimeout(() => {
      serverSocialTimer = null;
      loadSocial(true).then(() => {
        if (state.social.profileWith) renderFriendModal();
        if (state.social.join && state.social.join.mode !== 'checking' && !state.social.joinBusy) renderJoinModal();
      });
    }, 180);
  });
  api.on('updates:changed', (st) => {
    if (!st) return;
    state.updates.state = st;
    state.updates.loaded = true;
    renderUpdatesUi();
  });
  api.on('launch:event', handleLaunchEvent);
  api.on('launch:changed', async () => {
    try {
      const st = await api.launch.status();
      state.launch = { ...state.launch, ...st };
      updateLaunchUI();
    } catch {}
  });
}

/* ---------- Автоперевод описаний в карточках каталога ---------- */

const CYR_RE = /[А-Яа-яЁё]/;

function applyCardTranslation(el, ru) {
  if (!ru || !el) return;
  const orig = el.dataset.orig || '';
  el.textContent = ru;
  el.classList.add('translated');
  el.title = `Переведено автоматически${orig ? '\nОригинал: ' + orig : ''}`;
}

function translateCatalogCards(root) {
  if (!root) return;
  $$('.proj-desc[data-orig]', root).forEach((el) => {
    const orig = el.dataset.orig || '';
    if (!orig.trim() || CYR_RE.test(orig) || orig.trim().length < 3) return;
    if (state.translations[orig]) { applyCardTranslation(el, state.translations[orig]); return; }
    if (state.translations[orig] !== orig) state.catalogTranslateQueue.add(orig);
  });
  runCatalogTranslate();
}

async function runCatalogTranslate() {
  if (state.catalogTranslateBusy || !state.catalogTranslateQueue.size) return;
  state.catalogTranslateBusy = true;
  try {
    while (state.catalogTranslateQueue.size) {
      const batch = Array.from(state.catalogTranslateQueue).slice(0, 12);
      batch.forEach((t) => state.catalogTranslateQueue.delete(t));
      try {
        const res = await api.catalog.translate(batch);
        (res || []).forEach((r, i) => {
          const orig = batch[i];
          state.translations[orig] = r && r.translated && r.ru ? r.ru : orig;
        });
      } catch {
        batch.forEach((t) => { state.translations[t] = t; });
      }
      $$('.proj-desc[data-orig]').forEach((el) => {
        const orig = el.dataset.orig;
        const tr = orig ? state.translations[orig] : '';
        if (tr && tr !== orig && el.textContent === orig) applyCardTranslation(el, tr);
      });
    }
  } finally {
    state.catalogTranslateBusy = false;
  }
}

/* ---------- Профиль и аватарка ---------- */

function profileInfo() {
  return (state.info && state.info.profile) || { avatar: null, source: 'letter' };
}

function renderProfileUI() {
  const info = state.info;
  if (!info) return;
  const nick = info.settings.nickname || 'Игрок';
  const letter = (nick.trim().charAt(0) || 'K').toUpperCase();
  const p = profileInfo();
  const av = p.avatar ? `<img class="avatar-img" src="${esc(p.avatar)}" alt="">` : esc(letter);
  const side = $('#sideAvatar');
  if (side) side.innerHTML = av;
  const pp = $('#ppAvatar');
  if (pp) pp.innerHTML = av;
  const ppNick = $('#ppNick');
  if (ppNick) ppNick.textContent = nick;
  const srcEl = $('#ppSource');
  if (srcEl) srcEl.textContent = p.avatar && p.source === 'custom' ? 'Своя картинка' : p.source === 'skin' ? 'Лицо применённого скина' : 'Буква ника';
}

function syncProfile(profile) {
  if (!state.info) return;
  state.info.profile = profile || { avatar: null, source: 'letter' };
  renderProfileUI();
}

function openProfilePopover() {
  const pop = $('#profilePopover');
  if (!pop) return;
  renderProfileUI();
  pop.classList.remove('hidden');
  const c = $('#sideCard');
  if (c) c.classList.add('open');
}

function closeProfilePopover() {
  const pop = $('#profilePopover');
  if (pop) pop.classList.add('hidden');
  const c = $('#sideCard');
  if (c) c.classList.remove('open');
}

function toggleProfilePopover() {
  const pop = $('#profilePopover');
  if (!pop) return;
  if (pop.classList.contains('hidden')) openProfilePopover(); else closeProfilePopover();
}

function bindProfile() {
  on('#sideCard', 'click', (e) => { e.stopPropagation(); toggleProfilePopover(); });
  on('#sideCard', 'keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleProfilePopover(); }
  });
  on('#ppClose', 'click', () => closeProfilePopover());
  on('#profilePopover', 'click', (e) => {
    const nav = e.target.closest('[data-pp-nav]');
    if (nav) { closeProfilePopover(); navigate(nav.dataset.ppNav); return; }
    e.stopPropagation();
  });
  document.addEventListener('click', (e) => {
    const pop = $('#profilePopover');
    if (!pop || pop.classList.contains('hidden')) return;
    if (e.target.closest('#profilePopover') || e.target.closest('#sideCard')) return;
    closeProfilePopover();
  });
  on('#btnAvatarPick', 'click', async () => {
    try {
      const res = await api.profile.pickAvatar();
      if (!res || res.canceled) return;
      syncProfile(res.profile);
      toast('Аватарка обновлена', 'success', 2800);
    } catch (e) { toast('Не удалось загрузить аватарку: ' + e.message, 'error', 6500); }
  });
  on('#btnAvatarSkin', 'click', async () => {
    try {
      const p = await api.profile.fromSkin();
      syncProfile(p);
      toast('Аватарка взята из применённого скина', 'success', 3200);
    } catch (e) { toast(e.message, 'warn', 6000); }
  });
  on('#btnAvatarReset', 'click', async () => {
    try {
      const p = await api.profile.reset();
      syncProfile(p);
      toast('Аватарка сброшена — показывается буква ника', 'info', 3000);
    } catch (e) { toast(e.message, 'error', 6000); }
  });
}

/* ---------- Диалог подтверждения в стиле темы (вместо системных окон) ---------- */

let confirmResolve = null;

function uiConfirm(opts) {
  const o = typeof opts === 'string' ? { text: opts } : (opts || {});
  const modal = $('#confirmModal');
  if (!modal) return Promise.resolve(false);
  if (confirmResolve) closeConfirm(false);
  const danger = o.danger !== false;
  const card = $('#confirmCard');
  if (card) card.classList.toggle('danger', danger);
  const ic = $('#confirmIcon');
  if (ic) ic.innerHTML = `<svg class="ic"><use href="#i-${o.icon || (danger ? 'trash' : 'info')}"/></svg>`;
  const title = $('#confirmTitle');
  if (title) title.textContent = o.title || 'Подтвердите действие';
  const text = $('#confirmText');
  if (text) text.textContent = o.text || '';
  const note = $('#confirmNote');
  if (note) {
    note.textContent = o.note || '';
    note.classList.toggle('hidden', !o.note);
  }
  const ok = $('#confirmOk');
  const cancel = $('#confirmCancel');
  if (ok) {
    ok.textContent = o.confirmText || (danger ? 'Удалить' : 'Продолжить');
    ok.className = 'btn ' + (danger ? 'btn-danger-soft' : 'btn-primary');
  }
  if (cancel) cancel.textContent = o.cancelText || 'Отмена';
  modal.classList.remove('hidden');
  setTimeout(() => {
    try { (danger ? cancel : ok).focus(); } catch {}
  }, 30);
  return new Promise((resolve) => { confirmResolve = resolve; });
}

function closeConfirm(result) {
  const modal = $('#confirmModal');
  if (modal) modal.classList.add('hidden');
  const r = confirmResolve;
  confirmResolve = null;
  if (r) r(!!result);
}

function bindConfirm() {
  on('#confirmOk', 'click', () => closeConfirm(true));
  on('#confirmCancel', 'click', () => closeConfirm(false));
  on('#confirmModal', 'click', (e) => { if (e.target && e.target.id === 'confirmModal') closeConfirm(false); });
  on('#confirmModal', 'keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeConfirm(false); }
  });
}

/* ---------- Аккаунты игрока (офлайн, мультиаккаунт) ---------- */

function accountInitial(nick) {
  return ((nick || '?').trim().charAt(0) || '?').toUpperCase();
}

function currentAccounts() {
  const s = state.info && state.info.settings;
  return {
    list: s && Array.isArray(s.accounts) ? s.accounts : [],
    activeId: (s && s.activeAccountId) || '',
  };
}

/** Логотип Майкрософт (четыре квадрата) для строк официальных аккаунтов. */
function msLogoSvg(size = 16) {
  return `<svg viewBox="0 0 21 21" width="${size}" height="${size}" aria-hidden="true"><path fill="#f25022" d="M0 0h10v10H0z"/><path fill="#7fba00" d="M11 0h10v10H11z"/><path fill="#00a4ef" d="M0 11h10v10H0z"/><path fill="#ffb900" d="M11 11h10v10H11z"/></svg>`;
}

function renderAccountMenu() {
  const m = $('#accountMenu');
  if (!m) return;
  const { list, activeId } = currentAccounts();
  m.innerHTML = `<div class="ctx-label">Аккаунты</div>` +
    list.map((a) => {
      const active = a.id === activeId;
      const official = a.type === 'microsoft';
      const typeLabel = official ? 'Майкрософт · официальный' : 'офлайн';
      return `<button type="button" role="menuitem" class="${active ? 'active' : ''}" data-acc-switch="${esc(a.id)}">
        <span class="acc-avatar${official ? ' official' : ''}">${official ? msLogoSvg(16) : esc(accountInitial(a.nick))}</span>
        <span class="acc-meta"><span class="acc-nick">${esc(a.nick)}</span><span class="acc-type${official ? ' official' : ''}">${typeLabel}${active ? ' · активный' : ''}</span></span>
        ${active ? '<svg class="ic acc-check"><use href="#i-check"/></svg>' : ''}
      </button>`;
    }).join('') +
    `<div class="ctx-sep"></div>
    <button type="button" role="menuitem" class="acc-add" data-acc-add="1">${icon('plus')}<span>Добавить аккаунт</span></button>`;
}

function openAccountMenu(x, y) {
  const m = $('#accountMenu');
  if (!m) return;
  closeProfilePopover();
  closeFriendMenu();
  renderAccountMenu();
  m.classList.remove('hidden');
  const w = m.offsetWidth || 242;
  const h = m.offsetHeight || 220;
  const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - h - 8));
  m.style.left = left + 'px';
  m.style.top = top + 'px';
  state.accounts.menuOpen = true;
}

function closeAccountMenu() {
  const m = $('#accountMenu');
  if (m) m.classList.add('hidden');
  state.accounts.menuOpen = false;
}

function renderAccountModal() {
  const host = $('#accountList');
  if (!host) return;
  const { list, activeId } = currentAccounts();
  host.innerHTML = list.map((a) => {
    const active = a.id === activeId;
    const official = a.type === 'microsoft';
    const meta = official
      ? `Официальный аккаунт Майкрософт${a.hasMicrosoft === false ? ' · требуется войти заново' : ''}${active ? ' · активный' : ''}`
      : `Офлайн-аккаунт${a.login ? ' · логин: ' + esc(a.login) : ''}${a.hasPassword ? ' · пароль сохранён' : ''}${active ? ' · активный' : ''}`;
    return `<div class="acc-row${active ? ' active' : ''}${official ? ' official' : ''}">
      <div class="acc-row-main" role="button" tabindex="0" data-acc-switch-modal="${esc(a.id)}" title="${active ? 'Активный аккаунт' : 'Сделать активным'}">
        <span class="acc-row-avatar${official ? ' official' : ''}">${official ? msLogoSvg(17) : esc(accountInitial(a.nick))}</span>
        <div class="acc-row-info"><b>${esc(a.nick)}</b><span>${meta}</span></div>
      </div>
      ${active ? '<span class="chip ok">активен</span>' : `<button type="button" class="btn btn-ghost btn-sm" data-acc-switch-modal="${esc(a.id)}">Войти</button>`}
      <button type="button" class="icon-btn acc-row-del" data-acc-remove="${esc(a.id)}" title="Удалить аккаунт"${list.length <= 1 ? ' disabled' : ''}><svg class="ic"><use href="#i-trash"/></svg></button>
    </div>`;
  }).join('');
}

function openAccountModal() {
  closeAccountMenu();
  renderAccountModal();
  const m = $('#accountModal');
  if (m) m.classList.remove('hidden');
  if (!state.accounts.busy) {
    const st = $('#msLoginStatus');
    if (st) { st.textContent = ''; st.classList.add('hidden'); }
  }
  setTimeout(() => { try { $('#newAccountNick').focus(); } catch {} }, 50);
}

function closeAccountModal() {
  const m = $('#accountModal');
  if (m) m.classList.add('hidden');
}

function applyAccountInfo(info, okMsg) {
  if (!info) return;
  state.info = info;
  if (info.launch) state.launch = { ...state.launch, ...info.launch };
  // У другого аккаунта своя соцсеть (ID, друзья, чаты) — закрываем чужие модалки и сбрасываем переписку
  try { closeChatModal(); } catch {}
  try { closeFriendModal(); } catch {}
  try { closeFriendMenu(); } catch {}
  try { closeJoinModal(); } catch {}
  state.social.messages = [];
  renderChrome();
  renderHome();
  renderSettings();
  updateLaunchUI();
  renderProfileUI();
  renderAccountModal();
  if (state.accounts.menuOpen) renderAccountMenu();
  loadSocial(true);
  if (okMsg) toast(okMsg, 'success', 3600);
}

async function switchAccount(id) {
  if (!id || state.accounts.busy) return;
  const { list, activeId } = currentAccounts();
  const acc = list.find((a) => a.id === id);
  if (!acc) return;
  closeAccountMenu();
  if (id === activeId) return;
  state.accounts.busy = true;
  try {
    const info = await api.accounts.switch(id);
    const running = state.launch && (state.launch.state === 'running' || state.launch.state === 'launching');
    applyAccountInfo(info, `Аккаунт: ${acc.nick}${running ? ' (игра запущена — новый ник применится при следующем запуске)' : ''}`);
  } catch (e) {
    toast('Не удалось переключить аккаунт: ' + e.message, 'error', 6500);
  } finally {
    state.accounts.busy = false;
  }
}

async function addAccount() {
  const input = $('#newAccountNick');
  const loginInput = $('#newAccountLogin');
  const passInput = $('#newAccountPass');
  if (!input || state.accounts.busy) return;
  const nick = (input.value || '').trim();
  const login = ((loginInput && loginInput.value) || '').trim();
  const password = (passInput && passInput.value) || '';
  if (!nick) {
    toast('Введите никнейм для нового аккаунта', 'warn', 3200);
    input.focus();
    return;
  }
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nick)) {
    toast('Никнейм должен быть от 3 до 16 символов: латинские буквы, цифры и «_»', 'warn', 5000);
    input.focus();
    input.select();
    return;
  }
  if (login && !/^[\x21-\x7E]{1,64}$/.test(login)) {
    toast('Логин — латинские символы без пробелов (или оставьте поле пустым)', 'warn', 5000);
    if (loginInput) { loginInput.focus(); loginInput.select(); }
    return;
  }
  state.accounts.busy = true;
  const btn = $('#btnAccountAdd');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>Добавляю…'; }
  try {
    const info = await api.accounts.add(nick, { login, password });
    input.value = '';
    if (loginInput) loginInput.value = '';
    if (passInput) passInput.value = '';
    applyAccountInfo(info, `Аккаунт «${nick}» добавлен и выбран`);
    closeAccountModal();
  } catch (e) {
    toast('Не удалось добавить аккаунт: ' + e.message, 'error', 6500);
    input.focus();
    input.select();
  } finally {
    state.accounts.busy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}

/** Официальный вход Майкрософт: отдельное окно входа, затем аккаунт становится активным. */
async function loginMicrosoft() {
  if (state.accounts.busy) return;
  state.accounts.busy = true;
  closeAccountMenu();
  const btn = $('#btnMicrosoftLogin');
  const label = $('#btnMicrosoftLoginText');
  const status = $('#msLoginStatus');
  const old = btn ? btn.innerHTML : '';
  const setStatus = (text) => {
    if (!status) return;
    if (text) {
      status.textContent = text;
      status.classList.remove('hidden');
    } else {
      status.textContent = '';
      status.classList.add('hidden');
    }
  };
  if (btn) { btn.disabled = true; btn.classList.add('busy'); }
  if (label) label.textContent = 'Завершите вход в окне Майкрософт…';
  setStatus('Открываю окно Майкрософт…');
  try {
    const info = await api.accounts.loginMicrosoft();
    const activeId = info && info.settings && info.settings.activeAccountId;
    const acc = info && info.settings && Array.isArray(info.settings.accounts)
      ? info.settings.accounts.find((a) => a.id === activeId)
      : null;
    const nick = (info && info.login && info.login.nick) || (acc && acc.nick) || 'Майкрософт';
    applyAccountInfo(info, `Аккаунт Майкрософт «${nick}» добавлен и выбран`);
    closeAccountModal();
  } catch (e) {
    const msg = (e && e.message) || String(e);
    if (/отмен/i.test(msg)) toast(msg, 'warn', 4500);
    else toast('Не удалось войти через Майкрософт: ' + msg, 'error', 9000);
  } finally {
    state.accounts.busy = false;
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('busy');
      btn.innerHTML = old;
    }
    setStatus('');
  }
}

async function removeAccount(id) {
  const { list, activeId } = currentAccounts();
  const acc = list.find((a) => a.id === id);
  if (!acc) return;
  if (list.length <= 1) { toast('Нельзя удалить единственный аккаунт — останьтесь хотя бы с одним', 'warn', 4500); return; }
  const ok = await uiConfirm({
    title: 'Удалить аккаунт?',
    text: `Аккаунт «${acc.nick}» будет удалён из списка на этом компьютере.`,
    note: `${id === activeId ? 'Он сейчас активный — лаунчер автоматически переключится на другой аккаунт. ' : ''}Файлы игры, миры и настройки не затрагиваются. Друзья, чаты и статистика этого аккаунта в лаунчере стираются.`,
    confirmText: 'Удалить аккаунт',
    icon: 'trash',
  });
  if (!ok) return;
  try {
    const info = await api.accounts.remove(id);
    applyAccountInfo(info, `Аккаунт «${acc.nick}» удалён`);
  } catch (e) {
    toast('Не удалось удалить аккаунт: ' + e.message, 'error', 6500);
  }
}

function bindAccounts() {
  // ПКМ по карточке игрока в левом нижнем углу — меню аккаунтов
  on('#sideCard', 'contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openAccountMenu(e.clientX, e.clientY);
  });
  on('#accountMenu', 'contextmenu', (e) => e.preventDefault());
  on('#accountMenu', 'click', (e) => {
    const add = e.target.closest('[data-acc-add]');
    if (add) { openAccountModal(); return; }
    const sw = e.target.closest('[data-acc-switch]');
    if (sw) switchAccount(sw.dataset.accSwitch);
  });
  document.addEventListener('click', (e) => {
    const m = $('#accountMenu');
    if (!m || m.classList.contains('hidden')) return;
    if (e.target.closest('#accountMenu')) return;
    closeAccountMenu();
  });
  window.addEventListener('resize', () => closeAccountMenu());
  const contentEl = document.querySelector('.content');
  if (contentEl) contentEl.addEventListener('scroll', () => closeAccountMenu(), { passive: true });

  on('#ppAccounts', 'click', (e) => {
    e.stopPropagation();
    closeProfilePopover();
    openAccountModal();
  });
  on('#accountClose', 'click', () => closeAccountModal());
  on('#accountModal', 'click', (e) => { if (e.target === e.currentTarget) closeAccountModal(); });
  on('#btnAccountAdd', 'click', () => addAccount());
  on('#btnMicrosoftLogin', 'click', () => loginMicrosoft());
  // Этапы входа Майкрософт из main-процесса (окно → токен → Xbox → профиль → сохранение)
  api.on('auth:status', (p) => {
    const st = $('#msLoginStatus');
    const text = p && p.text ? String(p.text) : '';
    if (!st || !text || !state.accounts.busy) return;
    st.textContent = text;
    st.classList.remove('hidden');
  });
  on('#btnSecondWindow', 'click', async () => {
    try {
      await api.app.openSecond();
      toast('Открываю второе окно лаунчера — у него отдельный профиль и свой ID. Добавьте его ID в друзья, а в том окне — ваш ID.', 'info', 7500);
    } catch (e) {
      toast('Не удалось открыть второе окно: ' + e.message, 'error', 6500);
    }
  });
  on('#newAccountNick', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addAccount(); }
  });
  on('#accountList', 'click', (e) => {
    const rm = e.target.closest('[data-acc-remove]');
    if (rm) { removeAccount(rm.dataset.accRemove); return; }
    const sw = e.target.closest('[data-acc-switch-modal]');
    if (sw) switchAccount(sw.dataset.accSwitchModal);
  });
  on('#accountList', 'keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const sw = e.target.closest('[data-acc-switch-modal]');
    if (sw && sw.classList.contains('acc-row-main')) {
      e.preventDefault();
      switchAccount(sw.dataset.accSwitchModal);
    }
  });
}

/* ---------- Друзья: социальная система (ID, профили, чат, миры, сборки) ---------- */
/* ---------- Друзья: социальная система (ID, профили, чат, миры, сборки) ---------- */

function pluralFriends(n) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'друг';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'друга';
  return 'друзей';
}

function fmtPlaytime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return 'меньше минуты';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return mm ? `${h} ч ${mm} мин` : `${h} ч`;
  const d = Math.floor(h / 24);
  return `${d} д ${h % 24} ч`;
}

function fmtWhen(ts) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; }
}

function fmtTime(ts) {
  try { return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

function socialData() {
  return (state.social && state.social.data) || null;
}

function findSocialFriend(id) {
  const d = socialData();
  return d ? (d.friends || []).find((x) => x.id === id) || null : null;
}

function avatarInner(item) {
  if (item && item.head) return `<img src="${esc(item.head)}" alt="" class="friend-avatar-img">`;
  return esc(((item && (item.nick || item.id)) || '?').charAt(0).toUpperCase());
}

function socialChips(f) {
  const b = f.build || {};
  const chips = [];
  if (f.playing) {
    chips.push('<span class="chip playing">в игре</span>');
    if (b.lanPort) chips.push(`<span class="chip online">мир для сети открыт · порт ${esc(String(b.lanPort))}</span>`);
    else chips.push('<span class="chip dim">мир для сети не открыт</span>');
  } else if (f.online) {
    chips.push('<span class="chip online">в сети</span>');
  } else {
    chips.push('<span class="chip dim">не в сети</span>');
  }
  const srv = f.server || {};
  if (srv.running) {
    chips.push(`<span class="chip server">${icon('server', 'ic')}сервер запущен · мир «${esc(srv.world || '—')}» · порт ${esc(String(srv.port || 0))}${srv.players ? ` · игроков ${srv.players}${srv.maxPlayers ? '/' + srv.maxPlayers : ''}` : ''}</span>`);
  }
  if (b.mc) chips.push(`<span class="chip">MC ${esc(b.mc)}${b.loader ? ' · ' + esc(b.loader) : ''}</span>`);
  if (b.mc || b.modsCount) chips.push(`<span class="chip">${esc(b.buildName || 'сборка')} · ${b.modsCount || 0} модов</span>`);
  return chips.join('');
}

function renderVersionBars(byVersion, totalSec) {
  const entries = Object.entries(byVersion || {}).filter(([, v]) => Number(v) > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '<div class="fp-line muted">Пока нет данных о версиях</div>';
  const max = Number(entries[0][1]) || 1;
  const fav = entries[0][0];
  return `<div class="fp-line"><span>Любимая версия</span><b>${esc(fav)}</b></div>` +
    `<div class="fp-bars">` + entries.slice(0, 6).map(([v, sec]) =>
      `<div class="fp-bar-row"><span class="fp-bar-label" title="${esc(v)}">${esc(v)}</span><div class="fp-bar"><i style="width:${Math.max(4, Math.round((Number(sec) / max) * 100))}%"></i></div><span class="fp-bar-val">${esc(fmtPlaytime(sec))}</span></div>`
    ).join('') + '</div>';
}

async function loadSocial(silent) {
  if (state.social.loading) return;
  state.social.loading = true;
  try {
    const res = await api.social.state();
    state.social.data = res;
    renderSocial();
    // Если открыта модалка подключения к серверу друга — следим, чтобы сервер был ещё запущен
    const j = state.social.join;
    if (j && j.kind === 'server' && !state.social.joinBusy) {
      const fr = (res.friends || []).find((x) => x.id === j.id);
      if (fr) {
        const on = !!(fr.server && fr.server.running && fr.server.port);
        if (!on && j.mode !== 'checking' && j.mode !== 'error' && !j.busy) {
          j.mode = 'error';
          j.error = 'Друг остановил сервер';
          renderJoinModal();
        } else if (on) {
          const fresh = serverFriendAddr(fr);
          if (fresh && fresh !== j.addr && j.mode !== 'error') { j.addr = fresh; renderJoinModal(); }
        }
      }
    }
  } catch (e) {
    if (!silent) toast('Не удалось загрузить социальные данные: ' + e.message, 'error', 6000);
  } finally {
    state.social.loading = false;
  }
}

function renderSocial() {
  const d = socialData();
  if (!d) return;
  const me = d.me || {};

  // Мой профиль
  const av = $('#meAvatar');
  if (av) av.innerHTML = avatarInner({ head: me.head, nick: me.nick });
  const nick = $('#meNick'); if (nick) nick.textContent = me.nick || 'Игрок';
  const idEl = $('#meId'); if (idEl) idEl.textContent = me.id || '';
  const st = $('#meStatus');
  if (st) {
    const b = me.build || {};
    const stats = me.stats || {};
    const msrv = me.server || {};
    const relay = d.relay || {};
    let statusChip;
    if (relay.quotaBlocked) {
      statusChip = `<span class="chip warn" title="${esc(relay.error || 'Публичный релей ntfy.sh временно ограничил отправку')}. Друзья увидят ваш статус после сброса лимита.">релей ограничен</span>`;
    } else if (d.relayOk === false) {
      statusChip = `<span class="chip warn" title="${esc(relay.error || 'Не удалось отправить статус на релей')}">статус не отправлен</span>`;
    } else {
      statusChip = `<span class="chip online">в сети</span>`;
    }
    st.innerHTML = statusChip +
      `<span class="chip">${esc(b.buildName || 'сборка')} · MC ${esc(b.mc || '?')}${b.loader ? ' · ' + esc(b.loader) + (b.loaderVersion ? ' ' + esc(b.loaderVersion) : '') : ''}</span>` +
      `<span class="chip">${b.modsCount || 0} модов</span>` +
      `<span class="chip">наиграно ${esc(fmtPlaytime(stats.totalSec || 0))}</span>` +
      (msrv.running ? `<span class="chip server">${icon('server', 'ic')}мой сервер · мир «${esc(msrv.world || '—')}» · порт ${esc(String(msrv.port || 0))}</span>` : '');
  }
  const bio = $('#meBioInput');
  if (bio && document.activeElement !== bio) bio.value = me.bio || '';
  const statsEl = $('#meStats');
  if (statsEl) {
    const b = me.build || {};
    const stats = me.stats || {};
    statsEl.innerHTML = `
      <div class="social-me-stat"><span>Сборка</span><b>${esc(b.buildName || '—')}</b></div>
      <div class="social-me-stat"><span>Мир</span><b>${b.mc ? 'Minecraft ' + esc(b.mc) : '—'}${b.loader ? ' · ' + esc(b.loader) + (b.loaderVersion ? ' ' + esc(b.loaderVersion) : '') : ''}</b></div>
      <div class="social-me-stat"><span>Моды</span><b>${b.modsCount || 0} шт.</b></div>
      <div class="social-me-stat"><span>Наиграно</span><b>${esc(fmtPlaytime(stats.totalSec || 0))} · сессий: ${stats.sessions || 0}</b></div>`;
  }
  const note = $('#friendsNote'); if (note && d.note) note.textContent = d.note;
  renderSocialAccount(d.account);

  // Список друзей
  const list = $('#friendsList');
  const empty = $('#friendsEmpty');
  const count = $('#friendsCount');
  if (!list) return;
  const items = (d.friends || []).slice().sort((a, b) => {
    const rank = (f) => ((f.server && f.server.running && f.server.port) ? 0 : f.playing && f.build && f.build.lanPort ? 1 : f.playing ? 2 : f.online ? 3 : 4);
    return rank(a) - rank(b) || (a.nick || '').localeCompare(b.nick || '');
  });
  if (count) count.textContent = items.length ? `${items.length} ${pluralFriends(items.length)}` : '';
  if (empty) empty.classList.toggle('hidden', items.length > 0);
  list.innerHTML = items.map((f) => {
    const canJoin = !!(f.playing && f.build && f.build.lanPort);
    const srv = f.server || {};
    const canSrv = !!(srv.running && srv.port);
    const sub = f.bio ? `<div class="friend-bio" title="${esc(f.bio)}">${esc(f.bio)}</div>` : '';
    return `<div class="card friend-item${f.online ? ' online' : ''}${f.playing ? ' playing' : ''}${canSrv ? ' server-on' : ''}" data-id="${esc(f.id)}" data-friend-id="${esc(f.id)}" title="ЛКМ — открыть профиль, ПКМ — меню действий">
      <div class="friend-main" data-friend-open="${esc(f.id)}">
        <span class="friend-avatar">${avatarInner(f)}<i class="friend-dot"></i></span>
        <div class="friend-info">
          <div class="friend-name">${esc(f.nick || 'Друг без имени')}<span class="friend-id-mini">${esc(f.id)}</span></div>
          <div class="friend-chips">${socialChips(f)}</div>
          ${sub}
        </div>
      </div>
      <div class="friend-actions">
        <button class="btn ${canSrv ? 'btn-primary' : 'btn-ghost'} btn-sm" data-friend-join-server="${esc(f.id)}" title="${canSrv ? `Проверить сборку и подключиться к серверу друга${srv.world ? ' · мир «' + esc(srv.world) + '»' : ''} (порт ${esc(String(srv.port))})` : 'У друга сейчас не запущен сервер — попросите его нажать «Запустить сервер» на главной'}">${icon('server')}На сервер</button>
        <button class="btn ${canJoin ? 'btn-primary' : 'btn-ghost'} btn-sm" data-friend-join="${esc(f.id)}" title="${canJoin ? 'Проверить сборку и подключиться к миру друга (игра должна быть запущена у друга, мир открыт для сети)' : 'Друг не в игре или ещё не открыл мир для сети'}">${icon('play')}Подключиться</button>
        <button class="btn btn-ghost btn-sm" data-friend-chat="${esc(f.id)}" title="Открыть чат">${icon('chat')}Написать${f.unread ? ` <span class="unread-badge">${f.unread}</span>` : ''}</button>
        <button class="btn btn-ghost btn-sm" data-friend-profile="${esc(f.id)}" title="Открыть профиль">${icon('user')}Профиль</button>
      </div>
    </div>`;
  }).join('');

  if (state.social.profileWith) renderFriendModal();
  if (state.social.chatOpen) renderChatHead(findSocialFriend(state.social.chatWith));
}

/* ----- Мой профиль: ID, статус ----- */

async function copyToClipboard(text, okMsg) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  toast(ok ? (okMsg || 'Скопировано') : 'Не удалось скопировать — выделите текст вручную', ok ? 'success' : 'warn', 2600);
}

async function saveMyBio() {
  const ta = $('#meBioInput');
  if (!ta) return;
  const btn = $('#btnSaveBio');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>…'; }
  try {
    const res = await api.social.setBio(ta.value || '');
    state.social.data = res;
    renderSocial();
    toast('Статус сохранён — друзья увидят его в вашем профиле', 'success', 3200);
  } catch (e) {
    toast('Не удалось сохранить статус: ' + e.message, 'error', 5500);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}

async function addFriendBySocialId() {
  const input = $('#friendIdInput');
  if (!input) return;
  const raw = (input.value || '').trim();
  if (!raw) { toast('Введите ID друга вида KM-XXXX-XXXX-XXXX', 'warn', 3200); input.focus(); return; }
  if (state.social.busy) return;
  state.social.busy = true;
  const btn = $('#btnFriendAdd');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>Отправляю…'; }
  try {
    const res = await api.social.add(raw);
    state.social.data = res;
    input.value = '';
    renderSocial();
    toast('Запрос отправлен. Как только у друга будет открыт лаунчер, он появится в списке с ником и сборкой.', 'success', 5200);
  } catch (e) {
    toast(e.message, 'error', 6500);
  } finally {
    state.social.busy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}

async function removeFriendSocial(id, fromModal) {
  const f = findSocialFriend(id);
  const nick = f && f.nick ? f.nick : '';
  const ok = await uiConfirm({
    title: 'Удалить друга?',
    text: nick ? `Игрок ${nick} исчезнет из списка друзей.` : 'Игрок исчезнет из списка друзей.',
    note: 'История чата и сохранённая сборка этого друга тоже удалятся.',
    confirmText: 'Удалить из друзей',
    icon: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.social.remove(id);
    state.social.data = res;
    if (state.social.chatOpen && state.social.chatWith === id) closeChatModal();
    if (fromModal || state.social.profileWith === id) closeFriendModal();
    renderSocial();
    toast('Удалён из друзей', 'info', 2600);
  } catch (e) {
    toast('Не удалось удалить: ' + e.message, 'error', 5500);
  }
}

/* ----- Профиль друга ----- */

function openFriendModal(id) {
  closeFriendMenu();
  const f = findSocialFriend(id);
  if (!f) return;
  state.social.profileWith = id;
  renderFriendModal();
  const m = $('#friendModal');
  if (m) m.classList.remove('hidden');
}

function closeFriendModal() {
  const m = $('#friendModal');
  if (m) m.classList.add('hidden');
  state.social.profileWith = null;
}

function renderFriendModal() {
  const f = findSocialFriend(state.social.profileWith);
  const host = $('#friendModalBody');
  if (!host) return;
  if (!f) { closeFriendModal(); return; }
  const b = f.build || {};
  const srv = f.server || {};
  const stats = f.stats || f.profile && f.profile.stats || {};
  const canJoin = !!(f.playing && b.lanPort);
  const canSrv = !!(srv.running && srv.port);
  const ver = b.mc ? `Minecraft ${esc(b.mc)}${b.loader ? ' · ' + esc(b.loader) + (b.loaderVersion ? ' ' + esc(b.loaderVersion) : '') : ''}` : '—';
  const statusHtml = f.playing
    ? `<span class="fp-status playing">в игре</span>`
    : (f.online ? `<span class="fp-status online">в сети</span>` : `<span class="fp-status">не в сети</span>`);
  host.innerHTML = `
    <div class="fp-head">
      <span class="friend-avatar lg">${avatarInner(f)}</span>
      <div class="fp-head-info">
        <div class="fp-name">${esc(f.nick || 'Друг без имени')}${statusHtml}</div>
        <div class="fp-idrow"><code class="social-id">${esc(f.id)}</code><button class="btn btn-ghost btn-sm" data-fp-copy="${esc(f.id)}">${icon('copy')}Копировать ID</button></div>
        <div class="fp-bio${f.bio ? '' : ' muted'}">${f.bio ? '«' + esc(f.bio) + '»' : 'Статус не указан'}</div>
      </div>
    </div>
    <div class="fp-actions">
      <button class="btn btn-primary" data-fp-act="chat" data-id="${esc(f.id)}">${icon('chat')}Написать</button>
      <button class="btn ${canJoin ? 'btn-primary' : 'btn-ghost'}" data-fp-act="join" data-id="${esc(f.id)}" title="${canJoin ? 'Проверить сборку и подключиться к миру друга' : 'Друг не в игре или ещё не открыл мир для сети — проверка покажет, что нужно для подключения'}">${icon('play')}Подключиться</button>
      <button class="btn ${canSrv ? 'btn-primary' : 'btn-ghost'}" data-fp-act="joinserver" data-id="${esc(f.id)}" title="${canSrv ? 'Проверить сборку и подключиться к серверу друга' : 'У друга сейчас не запущен сервер'}">${icon('server')}На сервер</button>
      <button class="btn btn-ghost" data-fp-act="bundle" data-id="${esc(f.id)}">${icon('download')}Скачать сборку</button>
      <button class="btn btn-ghost danger" data-fp-act="remove" data-id="${esc(f.id)}">${icon('trash')}Удалить</button>
    </div>
    ${f.playing && !b.lanPort ? `<div class="note fp-note"><span>Друг сейчас в игре, но мир для сети ещё не открыт. Пусть он нажмёт в игре Esc → «Открыть для сети».</span></div>` : ''}
    ${!f.online ? `<div class="note fp-note"><span>Друг не в сети: показаны последние известные данные. Сообщения и сборка дойдут, когда он откроет лаунчер.</span></div>` : ''}
    <div class="fp-grid">
      <div class="fp-card">
        <h4>Сейчас</h4>
        <div class="fp-line"><span>Статус</span><b>${f.playing ? 'В игре' : (f.online ? 'В сети, не в игре' : 'Не в сети')}</b></div>
        <div class="fp-line"><span>Сборка</span><b>${esc(b.buildName || '—')}</b></div>
        <div class="fp-line"><span>Версия</span><b>${ver}</b></div>
        <div class="fp-line"><span>Моды</span><b>${b.modsCount ? esc(String(b.modsCount)) + ' шт.' : '—'}</b></div>
        ${f.playing && b.lanPort ? `<div class="fp-line"><span>Мир для сети</span><b>открыт, порт ${esc(String(b.lanPort))}</b></div>` : ''}
        <div class="fp-line"><span>Сервер</span><b>${canSrv ? `работает · «${esc(srv.world || 'мир')}» · порт ${esc(String(srv.port))}${srv.players ? ` · игроков ${srv.players}${srv.maxPlayers ? '/' + srv.maxPlayers : ''}` : ''}` : 'не запущен'}</b></div>
        ${f.online && (f.publicIp || f.lanIp || f.radminIp) ? `<div class="fp-line"><span>Сеть друга</span><b>${f.radminIp ? `Radmin ${esc(f.radminIp)}` : ''}${f.radminIp && (f.publicIp || f.lanIp) ? ' · ' : ''}${esc(f.publicIp || f.lanIp || '')}${f.publicIp && f.lanIp ? ' · LAN ' + esc(f.lanIp) : ''}</b></div>` : ''}
        <div class="fp-line"><span>В друзьях с</span><b>${f.addedAt ? esc(new Date(f.addedAt).toLocaleDateString('ru-RU')) : '—'}</b></div>
        <div class="fp-line"><span>Последняя активность</span><b>${f.online ? 'сейчас' : esc(fmtWhen(f.lastSeen))}</b></div>
      </div>
      <div class="fp-card">
        <h4>Наиграно</h4>
        <div class="fp-big">${esc(fmtPlaytime(stats.totalSec || 0))}</div>
        <div class="fp-line"><span>Сессий</span><b>${esc(String(stats.sessions || 0))}</b></div>
        ${renderVersionBars(stats.byVersion || {}, stats.totalSec || 0)}
      </div>
    </div>
    <div class="fp-hint">Сохранённая сборка друга: ${f.bundleAt ? esc(fmtWhen(f.bundleAt)) : 'ещё не скачивалась'}. При установке сборки ваши лишние или отличающиеся моды переносятся в папку launcher-backups, настройки и конфиги не меняются.</div>`;
}

/* ----- Контекстное меню по ПКМ ----- */

function openFriendMenu(id, x, y) {
  const f = findSocialFriend(id);
  const m = $('#friendMenu');
  if (!f || !m) return;
  state.social.menuWith = id;
  const canJoin = !!(f.playing && f.build && f.build.lanPort);
  const srvOn = !!(f.server && f.server.running);
  m.innerHTML = `<button data-fm-act="profile" data-id="${esc(id)}">${icon('user')}Открыть профиль</button>
    <button data-fm-act="chat" data-id="${esc(id)}">${icon('chat')}Написать сообщение</button>
    <button data-fm-act="joinserver" data-id="${esc(id)}">${icon('server')}Подключиться к серверу${srvOn ? '' : ' (не запущен)'}</button>
    <button data-fm-act="join" data-id="${esc(id)}">${icon('play')}Подключиться к миру${canJoin ? '' : (f.playing ? ' (мир не открыт)' : ' (друг не в игре)')}</button>
    <button data-fm-act="bundle" data-id="${esc(id)}">${icon('download')}Скачать сборку друга</button>
    <div class="ctx-sep"></div>
    <button data-fm-act="remove" data-id="${esc(id)}" class="danger">${icon('trash')}Удалить из друзей</button>`;
  m.classList.remove('hidden');
  const w = m.offsetWidth || 220;
  const h = m.offsetHeight || 200;
  const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - h - 8));
  m.style.left = left + 'px';
  m.style.top = top + 'px';
}

function closeFriendMenu() {
  const m = $('#friendMenu');
  if (m) m.classList.add('hidden');
  state.social.menuWith = null;
}

function handleFriendMenuAct(act, id) {
  closeFriendMenu();
  if (act === 'profile') openFriendModal(id);
  else if (act === 'chat') openChat(id);
  else if (act === 'join') joinFriend(id);
  else if (act === 'joinserver') joinFriendServer(id);
  else if (act === 'bundle') downloadFriendBuild(id);
  else if (act === 'remove') removeFriendSocial(id, state.social.profileWith === id);
}

/* ----- Чат ----- */

function renderChatHead(f) {
  const av = $('#chatAvatar');
  const nick = $('#chatNick');
  const sub = $('#chatSub');
  if (av) av.innerHTML = f ? avatarInner(f) : '?';
  if (nick) nick.textContent = f ? (f.nick || 'Друг без имени') : 'Чат';
  if (sub && f) {
    const b = f.build || {};
    const status = f.playing ? (b.lanPort ? 'в игре · мир для сети открыт' : 'в игре') : (f.online ? 'в сети' : 'не в сети');
    sub.textContent = `${status} · ${f.id} · ${b.buildName || 'сборка'} ${b.mc ? 'MC ' + b.mc : ''}`;
  }
}

function renderChatMessages(msgs, f) {
  const box = $('#socChatMessages');
  if (!box) return;
  const list = msgs || [];
  if (!list.length) {
    box.innerHTML = `<div class="sc-empty">Сообщений пока нет. Напишите первым — например, попросите друга открыть мир для сети (Esc → «Открыть для сети») и нажмите в его карточке «Играть».</div>`;
    return;
  }
  const nick = f ? (f.nick || 'Друг') : 'Друг';
  box.innerHTML = list.map((m) => {
    const mine = m.from === 'me';
    return `<div class="sc-msg${mine ? ' me' : ''}${m.failed ? ' failed' : ''}">
      <div class="sc-bubble">${esc(m.text)}</div>
      <div class="sc-meta">${esc(mine ? 'Вы' : nick)} · ${esc(fmtTime(m.at))}${m.failed ? ' · не отправлено (нет связи)' : ''}</div>
    </div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
}

async function openChat(id) {
  closeFriendMenu();
  const f = findSocialFriend(id);
  if (!f) return;
  state.social.chatWith = id;
  state.social.chatOpen = true;
  state.social.messages = [];
  const modal = $('#chatModal');
  if (modal) modal.classList.remove('hidden');
  renderChatHead(f);
  renderChatMessages([], f);
  try {
    const res = await api.social.getChat(id);
    if (state.social.chatWith !== id) return;
    state.social.data = res.state;
    state.social.messages = res.messages || [];
    renderSocial();
    renderChatHead(res.friend || f);
    renderChatMessages(state.social.messages, res.friend || f);
    setTimeout(() => { try { $('#chatInput').focus(); } catch {} }, 40);
  } catch (e) {
    toast('Не удалось открыть чат: ' + e.message, 'error', 6000);
  }
}

function closeChatModal() {
  const modal = $('#chatModal');
  if (modal) modal.classList.add('hidden');
  state.social.chatOpen = false;
  state.social.chatWith = null;
  state.social.messages = [];
}

async function sendChatMessage() {
  const id = state.social.chatWith;
  const input = $('#chatInput');
  if (!id || !input) return;
  const text = (input.value || '').trim();
  if (!text) { input.focus(); return; }
  const btn = $('#btnChatSend');
  if (btn) btn.disabled = true;
  try {
    const res = await api.social.send(id, text);
    input.value = '';
    try { input.style.height = ''; } catch {}
    if (state.social.chatWith !== id) return;
    state.social.data = res.state || state.social.data;
    state.social.messages = res.chat || [];
    renderSocial();
    renderChatMessages(state.social.messages, findSocialFriend(id));
    input.focus();
  } catch (e) {
    toast(e.message, 'error', 6500);
    // Показываем сообщение как «не отправлено», если оно успело сохраниться
    try {
      const res = await api.social.getChat(id);
      if (state.social.chatWith === id) {
        state.social.data = res.state;
        state.social.messages = res.messages || [];
        renderSocial();
        renderChatMessages(state.social.messages, res.friend || findSocialFriend(id));
      }
    } catch {}
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function refreshChatFromServer() {
  const id = state.social.chatWith;
  if (!id || !state.social.chatOpen) return;
  try {
    const res = await api.social.getChat(id);
    if (state.social.chatWith !== id) return;
    state.social.data = res.state;
    state.social.messages = res.messages || [];
    renderSocial();
    renderChatHead(res.friend || findSocialFriend(id));
    renderChatMessages(state.social.messages, res.friend || findSocialFriend(id));
  } catch {}
}

/* ----- Уведомления в правом нижнем углу ----- */

function dismissSocialNotif(el) {
  if (!el || !el.parentNode) return;
  try { clearTimeout(el._timer); } catch {}
  el.classList.add('out');
  setTimeout(() => { try { el.remove(); } catch {} }, 230);
}

function showSocialNotif(ev) {
  const box = $('#socialNotifs');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'snotif';
  el.dataset.id = ev.id || '';
  el.innerHTML = `<div class="snotif-head"><span class="snotif-dot"></span><b>Новое сообщение</b><span class="snotif-from">${esc(ev.nick || ev.id || 'друг')}</span></div>
    <div class="snotif-text">${esc(ev.text || '')}</div>
    <div class="snotif-actions"><button class="btn btn-primary btn-sm" data-snotif-open="${esc(ev.id || '')}">Открыть чат</button><button class="btn btn-ghost btn-sm" data-snotif-close="1">Скрыть</button></div>`;
  box.appendChild(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  el._timer = setTimeout(() => dismissSocialNotif(el), 16000);
}

let socialReloadTimer = null;
function scheduleSocialReload() {
  if (socialReloadTimer) return;
  socialReloadTimer = setTimeout(() => { socialReloadTimer = null; loadSocial(true); }, 120);
}

async function handleSocialEvent(ev) {
  if (!ev) return;
  if (ev.type === 'msg') {
    if (state.social.chatOpen && state.social.chatWith === ev.id) {
      try { const res = await api.social.read(ev.id); state.social.data = res; } catch {}
      await refreshChatFromServer();
      loadSocial(true);
    } else {
      showSocialNotif(ev);
      loadSocial(true);
    }
    return;
  }
  if (ev.type === 'newfriend') {
    toast(`В друзья добавился ${ev.nick || 'новый игрок'}${ev.id ? ' (' + ev.id + ')' : ''}`, 'info', 5200);
    loadSocial(true);
    return;
  }
  if (ev.type === 'build') { loadSocial(true); return; }
  if (ev.type === 'account') {
    // Аккаунт сменился в main-процессе: у него своя соцсеть — сбрасываем чужие модалки и перечитываем профиль
    closeChatModal();
    closeFriendModal();
    closeFriendMenu();
    closeJoinModal();
    state.social.messages = [];
    loadSocial(true);
    return;
  }
  if (ev.type === 'presence' || ev.type === 'state') scheduleSocialReload();
}

/* ----- Присоединение к миру друга, проверка и установка сборки ----- */

/** Хост друга для подключения: Radmin VPN (работает через интернет и при CGNAT), иначе LAN/публичный IP. */
function friendHost(f) {
  const me = (socialData() && socialData().me) || {};
  // Оба в Radmin VPN — идём по адресу Radmin: он доступен напрямую, даже если провайдер прячет нас за CGNAT
  if (me.radminIp && f && f.radminIp) return f.radminIp;
  const samePublic = !!(me.publicIp && f && f.publicIp && me.publicIp === f.publicIp);
  return samePublic && f && f.lanIp ? f.lanIp : ((f && (f.publicIp || f.lanIp)) || '');
}

function friendAddr(f) {
  if (!f || !f.playing || !f.build || !f.build.lanPort) return '';
  const host = friendHost(f);
  if (!host) return '';
  return `${host}:${f.build.lanPort}`;
}

/** Адрес сервера друга: тот же принцип, что и для мира по сети, но порт — серверный. */
function serverFriendAddr(f) {
  const srv = (f && f.server) || {};
  if (!srv.running || !srv.port) return '';
  const port = Number(srv.port) || 0;
  if (!port) return '';
  const host = friendHost(f);
  if (!host) return '';
  return `${host}:${port}`;
}

/** Общая проверка сборки и модов перед подключением (к миру по сети или к серверу друга). */
async function runJoinCheck(f, seq) {
  let res;
  try {
    res = await api.social.checkBuild(f.id, { timeout: 9000 });
  } catch (e) {
    if (seq !== state.social.joinSeq || !state.social.join) return;
    state.social.join.mode = 'error';
    state.social.join.error = (e && e.message) || String(e);
    renderJoinModal();
    return;
  }
  if (seq !== state.social.joinSeq || !state.social.join) return;
  const cur = findSocialFriend(f.id);
  if (!cur) { closeJoinModal(); return; }
  const j = state.social.join;
  const toServer = j.kind === 'server';
  const where = toServer ? 'серверу' : 'миру';
  j.check = res;
  // Сервер друга мог остановиться, пока шла проверка
  if (toServer && !(cur.server && cur.server.running && cur.server.port)) {
    j.mode = 'error';
    j.error = 'Друг остановил сервер, пока шла проверка';
    renderJoinModal();
    return;
  }
  if (!res.versionOk) { j.mode = 'version'; renderJoinModal(); return; }
  if (res.ok) {
    const n = (res.counts && res.counts.matched) || 0;
    const how = res.verified === false ? 'по данным друга' : `совпало файлов: ${n}`;
    if (isGameFull()) {
      j.mode = 'ready';
      renderJoinModal();
      toast(`Проверка пройдена: сборка и моды совпадают (${how}). Уже открыто два окна Minecraft — закройте одно из них, чтобы подключиться к ${where} друга.`, 'warn', 6500);
      return;
    }
    const second = gameWindowCount() > 0;
    toast(`Проверка пройдена: сборка и моды совпадают (${how}) — ${second ? 'открываю второе окно Minecraft и подключаюсь…' : 'подключаюсь…'}`, 'success', 5200);
    startJoinLaunch(j.addr, cur, j.kind);
    return;
  }
  if (!res.bundleAvailable || res.stale) {
    j.mode = res.stale ? 'stale' : 'nobundle';
    renderJoinModal();
    return;
  }
  j.mode = 'mods';
  renderJoinModal();
}

function joinFriend(id) {
  closeFriendMenu();
  const f = findSocialFriend(id);
  const d = socialData();
  if (!f || !d) return;
  if (!f.playing || !f.build || !f.build.lanPort) {
    const msg = f.playing
      ? 'Друг сейчас в игре, но ещё не открыл мир для сети. Пусть он в игре нажмёт Esc → «Открыть для сети», после этого можно подключаться. А если у друга запущен сервер — нажмите «На сервер».'
      : 'Друг сейчас не в игре. Пусть он запустит Minecraft, зайдёт в мир и нажмёт Esc → «Открыть для сети» — или поднимет сервер кнопкой «Запустить сервер» на главной, после этого можно подключаться.';
    toast(msg, 'warn', 8000);
    return;
  }
  // Проверка сборки работает и при запущенной игре: файлы на диске не меняются.
  // Закрыть текущую игру попросим только перед установкой модов и запуском.
  const addr = friendAddr(f);
  if (!addr) { toast('Не удалось определить адрес для подключения: у друга нет данных о сети.', 'warn', 5500); return; }
  const seq = (state.social.joinSeq = (state.social.joinSeq || 0) + 1);
  state.social.join = { id: f.id, kind: 'game', addr, mode: 'checking', check: null, busy: false, removeExtra: false };
  renderJoinModal();
  showJoinModal();
  runJoinCheck(f, seq);
}

/** Подключение к выделенному серверу друга (работает, даже если друг не в игре). */
function joinFriendServer(id) {
  closeFriendMenu();
  const f = findSocialFriend(id);
  const d = socialData();
  if (!f || !d) return;
  const srv = f.server || {};
  if (!srv.running || !srv.port) {
    const msg = f.online
      ? 'У друга сейчас не запущен сервер. Попросите его открыть лаунчер, на главной внизу выбрать мир и нажать «Запустить сервер» — после этого здесь появится активная кнопка подключения к серверу.'
      : 'Друг не в сети, поэтому его сервер сейчас недоступен. Как только он откроет лаунчер и запустит сервер, кнопка «На сервер» станет активной.';
    toast(msg, 'warn', 8000);
    return;
  }
  const addr = serverFriendAddr(f);
  if (!addr) { toast('Не удалось определить адрес сервера друга: нет данных о его сети.', 'warn', 5500); return; }
  const seq = (state.social.joinSeq = (state.social.joinSeq || 0) + 1);
  state.social.join = { id: f.id, kind: 'server', world: srv.world || '', addr, mode: 'checking', check: null, busy: false, removeExtra: false };
  renderJoinModal();
  showJoinModal();
  runJoinCheck(f, seq);
}

function showJoinModal() {
  const m = $('#joinModal');
  if (m) m.classList.remove('hidden');
}

function closeJoinModal() {
  const m = $('#joinModal');
  if (m) m.classList.add('hidden');
  state.social.joinSeq = (state.social.joinSeq || 0) + 1;
  state.social.join = null;
}

function joinProgress(text, spin, warn) {
  const el = $('#joinProgress');
  if (!el) return;
  if (!text) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.classList.toggle('warn', !!warn);
  el.innerHTML = `${spin ? '<span class="spinner"></span>' : icon(warn ? 'alert' : 'info')}<span>${esc(text)}</span>`;
}

function joinCompareCol(title, b, cls) {
  return `<div class="join-cmp-col${cls ? ' ' + cls : ''}"><h4>${esc(title)}</h4><b>${esc(b.buildName || 'сборка')}</b><span>Minecraft ${esc(b.mc || '?')}${b.loader ? ' · ' + esc(b.loader) + (b.loaderVersion ? ' ' + esc(b.loaderVersion) : '') : ''}</span><span>${Number(b.modsCount) || 0} модов · ${esc((b.buildName || '') + ' ' + (b.modsHash || ''))}</span></div>`;
}

function joinModStatus(it) {
  if (it.downloadable === true) return '<span class="join-tag ok">скачается с Modrinth</span>';
  if (it.downloadable === false) return '<span class="join-tag bad">нет на Modrinth</span>';
  return '<span class="join-tag warn">Modrinth недоступен</span>';
}

function joinGameFullWarn() {
  const max = gameMaxWindows();
  return `<div class="join-warn">${icon('alert')}<span>Уже открыто ${max === 2 ? 'два окна' : max + ' окна'} Minecraft — это максимум. Закройте одно из них, чтобы подключиться к другу.</span></div>`;
}

function joinSecondWindowInfo() {
  return `<div class="join-warn join-warn-soft">${icon('info')}<span>Игра уже запущена — это не помешает: после установки модов лаунчер откроет второе окно Minecraft и подключится к другу, текущее окно останется работать.</span></div>`;
}

function joinModList(items, removeExtra) {
  return '<ul class="join-list">' + (items || []).map((it) => {
    let sub = '';
    if (it.kind === 'mismatch') sub = it.downloadable === false ? 'у вас другой файл с тем же именем — останется ваш' : 'у вас другой файл — заменю на версию друга, старый в бэкап';
    else if (it.kind === 'extra') sub = removeExtra ? 'перенесу в бэкап (launcher-backups/social-…)' : 'останется у вас — это ваш собственный мод';
    const tag = it.kind === 'extra'
      ? `<span class="join-tag ${removeExtra ? 'warn' : 'ok'}">${removeExtra ? 'в бэкап' : 'останется'}</span>`
      : joinModStatus(it);
    return `<li class="join-item"><div class="join-item-main"><code>${esc(it.file)}</code>${sub ? `<span class="join-item-sub">${esc(sub)}</span>` : ''}</div>${tag}</li>`;
  }).join('') + '</ul>';
}

function joinProblemHtml(j, title, text, extra, gameFull) {
  const second = !gameFull && gameWindowCount() > 0;
  return `<div class="join-title">${icon('alert')}${esc(title)}</div>
    <p class="join-text">${esc(text)}</p>${extra || ''}
    ${gameFull ? joinGameFullWarn() : ''}
    <div class="join-actions">
      <button class="btn btn-primary" data-join-act="retry"${j.busy ? ' disabled' : ''}>${icon('refresh')}Проверить снова</button>
      <button class="btn btn-ghost" data-join-act="play"${j.busy || gameFull ? ' disabled' : ''}>${icon('play')}${second ? 'Подключиться во втором окне' : 'Подключиться всё равно'}</button>
      <button class="btn btn-ghost" data-join-act="close">Закрыть</button>
    </div>
    <div id="joinProgress" class="join-progress hidden"></div>
    <div class="join-note">${j.kind === 'server' ? 'Адрес сервера' : 'Адрес мира'}: <b>${esc(j.addr)}</b>. С другим набором модов игра может не подключить вас к ${j.kind === 'server' ? 'серверу' : 'миру'} или вызвать рассинхрон. Конфиги и мир не меняются.</div>`;
}

function renderJoinModal() {
  const j = state.social.join;
  const host = $('#joinBody');
  if (!host) return;
  if (!j) { closeJoinModal(); return; }
  const f = findSocialFriend(j.id);
  const d = socialData();
  if (!f || !d) { closeJoinModal(); return; }
  const fb = f.build || {};
  const mb = (d.me && d.me.build) || {};
  const gameBusy = isGameBusy();
  const gameFull = isGameFull();
  const toServer = j.kind === 'server';
  const target = toServer ? 'серверу друга' : 'миру друга';
  const addrLabel = toServer ? 'Адрес сервера' : 'Адрес мира';
  if (j.mode === 'checking') {
    host.innerHTML = `<div class="join-title"><span class="spinner"></span>Проверяю сборку и моды…</div>
      <p class="join-text">Сравниваю версию игры и каждый файл модов у вас и у друга <b>${esc(f.nick || 'друга')}</b> по контрольным суммам SHA-1. Файлы на диске пока не меняются.${toServer ? ` Сервер: мир «${esc(j.world || '—')}», порт ${esc(String(f.server && f.server.port || ''))}.` : ''}</p>
      <div class="join-cmp">${joinCompareCol('У друга', fb)}<div class="join-cmp-vs">⇄</div>${joinCompareCol('У вас', mb, 'friend')}</div>
      <div class="join-actions"><button class="btn btn-ghost" data-join-act="close">Отмена</button></div>
      <div class="join-note">${addrLabel}: <b>${esc(j.addr)}</b>. Если моды разойдутся, покажу список: чего не хватает, что отличается и что лишнее.</div>`;
    return;
  }
  if (j.mode === 'error') {
    host.innerHTML = joinProblemHtml(j, 'Не удалось проверить сборку', 'Проверка не завершилась: ' + (j.error || 'неизвестная ошибка') + '. Можно повторить или подключиться без проверки.', '', gameFull);
    return;
  }
  const c = j.check || {};
  const fm = c.friend || fb;
  const mm = c.mine || mb;
  if (j.mode === 'ready') {
    const n = (c.counts && c.counts.matched) || 0;
    const how = c.verified === false ? 'по данным друга' : `совпало файлов: ${n}`;
    const second = gameBusy && !gameFull;
    const lead = gameFull
      ? `Версия игры и набор модов совпадают (${esc(how)}). Но уже открыто два окна Minecraft — закройте одно из них, чтобы подключиться к ${target}.`
      : second
        ? `Версия игры и набор модов совпадают (${esc(how)}). Игра уже запущена — открою второе окно Minecraft и подключусь к ${target}, текущее окно останется работать.`
        : `Версия игры и набор модов совпадают (${esc(how)}). Можно подключаться к ${target}${toServer ? ` · мир «${esc(j.world || '—')}»` : ''}.`;
    host.innerHTML = `
      <div class="join-title">${icon('check')}Проверка пройдена</div>
      <p class="join-text">${lead}</p>
      <div class="join-cmp">${joinCompareCol('У друга', fm)}<div class="join-cmp-vs">=</div>${joinCompareCol('У вас', mm, 'friend')}</div>
      ${gameFull ? joinGameFullWarn() : ''}
      <div class="join-actions">
        <button class="btn btn-primary" data-join-act="launch"${gameFull ? ' disabled' : ''}>${icon('play')}${second ? 'Подключиться во втором окне' : (toServer ? 'Подключиться к серверу' : 'Подключиться')}</button>
        <button class="btn btn-ghost" data-join-act="retry">${icon('refresh')}Проверить снова</button>
        <button class="btn btn-ghost" data-join-act="close">Закрыть</button>
      </div>
      <div id="joinProgress" class="join-progress hidden"></div>
      <div class="join-note">${addrLabel}: <b>${esc(j.addr)}</b>. ${gameFull ? 'После закрытия одного из окон проверка обновится сама — появится кнопка «Подключиться».' : 'Проверка ничего не меняла на диске.'}</div>`;
    return;
  }
  if (j.mode === 'version') {
    const diffs = [];
    if (c.mcOk === false) diffs.push(`Minecraft: у друга ${(c.friend && c.friend.mc) || '?'}, у вас ${(c.mine && c.mine.mc) || '?'}`);
    if (c.loaderOk === false) diffs.push(`Загрузчик: у друга ${(c.friend && c.friend.loader) || '—'}, у вас ${(c.mine && c.mine.loader) || '—'}`);
    host.innerHTML = `
      <div class="join-title">${icon('alert')}Нужна другая версия игры</div>
      <p class="join-text">Друг играет на другой версии или загрузчике — подключиться напрямую ${toServer ? 'к его серверу' : 'в его мир'} с вашей сборкой не получится: Minecraft требует совпадения версии игры и загрузчика модов.</p>
      ${diffs.length ? `<ul class="join-diff-list">${diffs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <div class="join-cmp">${joinCompareCol('У друга', fm)}<div class="join-cmp-vs">≠</div>${joinCompareCol('У вас', mm, 'friend')}</div>
      <p class="join-text">Автоматически менять версию игры лаунчер не умеет. Установите сборку друга (или попросите его переключиться на вашу) и попробуйте снова — либо играйте по сети в одной версии.</p>
      <div class="join-actions"><button class="btn btn-ghost" data-join-act="close">Закрыть</button></div>
      <div class="join-note">Если у вас есть файлы нужной версии, положите их в .minecraft/versions/&lt;имя сборки&gt; и выберите сборку в «Настройках».</div>`;
    return;
  }
  if (j.mode === 'nobundle') {
    host.innerHTML = joinProblemHtml(j, 'Не удалось получить список модов друга', c.fetchError ? (c.message + ' (' + c.fetchError + ')') : c.message, '', gameFull);
    return;
  }
  if (j.mode === 'stale') {
    host.innerHTML = joinProblemHtml(j, 'Сохранённая сборка друга устарела', c.message, '', gameFull);
    return;
  }
  // mode === 'mods' — детальный отчёт по фактическим файлам
  const counts = c.counts || {};
  const unresolved = Number(counts.unresolved) || 0;
  const avail = Number(counts.available) || 0;
  const extras = (c.extra || []).map((file) => ({ file, kind: 'extra' }));
  const removeExtra = !!j.removeExtra;
  const sections = [];
  if ((c.missing || []).length) sections.push(`<div class="join-sec"><h5>Не хватает: ${c.missing.length}</h5>${joinModList(c.missing, removeExtra)}</div>`);
  if ((c.mismatch || []).length) sections.push(`<div class="join-sec"><h5>Отличаются версии: ${c.mismatch.length}</h5>${joinModList(c.mismatch, removeExtra)}</div>`);
  if (extras.length) sections.push(`<div class="join-sec"><h5>Ваши дополнительные моды: ${extras.length}</h5>${joinModList(extras, removeExtra)}</div>`);
  if (!sections.length) sections.push('<p class="join-text">Список модов у друга изменился — обновите проверку.</p>');
  const summary = `<div class="join-summary"><span>У вас: <b>${counts.local || 0}</b></span><span>У друга: <b>${counts.friend || 0}</b></span><span>Совпадает: <b>${counts.matched || 0}</b></span><span>Нужно исправить: <b>${(counts.need || 0) + (removeExtra ? (counts.extra || 0) : 0)}</b></span></div>`;
  const warns = [];
  if (gameFull) warns.push(joinGameFullWarn());
  else if (gameBusy) warns.push(joinSecondWindowInfo());
  if (c.modrinthOk === false) warns.push(`<div class="join-warn">${icon('alert')}<span>Modrinth сейчас недоступен (${esc(c.modrinthError || 'нет связи')}) — автоматически скачать недостающие моды не получится. Повторите позже или добавьте их вручную.</span></div>`);
  else if (unresolved > 0) warns.push(`<div class="join-warn">${icon('alert')}<span>Не найдено на Modrinth по контрольной сумме: ${unresolved}. ${unresolved === 1 ? 'Этот мод нужно' : 'Эти моды нужно'} добавить вручную в разделе «Моды», остальные скачаются автоматически.</span></div>`);
  if (extras.length && !removeExtra) warns.push(`<div class="join-warn join-warn-soft">${icon('info')}<span>Ваши дополнительные моды (${extras.length}) останутся у вас — лаунчер их не тронет. Если Minecraft не пустит в мир друга или начнётся рассинхрон, отметьте галочку «Убрать мои дополнительные моды в бэкап» и повторите установку.</span></div>`);
  const staleNote = c.fetchError ? `<p class="join-text join-small">Свежий список у друга получить не удалось (${esc(c.fetchError)}). Проверка по сохранённой сборке от ${c.bundleAt ? esc(new Date(c.bundleAt).toLocaleString('ru-RU')) : '—'}.</p>` : '';
  const canInstall = avail > 0 || (extras.length > 0 && removeExtra);
  let installLabel;
  if (avail > 0) installLabel = removeExtra && extras.length ? `Скачать недостающие (${avail}), убрать лишние в бэкап и подключиться` : `Скачать недостающие (${avail}) и подключиться`;
  else installLabel = `Убрать лишние в бэкап (${extras.length}) и подключиться`;
  const extraChoice = extras.length
    ? `<label class="join-choice"><input type="checkbox" id="joinRemoveExtra"${removeExtra ? ' checked' : ''}${j.busy ? ' disabled' : ''}><span><b>Убрать мои дополнительные моды в бэкап (${extras.length})</b><small>По умолчанию ваши моды остаются у вас. Если отметить — лаунчер перенесёт их в launcher-backups/social-…; при желании их можно вернуть оттуда вручную. Заменяемые версии модов из сборки друга всё равно сохраняются в бэкап.</small></span></label>`
    : '';
  host.innerHTML = `
    <div class="join-title">${icon('alert')}${toServer ? 'Моды не совпадают со сборкой сервера друга' : 'Моды не совпадают со сборкой друга'}</div>
    <p class="join-text">Версия игры и загрузчик совпадают, но файлы модов отличаются. Ниже — результат проверки по SHA-1. Недостающие моды скачиваются с Modrinth; ваши собственные дополнительные моды по умолчанию остаются у вас.</p>
    ${summary}${staleNote}
    <div class="join-report">${sections.join('')}</div>
    ${extraChoice}
    ${warns.join('')}
    <div class="join-actions">
      ${canInstall ? `<button class="btn btn-primary" data-join-act="install"${j.busy ? ' disabled' : ''}>${icon('download')}${esc(installLabel)}</button>` : ''}
      <button class="btn btn-ghost" data-join-act="play"${j.busy || gameFull ? ' disabled' : ''}>${icon('play')}Подключиться всё равно</button>
      <button class="btn btn-ghost" data-join-act="close">Закрыть</button>
    </div>
    <div id="joinProgress" class="join-progress hidden"></div>
    <div class="join-note">${addrLabel}: <b>${esc(j.addr)}</b>. Переносятся только моды (.jar): настройки, конфиги и мир не меняются. Сначала моды скачиваются во временную папку и проверяются по SHA-1, и только потом заменяются; бэкап — в launcher-backups/social-…</div>`;
}

function startJoinLaunch(addr, f, kind) {
  if (isGameFull()) {
    toast('Уже открыто два окна Minecraft — закройте одно из них, чтобы подключиться к другу.', 'warn', 6000);
    return;
  }
  const second = gameWindowCount() > 0;
  const where = kind === 'server' ? 'серверу' : 'миру';
  closeJoinModal();
  closeFriendModal();
  closeChatModal();
  toast(second
    ? `Открываю второе окно Minecraft и подключаюсь к ${where} ${f.nick || 'друга'} (${addr})…`
    : `Запускаю Minecraft и подключаюсь к ${where} ${f.nick || 'друга'} (${addr})…`, 'info', 5200);
  Promise.resolve(api.launch.start({ quickPlayMultiplayer: addr })).catch((e) => {
    toast('Не удалось запустить игру: ' + e.message, 'error', 8000);
  });
}

async function installFriendBuildAndJoin(playAnyway) {
  const j = state.social.join;
  if (!j) return;
  const f = findSocialFriend(j.id);
  if (!f) return;
  if (playAnyway) { startJoinLaunch(j.addr, findSocialFriend(j.id) || f, j.kind); return; }
  if (state.social.joinBusy) return;
  state.social.joinBusy = true;
  j.busy = true;
  const removeExtra = !!j.removeExtra;
  renderJoinModal();
  joinProgress(removeExtra
    ? 'Скачиваю недостающие моды во временную папку, проверяю контрольные суммы; лишние моды переношу в бэкап…'
    : 'Скачиваю недостающие моды во временную папку и проверяю контрольные суммы… Ваши дополнительные моды остаются у вас.', true, false);
  let res = null;
  let err = null;
  try {
    res = await api.social.installBuild(j.id, { keepExtra: !removeExtra });
  } catch (e) {
    err = e;
  }
  state.social.joinBusy = false;
  if (state.social.join !== j) return;
  j.busy = false;
  if (err) {
    renderJoinModal();
    joinProgress('Не удалось установить сборку: ' + ((err && err.message) || String(err)), false, true);
    return;
  }
  if (res.state) { state.social.data = res.state; renderSocial(); }
  if (res.check) j.check = res.check;
  if (res.ready) {
    const kept = (res.keptExtra || []).length;
    const curF = findSocialFriend(j.id) || f;
    if (j.kind === 'server' && !(curF.server && curF.server.running && curF.server.port)) {
      j.mode = 'error';
      j.error = 'Друг остановил сервер, пока скачивались моды';
      renderJoinModal();
      return;
    }
    if (isGameFull()) {
      j.mode = 'ready';
      renderJoinModal();
      joinProgress(`Сборка установлена: скачано ${res.added.length}, заменено/в бэкапе ${res.removed.length}${kept ? `, ваши дополнительные моды (${kept}) остались у вас` : ''}. Но уже открыто два окна Minecraft — закройте одно из них, чтобы подключиться.`, false, true);
      return;
    }
    const second = gameWindowCount() > 0;
    joinProgress(`Готово: скачано ${res.added.length}, заменено/в бэкапе ${res.removed.length}${kept ? `, ваши дополнительные моды (${kept}) остались у вас` : ''}. Сборка совпадает — ${second ? 'открываю второе окно Minecraft…' : 'запускаю игру…'}`, true, false);
    startJoinLaunch(j.addr, curF, j.kind);
    return;
  }
  const c = res.check || j.check || {};
  if (c.reason === 'version') { j.mode = 'version'; renderJoinModal(); return; }
  if (c.reason === 'stale' || c.reason === 'nobundle') { j.mode = c.reason; renderJoinModal(); return; }
  j.mode = 'mods';
  renderJoinModal();
  const parts = [];
  parts.push(`Установлено не полностью: скачано ${res.added.length}, заменено/в бэкапе ${res.removed.length}${(res.keptExtra || []).length ? `, ваши дополнительные моды (${res.keptExtra.length}) остались у вас` : ''}.`);
  const failed = res.failed || [];
  const unres = res.unresolved || [];
  if (failed.length) parts.push(`Не скачалось (${failed.length}): ${failed.slice(0, 5).map((x) => x.file || String(x)).join(', ')}${failed.length > 5 ? ' и ещё ' + (failed.length - 5) : ''}.`);
  if (unres.length) parts.push(`Нет на Modrinth (${unres.length}): ${unres.slice(0, 5).join(', ')}${unres.length > 5 ? ' и ещё ' + (unres.length - 5) : ''}. Добавьте эти моды вручную в разделе «Моды».`);
  if (res.backupDir) parts.push(`Бэкап: ${res.backupDir}`);
  const cc = c.counts || {};
  parts.push(`Осталось исправить: не хватает ${cc.missing || 0}, отличаются ${cc.mismatch || 0}, ваших дополнительных ${cc.extra || 0}.`);
  joinProgress(parts.join(' '), false, true);
}

async function downloadFriendBuild(id) {
  const f = findSocialFriend(id);
  if (!f) return;
  toast(`Запрашиваю сборку у ${f.nick || 'друга'}…`, 'info', 3000);
  try {
    const b = await api.social.requestBuild(id);
    toast(`Сборка друга получена: ${b.mods.length} модов, ${b.build.buildName || 'сборка'} · MC ${b.build.mc || '?'} ${b.build.loader || ''}. Теперь при подключении к его миру можно установить её в один клик.`, 'success', 6500);
    await loadSocial(true);
    if (state.social.profileWith === id) renderFriendModal();
  } catch (e) {
    toast('Не удалось скачать сборку: ' + e.message, 'error', 7500);
  }
}

/* ----- Привязка событий ----- */

function renderSocialAccount(acc) {
  const st = $('#meAccStatus');
  const form = $('#meAccForm');
  const linked = $('#meAccLinked');
  if (!st || !form || !linked) return;
  const a = acc || {};
  if (a.linked) {
    st.innerHTML = `<span class="chip online">Вход с телефона включён</span><span class="chip">Логин: ${esc(a.login || '')}</span><span class="chip">ID: ${esc(a.id || '')}</span>`;
    form.classList.add('hidden');
    linked.classList.remove('hidden');
  } else {
    st.innerHTML = `<span class="chip">Ваш KM-ID</span><span class="chip">ID: ${esc(a.id || '')}</span>`;
    form.classList.remove('hidden');
    linked.classList.add('hidden');
    const qr = $('#meAccQr');
    if (qr) { qr.classList.add('hidden'); qr.innerHTML = ''; }
  }
}

function bindSocial() {
  on('#meAccLoginBtn', 'click', async () => {
    const loginEl = $('#meAccLogin');
    const passEl = $('#meAccPass');
    const btn = $('#meAccLoginBtn');
    const login = (loginEl && loginEl.value || '').trim();
    const pass = (passEl && passEl.value) || '';
    if (!login || !pass) { toast('Введите логин и пароль', 'error'); return; }
    btn.disabled = true;
    try {
      const res = await api.social.accountLogin(login, pass);
      if (passEl) passEl.value = '';
      if (res && res.account) {
        const d = socialData();
        if (d) d.account = res.account;
        renderSocialAccount(res.account);
      }
      const keptId = res && res.account && res.account.id ? ' — ваш KM-ID ' + res.account.id + ' сохранён' : '';
      toast('Вход с телефона сохранён: ' + login + keptId, 'success', 5000);
      await loadSocial(true);
    } catch (e) {
      toast('Не удалось войти: ' + ((e && e.message) || e), 'error', 6000);
    } finally { btn.disabled = false; }
  });
  on('#meAccPass', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = $('#meAccLoginBtn'); if (b) b.click(); } });
  on('#meAccLogoutBtn', 'click', async () => {
    try {
      const res = await api.social.accountLogout();
      if (res && res.account) { const d = socialData(); if (d) d.account = res.account; renderSocialAccount(res.account); }
      toast('Вход с телефона отключён — KM-ID, друзья и группы сохранены', 'info', 4500);
      await loadSocial(true);
    } catch (e) { toast('Не удалось выйти: ' + ((e && e.message) || e), 'error', 5000); }
  });
  on('#meAccQrBtn', 'click', async () => {
    const box = $('#meAccQr');
    if (!box) return;
    try {
      const q = await api.social.accountQr();
      box.innerHTML = `<div class="social-qr-wrap">${q.svg}</div>` +
        `<div class="social-qr-info">Логин: <b>${esc(q.login || '')}</b> · ID: <b>${esc(q.id || '')}</b><br>` +
        `На телефоне откройте Kotomarh Launcher → «Друзья» → «Сканировать QR с ПК» и отсканируйте код. В QR есть пароль — не показывайте его посторонним.</div>`;
      box.classList.remove('hidden');
      toast('QR-код готов — отсканируйте его в Android-приложении', 'success', 4000);
    } catch (e) { toast('Не удалось создать QR: ' + ((e && e.message) || e), 'error', 5000); }
  });
  on('#btnCopyId', 'click', () => { const d = socialData(); if (d && d.me) copyToClipboard(d.me.id, 'Ваш ID скопирован — отправьте его другу'); });
  on('#btnSaveBio', 'click', () => saveMyBio());
  on('#meBioInput', 'keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveMyBio(); }
  });
  on('#btnFriendAdd', 'click', () => addFriendBySocialId());
  on('#friendIdInput', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFriendBySocialId(); } });

  on('#friendsList', 'click', (e) => {
    const joinSrvBtn = e.target.closest('[data-friend-join-server]');
    if (joinSrvBtn) { joinFriendServer(joinSrvBtn.dataset.friendJoinServer); return; }
    const joinBtn = e.target.closest('[data-friend-join]');
    if (joinBtn) { joinFriend(joinBtn.dataset.friendJoin); return; }
    const chatBtn = e.target.closest('[data-friend-chat]');
    if (chatBtn) { openChat(chatBtn.dataset.friendChat); return; }
    const profBtn = e.target.closest('[data-friend-profile]');
    if (profBtn) { openFriendModal(profBtn.dataset.friendProfile); return; }
    const openEl = e.target.closest('[data-friend-open]');
    if (openEl) { openFriendModal(openEl.dataset.friendOpen); }
  });
  on('#friendsList', 'contextmenu', (e) => {
    const card = e.target.closest('[data-friend-id]');
    if (!card) return;
    e.preventDefault();
    openFriendMenu(card.dataset.friendId, e.clientX, e.clientY);
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('#friendMenu')) return;
    const m = $('#friendMenu');
    if (m && !m.classList.contains('hidden')) closeFriendMenu();
  });
  window.addEventListener('resize', () => closeFriendMenu());
  const contentEl = document.querySelector('.content');
  if (contentEl) contentEl.addEventListener('scroll', () => closeFriendMenu(), { passive: true });

  on('#friendMenu', 'click', (e) => {
    const b = e.target.closest('[data-fm-act]');
    if (b) handleFriendMenuAct(b.dataset.fmAct, b.dataset.id);
  });

  on('#friendModal', 'click', (e) => {
    if (e.target === e.currentTarget) { closeFriendModal(); return; }
    const cp = e.target.closest('[data-fp-copy]');
    if (cp) { copyToClipboard(cp.dataset.fpCopy, 'ID друга скопирован'); return; }
    const act = e.target.closest('[data-fp-act]');
    if (!act) return;
    const id = act.dataset.id || state.social.profileWith;
    const a = act.dataset.fpAct;
    if (a === 'chat') { closeFriendModal(); openChat(id); }
    else if (a === 'join') joinFriend(id);
    else if (a === 'joinserver') joinFriendServer(id);
    else if (a === 'bundle') downloadFriendBuild(id);
    else if (a === 'remove') removeFriendSocial(id, true);
  });
  on('#friendModalClose', 'click', () => closeFriendModal());

  on('#chatClose', 'click', () => closeChatModal());
  on('#chatModal', 'click', (e) => { if (e.target === e.currentTarget) closeChatModal(); });
  on('#btnChatSend', 'click', () => sendChatMessage());
  on('#chatInput', 'keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
  });
  on('#chatInput', 'input', (e) => {
    const ta = e.currentTarget;
    try { ta.style.height = 'auto'; ta.style.height = Math.min(120, ta.scrollHeight) + 'px'; } catch {}
  });

  on('#joinClose', 'click', () => closeJoinModal());
  on('#joinModal', 'click', (e) => { if (e.target === e.currentTarget) closeJoinModal(); });
  on('#joinBody', 'click', (e) => {
    const b = e.target.closest('[data-join-act]');
    if (!b) return;
    const a = b.dataset.joinAct;
    if (a === 'close') closeJoinModal();
    else if (a === 'retry') {
      const j = state.social.join;
      if (j) { if (j.kind === 'server') joinFriendServer(j.id); else joinFriend(j.id); }
    }
    else if (a === 'launch') {
      const j = state.social.join;
      const fr = j && findSocialFriend(j.id);
      if (j && fr) startJoinLaunch(j.addr, fr, j.kind);
    }
    else if (a === 'install') installFriendBuildAndJoin(false);
    else if (a === 'play') installFriendBuildAndJoin(true);
  });
  on('#joinBody', 'change', (e) => {
    const cb = e.target.closest('#joinRemoveExtra');
    if (!cb || !state.social.join) return;
    state.social.join.removeExtra = !!cb.checked;
    renderJoinModal();
  });

  on('#socialNotifs', 'click', (e) => {
    const open = e.target.closest('[data-snotif-open]');
    if (open) {
      const el = open.closest('.snotif');
      const id = open.dataset.snotifOpen;
      dismissSocialNotif(el);
      if (id) openChat(id);
      return;
    }
    if (e.target.closest('[data-snotif-close]')) {
      const el = e.target.closest('.snotif');
      dismissSocialNotif(el);
    }
  });
  on('#page-friends', 'click', (e) => {
    const chip = e.target.closest('[data-copy-id]');
    if (chip) copyToClipboard(chip.dataset.copyId, 'Скопировано');
  });

  // Статус «в сети» зависит от времени последнего присутствия — раз в 15 с обновляем данные, пока открыта вкладка
  if (!window.__socialTick) {
    window.__socialTick = setInterval(() => {
      if (document.hidden) return;
      if (state.page === 'friends' || state.social.chatOpen) loadSocial(true);
    }, 15000);
  }
}

/* ---------- Подробности мода/пака/шейдера ---------- */


const KIND_LABEL = { mod: 'Мод', shader: 'Шейдер-пак', resourcepack: 'Ресурс-пак' };
const SIDE_LABEL = { required: 'обязателен', optional: 'опционально', unsupported: 'не поддерживается', unknown: 'неизвестно' };

function detailsCacheKey(args) {
  return [args.kind || 'mod', args.projectId || '', args.slug || '', args.fileName || '', args.source || ''].join('|');
}

function fmtDateRu(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch { return ''; }
}

function detailsBlocksHtml(blocks) {
  if (!Array.isArray(blocks) || !blocks.length) return '';
  const out = [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === 'list') {
      const items = Array.isArray(b.items) ? b.items : String(b.text || '').split('\n');
      const lis = items.map((x) => String(x || '').replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('');
      if (lis) out.push(`<ul class="details-md-list">${lis}</ul>`);
      continue;
    }
    const t = String(b.text || '').trim();
    if (!t) continue;
    if (b.type === 'h') out.push(`<h4>${esc(t)}</h4>`);
    else if (b.type === 'code') out.push(`<pre>${esc(t)}</pre>`);
    else out.push(`<p>${esc(t)}</p>`);
  }
  return out.join('');
}

function closeDetails() {
  state.details.open = false;
  state.details.reqId++;
  state.details.versions.reqId++;
  const m = $('#detailsModal');
  if (m) m.classList.add('hidden');
}

function resetDetailsVersions() {
  state.details.versions = { items: [], loading: false, error: '', selectedId: '', reqId: 0, loaded: false, installing: false };
}

/** Загружает ВСЕ версии проекта Modrinth для выбора нужной (включая старые и для других версий игры). */
async function loadDetailsVersions(d) {
  const vst = state.details.versions;
  if (!d || (d.source !== 'modrinth' && d.source !== 'curseforge') || !d.projectId) return;
  const req = ++vst.reqId;
  vst.items = [];
  vst.selectedId = '';
  vst.error = '';
  vst.loaded = false;
  vst.loading = true;
  state.details._keepScroll = true;
  if (state.details.data === d) renderDetails();
  try {
    const res = await api.catalog.versions({ projectId: d.projectId, slug: d.slug || '', kind: d.kind, source: d.source });
    if (req !== state.details.versions.reqId || state.details.data !== d || !state.details.open) return;
    const items = (res && Array.isArray(res.items)) ? res.items : [];
    vst.items = items;
    vst.loaded = true;
    vst.loading = false;
    const inst = d.installed;
    const isInstalledItem = (v) => !!(inst && ((inst.fileName && inst.fileName === v.fileName) || (inst.version && inst.version === v.versionNumber)));
    let sel = inst ? items.find(isInstalledItem) : null;
    if (!sel && items.length) {
      // По умолчанию — самая свежая версия, подходящая под текущую сборку, иначе просто самая новая.
      const info = (state.info && state.info.info) || {};
      const mc = info.mcVersion && info.mcVersion !== '?' ? info.mcVersion : '';
      const loader = String(info.loader || '').toLowerCase();
      const compatible = items.find((v) => (!mc || (v.gameVersions || []).includes(mc))
        && (d.kind !== 'mod' || !loader || (v.loaders || []).map((x) => String(x).toLowerCase()).includes(loader)));
      sel = compatible || installedCompatibleFallback(items, mc) || items[0];
    }
    vst.selectedId = sel ? sel.versionId : '';
    state.details._keepScroll = true;
    renderDetails();
  } catch (e) {
    if (req !== state.details.versions.reqId || state.details.data !== d) return;
    vst.loading = false;
    vst.loaded = true;
    vst.error = (e && e.message) || String(e);
    state.details._keepScroll = true;
    renderDetails();
  }
}

function installedCompatibleFallback(items, mc) {
  if (!mc) return null;
  return items.find((v) => (v.gameVersions || []).includes(mc)) || null;
}

async function openDetails(args) {
  const modal = $('#detailsModal');
  const body = $('#detailsBody');
  if (!modal || !body) return;
  closeProfilePopover();
  state.details.open = true;
  state.details.showOriginal = false;
  state.details.galleryIndex = 0;
  state.details._keepScroll = false;
  resetDetailsVersions();
  const reqId = ++state.details.reqId;
  modal.classList.remove('hidden');
  const key = detailsCacheKey(args);
  const cached = state.detailsCache.get(key);
  if (cached) {
    state.details.args = args;
    state.details.data = cached;
    state.details.loading = false;
    renderDetails();
    const card = $('#detailsCard');
    if (card) card.scrollTop = 0;
    loadDetailsVersions(cached);
    return;
  }
  state.details.args = args;
  state.details.data = null;
  state.details.loading = true;
  body.innerHTML = `<div class="details-loading"><span class="spinner"></span><span>Загружаю описание, скриншоты и характеристики…</span></div>`;
  try {
    const d = await api.catalog.details(args);
    if (reqId !== state.details.reqId) return;
    state.detailsCache.set(key, d);
    state.details.data = d;
    state.details.loading = false;
    renderDetails();
    const card = $('#detailsCard');
    if (card) card.scrollTop = 0;
    loadDetailsVersions(d);
  } catch (e) {
    if (reqId !== state.details.reqId) return;
    state.details.loading = false;
    state.details.data = null;
    body.innerHTML = `<div class="details-loading details-error">${icon('alert')}<div><b>Не удалось загрузить подробности</b><br>${esc(e.message)}</div></div>`;
  }
}

function renderDetails() {
  const d = state.details.data;
  const body = $('#detailsBody');
  if (!d || !body) return;
  const st = state.details;
  const kindLabel = KIND_LABEL[d.kind] || 'Проект';
  const gal = Array.isArray(d.gallery) ? d.gallery : [];
  const idx = Math.max(0, Math.min(st.galleryIndex || 0, Math.max(0, gal.length - 1)));
  st.galleryIndex = idx;
  const iconHtml = d.iconUrl
    ? `<img class="details-icon" src="${esc(d.iconUrl)}" alt="" loading="lazy">`
    : esc((d.title || '?').trim().charAt(0).toUpperCase());

  const chips = [`<span class="chip ok">${esc(kindLabel)}</span>`];
  if (d.source === 'modrinth') chips.push('<span class="chip">Modrinth</span>');
  else if (d.source === 'curseforge') chips.push('<span class="chip">CurseForge</span>');
  if (d.installed) {
    const v = d.installed.version ? ` ${esc(d.installed.version)}` : '';
    chips.push(d.installed.enabled ? `<span class="chip ok">установлен${v}</span>` : `<span class="chip">установлен, выключен${v}</span>`);
  } else if (d.source === 'modrinth' || d.source === 'curseforge') {
    chips.push('<span class="chip">не установлен</span>');
  }
  if (Number(d.downloads) > 0) chips.push(`<span class="chip" title="Скачиваний">↓ ${fmtNum(d.downloads)}</span>`);

  // Галерея
  let galHtml = '';
  if (gal.length) {
    const cur = gal[idx];
    const thumbs = gal.length > 1
      ? `<div class="details-thumbs">${gal.map((g, i) => `<button class="details-thumb${i === idx ? ' active' : ''}" data-gal-index="${i}" title="${esc(g.title || 'Скриншот ' + (i + 1))}"><img src="${esc(g.url)}" alt="" loading="lazy"></button>`).join('')}</div>`
      : '';
    galHtml = `<div class="details-gallery">
      <div class="details-big">
        <img src="${esc(cur.url)}" alt="${esc(cur.title || d.title || '')}" loading="lazy">
        ${gal.length > 1 ? `<button class="details-gal-nav prev" id="detailsGalPrev" title="Предыдущий скриншот">${icon('back')}</button><button class="details-gal-nav next" id="detailsGalNext" title="Следующий скриншот">${icon('back')}</button>` : ''}
        ${cur.title ? `<span class="details-big-cap">${esc(cur.title)}</span>` : ''}
      </div>
      ${thumbs}
    </div>`;
  }

  // Описание
  const showOrig = !!st.showOriginal;
  const shortDesc = showOrig ? (d.description || '') : (d.descriptionRu || d.description || '');
  const blocks = showOrig ? (d.originals || []) : (d.blocks || []);
  const blocksHtml = detailsBlocksHtml(blocks);
  const isRuOnly = d.description && CYR_RE.test(d.description);
  const toggleHtml = (d.source === 'modrinth' || d.source === 'curseforge') && (d.translated || (d.description && d.description !== d.descriptionRu))
    ? `<div class="details-translate-row">
        <span class="chip ${showOrig ? '' : 'ok'}">${showOrig ? 'оригинал (английский)' : 'переведено автоматически'}</span>
        <button class="btn btn-ghost btn-sm" id="detailsToggleOrig">${showOrig ? 'Показать перевод' : 'Показать оригинал'}</button>
      </div>`
    : isRuOnly ? '' : '';

  // Характеристики
  const cells = [];
  const cell = (label, value) => { if (value !== '' && value != null) cells.push(`<div class="details-cell"><span>${esc(label)}</span><b>${esc(String(value))}</b></div>`); };
  if (d.author) cell('Автор', d.author);
  cell('Тип', kindLabel);
  if (d.installed && d.installed.fileName) cell('Файл', d.installed.fileName);
  if (Array.isArray(d.loaders) && d.loaders.length) cell('Загрузчики', d.loaders.map((x) => (x === 'neoforge' ? 'NeoForge' : x === 'fabric' ? 'Fabric' : x === 'forge' ? 'Forge' : x === 'iris' ? 'Iris' : x === 'minecraft' ? 'Minecraft' : x)).join(', '));
  if (Array.isArray(d.gameVersions) && d.gameVersions.length) cell('Версии игры', d.gameVersions.join(', '));
  if (d.license) cell('Лицензия', d.license);
  if (d.clientSide) cell('Клиент', SIDE_LABEL[d.clientSide] || d.clientSide);
  if (d.serverSide) cell('Сервер', SIDE_LABEL[d.serverSide] || d.serverSide);
  const upd = fmtDateRu(d.updated);
  if (upd) cell('Обновлён', upd);
  const pub = fmtDateRu(d.published);
  if (pub) cell('Опубликован', pub);
  if (Number(d.follows) > 0) cell('Подписчиков', fmtNum(d.follows));
  const cats = [].concat(d.categories || [], d.additionalCategories || []).filter(Boolean);
  if (cats.length) cell('Категории', cats.join(', '));

  // Ссылки и кнопки
  const links = [];
  const modrinthUrl = d.source === 'modrinth' && d.slug ? `https://modrinth.com/${d.kind === 'resourcepack' ? 'resourcepack' : d.kind}/${encodeURIComponent(d.slug)}` : '';
  if (modrinthUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(modrinthUrl)}" target="_blank" rel="noreferrer">${icon('external')}Modrinth</a>`);
  const cfUrl = d.source === 'curseforge' && d.slug ? `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(d.slug)}` : '';
  if (cfUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(cfUrl)}" target="_blank" rel="noreferrer">${icon('external')}CurseForge</a>`);
  if (d.sourceUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(d.sourceUrl)}" target="_blank" rel="noreferrer">${icon('external')}Исходники</a>`);
  if (d.issuesUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(d.issuesUrl)}" target="_blank" rel="noreferrer">${icon('external')}Проблемы</a>`);
  if (d.wikiUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(d.wikiUrl)}" target="_blank" rel="noreferrer">${icon('external')}Вики</a>`);
  if (d.discordUrl) links.push(`<a class="btn btn-ghost btn-sm" href="${esc(d.discordUrl)}" target="_blank" rel="noreferrer">${icon('external')}Discord</a>`);

  // Выбор версии для установки: показываем все версии проекта (моды, шейдеры, ресурс-паки).
  let versionsHtml = '';
  if ((d.source === 'modrinth' || d.source === 'curseforge') && d.projectId) {
    const srcName = d.source === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const vst = st.versions || {};
    const items = vst.items || [];
    const inst = d.installed;
    const isInst = (v) => !!(inst && ((inst.fileName && inst.fileName === v.fileName) || (inst.version && inst.version === v.versionNumber)));
    const sel = items.find((v) => v.versionId === vst.selectedId) || null;
    let rowsHtml = '';
    if (vst.loading) {
      rowsHtml = `<div class="dv-state"><span class="spinner"></span><span>Загружаю все версии с ${srcName}…</span></div>`;
    } else if (vst.error) {
      rowsHtml = `<div class="dv-state dv-error">${icon('alert')}<span>Не удалось загрузить список версий: ${esc(vst.error)}</span><button class="btn btn-ghost btn-sm" type="button" data-details-versions-retry="1">Повторить</button></div>`;
    } else if (!items.length) {
      rowsHtml = `<div class="dv-state">У этого проекта пока нет доступных файлов.</div>`;
    } else {
      rowsHtml = `<div class="dv-list" role="listbox" aria-label="Версии для установки">${items.map((v) => {
        const selected = v.versionId === vst.selectedId;
        const installedThis = isInst(v);
        const gvs = Array.isArray(v.gameVersions) ? v.gameVersions : [];
        const gvText = gvs.length ? (gvs.length > 4 ? gvs.slice(0, 4).join(', ') + ` +${gvs.length - 4}` : gvs.join(', ')) : 'версия игры не указана';
        const ldrs = (v.loaders || []).map((l) => (l === 'iris' ? 'Iris' : l === 'minecraft' ? 'Minecraft' : loaderName(l))).filter(Boolean).join(', ');
        const type = v.versionType || 'release';
        const meta = [gvText, ldrs, fmtDateRu(v.datePublished)].filter(Boolean).join(' · ');
        return `<button class="dv-item${selected ? ' selected' : ''}${installedThis ? ' installed' : ''}" type="button" role="option" aria-selected="${selected}" data-detail-version="${esc(v.versionId)}">
          <span class="dv-radio" aria-hidden="true"></span>
          <span class="dv-main"><b>${esc(v.versionNumber || 'без номера')}</b><small>${esc(meta)}</small></span>
          <span class="dv-side">${installedThis ? '<span class="chip ok">установлена</span>' : ''}<span class="dv-type ${esc(type)}">${esc(type)}</span>${v.fileSize ? `<span class="dv-size">${esc(fmtBytes(v.fileSize))}</span>` : ''}</span>
        </button>`;
      }).join('')}</div>`;
    }
    let footHtml = '';
    if (items.length) {
      const selInstalled = !!(sel && isInst(sel));
      const busy = !!vst.installing;
      let selMeta = '';
      if (sel) {
        const sgv = Array.isArray(sel.gameVersions) ? sel.gameVersions : [];
        const sgvText = sgv.length ? (sgv.length > 4 ? sgv.slice(0, 4).join(', ') + ` +${sgv.length - 4}` : sgv.join(', ')) : '';
        const sLdrs = (sel.loaders || []).map((l) => (l === 'iris' ? 'Iris' : l === 'minecraft' ? 'Minecraft' : loaderName(l))).filter(Boolean).join(', ');
        selMeta = [sLdrs, sgvText].filter(Boolean).join(' · ');
      }
      footHtml = `<div class="dv-foot">
        <span class="dv-picked">${sel ? `Выбрано: <b>${esc(sel.versionNumber || '')}</b>${selMeta ? ` · ${esc(selMeta)}` : ''}${selInstalled ? ' · уже установлена' : ''}` : 'Выберите версию из списка'}</span>
        <button class="btn btn-sm btn-primary" type="button" data-details-install="1"${!sel || busy || selInstalled ? ' disabled' : ''}>${busy ? '<span class="spinner dark"></span><span>Устанавливаю…</span>' : `${icon(selInstalled ? 'check' : 'download')}<span>${selInstalled ? 'Уже установлена' : (inst ? 'Переустановить выбранную' : 'Установить выбранную')}</span>`}</button>
      </div>`;
    }
    versionsHtml = `<section class="details-versions" aria-label="Версии">
      <div class="dv-head">
        <div>
          <h4>Все версии <span class="badge${vst.loaded && items.length ? ' ok' : ''}">${vst.loaded ? items.length : '…'}</span></h4>
          <p class="field-hint">Здесь все версии, которые есть у проекта на ${srcName} — включая старые и для другой версии Minecraft. Выберите нужную и установите.</p>
        </div>
      </div>
      ${rowsHtml}
      ${footHtml}
    </section>`;
  }

  const subParts = [];
  if (d.author) subParts.push(d.author);
  if (d.source === 'local') subParts.push('локальный файл');
  const subLine = subParts.join(' · ');

  const cardBefore = $('#detailsCard');
  const keepScroll = st._keepScroll && cardBefore ? cardBefore.scrollTop : 0;
  st._keepScroll = false;
  body.innerHTML = `
    <div class="details-head">
      <div class="details-icon-wrap">${iconHtml}</div>
      <div class="details-head-info">
        <h2 id="detailsTitle">${esc(d.title || 'Без названия')}</h2>
        ${subLine ? `<div class="details-sub">${esc(subLine)}</div>` : ''}
        <div class="details-chips">${chips.join('')}</div>
      </div>
      <div class="details-head-actions"></div>
    </div>
    ${galHtml}
    ${versionsHtml}
    ${shortDesc ? `<p class="details-desc">${esc(shortDesc)}</p>` : ''}
    ${toggleHtml}
    ${cells.length ? `<div class="details-grid">${cells.join('')}</div>` : ''}
    ${blocksHtml ? `<div class="details-body-md">${blocksHtml}</div>` : ''}
    ${links.length ? `<div class="details-links">${links.join('')}</div>` : ''}
  `;
  const card = $('#detailsCard');
  if (card) card.scrollTop = keepScroll;
}

async function installFromDetails(btn) {
  const d = state.details.data;
  const vst = state.details.versions;
  if (!d || !d.projectId || vst.installing) return;
  const selected = (vst.items || []).find((v) => v.versionId === vst.selectedId);
  if (!selected) {
    toast('Сначала выберите версию в списке', 'warn', 3000);
    return;
  }
  const instNow = d.installed;
  const alreadyThis = !!(instNow && ((instNow.fileName && instNow.fileName === selected.fileName) || (instNow.version && instNow.version === selected.versionNumber)));
  if (alreadyThis) {
    toast(`${d.title} ${selected.versionNumber} уже установлен`, 'info', 3000);
    return;
  }
  vst.installing = true;
  const old = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner dark"></span><span>Устанавливаю…</span>';
  }
  try {
    const res = await api.catalog.install({
      projectId: d.projectId, slug: d.slug, title: d.title, kind: d.kind, source: d.source === 'curseforge' ? 'curseforge' : '',
      versionId: selected.versionId, versionNumber: selected.versionNumber,
    });
    const main = (res.installed || []).find((x) => x.projectId === d.projectId);
    const unc = (res.unchanged || []).find((x) => x.projectId === d.projectId);
    let addedFile = '';
    if (main) {
      d.installed = { kind: d.kind, version: main.versionNumber || selected.versionNumber, fileName: main.fileName || selected.fileName, enabled: true };
      addedFile = main.fileName || selected.fileName || '';
      const deps = (res.installed || []).filter((x) => x.projectId !== d.projectId);
      toast(`Установлено: ${d.title} ${main.versionNumber || selected.versionNumber}` + (deps.length ? `\nЗависимости: ${deps.map((x) => `${x.title} ${x.versionNumber}`).join(', ')}` : ''), 'success', 5000);
    } else if (unc) {
      d.installed = { kind: d.kind, version: unc.versionNumber || selected.versionNumber, fileName: unc.fileName || selected.fileName || '', enabled: true };
      addedFile = unc.fileName || selected.fileName || '';
      toast(`${d.title} ${unc.versionNumber || selected.versionNumber} уже установлен`, 'info', 3000);
    } else {
      toast(`${d.title}: установка завершилась без файла`, 'warn', 5000);
    }
    if (res.iris) {
      if (res.iris.installed) toast(`Iris установлен: ${res.iris.version || ''}`.trim(), 'success', 4200);
      else if (res.iris.error) toast(`Iris не установлен: ${res.iris.error}`, 'warn', 6500);
    }
    if (res.warnings && res.warnings.length) toast(res.warnings.join('\n'), 'warn', 6000);
    // Шейдеры и ресурс-паки после установки выбранной версии сразу подключаем, как и из каталога.
    if (d.kind !== 'mod' && addedFile) {
      try {
        await api.packs.activate(d.kind, addedFile);
        if (d.kind === 'shader') toast(`Шейдер активирован (Iris): ${d.title}`, 'success', 4000);
        else toast(`Ресурс-пак включён в игре: ${d.title}`, 'success', 4000);
      } catch (e) {
        toast(`Установлен, но не включён: ${e.message}`, 'warn', 6500);
      }
    }
    vst.installing = false;
    const key = detailsCacheKey(state.details.args || {});
    state.detailsCache.set(key, d);
    state.details._keepScroll = true;
    renderDetails();
    try {
      if (d.kind === 'mod') { await loadMods(); scheduleBoostRefresh(); }
      else await loadPacks(d.kind);
      scheduleCatalogRefresh[d.kind]();
    } catch {}
  } catch (e) {
    vst.installing = false;
    toast(`Не удалось установить «${d.title}»: ${e.message}`, 'error', 8000);
    state.details._keepScroll = true;
    renderDetails();
  }
}

function bindDetails() {
  on('#detailsClose', 'click', () => closeDetails());
  on('#detailsModal', 'click', (e) => { if (e.target === $('#detailsModal')) closeDetails(); });
  on('#detailsBody', 'click', (e) => {
    if (e.target.closest('#detailsToggleOrig')) {
      state.details.showOriginal = !state.details.showOriginal;
      renderDetails();
      return;
    }
    const th = e.target.closest('[data-gal-index]');
    if (th) { state.details.galleryIndex = Number(th.dataset.galIndex) || 0; renderDetails(); return; }
    const d = state.details.data;
    const gal = d && Array.isArray(d.gallery) ? d.gallery : [];
    if (e.target.closest('#detailsGalPrev') && gal.length) { state.details.galleryIndex = (state.details.galleryIndex - 1 + gal.length) % gal.length; renderDetails(); return; }
    if (e.target.closest('#detailsGalNext') && gal.length) { state.details.galleryIndex = (state.details.galleryIndex + 1) % gal.length; renderDetails(); return; }
    if (e.target.closest('[data-details-versions-retry]')) {
      if (d) loadDetailsVersions(d);
      return;
    }
    const ver = e.target.closest('[data-detail-version]');
    if (ver) {
      const vst = state.details.versions;
      if (vst.installing) return;
      vst.selectedId = ver.dataset.detailVersion || '';
      state.details._keepScroll = true;
      renderDetails();
      return;
    }
    const inst = e.target.closest('[data-details-install]');
    if (inst) installFromDetails(inst);
  });
}

/* ---------- Скины и плащи ---------- */

// Порядок отрисовки: ноги → тело → руки → голова; слой base, затем overlay.
const SKIN_PARTS = [
  { key: 'rLeg', x: 4, y: 20, w: 4, h: 12 },
  { key: 'lLeg', x: 8, y: 20, w: 4, h: 12 },
  { key: 'body', x: 4, y: 8, w: 8, h: 12 },
  { key: 'rArm', x: 0, y: 8, w: 4, h: 12, arm: true },
  { key: 'lArm', x: 12, y: 8, w: 4, h: 12, arm: true },
  { key: 'head', x: 4, y: 0, w: 8, h: 8 },
];
const SKIN_ORIGIN = {
  head: { base: [0, 0], overlay: [32, 0], d: 8 },
  body: { base: [16, 16], overlay: [16, 32], d: 4 },
  rArm: { base: [40, 16], overlay: [40, 32], d: 4 },
  lArm: { base: [32, 48], overlay: [48, 48], d: 4 },
  rLeg: { base: [0, 16], overlay: [0, 32], d: 4 },
  lLeg: { base: [16, 48], overlay: [0, 48], d: 4 },
};
const SKIN_EXAMPLES = [
  'тёмный рыцарь в чёрной броне с алыми глазами', 'рыцарь в серебряной броне', 'красный дракон', 'кот в очках', 'принцесса с короной',
  'белый космонавт', 'робот', 'ниндзя', 'ангел', 'пират', 'маг в фиолетовой мантии',
  'киберпанк', 'Санта', 'панда', 'пчела', 'супергерой', 'самурай', 'тёмный вампир', 'ведьма', 'эльф', 'лиса',
];
const SKIN_CATEGORIES = [
  { id: 'new', label: 'Новые' },
  { id: 'fantasy', label: 'Фэнтези' },
  { id: 'mobs', label: 'Мобы' },
  { id: 'games', label: 'Игры' },
  { id: 'people', label: 'Люди' },
  { id: 'movies', label: 'Кино' },
  { id: 'tv', label: 'Сериалы' },
  { id: 'other', label: 'Другое' },
];

function loadSkinImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось декодировать PNG скина'));
    img.src = url;
  });
}

/** Рисует вид спереди или сзади (16×32 модельных пикселя) из PNG 64×64. */
function drawSkinModel(ctx, img, slim, ox, oy, scale, back) {
  for (const layer of ['base', 'overlay']) {
    for (const p of SKIN_PARTS) {
      const o = SKIN_ORIGIN[p.key];
      const [wx, wy] = o[layer];
      const fw = slim && p.arm ? 3 : p.w;
      const sx = back ? wx + o.d + fw + o.d : wx + o.d;
      const sy = wy + o.d;
      let vx = p.x;
      if (slim && p.key === 'rArm') vx = 1;
      if (back) vx = 16 - vx - fw;
      ctx.drawImage(img, sx, sy, fw, p.h, ox + vx * scale, oy + p.y * scale, fw * scale, p.h * scale);
    }
  }
}

async function paintSkinCanvases(root) {
  const nodes = $$('canvas.skin-canvas', root);
  await Promise.all(nodes.map(async (cv) => {
    const lib = state.skins.library;
    const item = lib && (lib.items || []).find((x) => x.id === cv.dataset.id);
    if (!item || !item.dataUrl) return;
    try {
      const img = await loadSkinImage(item.dataUrl);
      const ctx = cv.getContext('2d');
      const scale = Number(cv.dataset.scale) || 4;
      const gap = Number(cv.dataset.gap) || 8;
      const slim = item.model === 'slim';
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.imageSmoothingEnabled = false;
      const ox = Math.round((cv.width - (32 * scale + gap)) / 2);
      const oy = Math.round((cv.height - 32 * scale) / 2);
      drawSkinModel(ctx, img, slim, ox, oy, scale, false);
      drawSkinModel(ctx, img, slim, ox + 16 * scale + gap, oy, scale, true);
    } catch {}
  }));
}

let skinPreviewToken = 0;
async function paintBigSkinPreview() {
  const cv = $('#skinsPreview');
  if (!cv) return;
  if (cv.width !== 256 || cv.height !== 236) { cv.width = 256; cv.height = 236; }
  const token = ++skinPreviewToken;
  const item = state.skins.previewItem;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!item || !item.dataUrl) {
    ctx.fillStyle = 'rgba(148,163,184,.6)';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Здесь появится скин', cv.width / 2, cv.height / 2);
    return;
  }
  try {
    const img = await loadSkinImage(item.dataUrl);
    if (token !== skinPreviewToken) return;
    ctx.imageSmoothingEnabled = false;
    const scale = 6;
    const gap = 16;
    const slim = item.model === 'slim';
    const ox = Math.round((cv.width - (32 * scale + gap)) / 2);
    const oy = 8;
    drawSkinModel(ctx, img, slim, ox, oy, scale, false);
    drawSkinModel(ctx, img, slim, ox + 16 * scale + gap, oy, scale, true);
    ctx.fillStyle = 'rgba(148,163,184,.78)';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('спереди', ox + 8 * scale, cv.height - 7);
    ctx.fillText('сзади', ox + 16 * scale + gap + 8 * scale, cv.height - 7);
  } catch {}
}

/* ----- 3D-предпросмотр: объёмная модель из CSS-граней (без внешних библиотек) ----- */

const SKIN3D_U = 7;
const SKIN3D_PARTS = [
  { key: 'head', x: 0, y: 4, z: 0, w: 8, h: 8, d: 8 },
  { key: 'body', x: 0, y: 14, z: 0, w: 8, h: 12, d: 4 },
  { key: 'rArm', x: -6, y: 14, z: 0, w: 4, h: 12, d: 4, arm: true },
  { key: 'lArm', x: 6, y: 14, z: 0, w: 4, h: 12, d: 4, arm: true },
  { key: 'rLeg', x: -2, y: 26, z: 0, w: 4, h: 12, d: 4 },
  { key: 'lLeg', x: 2, y: 26, z: 0, w: 4, h: 12, d: 4 },
];

function skin3dFacesHtml(key, layer, w, h, d, url) {
  const U = SKIN3D_U;
  const o = SKIN_ORIGIN[key];
  const [ox, oy] = layer === 'base' ? o.base : o.overlay;
  const inf = layer === 'overlay' ? 1 : 0; // внешний слой раздут на 0.5 пикселя с каждой стороны
  const W = w + inf, H = h + inf, D = d + inf;
  const dz = (D / 2) * U, wx = (W / 2) * U, hy = (H / 2) * U;
  const faces = [
    [ox + d, oy + d, w, h, `rotateY(0deg) translateZ(${dz.toFixed(2)}px)`],           // спереди
    [ox + d + w + d, oy + d, w, h, `rotateY(180deg) translateZ(${dz.toFixed(2)}px)`], // сзади
    [ox, oy + d, d, h, `rotateY(-90deg) translateZ(${wx.toFixed(2)}px)`],             // правая сторона
    [ox + d + w, oy + d, d, h, `rotateY(90deg) translateZ(${wx.toFixed(2)}px)`],      // левая сторона
    [ox + d, oy, w, d, `rotateX(90deg) translateZ(${hy.toFixed(2)}px)`],              // сверху
    [ox + d + w, oy, w, d, `rotateX(-90deg) translateZ(${hy.toFixed(2)}px)`],         // снизу
  ];
  return faces.map(([u, v, fw, fh, rot]) => {
    const sx = (U * (fw + inf)) / fw;
    const sy = (U * (fh + inf)) / fh;
    const dw = ((fw + inf) * U).toFixed(2);
    const dh = ((fh + inf) * U).toFixed(2);
    return `<i class="s3f" style="width:${dw}px;height:${dh}px;transform:translate(-50%,-50%) ${rot};background-image:url(${url});background-size:${(64 * sx).toFixed(2)}px ${(64 * sy).toFixed(2)}px;background-position:${(-u * sx).toFixed(2)}px ${(-v * sy).toFixed(2)}px"></i>`;
  }).join('');
}

function buildSkin3D(item) {
  const slim = item.model === 'slim';
  const U = SKIN3D_U;
  let out = '';
  for (const part of SKIN3D_PARTS) {
    const w0 = slim && part.arm ? 3 : part.w;
    const x = slim && part.arm ? (part.x < 0 ? -5.5 : 5.5) : part.x;
    out += `<div class="skin3d-part" style="transform:translate3d(${(x * U).toFixed(2)}px, ${((part.y - 16) * U).toFixed(2)}px, 0)">`;
    for (const layer of ['base', 'overlay']) out += skin3dFacesHtml(part.key, layer, w0, part.h, part.d, item.dataUrl);
    out += '</div>';
  }
  return out;
}

function spinDelayFor(angle) {
  const a = ((Number(angle) || 0) % 360 + 360) % 360;
  return `${(-(a / 360) * 18).toFixed(3)}s`;
}

function renderSkin3D() {
  const host = $('#skin3d');
  const stage = $('#skin3dStage');
  const spin = $('#skin3dSpin');
  const empty = $('#skin3dEmpty');
  if (!host || !spin) return;
  const item = state.skins.previewItem;
  const ok = !!(item && item.dataUrl);
  if (stage) stage.classList.toggle('has-model', ok);
  if (empty) empty.classList.toggle('hidden', ok);
  if (!ok) { host.innerHTML = ''; spin.style.animationDelay = ''; return; }
  host.innerHTML = buildSkin3D(item);
  if (!state.skins.dragging3d) spin.style.animationDelay = spinDelayFor(state.skins.angle3d);
}

function bindSkin3D() {
  const stage = $('#skin3dStage');
  const spin = $('#skin3dSpin');
  if (!stage || !spin) return;
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (!stage.classList.contains('has-model')) return;
    if (e.button != null && e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, a: state.skins.angle3d };
    state.skins.dragging3d = true;
    stage.classList.add('dragging');
    spin.classList.add('manual');
    spin.style.animationDelay = '';
    spin.style.transform = `rotateX(-10deg) rotateY(${state.skins.angle3d}deg)`;
    try { stage.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const a = drag.a + (e.clientX - drag.x) * 0.7;
    state.skins.angle3d = a;
    spin.style.transform = `rotateX(-10deg) rotateY(${a}deg)`;
  });
  const end = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    drag = null;
    state.skins.dragging3d = false;
    stage.classList.remove('dragging');
    spin.classList.remove('manual');
    spin.style.transform = '';
    spin.style.animationDelay = spinDelayFor(state.skins.angle3d);
    try { stage.releasePointerCapture(e.pointerId); } catch {}
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('lostpointercapture', end);
}

function pluralSkins(n) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'скин';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'скина';
  return 'скинов';
}

function skinSourceLabel(item) {
  if (!item) return '';
  if (item.source === 'generated') return 'сгенерирован';
  if (item.source === 'nick') return `ник: ${item.nick || ''}`;
  if (item.source === 'catalog' || item.source === 'catalog-import') return 'каталог';
  return 'импорт';
}

async function loadSkins() {
  if (state.skins.loading) return;
  state.skins.loading = true;
  try {
    const lib = await api.skins.library();
    state.skins.library = lib;
    const byId = (id) => (lib.items || []).find((x) => x.id === id) || null;
    let sel = byId(state.skins.selectedId);
    if (!sel) {
      const applied = lib.applied ? byId(lib.applied.id) : null;
      sel = applied || (lib.items && lib.items[0]) || null;
    }
    state.skins.selectedId = sel ? sel.id : null;
    state.skins.previewItem = sel;
    renderSkins();
  } catch (e) {
    toast('Не удалось загрузить скины: ' + e.message, 'error', 6500);
  } finally {
    state.skins.loading = false;
  }
}

function renderSkins() {
  const grid = $('#skinsGrid');
  if (!grid) return;
  const lib = state.skins.library || { items: [], applied: null, csl: {}, nick: '' };
  const items = lib.items || [];
  const csl = lib.csl || {};
  const cslOk = !!csl.installed;
  const applied = lib.applied;

  // Статус CustomSkinLoader
  const statusEl = $('#skinsStatus');
  if (statusEl) {
    const cslText = cslOk
      ? `CustomSkinLoader ${csl.version ? 'v' + csl.version + ' ' : ''}подключён`
      : csl.disabled ? 'CustomSkinLoader установлен, но выключен' : 'CustomSkinLoader пока не установлен в этой сборке — лаунчер поставит его сам при применении скина или запуске игры';
    statusEl.innerHTML = `<span class="skins-csl ${cslOk ? 'ok' : 'warn'}">${icon(cslOk ? 'shield' : 'alert')}<span>${esc(cslText)}</span></span>` +
      (cslOk ? '' : `<button class="btn btn-primary btn-sm" id="btnEnsureCsl">${icon('download')}${csl.disabled ? 'Включить CustomSkinLoader' : 'Установить CustomSkinLoader'}</button>`);
  }

  // Карточка мода CustomSkinLoader — скачать для всех версий
  const mod = lib.mod || null;
  const modBtn = $('#btnSkinDownloadMod');
  if (modBtn) modBtn.disabled = !!state.skins.modBusy || !!(mod && mod.available === false);
  const modHint = $('#skinsModHint');
  if (modHint && mod) {
    if (mod.available === false) {
      modHint.textContent = 'Встроенный файл мода не найден — переустановите лаунчер или обновитесь.';
    } else {
      const kb = mod.size ? ' · ' + fmtBytes(mod.size) : '';
      modHint.textContent = `Файл: ${mod.fileName}${mod.version ? ' · v' + mod.version : ''}${kb} · уже встроен в лаунчер`;
    }
  }

  // Подпись и кнопки предпросмотра
  const label = $('#skinsPreviewLabel');
  const pv = state.skins.previewItem;
  if (label) label.textContent = pv ? `Предпросмотр: ${pv.name || 'скин'}${pv.model === 'slim' ? ' · slim' : ' · classic'}` : 'Предпросмотр';
  const applyBtn = $('#btnSkinApplySelected');
  if (applyBtn) {
    const isAppliedSel = !!(pv && applied && applied.id === pv.id);
    applyBtn.disabled = !pv;
    applyBtn.innerHTML = `${icon(isAppliedSel ? 'refresh' : 'check')}${isAppliedSel ? 'Применить снова' : 'Применить выбранный'}`;
  }
  const exportBtn = $('#btnSkinExport');
  if (exportBtn) exportBtn.disabled = !pv;
  paintBigSkinPreview();
  renderSkin3D();

  // Активный скин
  const appliedEl = $('#skinsApplied');
  if (appliedEl) {
    appliedEl.classList.remove('hidden');
    if (applied) {
      const apItem = items.find((x) => x.id === applied.id);
      const cslVer = (csl && csl.versionId) || lib.versionId || '…';
      appliedEl.innerHTML = `<div class="skins-applied-info">${icon('check')}<div><b>Активный скин: ${esc(applied.name || (apItem && apItem.name) || '')}</b><span>Применён для ника ${esc(applied.safeNick || applied.nick || '')} · файл versions/${esc(cslVer)}/CustomSkinLoader/LocalSkin/skins/${esc(applied.fileName || '')}</span></div></div><button class="btn btn-ghost btn-sm" id="btnSkinClear">${icon('x')}Снять скин</button>`;
    } else {
      appliedEl.innerHTML = `<div class="skins-applied-info skins-applied-empty">${icon('info')}<div><b>Скин не применён</b><span>Нажмите «Применить» у любого скина в библиотеке — он пропишется для ника ${esc(lib.nick || '')} через CustomSkinLoader, а лаунчер сам установит и включит его в выбранной сборке (даже на 1.12.2).</span></div></div>`;
    }
  }

  const count = $('#skinsCount');
  if (count) count.textContent = items.length ? `${items.length} ${pluralSkins(items.length)}${lib.nick ? ' · ник: ' + lib.nick : ''}` : '';

  const empty = $('#skinsEmpty');
  if (empty) empty.classList.toggle('hidden', items.length > 0);

  grid.innerHTML = items.map((item) => {
    const isApplied = applied && applied.id === item.id;
    const isSel = state.skins.selectedId === item.id;
    const srcLabel = skinSourceLabel(item);
    const byLine = item.designer ? `\nАвтор: ${item.designer}` : '';
    const nameTitle = item.source === 'generated' && item.prompt ? `${item.name}\nОписание: ${item.prompt}` : `${item.name || ''}${byLine}`;
    return `<div class="skin-card${isApplied ? ' applied' : ''}${isSel ? ' selected' : ''}" data-id="${esc(item.id)}">
      <button class="skin-card-preview" data-skin-pick="${esc(item.id)}" title="Показать крупно в предпросмотре">
        <canvas class="skin-canvas" width="152" height="136" data-id="${esc(item.id)}" data-scale="4" data-gap="8"></canvas>
      </button>
      <div class="skin-name" title="${esc(nameTitle)}">${esc(item.name || 'Без названия')}</div>
      <div class="skin-chips"><span class="chip">${esc(srcLabel)}</span>${item.source === 'generated' ? `<span class="chip ${item.engine === 'local' ? '' : 'ok'}">${item.engine === 'local' ? 'локальный генератор' : 'нейросеть'}</span>` : ''}${item.autoConverted ? '<span class="chip">из картинки</span>' : ''}<span class="chip ${item.model === 'slim' ? 'ok' : ''}">${item.model === 'slim' ? 'slim' : 'classic'}</span>${isApplied ? '<span class="chip ok">применён</span>' : ''}</div>
      <div class="skin-actions">
        <button class="btn btn-sm ${isApplied ? 'btn-ghost' : 'btn-primary'}" data-skin-apply="${esc(item.id)}">${isApplied ? icon('check') + 'Применить снова' : 'Применить'}</button>
        <button class="icon-btn danger" data-skin-remove="${esc(item.id)}" title="Удалить скин из библиотеки">${icon('trash')}</button>
      </div>
    </div>`;
  }).join('');
  paintSkinCanvases(grid);
}

/* ----- Окно генератора ----- */

function openSkinGen() {
  const m = $('#skinGenModal');
  if (!m) return;
  m.classList.remove('hidden');
  state.skins.genOpen = true;
  setTimeout(() => { try { $('#skinPrompt').focus(); } catch {} }, 40);
}

function closeSkinGen() {
  const m = $('#skinGenModal');
  if (m) m.classList.add('hidden');
  state.skins.genOpen = false;
}

async function generateFromPrompt() {
  const ta = $('#skinPrompt');
  const prompt = (ta.value || '').trim();
  if (!prompt) { toast('Опишите скин словами: образ, цвета, стиль', 'warn', 3200); ta.focus(); return; }
  if (state.skins.busy) return;
  state.skins.busy = true;
  const btn = $('#btnSkinGenerate');
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner dark"></span>Рисую нейросетью…';
  try {
    const res = await api.skins.generate({ prompt, model: $('#skinModel').value || undefined });
    state.skins.library = res.library;
    state.skins.selectedId = res.item.id;
    state.skins.previewItem = res.item;
    renderSkins();
    closeSkinGen();
    if (res.item.fallback) {
      toast(`Нейросеть недоступна (${res.item.fallbackReason || 'нет связи'}) — скин нарисован локальным генератором. ${res.item.name} выбран в предпросмотре`, 'warn', 7000);
    } else {
      toast(`Скин сгенерирован нейросетью: ${res.item.name} — он выбран в предпросмотре`, 'success', 4200);
    }
  } catch (e) {
    toast(e.message, 'error', 6500);
  } finally {
    state.skins.busy = false;
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

async function lookupSkinByNick() {
  const input = $('#skinNickInput');
  const nick = (input.value || '').trim();
  if (!nick) { toast('Введите ник игрока', 'warn', 2800); input.focus(); return; }
  if (state.skins.busy) return;
  state.skins.busy = true;
  const btn = $('#btnSkinLookup');
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Ищу…';
  try {
    const res = await api.skins.lookup(nick);
    state.skins.selectedId = res.item.id;
    state.skins.previewItem = res.item;
    await loadSkins();
    toast(`Скин игрока ${res.profile.name} добавлен в библиотеку`, 'success', 3800);
  } catch (e) {
    toast(e.message, 'error', 7500);
  } finally {
    state.skins.busy = false;
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

async function importSkinPaths(paths) {
  const list = paths || [];
  const files = list.filter((p) => /\.(png|jpe?g|webp)$/i.test(p));
  if (!files.length) { toast('Нужны картинки PNG, JPG или WebP: скин 64×64 или рисунок персонажа', 'warn', 4600); return; }
  if (files.length < list.length) toast('Неподдерживаемые файлы пропущены: нужны PNG, JPG или WebP', 'warn', 4200);
  try {
    const res = await api.skins.importPaths(files);
    const reports = res.reports || [];
    for (const r of reports) {
      if (r.status === 'added') {
        const conv = r.converted ? ' · картинка автоматически превращена в скин' : '';
        toast(`Скин добавлен: ${r.name}${r.model === 'slim' ? ' (slim)' : ''}${conv}`, 'success', r.converted ? 6200 : 3000);
      } else {
        toast(`Не добавлен «${r.name}»: ${r.reason || 'ошибка'}`, 'error', 7000);
      }
    }
    state.skins.library = res.library;
    const added = reports.find((r) => r.status === 'added');
    if (added) {
      state.skins.selectedId = added.id;
      state.skins.previewItem = (res.library.items || []).find((x) => x.id === added.id) || null;
    }
    if (state.page !== 'skins') navigate('skins');
    else renderSkins();
  } catch (e) {
    toast(e.message, 'error', 7000);
  }
}

async function pickSkinFiles() {
  try {
    const paths = await api.skins.pickFiles();
    if (paths && paths.length) await importSkinPaths(paths);
  } catch (e) { toast(e.message, 'error', 6500); }
}

async function applySkinFromLibrary(id) {
  if (state.skins.busy) return;
  const lib = state.skins.library;
  const item = lib && (lib.items || []).find((x) => x.id === id);
  state.skins.busy = true;
  const applyBtn = $('#btnSkinApplySelected');
  if (applyBtn) applyBtn.disabled = true;
  try {
    let res = await api.skins.apply(id);
    if (res.profile) syncProfile(res.profile);
    let modNote = '';
    if (res.csl && !res.csl.installed) {
      toast('Скин сохранён локально. Устанавливаю встроенный CustomSkinLoader, чтобы игра его увидела…', 'info', 4500);
      try {
        const mod = await api.skins.ensureMod();
        if (mod.installed) {
          modNote = `\nCustomSkinLoader установлен${mod.fileName ? ': ' + mod.fileName : ''}${mod.bundled ? ' (встроен в лаунчер)' : ''}`;
          loadMods();
        } else {
          toast('CustomSkinLoader не удалось установить автоматически — установите его вручную в разделе «Моды».', 'warn', 8000);
        }
      } catch (e) {
        toast('Скин применён, но CustomSkinLoader не установился: ' + e.message, 'warn', 8000);
      }
    }
    const nick = (res.applied && (res.applied.nick || res.applied.safeNick)) || '';
    toast(`Скин «${item ? item.name : ''}» применён для ника ${nick}.${modNote}\nПерезапустите игру или введите /csl reload, чтобы увидеть его.${res.gameRunning ? ' Игра сейчас запущена.' : ''}`, 'success', 8500);
    await loadSkins();
  } catch (e) {
    toast('Не удалось применить скин: ' + e.message, 'error', 8000);
  } finally {
    state.skins.busy = false;
    if (applyBtn) applyBtn.disabled = !state.skins.previewItem;
  }
}

async function clearAppliedSkin() {
  try {
    await api.skins.clearApplied();
    await loadSkins();
    toast('Локальный скин снят. Перезапустите игру или введите /csl reload.', 'info', 5200);
  } catch (e) {
    toast(e.message, 'error', 6500);
  }
}

async function removeSkinFromLibrary(id, name) {
  const ok = await uiConfirm({
    title: 'Удалить скин?',
    text: `Скин «${name || 'без названия'}» будет удалён из вашей библиотеки.`,
    note: 'Файл скина удаляется из папки лаунчера — вернуть его можно только повторным импортом.',
    confirmText: 'Удалить скин',
    icon: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api.skins.remove(id);
    state.skins.library = res.library;
    if (state.skins.selectedId === id) { state.skins.selectedId = null; state.skins.previewItem = null; }
    await loadSkins();
    toast('Скин удалён из библиотеки', 'info', 2600);
  } catch (e) {
    toast(e.message, 'error', 6500);
  }
}

async function ensureSkinMod() {
  if (state.skins.modInstallBusy) return;
  state.skins.modInstallBusy = true;
  const ensureBtn = $('#btnEnsureCsl');
  const installBtn = $('#btnSkinInstallMod');
  const oldEnsure = ensureBtn ? ensureBtn.innerHTML : '';
  const oldInstall = installBtn ? installBtn.innerHTML : '';
  if (ensureBtn) { ensureBtn.disabled = true; ensureBtn.innerHTML = '<span class="spinner dark"></span>Устанавливаю…'; }
  if (installBtn) { installBtn.disabled = true; installBtn.innerHTML = '<span class="spinner dark"></span>Устанавливаю…'; }
  try {
    const res = await api.skins.ensureMod();
    if (res.installed) toast(`CustomSkinLoader готов${res.fileName ? ': ' + res.fileName : ''}${res.version ? ' ' + res.version : ''}${res.bundled ? ' (встроен в лаунчер)' : ''}. При запуске игры он проверится автоматически.`, 'success', 5200);
    else toast('CustomSkinLoader скачан, но не включён — включите его в разделе «Моды»', 'warn', 7000);
    if (res.warnings && res.warnings.length) toast(res.warnings.join('\n'), 'warn', 6000);
    await loadSkins();
    loadMods();
  } catch (e) {
    toast('Не удалось установить CustomSkinLoader: ' + e.message, 'error', 8500);
    await loadSkins();
  } finally {
    state.skins.modInstallBusy = false;
    if (ensureBtn && ensureBtn.isConnected) { ensureBtn.innerHTML = oldEnsure; ensureBtn.disabled = false; }
    if (installBtn && installBtn.isConnected) { installBtn.innerHTML = oldInstall; installBtn.disabled = false; }
  }
}

async function tryFriendSkin(nick) {
  if (state.skins.busy) return;
  toast(`Ищу скин игрока ${nick} в Mojang…`, 'info', 2600);
  state.skins.busy = true;
  try {
    const res = await api.skins.lookup(nick);
    state.skins.selectedId = res.item.id;
    state.skins.previewItem = res.item;
    await loadSkins();
    navigate('skins');
    toast(`Скин игрока ${res.profile.name} добавлен в библиотеку — можно примерить и применить`, 'success', 4500);
  } catch (e) {
    toast(e.message, 'error', 7500);
  } finally {
    state.skins.busy = false;
  }
}

/* ----- Скачивание мода CustomSkinLoader (для всех версий) ----- */

async function downloadSkinMod() {
  if (state.skins.modBusy) return;
  const btn = $('#btnSkinDownloadMod');
  if (btn && btn.disabled) return;
  state.skins.modBusy = true;
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>Сохраняю…'; }
  try {
    const res = await api.skins.exportMod();
    if (res && !res.canceled) {
      const file = res.fileName || 'CustomSkinLoader_Universal-15.2.jar';
      toast(`Мод сохранён: ${res.path}\nПоложите ${file} в папку mods своей сборки — и отправьте его друзьям, чтобы все видели скины друг друга.`, 'success', 10000);
    }
  } catch (e) {
    toast('Не удалось скачать мод: ' + (e && e.message ? e.message : e), 'error', 8500);
  } finally {
    state.skins.modBusy = false;
    if (btn) {
      btn.innerHTML = old;
      const mod = state.skins.library && state.skins.library.mod;
      btn.disabled = !!(mod && mod.available === false);
    }
  }
}

/* ----- Экспорт PNG и импорт по ссылке ----- */

async function exportSelectedSkin() {
  const item = state.skins.previewItem;
  if (!item) { toast('Сначала выберите скин в предпросмотре', 'warn', 3000); return; }
  if (state.skins.exportBusy) return;
  state.skins.exportBusy = true;
  const btn = $('#btnSkinExport');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>Сохраняю…'; }
  try {
    const res = await api.skins.exportSkin(item.id);
    if (res && !res.canceled) toast(`Скин сохранён: ${res.path}`, 'success', 7000);
  } catch (e) {
    toast('Не удалось экспортировать скин: ' + e.message, 'error', 7000);
  } finally {
    state.skins.exportBusy = false;
    if (btn) { btn.innerHTML = old; btn.disabled = !state.skins.previewItem; }
  }
}

async function downloadSkinFromUrl() {
  const input = $('#skinUrlInput');
  const url = (input.value || '').trim();
  if (!url) { toast('Вставьте ссылку на скин: прямую на PNG или страницу скина', 'warn', 3400); input.focus(); return; }
  if (state.skins.urlBusy) return;
  state.skins.urlBusy = true;
  const btn = $('#btnSkinUrl');
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Скачиваю…'; }
  try {
    const res = await api.skins.downloadUrl(url);
    state.skins.library = res.library;
    state.skins.selectedId = res.item.id;
    state.skins.previewItem = res.item;
    renderSkins();
    input.value = '';
    toast(`Скин «${res.item.name}» скачан по ссылке и добавлен в библиотеку`, 'success', 4600);
  } catch (e) {
    toast('Не удалось скачать скин: ' + e.message, 'error', 8500);
  } finally {
    state.skins.urlBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}

/* ----- Каталог скинов (выдвижная панель) ----- */

function openSkinCatalog() {
  const sheet = $('#skinCatalogSheet');
  if (!sheet) return;
  state.skins.sheetOpen = true;
  sheet.classList.remove('hidden');
  const cat = state.skins.catalog;
  const si = $('#catSearchInput');
  if (si) si.value = cat.query || '';
  renderSkinCatalog();
  if (!cat.loaded && !cat.loading) loadCatalog(true);
}

function closeSkinCatalog() {
  const sheet = $('#skinCatalogSheet');
  if (sheet) sheet.classList.add('hidden');
  state.skins.sheetOpen = false;
}

async function loadCatalog(reset, more) {
  const cat = state.skins.catalog;
  if (cat.loading) return;
  if (reset) {
    cat.page = 1;
    cat.items = [];
    cat.hasMore = false;
    cat.error = '';
    cat.loaded = false;
  } else if (more) {
    cat.page = Math.max(1, cat.page) + 1;
  }
  const seq = ++cat.seq;
  cat.loading = true;
  cat.error = '';
  renderSkinCatalog();
  let ok = false;
  try {
    const res = await api.skins.catalogList({ category: cat.category, page: cat.page, query: cat.query });
    if (seq !== cat.seq) return;
    const items = (res && res.items) || [];
    const seen = new Set(cat.items.map((x) => x.slug));
    for (const it of items) if (it && it.slug && !seen.has(it.slug)) { cat.items.push(it); seen.add(it.slug); }
    cat.hasMore = !!(res && res.hasMore);
    cat.loaded = true;
    ok = true;
  } catch (e) {
    if (seq !== cat.seq) return;
    cat.error = e.message || 'ошибка сети';
    if (more) cat.page = Math.max(1, cat.page - 1);
    toast('Каталог скинов: ' + cat.error, 'error', 7000);
  } finally {
    if (seq === cat.seq) {
      cat.loading = false;
      renderSkinCatalog();
      if (!ok && !cat.error) cat.error = '';
    }
  }
}

function renderSkinCatalog() {
  const grid = $('#catGrid');
  if (!grid) return;
  const cat = state.skins.catalog;
  const tabs = $('#catTabs');
  if (tabs) {
    tabs.innerHTML = SKIN_CATEGORIES.map((c) =>
      `<button class="cat-tab${!cat.query && cat.category === c.id ? ' active' : ''}" data-cat="${c.id}">${esc(c.label)}</button>`).join('');
  }
  const status = $('#catStatus');
  if (status) {
    let text = '';
    let mode = '';
    if (cat.loading && !cat.items.length) { text = 'Загружаем скины с minecraftskins.net…'; mode = 'loading'; }
    else if (cat.error && !cat.items.length) { text = `Не удалось загрузить каталог: ${cat.error}`; mode = 'error'; }
    else if (cat.loaded && !cat.items.length) {
      text = cat.query ? `По запросу «${cat.query}» ничего не найдено — попробуйте другое слово.` : 'В этой категории пока ничего нет.';
      mode = 'empty';
    } else if (cat.query && cat.items.length) { text = `Результаты поиска «${cat.query}»: ${cat.items.length}`; mode = 'info'; }
    status.className = 'cat-status' + (mode ? ' ' + mode : '') + (text ? '' : ' hidden');
    status.innerHTML = text ? `${mode === 'loading' ? '<span class="spinner"></span>' : ''}<span>${esc(text)}</span>` : '';
    if (mode === 'error') status.innerHTML += `<button class="btn btn-ghost btn-sm" data-cat-retry>Повторить</button>`;
  }
  const busy = cat.busy;
  grid.innerHTML = cat.items.map((it) => {
    const isBusy = busy && busy.slug === it.slug;
    const sp = '<span class="spinner dark"></span>';
    const dis = busy ? ' disabled' : '';
    return `<div class="cat-card${isBusy ? ' busy' : ''}" data-slug="${esc(it.slug)}">
      <div class="cat-thumb"><img src="${esc(it.thumb)}" alt="${esc(it.title || it.slug)}" draggable="false"></div>
      <div class="cat-info">
        <div class="cat-title" title="${esc(it.title || it.slug)}">${esc(it.title || it.slug)}</div>
        <div class="cat-by">${it.designer ? 'автор: ' + esc(it.designer) : 'minecraftskins.net'}</div>
      </div>
      <div class="cat-actions">
        <button class="btn btn-primary btn-sm" data-cat-act="apply" data-slug="${esc(it.slug)}" data-title="${esc(it.title || '')}" data-designer="${esc(it.designer || '')}"${dis}>${isBusy && busy.act === 'apply' ? sp + 'Скачиваю…' : 'Применить'}</button>
        <button class="btn btn-ghost btn-sm" data-cat-act="save" data-slug="${esc(it.slug)}" data-title="${esc(it.title || '')}" data-designer="${esc(it.designer || '')}"${dis}>${isBusy && busy.act === 'save' ? sp + 'Скачиваю…' : 'В библиотеку'}</button>
      </div>
    </div>`;
  }).join('');
  const more = $('#catMore');
  if (more) {
    more.classList.toggle('hidden', !(cat.hasMore || (cat.loading && cat.items.length > 0)));
    more.disabled = cat.loading;
    more.innerHTML = cat.loading && cat.items.length ? '<span class="spinner"></span>Загружаю ещё…' : `${icon('refresh')}Показать ещё`;
  }
}

function catScrollToPreview() {
  try {
    const content = document.querySelector('.content');
    if (content) content.scrollTo({ top: 0, behavior: 'smooth' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {}
}

async function catAction(btn) {
  const act = btn.dataset.catAct;
  const slug = btn.dataset.slug;
  const cat = state.skins.catalog;
  if (cat.busy || !slug) return;
  const it = cat.items.find((x) => x.slug === slug);
  const title = btn.dataset.title || (it && it.title) || slug;
  const designer = btn.dataset.designer || (it && it.designer) || '';
  cat.busy = { slug, act };
  renderSkinCatalog();
  try {
    const res = await api.skins.catalogFetch({ slug, title, designer });
    state.skins.library = res.library;
    state.skins.selectedId = res.item.id;
    state.skins.previewItem = res.item;
    renderSkins();
    cat.busy = null;
    renderSkinCatalog();
    if (act === 'apply') {
      closeSkinCatalog();
      catScrollToPreview();
      await applySkinFromLibrary(res.item.id);
    } else {
      closeSkinCatalog();
      catScrollToPreview();
      toast(res.already ? `Скин «${res.item.name}» уже в библиотеке — выбран в предпросмотре` : `Скин «${res.item.name}» добавлен в библиотеку — выбран в предпросмотре`, 'success', 4200);
    }
  } catch (e) {
    toast('Не удалось скачать скин из каталога: ' + e.message, 'error', 7500);
  } finally {
    cat.busy = null;
    renderSkinCatalog();
  }
}

function bindSkins() {
  const ex = $('#skinPromptExamples');
  if (ex) {
    ex.innerHTML = SKIN_EXAMPLES.map((p) => `<button class="skin-example" data-skin-example="${esc(p)}">${esc(p)}</button>`).join('');
    ex.addEventListener('click', (e) => {
      const b = e.target.closest('[data-skin-example]');
      if (!b) return;
      $('#skinPrompt').value = b.dataset.skinExample;
      generateFromPrompt();
    });
  }
  on('#btnOpenSkinGen', 'click', () => openSkinGen());
  on('#skinGenClose', 'click', () => closeSkinGen());
  on('#skinGenModal', 'click', (e) => { if (e.target === e.currentTarget) closeSkinGen(); });
  on('#btnSkinGenerate', 'click', () => generateFromPrompt());
  on('#skinPrompt', 'keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); generateFromPrompt(); }
  });
  on('#btnSkinLookup', 'click', () => lookupSkinByNick());
  on('#skinNickInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); lookupSkinByNick(); }
  });
  on('#btnSkinImport', 'click', () => pickSkinFiles());
  on('#btnSkinApplySelected', 'click', () => { if (state.skins.selectedId) applySkinFromLibrary(state.skins.selectedId); });
  on('#btnSkinExport', 'click', () => exportSelectedSkin());
  on('#btnSkinUrl', 'click', () => downloadSkinFromUrl());
  on('#skinUrlInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); downloadSkinFromUrl(); }
  });

  // Каталог
  on('#btnOpenCatalog', 'click', () => openSkinCatalog());
  on('#catClose', 'click', () => closeSkinCatalog());
  on('#skinCatalogSheet', 'click', (e) => { if (e.target === e.currentTarget) closeSkinCatalog(); });
  on('#catTabs', 'click', (e) => {
    const tab = e.target.closest('[data-cat]');
    if (!tab) return;
    const cat = state.skins.catalog;
    const id = tab.dataset.cat;
    if (cat.loading) return;
    if (!cat.query && cat.category === id && cat.loaded) return;
    cat.category = id;
    cat.query = '';
    const si = $('#catSearchInput');
    if (si) si.value = '';
    loadCatalog(true);
  });
  const runSearch = () => {
    const cat = state.skins.catalog;
    const si = $('#catSearchInput');
    const q = (si && si.value || '').trim();
    if (cat.loading) return;
    if (q === cat.query && cat.loaded) return;
    cat.query = q;
    loadCatalog(true);
  };
  on('#btnCatSearch', 'click', runSearch);
  on('#catSearchInput', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } });
  on('#catMore', 'click', () => loadCatalog(false, true));
  on('#catStatus', 'click', (e) => { if (e.target.closest('[data-cat-retry]')) loadCatalog(true); });
  on('#catGrid', 'click', (e) => {
    const btn = e.target.closest('[data-cat-act]');
    if (btn) { catAction(btn); }
  });

  on('#page-skins', 'click', (e) => {
    if (e.target.closest('#btnSkinDownloadMod')) { downloadSkinMod(); return; }
    if (e.target.closest('#btnSkinInstallMod')) { ensureSkinMod(); return; }
    if (e.target.closest('#btnEnsureCsl')) { ensureSkinMod(); return; }
    if (e.target.closest('#btnSkinClear')) { clearAppliedSkin(); }
  });
  on('#skinsGrid', 'click', (e) => {
    const pick = e.target.closest('[data-skin-pick]');
    if (pick) {
      const id = pick.dataset.skinPick;
      const it = ((state.skins.library && state.skins.library.items) || []).find((x) => x.id === id);
      if (it) { state.skins.selectedId = id; state.skins.previewItem = it; renderSkins(); }
      return;
    }
    const ap = e.target.closest('[data-skin-apply]');
    if (ap) { applySkinFromLibrary(ap.dataset.skinApply); return; }
    const rm = e.target.closest('[data-skin-remove]');
    if (rm) {
      const it = ((state.skins.library && state.skins.library.items) || []).find((x) => x.id === rm.dataset.skinRemove);
      removeSkinFromLibrary(rm.dataset.skinRemove, it && it.name);
    }
  });
  bindSkin3D();
  const lib = state.skins.library;
  if (!lib) { renderSkins(); renderSkinCatalog(); }
}

/* ---------- Группы ---------- */

function groupsData() { return state.groups.data; }

function groupsFmtTime(ts) {
  try {
    return new Date(Number(ts) || 0).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function groupsFmtWhen(ts) {
  const t = Number(ts) || 0;
  if (!t) return '—';
  try {
    const d = new Date(t);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return groupsFmtTime(t);
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }) + ' ' + groupsFmtTime(t);
  } catch { return '—'; }
}

async function loadGroups(silent) {
  if (state.groups.loading) { state.groups.dirty = true; return; }
  state.groups.loading = true;
  try {
    const res = await api.groups.state();
    state.groups.data = res;
    if (state.groups.knownInvites === null) {
      state.groups.knownInvites = new Set((res.invites || []).map((i) => i.gid));
    } else {
      for (const inv of res.invites || []) {
        if (!state.groups.knownInvites.has(inv.gid)) {
          state.groups.knownInvites.add(inv.gid);
          toast(`Вас пригласили в группу «${inv.name}» (${inv.fromNick || 'друг'}) — откройте вкладку «Группы»`, 'info', 7000);
        }
      }
    }
    renderGroups();
    if (state.page === 'groups' && res.activeId) {
      const act = (res.groups || []).find((g) => g.id === res.activeId);
      if (act && act.unread) api.groups.setActive(act.id).catch(() => {});
    }
  } catch (e) {
    if (!silent) toast('Не удалось загрузить группы: ' + (e.message || e), 'error', 6000);
  } finally {
    state.groups.loading = false;
    if (state.groups.dirty) { state.groups.dirty = false; loadGroups(true); }
  }
}

function groupNavBadge(d) {
  const unread = (d.groups || []).reduce((a, g) => a + (Number(g.unread) || 0), 0);
  const total = unread + (d.invites || []).length;
  const nb = $('#navGroupsCount');
  if (nb) nb.textContent = total > 0 ? (total > 99 ? '99+' : String(total)) : '';
}

function renderGroups() {
  const d = groupsData();
  if (!d) return;
  const groups = d.groups || [];
  const active = groups.find((g) => g.id === d.activeId) || null;
  groupNavBadge(d);

  const invEl = $('#groupInvites');
  if (invEl) {
    invEl.innerHTML = (d.invites || []).map((inv) => `<div class="group-invite">
      <div class="group-invite-title">${esc(inv.name || 'Группа')}</div>
      <div class="group-invite-sub">Приглашение от ${esc(inv.fromNick || inv.ownerNick || 'друга')} · участников: ${(inv.members || []).length}</div>
      <div class="group-invite-actions">
        <button class="btn btn-primary btn-sm" data-invite-respond="accept" data-gid="${esc(inv.gid)}">Принять</button>
        <button class="btn btn-ghost btn-sm" data-invite-respond="decline" data-gid="${esc(inv.gid)}">Отклонить</button>
      </div>
    </div>`).join('');
  }

  const listEl = $('#groupList');
  if (listEl) {
    listEl.innerHTML = groups.map((g) => {
      const letter = (g.name || '?').trim().slice(0, 1).toUpperCase();
      return `<button class="group-item ${g.id === d.activeId ? 'active' : ''}" data-group-open="${esc(g.id)}" title="${esc(g.name)}">
        <span class="group-item-avatar">${esc(letter)}</span>
        <span class="group-item-body">
          <span class="group-item-name">${esc(g.name)}</span>
          <span class="group-item-sub">${g.members.length} уч. · ${g.worlds.length} мир.</span>
        </span>
        ${g.unread ? `<span class="group-item-badge">${g.unread > 99 ? '99+' : g.unread}</span>` : ''}
      </button>`;
    }).join('');
  }
  const emptyEl = $('#groupsEmpty');
  if (emptyEl) emptyEl.classList.toggle('hidden', groups.length > 0);
  const noActive = $('#groupsNoActive');
  if (noActive) noActive.classList.toggle('hidden', !!active);
  const actEl = $('#groupsActive');
  if (actEl) actEl.classList.toggle('hidden', !active);
  if (!active) return;

  const roleEl = $('#groupRole');
  if (roleEl) roleEl.textContent = active.isOwner ? 'Вы владелец группы' : `Владелец: ${active.ownerNick || '—'}`;
  const titleEl = $('#groupTitle');
  if (titleEl) titleEl.textContent = active.name;
  const memEl = $('#groupMembers');
  if (memEl) {
    memEl.innerHTML = (active.members || []).map((m) => `<span class="group-member ${m.online ? 'online' : ''}" title="${m.isMe ? 'Это вы' : (m.online ? 'В сети' : 'Не в сети')}">
      <span class="dot"></span>${esc(m.nick || m.id)}${m.isOwner ? '<span class="owner-star" title="Владелец группы">★</span>' : ''}
    </span>`).join('');
  }

  // Миры
  const worldsEl = $('#groupWorlds');
  if (worldsEl) {
    worldsEl.innerHTML = (active.worlds || []).map((w) => groupWorldHtml(active, w)).join('');
  }
  const wEmpty = $('#groupWorldsEmpty');
  if (wEmpty) wEmpty.classList.toggle('hidden', (active.worlds || []).length > 0);
  const wCount = $('#groupWorldsCount');
  if (wCount) wCount.textContent = (active.worlds || []).length ? `${active.worlds.length} шт.` : '';

  // Чат
  const chatHint = $('#groupChatHint');
  if (chatHint) {
    const relay = d.relay || {};
    chatHint.textContent = relay.quotaBlocked ? 'релей ограничен' : `${active.members.length} участн.`;
  }
  const msgEl = $('#groupMessages');
  if (msgEl) {
    const stick = msgEl.scrollHeight - msgEl.scrollTop - msgEl.clientHeight < 70;
    const same = state.groups.chatFor === active.id;
    state.groups.chatFor = active.id;
    if (!active.messages.length) {
      msgEl.innerHTML = '<div class="gc-empty">Пока никто не писал. Напишите первым — сообщение увидят все участники группы, даже если лаунчер у них сейчас закрыт.</div>';
    } else {
      msgEl.innerHTML = active.messages.map((m) => {
        const own = m.fromId === d.me.id;
        const nick = m.nick || (own ? d.me.nick : 'Игрок');
        return `<div class="gc-msg ${own ? 'own' : ''} ${m.failed ? 'failed' : ''}">
          <div class="gc-msg-head"><span class="gc-msg-nick">${esc(nick)}</span><span class="gc-msg-time" title="${esc(own ? 'Вы' : m.fromId || '')}">${groupsFmtTime(m.at)}</span></div>
          <div class="gc-msg-text">${esc(m.text)}</div>
          ${m.failed ? '<div class="gc-msg-fail">не отправлено — релей недоступен или суточный лимит исчерпан</div>' : ''}
        </div>`;
      }).join('');
    }
    if (!same || stick) msgEl.scrollTop = msgEl.scrollHeight;
  }
}

function groupWorldHtml(g, w) {
  const st = state.server.status || {};
  const local = w.local || null;
  const srvActive = !!(st.active && local && st.world === local.worldName && st.versionId === local.versionId);
  const key = `${g.id}|${w.id}`;
  const busy = state.groups.busyWorld === key;
  const b = w.build || {};
  const ldName = b.loader && b.loader !== 'vanilla' ? (loaderName(b.loader) || b.loader) : '';
  const chips = [];
  chips.push(`<span class="chip">${esc(b.buildName || 'сборка')}</span>`);
  if (b.mc) chips.push(`<span class="chip">MC ${esc(b.mc)}</span>`);
  if (ldName) chips.push(`<span class="chip">${esc(ldName)}</span>`);
  if (w.isMine) chips.push('<span class="chip ok">ваш мир</span>');
  else if (w.ownerOnline) chips.push(`<span class="chip ok">${esc(w.ownerNick || 'владелец')} в сети</span>`);
  else chips.push(`<span class="chip warn">${esc(w.ownerNick || 'владелец')} не в сети</span>`);
  if (srvActive) chips.push('<span class="chip ok">сервер запущен</span>');
  else if (w.playActive) chips.push(`<span class="chip">▶ играет ${esc(w.playActive.byNick || 'участник')}</span>`);

  const cheats = key in state.groups.cheats ? !!state.groups.cheats[key] : !!((state.info && state.info.settings && state.info.settings.serverCheats));

  let syncHtml = '';
  const sy = w.sync;
  if (sy && sy.stage === 'error') {
    syncHtml = `<div class="gw-sync"><div class="gw-sync-text err">${icon('alert')}<span>${esc(sy.error || 'Ошибка скачивания')}</span></div></div>`;
  } else if (sy && sy.running) {
    let text = 'Подготовка…';
    if (sy.stage === 'queued') text = 'В очереди…';
    else if (sy.stage === 'connecting') text = 'Подключение к владельцу мира…';
    else if (sy.stage === 'manifest') text = 'Получаю список файлов…';
    else if (sy.stage === 'build') text = sy.buildText || 'Подготовка сборки…';
    else if (sy.stage === 'world') text = `Скачиваю мир · ${fmtBytes(sy.bytes)} из ${fmtBytes(sy.totalBytes)} · ${sy.filesDone}/${sy.filesTotal} файлов`;
    else if (sy.stage === 'mods') text = `Докачиваю моды · ${fmtBytes(sy.bytes)} из ${fmtBytes(sy.totalBytes)}`;
    else if (sy.stage === 'done') text = 'Готово';
    const pct = sy.totalBytes > 0 ? Math.min(100, Math.round((sy.bytes / sy.totalBytes) * 100)) : (sy.filesTotal ? Math.min(100, Math.round((sy.filesDone / sy.filesTotal) * 100)) : 0);
    syncHtml = `<div class="gw-sync"><div class="gw-sync-text"><span class="spinner"></span><span>${esc(text)}</span></div><div class="gw-bar"><span style="width:${pct}%"></span></div></div>`;
  } else if (sy && sy.stage === 'done') {
    syncHtml = `<div class="gw-sync"><div class="gw-sync-text">${icon('check')}<span>Мир и моды синхронизированы</span></div></div>`;
  }

  const mods = (w.modsAdded || []).map((m) => `<span class="gw-mod-chip added" title="${esc(m.fileName || '')} — добавил ${esc(m.addedByNick || 'участник')}"><span class="gw-mod-name">${esc(m.title || m.fileName)}</span>${w.isMine ? `<button type="button" class="gw-mod-x" data-gw-unmod="${esc(m.fileName || '')}" data-gw-unmod-title="${esc(m.title || m.fileName || '')}" title="Удалить этот мод из мира" aria-label="Удалить мод ${esc(m.title || m.fileName || '')}">${icon('trash')}</button>` : ''}</span>`).join('');

  let localText;
  if (srvActive) {
    localText = `<div class="gw-local">Сервер запущен на порту <b>${esc(String(st.port || 25565))}</b>. Друзья подключаются по вашему адресу Radmin VPN / локальной сети.</div>`;
  } else if (local) {
    localText = local.isHost
      ? `<div class="gw-local">Ваш мир на диске: сборка <b>${esc(local.versionId)}</b> · <b>${esc(local.worldName)}</b></div>`
      : `<div class="gw-local">Скачан в сборку <b>${esc(local.versionId)}</b> · мир <b>${esc(local.worldName)}</b></div>`;
  } else {
    localText = '<div class="gw-local">Мир ещё не скачан на этот компьютер — скачайте его или сразу нажмите «Запустить сервер».</div>';
  }

  const otherRunning = !!(st.active && !srvActive);
  const startDisabled = busy || otherRunning;
  return `<div class="gw-card" data-gid="${esc(g.id)}" data-wid="${esc(w.id)}">
    <div class="gw-top">
      <div><div class="gw-title">${esc(w.title)}</div><div class="gw-sub">Владелец: ${esc(w.ownerNick || '—')} · обновлён ${esc(groupsFmtWhen(w.updatedAt))}</div></div>
      <div class="gw-chips">${chips.join('')}</div>
    </div>
    ${mods ? `<div class="gw-mods">${mods}</div>` : ''}
    ${localText}
    ${syncHtml}
    <div class="gw-actions">
      ${srvActive
        ? '<button class="btn btn-ghost btn-sm" data-gw-action="stop">Остановить сервер</button>'
        : `<button class="btn btn-primary btn-sm" data-gw-action="start" ${startDisabled ? 'disabled' : ''}>${busy ? '<span class="spinner"></span>Запуск…' : 'Запустить сервер'}</button>
           <label class="gw-cheat" title="Читы: командные блоки и права оператора каждому зашедшему"><input type="checkbox" data-gw-cheats ${cheats ? 'checked' : ''} ${startDisabled ? 'disabled' : ''}>читы</label>`}
      ${!w.isMine ? `<button class="btn btn-ghost btn-sm" data-gw-action="sync" ${sy && sy.running ? 'disabled' : ''}>${local ? 'Обновить мир' : 'Скачать мир'}</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-gw-action="mod" title="Установить мод в сборку мира — у остальных он докачается">Добавить мод</button>
      <button class="btn btn-ghost btn-sm" data-gw-action="menu" title="Все действия">⋯</button>
    </div>
  </div>`;
}

function openGroupModal(id) {
  closeGroupWorldMenu();
  const el = $('#' + id);
  if (el) el.classList.remove('hidden');
}
function closeGroupModal(id) {
  const el = $('#' + id);
  if (el) el.classList.add('hidden');
}
function closeGroupWorldMenu() {
  const m = $('#groupWorldMenu');
  if (m) m.classList.add('hidden');
  state.groups.menuWorld = null;
}

function openGroupWorldMenu(x, y, gid, wid) {
  const d = groupsData();
  const g = d && (d.groups || []).find((a) => a.id === gid);
  const w = g && (g.worlds || []).find((a) => a.id === wid);
  const menu = $('#groupWorldMenu');
  if (!w || !menu) return;
  const st = state.server.status || {};
  const srvActive = !!(st.active && w.local && st.world === w.local.worldName && st.versionId === w.local.versionId);
  const items = [];
  if (srvActive) {
    items.push('<button type="button" data-wm-action="stop">Остановить сервер</button>');
  } else {
    items.push('<button type="button" data-wm-action="start-cheats">Запустить сервер с читами</button>');
    items.push('<button type="button" data-wm-action="start-nocheats">Запустить сервер без читов</button>');
  }
  if (!w.isMine) items.push(`<button type="button" data-wm-action="sync">${w.local ? 'Обновить мир и моды' : 'Скачать мир и моды'}</button>`);
  if (w.isMine) {
    items.push('<button type="button" data-wm-action="mod">Добавить мод в мир</button>');
    items.push('<button type="button" data-wm-action="mod-remove">Удалить мод из мира (по одному)</button>');
  } else {
    items.push('<button type="button" data-wm-action="mod" disabled>Добавить мод (только владелец)</button>');
  }
  menu.innerHTML = items.join('');
  state.groups.menuWorld = { gid, wid };
  menu.classList.remove('hidden');
  menu.style.left = '0px';
  menu.style.top = '0px';
  const r = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.min(x, vw - r.width - 8);
  let top = Math.min(y, vh - r.height - 8);
  if (left < 8) left = 8;
  if (top < 8) top = 8;
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}

async function runGroupWorldAction(gid, wid, action, card) {
  const d = groupsData();
  const g = d && (d.groups || []).find((a) => a.id === gid);
  const w = g && (g.worlds || []).find((a) => a.id === wid);
  if (!w) return;
  if (action === 'start' || action === 'start-cheats' || action === 'start-nocheats') {
    const cb = card && card.querySelector('[data-gw-cheats]');
    const cheats = action === 'start-cheats' ? true : action === 'start-nocheats' ? false : !!(cb && cb.checked);
    await groupsStartServer(gid, wid, cheats);
  } else if (action === 'stop') {
    try {
      await api.server.stop();
      toast('Сервер остановлен', 'info');
      await refreshInfo().catch(() => {});
      await loadServer().catch(() => {});
      await loadGroups(true);
    } catch (e) {
      toast('Не удалось остановить сервер: ' + (e.message || e), 'error', 6500);
    }
  } else if (action === 'sync') {
    if (w.isMine) {
      toast('Это ваш мир — он уже на диске. Запустите сервер, и участники скачают его автоматически.', 'info', 5000);
      return;
    }
    try {
      const r = await api.groups.syncWorld(gid, wid);
      if (r && r.ok) toast('Мир и моды скачаны — можно запускать сервер', 'success', 5000);
      else if (r && r.error) toast('Не удалось скачать мир: ' + r.error, 'error', 7000);
    } catch (e) {
      toast('Не удалось скачать мир: ' + (e.message || e), 'error', 7000);
    }
    await loadGroups(true);
  } else if (action === 'mod') {
    openGroupModModal(gid, wid, 'search');
  } else if (action === 'mod-remove') {
    openGroupModModal(gid, wid, 'list');
  } else if (action === 'menu' && card) {
    const r = card.getBoundingClientRect();
    openGroupWorldMenu(r.right - 200, r.bottom + 4, gid, wid);
  }
}

async function groupsStartServer(gid, wid, cheats) {
  const key = `${gid}|${wid}`;
  if (state.groups.busyWorld) return;
  state.groups.busyWorld = key;
  state.groups.cheats[key] = !!cheats;
  renderGroups();
  toast(cheats ? 'Запускаю сервер с читами…' : 'Запускаю сервер…', 'info', 3000);
  try {
    await api.groups.startServer(gid, wid, { cheats: !!cheats });
    toast('Сервер запущен', 'success', 4500);
  } catch (e) {
    toast('Не удалось запустить сервер: ' + (e.message || e), 'error', 8000);
  }
  state.groups.busyWorld = '';
  try { await refreshInfo(); } catch {}
  try { await loadServer(); } catch {}
  await loadGroups(true);
}

async function openGroupInviteModal(gid) {
  const d = groupsData();
  const g = d && (d.groups || []).find((x) => x.id === gid);
  if (!g) return;
  const titleEl = $('#groupInviteTitle');
  if (titleEl) titleEl.textContent = g.name;
  const listEl = $('#groupInviteList');
  if (listEl) listEl.innerHTML = '<div class="gm-empty"><span class="spinner"></span> Загружаю друзей…</div>';
  openGroupModal('groupInviteModal');
  try {
    const s = await api.social.state();
    const memberIds = new Set((g.members || []).map((m) => m.id));
    const friends = (s.friends || []).filter((f) => !memberIds.has(f.id));
    if (!friends.length) {
      if (listEl) listEl.innerHTML = '<div class="gm-empty">Все ваши друзья уже в этой группе — или список друзей пуст. Добавьте друзей на вкладке «Друзья».</div>';
      return;
    }
    if (listEl) {
      listEl.innerHTML = friends.map((f) => `<div class="group-invite-row">
        <span class="friend-avatar sm">${avatarInner({ head: f.head, nick: f.nick })}</span>
        <div class="group-invite-row-info">
          <div class="group-invite-row-nick">${esc(f.nick || 'Друг')}${f.online ? ' · <span style="color:#34d399">в сети</span>' : ''}</div>
          <div class="group-invite-row-id">${esc(f.id || '')}</div>
        </div>
        <button class="btn btn-primary btn-sm" data-invite-friend="${esc(f.id)}" data-friend-nick="${esc(f.nick || '')}">Пригласить</button>
      </div>`).join('');
    }
  } catch (e) {
    if (listEl) listEl.innerHTML = `<div class="gm-empty">Не удалось загрузить друзей: ${esc(e.message || e)}</div>`;
  }
}

function fillGroupShareWorlds() {
  const list = state.groups.share.builds || [];
  const bSel = $('#groupShareBuild');
  const wSel = $('#groupShareWorld');
  const tInp = $('#groupShareTitle');
  const b = list.find((x) => x.versionId === (bSel && bSel.value));
  if (!wSel) return;
  if (!b || !b.worlds.length) {
    wSel.innerHTML = '<option value="">В сборке нет миров</option>';
    if (tInp) tInp.value = '';
    return;
  }
  wSel.innerHTML = b.worlds.map((w) => `<option value="${esc(w.name)}">${esc(w.name)}</option>`).join('');
  if (tInp) tInp.value = b.worlds[0].name;
}

async function openGroupShareModal() {
  const d = groupsData();
  if (!d || !d.activeId) return;
  const errEl = $('#groupShareError');
  if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
  const bSel = $('#groupShareBuild');
  const wSel = $('#groupShareWorld');
  if (bSel) bSel.innerHTML = '<option value="">Загрузка…</option>';
  if (wSel) wSel.innerHTML = '';
  openGroupModal('groupShareModal');
  try {
    const list = await api.groups.localWorlds();
    state.groups.share.builds = list || [];
    if (!list || !list.length) {
      if (bSel) bSel.innerHTML = '<option value="">Нет сборок с мирами</option>';
      if (errEl) {
        errEl.textContent = 'Не нашлось ни одной сборки с мирами в папке versions. Создайте мир в игре — и им можно будет поделиться.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    if (bSel) {
      bSel.innerHTML = list.map((b) => `<option value="${esc(b.versionId)}">${esc(b.mc || '?')}${b.loader && b.loader !== 'vanilla' ? ' · ' + esc(loaderName(b.loader) || b.loader) : ''} · ${esc(b.buildName)} (${b.worlds.length} мир.)</option>`).join('');
      const cur = (state.info && state.info.info && state.info.info.versionId) || '';
      const idx = list.findIndex((b) => b.versionId === cur);
      if (idx >= 0) bSel.selectedIndex = idx;
    }
    fillGroupShareWorlds();
  } catch (e) {
    if (errEl) { errEl.textContent = 'Не удалось получить список миров: ' + (e.message || e); errEl.classList.remove('hidden'); }
  }
}

function openGroupModModal(gid, wid, focusMode) {
  const d = groupsData();
  const g = d && (d.groups || []).find((x) => x.id === gid);
  const w = g && (g.worlds || []).find((x) => x.id === wid);
  if (!g || !w) return;
  if (!w.isMine) {
    toast(`Добавлять моды в мир может только его владелец${w.ownerNick ? ' — ' + w.ownerNick : ''}.`, 'info', 5500);
    return;
  }
  const b = w.build || {};
  state.groups.mod = {
    gid, wid, title: w.title, mc: b.mc || '', loader: b.loader && b.loader !== 'vanilla' ? b.loader : '',
    versionId: (w.local && w.local.versionId) || b.buildName || '',
    results: [], searched: false, seq: 0, installing: '', loading: false,
    current: [], currentLoading: true, removing: '',
  };
  const titleEl = $('#groupModTitle');
  if (titleEl) titleEl.textContent = `Моды мира «${w.title}»`;
  const hintEl = $('#groupModHint');
  if (hintEl) {
    const ctx = [b.mc ? 'Minecraft ' + b.mc : '', b.loader && b.loader !== 'vanilla' ? (loaderName(b.loader) || b.loader) : ''].filter(Boolean).join(' · ');
    hintEl.textContent = `Мод установится в сборку «${b.buildName || '—'}»${ctx ? ' (' + ctx + ')' : ''}, а остальные участники автоматически докачают его вместе с миром. Источник — Modrinth и CurseForge.`;
  }
  const q = $('#groupModQuery');
  if (q) q.value = '';
  const src = $('#groupModSource');
  if (src) src.value = 'all';
  const box = $('#groupModResults');
  if (box) box.innerHTML = '<div class="gm-empty">Введите название мода и нажмите «Найти» — или посмотрите популярные моды для этой сборки.</div>';
  openGroupModal('groupModModal');
  refreshGroupMods();
  setTimeout(() => {
    if (focusMode === 'list') {
      try {
        const cur = document.querySelector('#groupModModal .gm-current');
        if (cur) cur.scrollIntoView({ block: 'nearest' });
      } catch {}
      return;
    }
    try { if (q) q.focus(); } catch {}
  }, 60);
  searchGroupMods();
}

function renderGroupModsList() {
  const m = state.groups.mod;
  const box = $('#groupModCurrent');
  const cnt = $('#groupModCount');
  const clearBtn = $('#btnGroupModsClear');
  if (!m || !box) return;
  const list = Array.isArray(m.current) ? m.current : [];
  if (cnt) cnt.textContent = list.length ? `· ${list.length}` : '';
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !list.length);
    clearBtn.disabled = !!m.removing;
  }
  if (m.currentLoading) {
    box.innerHTML = '<div class="gm-empty gm-empty-sm"><span class="spinner"></span> Загружаю моды мира…</div>';
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="gm-empty gm-empty-sm">В этом мире пока нет модов — найдите и добавьте мод ниже.</div>';
    return;
  }
  box.innerHTML = list.map((x) => {
    const busy = m.removing === x.fileName;
    const sub = [x.added && x.addedByNick ? `добавил ${x.addedByNick}` : '', Number(x.size) ? fmtBytes(x.size) : ''].filter(Boolean).join(' · ');
    return `<div class="gm-row">
      <div class="gm-info"><div class="gm-title" title="${esc(x.title || x.fileName)}">${esc(x.title || x.fileName)}</div><div class="gm-sub" title="${esc(x.fileName)}">${esc(sub || x.fileName)}</div></div>
      <button class="btn btn-ghost btn-sm gm-remove" data-gm-remove="${esc(x.fileName)}" data-gm-remove-title="${esc(x.title || x.fileName)}" title="Удалить этот мод из мира" ${m.removing ? 'disabled' : ''}>${busy ? '<span class="spinner"></span>Удаляю…' : 'Удалить'}</button>
    </div>`;
  }).join('');
}

async function refreshGroupMods() {
  const m = state.groups.mod;
  if (!m) return;
  m.currentLoading = true;
  renderGroupModsList();
  try {
    const r = await api.groups.listMods(m.gid, m.wid);
    if (state.groups.mod !== m) return;
    m.current = Array.isArray(r && r.mods) ? r.mods : [];
  } catch (e) {
    if (state.groups.mod !== m) return;
    m.current = [];
    toast('Не удалось получить список модов мира: ' + (e.message || e), 'warn', 5000);
  }
  m.currentLoading = false;
  renderGroupModsList();
}

async function removeGroupMod(fileName, title) {
  const m = state.groups.mod;
  if (!m || !fileName || m.removing) return;
  const name = title || fileName;
  const okDel = await uiConfirm({
    title: 'Удалить мод из мира?',
    text: `Мод «${name}» будет убран из сборки мира.`,
    note: 'Файл перемещается в корзину. У остальных участников мод удалится автоматически при синхронизации.',
    confirmText: 'Удалить мод',
    icon: 'trash',
  });
  if (!okDel) return;
  m.removing = fileName;
  renderGroupModsList();
  try {
    const r = await api.groups.removeMod(m.gid, m.wid, fileName);
    if (r && r.relayError) toast(`Мод «${name}» удалён локально, но группа не получила уведомление: ${r.relayError}`, 'warn', 7000);
    else toast(`Мод удалён из мира: ${name}`, 'success', 3600);
  } catch (e) {
    toast('Не удалось удалить мод: ' + (e.message || e), 'error', 7000);
  }
  m.removing = '';
  await refreshGroupMods();
  await loadGroups(true);
}

async function removeAllGroupMods() {
  const m = state.groups.mod;
  if (!m || m.removing) return;
  const n = Array.isArray(m.current) ? m.current.length : 0;
  if (!n) return;
  const okDel = await uiConfirm({
    title: 'Удалить все моды из мира?',
    text: `Все моды (${n}) будут убраны из сборки мира.`,
    note: 'Файлы перемещаются в корзину. У остальных участников они удалятся автоматически при синхронизации.',
    confirmText: 'Удалить все',
    icon: 'trash',
  });
  if (!okDel) return;
  m.removing = '*';
  renderGroupModsList();
  try {
    const r = await api.groups.removeAllMods(m.gid, m.wid);
    const removed = Number((r && r.removed) || 0);
    const failed = Array.isArray(r && r.failed) ? r.failed : [];
    const msg = `Удалено модов: ${removed}` + (failed.length ? ` · не удалось: ${failed.length}` : '');
    if (r && r.relayError) toast(`${msg}. Группа не получила уведомление: ${r.relayError}`, 'warn', 7500);
    else toast(msg, failed.length ? 'warn' : 'success', 4200);
  } catch (e) {
    toast('Не удалось удалить моды: ' + (e.message || e), 'error', 7000);
  }
  m.removing = '';
  await refreshGroupMods();
  await loadGroups(true);
}

async function searchGroupMods() {
  const m = state.groups.mod;
  if (!m) return;
  const qEl = $('#groupModQuery');
  const sEl = $('#groupModSource');
  const query = (qEl && qEl.value ? qEl.value : '').trim();
  const source = (sEl && sEl.value) || 'all';
  const seq = ++m.seq;
  m.loading = true;
  const box = $('#groupModResults');
  if (box) box.innerHTML = '<div class="gm-empty"><span class="spinner"></span> Ищу моды…</div>';
  try {
    const res = await api.catalog.search({
      kind: 'mod', query, source, limit: 12, sort: query ? 'relevance' : 'downloads',
      mc: m.mc || '', loader: m.loader || '', versionId: m.versionId || '',
    });
    if (seq !== m.seq) return;
    m.results = res.hits || [];
    m.searched = true;
    m.loading = false;
    renderGroupModResults();
  } catch (e) {
    if (seq !== m.seq) return;
    m.loading = false;
    if (box) box.innerHTML = `<div class="gm-empty">Не удалось загрузить каталог: ${esc(e.message || e)}</div>`;
  }
}

function renderGroupModResults() {
  const m = state.groups.mod;
  const box = $('#groupModResults');
  if (!m || !box) return;
  if (!m.results.length) {
    box.innerHTML = '<div class="gm-empty">Ничего не нашлось. Попробуйте другой запрос или другой источник (ALL / Modrinth / CurseForge).</div>';
    return;
  }
  box.innerHTML = m.results.map((h, idx) => {
    const ic = h.iconUrl
      ? `<img src="${esc(h.iconUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">`
      : esc((h.title || '?').trim().slice(0, 1).toUpperCase());
    const srcLabel = h.source === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const installed = !!h.installed;
    const sub = [h.author, h.downloads ? fmtNum(h.downloads) + ' загр.' : '', installed ? 'уже установлен' : '', srcLabel].filter(Boolean).join(' · ');
    const busy = m.installing === String(idx);
    const btnHtml = installed
      ? `<button class="btn btn-sm btn-installed" type="button" disabled title="Этот мод уже установлен в сборке мира${h.installed && h.installed !== 'установлен' ? ' (' + esc(h.installed) + ')' : ''}">${icon('check')}<span>Установлен</span></button>`
      : `<button class="btn btn-primary btn-sm" data-gm-install="${idx}" ${m.installing ? 'disabled' : ''}>${busy ? '<span class="spinner"></span>Ставлю…' : 'Добавить'}</button>`;
    return `<div class="gm-row">
      <div class="gm-icon">${ic}</div>
      <div class="gm-info"><div class="gm-title" title="${esc(h.title)}">${esc(h.title)}</div><div class="gm-sub" title="${esc(h.description || '')}">${esc(sub)}</div></div>
      ${btnHtml}
    </div>`;
  }).join('');
}

async function installGroupMod(idx) {
  const m = state.groups.mod;
  if (!m || m.installing) return;
  const h = m.results[idx];
  if (!h) return;
  if (h.installed) {
    toast(`Мод «${h.title}» уже установлен в сборке этого мира`, 'info', 3800);
    return;
  }
  m.installing = String(idx);
  renderGroupModResults();
  try {
    const res = await api.groups.installMod(m.gid, m.wid, {
      projectId: h.projectId, slug: h.slug || '', title: h.title || '',
      source: h.source === 'curseforge' ? 'curseforge' : '', mc: m.mc || '', loader: m.loader || '',
    });
    const nm = res && res.fileName ? res.fileName : '';
    const resInst = res && res.installed && Array.isArray(res.installed.installed) ? res.installed.installed : [];
    const resUnch = res && res.installed && Array.isArray(res.installed.unchanged) ? res.installed.unchanged : [];
    const mainEntry = resInst.find((x) => x && x.projectId === h.projectId) || resInst[0]
      || resUnch.find((x) => x && x.projectId === h.projectId) || null;
    h.installed = (mainEntry && mainEntry.versionNumber) || 'установлен';
    if (mainEntry && (mainEntry.versionType === 'beta' || mainEntry.versionType === 'alpha')) {
      const typeLabel = mainEntry.versionType === 'beta' ? 'бета-версия' : 'альфа-версия';
      toast(`Скачана ${typeLabel}: ${h.title} ${mainEntry.versionNumber || ''}${nm ? ' (' + nm + ')' : ''} — у остальных участников он докачается автоматически`, mainEntry.versionType === 'beta' ? 'warn' : 'info', 7000);
    } else {
      toast(`Мод «${h.title}» добавлен в мир${nm ? ' (' + nm + ')' : ''} — у остальных участников он докачается автоматически`, 'success', 6500);
    }
    m.installing = '';
    renderGroupModResults();
    await refreshGroupMods();
    await loadGroups(true);
  } catch (e) {
    m.installing = '';
    renderGroupModResults();
    toast('Не удалось добавить мод: ' + (e.message || e), 'error', 8000);
  }
}

async function sendGroupChat() {
  const d = groupsData();
  if (!d || !d.activeId) return;
  const ta = $('#groupChatInput');
  if (!ta) return;
  const text = ta.value.trim();
  if (!text) return;
  ta.value = '';
  try {
    await api.groups.send(d.activeId, text);
  } catch (e) {
    toast('Сообщение не отправлено: ' + (e.message || e), 'warn', 7000);
  }
  await loadGroups(true);
}

function bindGroups() {
  on('#btnGroupCreate', 'click', () => {
    const inp = $('#groupNameInput');
    if (inp) inp.value = '';
    openGroupModal('groupCreateModal');
    setTimeout(() => { try { if (inp) inp.focus(); } catch {} }, 50);
  });
  on('#btnGroupCreateSave', 'click', async () => {
    const inp = $('#groupNameInput');
    const name = (inp && inp.value ? inp.value : '').replace(/\s+/g, ' ').trim();
    if (name.length < 2) { toast('Название группы должно быть не короче 2 символов', 'warning'); try { if (inp) inp.focus(); } catch {} return; }
    const btn = $('#btnGroupCreateSave');
    if (btn) btn.disabled = true;
    try {
      await api.groups.create(name);
      closeGroupModal('groupCreateModal');
      toast(`Группа «${name}» создана — пригласите друзей кнопкой «Пригласить друга»`, 'success', 5500);
      await loadGroups(true);
    } catch (e) {
      toast('Не удалось создать группу: ' + (e.message || e), 'error', 6500);
    } finally { if (btn) btn.disabled = false; }
  });
  on('#groupNameInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const b = $('#btnGroupCreateSave'); if (b) b.click(); }
  });
  document.querySelectorAll('[data-close-group-modal]').forEach((el) => {
    el.addEventListener('click', (e) => {
      const modal = e.target.closest('.details-backdrop');
      if (modal) modal.classList.add('hidden');
    });
  });
  ['groupCreateModal', 'groupInviteModal', 'groupShareModal', 'groupModModal'].forEach((id) => {
    const el = $('#' + id);
    if (el) el.addEventListener('mousedown', (e) => { if (e.target === el) el.classList.add('hidden'); });
  });

  on('#groupList', 'click', (e) => {
    const b = e.target.closest('[data-group-open]');
    if (!b) return;
    api.groups.setActive(b.dataset.groupOpen).then(() => loadGroups(true)).catch(() => {});
  });

  on('#groupInvites', 'click', async (e) => {
    const btn = e.target.closest('[data-invite-respond]');
    if (!btn) return;
    const gid = btn.dataset.gid;
    const accept = btn.dataset.inviteRespond === 'accept';
    try {
      await api.groups.respondInvite(gid, accept);
      toast(accept ? 'Вы вступили в группу' : 'Приглашение отклонено', accept ? 'success' : 'info');
    } catch (err) {
      toast('Не удалось обработать приглашение: ' + (err.message || err), 'error', 6000);
    }
    await loadGroups(true);
  });

  on('#btnGroupInvite', 'click', () => {
    const d = groupsData();
    if (d && d.activeId) openGroupInviteModal(d.activeId);
  });
  on('#groupInviteList', 'click', async (e) => {
    const btn = e.target.closest('[data-invite-friend]');
    if (!btn || btn.disabled) return;
    const d = groupsData();
    if (!d || !d.activeId) return;
    btn.disabled = true;
    const old = btn.textContent;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      await api.groups.invite(d.activeId, btn.dataset.inviteFriend);
      btn.textContent = 'Отправлено';
      toast(`Приглашение отправлено: ${btn.dataset.friendNick || 'друг'}`, 'success', 4500);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = old || 'Пригласить';
      toast('Не удалось отправить приглашение: ' + (err.message || err), 'error', 7000);
    }
  });

  on('#btnGroupShare', 'click', () => openGroupShareModal());
  on('#groupShareBuild', 'change', () => fillGroupShareWorlds());
  on('#groupShareWorld', 'change', () => {
    const wSel = $('#groupShareWorld');
    const tInp = $('#groupShareTitle');
    if (wSel && tInp && wSel.value) tInp.value = wSel.value;
  });
  on('#btnGroupShareSave', 'click', async () => {
    const d = groupsData();
    if (!d || !d.activeId) return;
    const versionId = ($('#groupShareBuild') && $('#groupShareBuild').value) || '';
    const worldName = ($('#groupShareWorld') && $('#groupShareWorld').value) || '';
    const title = (($('#groupShareTitle') && $('#groupShareTitle').value) || '').trim() || worldName;
    const errEl = $('#groupShareError');
    if (!versionId || !worldName) {
      if (errEl) { errEl.textContent = 'Выберите сборку и мир'; errEl.classList.remove('hidden'); }
      return;
    }
    const btn = $('#btnGroupShareSave');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Публикую…'; }
    try {
      await api.groups.shareWorld(d.activeId, { versionId, worldName, title });
      closeGroupModal('groupShareModal');
      toast('Мир опубликован в группе — участники увидят его и смогут скачать', 'success', 5500);
      await loadGroups(true);
    } catch (e) {
      if (errEl) { errEl.textContent = (e.message || String(e)); errEl.classList.remove('hidden'); }
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = `${icon('upload')}Поделиться`; }
    }
  });

  on('#btnGroupLeave', 'click', async () => {
    const d = groupsData();
    const g = d && (d.groups || []).find((x) => x.id === d.activeId);
    if (!g) return;
    const ok = await uiConfirm({
      title: g.isOwner ? 'Удалить группу?' : 'Покинуть группу?',
      text: g.isOwner
        ? `Группа «${g.name}» исчезнет с этого компьютера. Участники останутся в группе, но без владельца.`
        : `Вы выйдете из группы «${g.name}». Чат и миры останутся у других участников.`,
      confirmText: g.isOwner ? 'Удалить' : 'Покинуть',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.groups.remove(g.id);
      toast(g.isOwner ? 'Группа удалена' : 'Вы покинули группу', 'info');
      await loadGroups(true);
    } catch (e) {
      toast('Не удалось: ' + (e.message || e), 'error', 6000);
    }
  });

  on('#btnGroupSend', 'click', () => sendGroupChat());
  on('#groupChatInput', 'keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendGroupChat(); }
  });

  on('#groupWorlds', 'click', async (e) => {
    const un = e.target.closest('[data-gw-unmod]');
    if (un) {
      e.preventDefault();
      e.stopPropagation();
      const card0 = un.closest('[data-wid]');
      if (!card0) return;
      const fn = un.dataset.gwUnmod || '';
      if (!fn) return;
      const name = un.dataset.gwUnmodTitle || fn;
      const okDel = await uiConfirm({
        title: 'Удалить мод из мира?',
        text: `Мод «${name}» будет убран из сборки мира.`,
        note: 'Файл перемещается в корзину. У остальных участников мод удалится автоматически при синхронизации.',
        confirmText: 'Удалить мод',
        icon: 'trash',
      });
      if (!okDel) return;
      try {
        const r = await api.groups.removeMod(card0.dataset.gid, card0.dataset.wid, fn);
        if (r && r.relayError) toast(`Мод «${name}» удалён локально, но группа не получила уведомление: ${r.relayError}`, 'warn', 7000);
        else toast(`Мод удалён из мира: ${name}`, 'success', 3600);
      } catch (err) {
        toast('Не удалось удалить мод: ' + (err.message || err), 'error', 7000);
      }
      await loadGroups(true);
      return;
    }
    const btn = e.target.closest('[data-gw-action]');
    if (!btn || btn.disabled) return;
    const card = btn.closest('[data-wid]');
    if (!card) return;
    runGroupWorldAction(card.dataset.gid, card.dataset.wid, btn.dataset.gwAction, card);
  });
  on('#groupWorlds', 'change', (e) => {
    const cb = e.target.closest('[data-gw-cheats]');
    if (!cb) return;
    const card = cb.closest('[data-wid]');
    if (!card) return;
    const key = `${card.dataset.gid}|${card.dataset.wid}`;
    state.groups.cheats[key] = !!cb.checked;
    api.settings.update({ serverCheats: !!cb.checked }).then(() => {
      if (state.info && state.info.settings) state.info.settings.serverCheats = !!cb.checked;
    }).catch(() => {});
  });
  on('#groupWorlds', 'contextmenu', (e) => {
    const card = e.target.closest('[data-wid]');
    if (!card) return;
    e.preventDefault();
    openGroupWorldMenu(e.clientX, e.clientY, card.dataset.gid, card.dataset.wid);
  });
  on('#groupWorldMenu', 'click', (e) => {
    const btn = e.target.closest('[data-wm-action]');
    if (!btn || btn.disabled) return;
    const mw = state.groups.menuWorld;
    if (!mw) return;
    const action = btn.dataset.wmAction;
    closeGroupWorldMenu();
    const card = document.querySelector(`#groupWorlds .gw-card[data-gid="${mw.gid}"][data-wid="${mw.wid}"]`);
    runGroupWorldAction(mw.gid, mw.wid, action, card);
  });
  document.addEventListener('mousedown', (e) => {
    const menu = $('#groupWorldMenu');
    if (menu && !menu.classList.contains('hidden') && !e.target.closest('#groupWorldMenu')) closeGroupWorldMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = ['groupCreateModal', 'groupInviteModal', 'groupShareModal', 'groupModModal'].find((id) => {
      const el = $('#' + id);
      return el && !el.classList.contains('hidden');
    });
    if (open) { closeGroupModal(open); e.stopPropagation(); return; }
    closeGroupWorldMenu();
  }, true);

  on('#btnGroupModSearch', 'click', () => searchGroupMods());
  on('#groupModQuery', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); searchGroupMods(); }
  });
  on('#groupModSource', 'change', () => searchGroupMods());
  on('#groupModResults', 'click', (e) => {
    const btn = e.target.closest('[data-gm-install]');
    if (!btn || btn.disabled) return;
    installGroupMod(Number(btn.dataset.gmInstall));
  });
  on('#groupModCurrent', 'click', (e) => {
    const btn = e.target.closest('[data-gm-remove]');
    if (!btn || btn.disabled) return;
    removeGroupMod(btn.dataset.gmRemove, btn.dataset.gmRemoveTitle || '');
  });
  on('#btnGroupModsClear', 'click', () => {
    if (state.groups.mod && state.groups.mod.removing) return;
    removeAllGroupMods();
  });
}

async function handleGroupsChanged() {
  await loadGroups(true);
}

/* ---------- Встроенный Arman VPN ---------- */

function vpnFmtSpeed(n) {
  return `${fmtBytes(Math.max(0, Number(n) || 0))}/с`;
}

function vpnStepTitle(step) {
  switch (step) {
    case 'working': return 'Вход в Firefox Account…';
    case 'need_email_code': return 'Код из письма';
    case 'need_totp': return 'Код двухфакторной аутентификации';
    case 'need_unblock_code': return 'Код разблокировки';
    case 'need_captcha': return 'Проверка CAPTCHA';
    case 'need_email_link': return 'Подтвердите вход по ссылке';
    case 'failed': return 'Не удалось войти';
    case 'cancelled': return 'Вход отменён';
    default: return 'Вход…';
  }
}

function vpnStepMessage(sn) {
  const email = (sn && sn.email) || '';
  switch (sn && sn.step) {
    case 'working': return 'Проверяем данные и запрашиваем подтверждение…';
    case 'need_email_code': return `Введите код из письма, отправленного на ${email}.`;
    case 'need_totp': return 'Введите код из приложения-аутентификатора.';
    case 'need_unblock_code': return 'Введите код из письма для разблокировки входа.';
    case 'need_captcha': return 'Введите символы с картинки ниже.';
    case 'need_email_link': return `Письмо со ссылкой отправлено на ${email}. Откройте его, перейдите по ссылке и нажмите «Я подтвердил».`;
    case 'failed': return 'Проверьте данные и попробуйте снова или войдите в другой аккаунт.';
    case 'cancelled': return 'Вход был отменён.';
    default: return 'Подготавливаем вход…';
  }
}

function renderVpnSettings() {
  const cb = $('#setVpnEnabled');
  const badge = $('#setVpnBadge');
  const status = $('#setVpnStatus');
  const st = state.vpn;
  const ui = state.vpnUi || {};
  const logged = !!(st && st.account && st.account.email);
  const on = !!(st && st.enabled);
  if (cb) {
    cb.checked = on;
    cb.disabled = !!ui.powerBusy || (!!st && !st.available);
  }
  if (badge) {
    badge.textContent = on ? (st && st.on ? 'вкл' : 'подкл…') : 'выкл';
    badge.className = st && st.on ? 'badge ok' : (on ? 'badge warn' : 'badge');
  }
  if (status) {
    let txt = 'Только для лаунчера: каталог, загрузки Minecraft, версии и Java. Другие программы и система не затрагиваются.';
    if (!st) txt = 'Загрузка…';
    else if (!st.available) txt = 'Ядро Arman VPN не найдено.';
    else if (!logged) txt = 'Войдите в аккаунт Firefox в панели VPN — переключатель включает VPN только для лаунчера.';
    else if (ui.powerBusy) txt = 'Переключаем VPN…';
    else if (st.error) txt = 'Ошибка VPN: ' + st.error;
    else if (on && st.on) txt = 'VPN подключён и работает только внутри лаунчера — другие программы и система не затрагиваются.';
    else if (on) txt = 'Подключение через Arman VPN… Другие программы и система не затрагиваются.';
    status.textContent = txt;
  }
}

function renderVpn() {
  renderVpnSettings();
  const ui = state.vpnUi;
  const panel = $('#vpnPanel');
  if (!panel) return;
  panel.classList.toggle('open', !!ui.open);
  panel.setAttribute('aria-hidden', ui.open ? 'false' : 'true');
  const openBtn = $('#btnVpnOpenPanel');
  if (openBtn) {
    openBtn.setAttribute('aria-expanded', ui.open ? 'true' : 'false');
    openBtn.classList.toggle('active', !!ui.open);
  }

  const st = state.vpn;
  if (!st) {
    const stText = $('#vpnStatusText');
    const stSub = $('#vpnStatusSub');
    if (stText) stText.textContent = ui.loading ? 'Загрузка…' : 'Подключение к VPN…';
    if (stSub) stSub.textContent = ui.loadError || 'Нажмите, чтобы запустить встроенный VPN';
    const dot0 = $('#vpnStatusDot'); if (dot0) dot0.classList.remove('ok', 'busy', 'error');
    const pb0 = $('#vpnPowerBtn'); if (pb0) { pb0.disabled = true; pb0.classList.remove('on'); pb0.title = 'Включить VPN'; }
    const err0 = $('#vpnError'); if (err0) { err0.textContent = ui.loadError || ''; err0.classList.toggle('hidden', !ui.loadError); }
    const notice0 = $('#vpnNotice'); if (notice0) { notice0.textContent = ''; notice0.classList.add('hidden'); }
    ['#vpnSpeedDown', '#vpnSpeedUp', '#setVpnSpeedDown', '#setVpnSpeedUp'].forEach((s) => { const el = $(s); if (el) el.textContent = '0 Б/с'; });
    ['#vpnTotalDown', '#vpnTotalUp'].forEach((s) => { const el = $(s); if (el) el.textContent = '0 Б'; });
    ['#vpnLoginBox', '#vpnSigninBox', '#vpnAccountBox'].forEach((s) => { const el = $(s); if (el) el.classList.add('hidden'); });
    return;
  }

  const sn = st.signin;
  const hasAcc = !!(st.account && st.account.email);
  const coreOk = !!st.available;
  const phaseBusy = !!st.enabled && (st.phase === 'starting' || st.phase === 'waiting');
  const signinActive = !hasAcc && !!(sn && sn.id && !['done', 'cancelled'].includes(sn.step));
  const invalidsignin = !hasAcc && !signinActive;

  const statusText = !coreOk ? 'Ядро не найдено' : (ui.loading && !ui.loaded ? 'Запуск…' : (st.statusText || (st.on ? 'Подключено' : 'Выключено')));
  const stText = $('#vpnStatusText'); if (stText) stText.textContent = statusText;
  let statusSub = '';
  if (!coreOk) statusSub = 'Компонент VPN не найден';
  else if (st.on) statusSub = `${st.proxyUrl || ('127.0.0.1:' + (st.proxyPort || ''))} · только для лаунчера`;
  else if (phaseBusy) statusSub = 'Подключаем локальный прокси…';
  else if (st.phase === 'error') statusSub = 'Не удалось подключиться';
  else if (hasAcc) statusSub = `Аккаунт: ${st.account.email}`;
  else statusSub = 'VPN выключен — трафик идёт напрямую';
  const stSub = $('#vpnStatusSub'); if (stSub) stSub.textContent = statusSub;

  const dot = $('#vpnStatusDot');
  if (dot) {
    dot.classList.toggle('ok', !!st.on);
    dot.classList.toggle('busy', !st.on && (ui.loading || phaseBusy || (signinActive && sn.step === 'working')));
    dot.classList.toggle('error', !st.on && (!coreOk || st.phase === 'error' || (signinActive && sn.step === 'failed')));
  }

  const pb = $('#vpnPowerBtn');
  if (pb) {
    pb.disabled = !coreOk || ui.powerBusy || ui.loginBusy || ui.signinBusy;
    pb.classList.toggle('on', !!st.enabled);
    pb.classList.toggle('busy', !!ui.powerBusy || phaseBusy);
    pb.title = st.enabled ? 'Выключить VPN' : 'Включить VPN';
  }

  let errText = '';
  if (ui.loadError) errText = ui.loadError;
  else if (!coreOk) errText = 'Ядро Arman VPN не найдено. Обновите или переустановите лаунчер.';
  else if (st.error) errText = st.error;
  else if (st.phase === 'error' && st.message) errText = st.message;
  const errEl = $('#vpnError');
  if (errEl) { errEl.textContent = errText; errEl.classList.toggle('hidden', !errText); }
  const noticeEl = $('#vpnNotice');
  if (noticeEl) {
    const nt = st.signinNotice || '';
    noticeEl.textContent = nt;
    noticeEl.classList.toggle('hidden', !nt);
  }

  const tr = st.traffic || {};
  const downRate = vpnFmtSpeed(tr.downRate);
  const upRate = vpnFmtSpeed(tr.upRate);
  const sd = $('#vpnSpeedDown'); if (sd) sd.textContent = downRate;
  const su = $('#vpnSpeedUp'); if (su) su.textContent = upRate;
  const ssd = $('#setVpnSpeedDown'); if (ssd) ssd.textContent = downRate;
  const ssu = $('#setVpnSpeedUp'); if (ssu) ssu.textContent = upRate;
  const td = $('#vpnTotalDown'); if (td) td.textContent = fmtBytes(Math.max(0, Number(tr.down) || 0));
  const tu = $('#vpnTotalUp'); if (tu) tu.textContent = fmtBytes(Math.max(0, Number(tr.up) || 0));

  const loginBox = $('#vpnLoginBox');
  const signinBox = $('#vpnSigninBox');
  const accountBox = $('#vpnAccountBox');

  if (hasAcc) {
    if (loginBox) loginBox.classList.add('hidden');
    if (signinBox) signinBox.classList.add('hidden');
    if (accountBox) accountBox.classList.remove('hidden');
    const acc = st.account;
    const em = $('#vpnAccEmail'); if (em) em.textContent = acc.email;
    const av = accountBox ? accountBox.querySelector('.vpn-account-avatar') : null;
    if (av) av.textContent = (String(acc.email || 'F').trim().charAt(0) || 'F').toUpperCase();
    const sub = $('#vpnAccSub');
    if (sub) {
      let s = st.on ? `Подключено${st.proxy ? ' · ' + st.proxy : ''}` : (st.enabled ? (phaseBusy ? 'Подключение…' : statusText) : 'VPN выключен');
      if (acc.status && acc.status !== 'ok' && acc.status !== 'active' && !st.on) s = statusText;
      sub.textContent = s;
    }
    const usageBox = $('#vpnUsage');
    const usageText = $('#vpnUsageText');
    const usageFill = $('#vpnUsageFill');
    const usage = acc.usage || null;
    let uText = '';
    let pct = Math.max(0, Math.min(100, Number(acc.usedPercent !== undefined ? acc.usedPercent : st.usedPercent) || 0));
    if (usage && usage.unlimited) {
      uText = 'Трафик: без лимита';
      pct = 100;
    } else if (usage && Number(usage.limit_bytes) > 0) {
      const lim = Number(usage.limit_bytes) || 0;
      const rem = Math.max(0, Number(usage.remaining_bytes) || 0);
      const used = Math.max(0, Math.min(lim, lim - rem));
      pct = lim > 0 ? Math.max(0, Math.min(100, (used / lim) * 100)) : pct;
      uText = `Трафик: ${fmtBytes(used)} из ${fmtBytes(lim)}`;
    } else if (pct > 0) {
      uText = `Использовано ${Math.round(pct)}% трафика`;
    }
    if (usageBox) usageBox.classList.toggle('hidden', !uText);
    if (usageText) usageText.textContent = uText;
    if (usageFill) usageFill.style.width = `${pct > 0 ? Math.max(2, pct) : 0}%`;
    const retryBtn = $('#vpnRetryBtn');
    if (retryBtn) retryBtn.disabled = ui.powerBusy;
    const logoutBtn = $('#vpnLogoutBtn');
    if (logoutBtn) logoutBtn.disabled = ui.powerBusy;
    return;
  }

  if (accountBox) accountBox.classList.add('hidden');

  if (signinActive) {
    if (loginBox) loginBox.classList.add('hidden');
    if (signinBox) signinBox.classList.remove('hidden');
    const key = `${sn.id}|${sn.step}`;
    if (ui.signinKey !== key) {
      ui.signinKey = key;
      ui.signinError = '';
      const inp = $('#vpnSigninValue'); if (inp) inp.value = '';
    }
    const titleEl = $('#vpnSigninTitle'); if (titleEl) titleEl.textContent = vpnStepTitle(sn.step);
    const msgEl = $('#vpnSigninMsg'); if (msgEl) msgEl.textContent = vpnStepMessage(sn);
    const needsValue = ['need_email_code', 'need_totp', 'need_unblock_code', 'need_captcha'].includes(sn.step);
    const capWrap = $('#vpnCaptchaWrap');
    const capImg = $('#vpnCaptcha');
    const showCap = sn.step === 'need_captcha' && !!sn.captcha;
    if (capWrap) capWrap.classList.toggle('hidden', !showCap);
    if (capImg) {
      if (showCap) {
        let dataUrl = '';
        const cap = String(sn.captcha || '');
        if (cap.startsWith('data:image/')) dataUrl = cap;
        else if (cap.startsWith('<svg')) dataUrl = 'data:image/svg+xml;utf8,' + encodeURIComponent(cap);
        else dataUrl = 'data:image/png;base64,' + cap.replace(/[^A-Za-z0-9+/=]/g, '');
        capImg.src = dataUrl;
      } else {
        capImg.removeAttribute('src');
      }
    }
    const inp = $('#vpnSigninValue');
    if (inp) {
      inp.classList.toggle('hidden', !needsValue);
      inp.placeholder = sn.step === 'need_captcha' ? 'Символы с картинки' : 'Код подтверждения';
    }
    const errEl2 = $('#vpnSigninError');
    const se = ui.signinError || sn.errorText || sn.error || '';
    if (errEl2) { errEl2.textContent = se; errEl2.classList.toggle('hidden', !se); }
    const confirmBtn = $('#vpnSigninConfirm');
    const canConfirm = needsValue || sn.step === 'need_email_link';
    if (confirmBtn) {
      confirmBtn.classList.toggle('hidden', !canConfirm);
      confirmBtn.disabled = ui.signinBusy;
      confirmBtn.textContent = sn.step === 'need_email_link' ? 'Я подтвердил' : 'Подтвердить';
    }
    const cancelBtn = $('#vpnSigninCancel');
    if (cancelBtn) {
      cancelBtn.disabled = ui.signinBusy;
      cancelBtn.textContent = ['failed', 'cancelled'].includes(sn.step) ? 'Назад' : 'Отмена';
    }
    if (needsValue && ui.open && document.activeElement !== inp) {
      const ae = document.activeElement;
      if (!ae || !['INPUT', 'TEXTAREA'].includes(ae.tagName)) {
        try { inp.focus(); } catch {}
      }
    }
    return;
  }

  if (signinBox) signinBox.classList.add('hidden');
  if (loginBox) loginBox.classList.remove('hidden');
  const loginBtn = $('#vpnLoginBtn');
  const loginBtnText = $('#vpnLoginBtnText');
  const loginErr = $('#vpnLoginError');
  if (loginBtn) loginBtn.disabled = !coreOk || ui.loginBusy;
  if (loginBtnText) loginBtnText.textContent = ui.loginBusy ? 'Входим…' : 'Войти в Firefox Account';
  const le = ui.loginError || '';
  if (loginErr) { loginErr.textContent = le; loginErr.classList.toggle('hidden', !le); }
  if (!coreOk) { if (loginBox) loginBox.classList.add('hidden'); }
}

async function refreshVpnState(silent) {
  const ui = state.vpnUi;
  if (!silent) { ui.loading = true; renderVpn(); }
  try {
    const st = await api.vpn.state();
    if (st) { state.vpn = st; ui.loaded = true; ui.loadError = ''; }
  } catch (e) {
    ui.loadError = e.message || String(e);
    if (!silent) toast('Не удалось запустить встроенный VPN: ' + (e.message || e), 'error', 7000);
  } finally {
    ui.loading = false;
    renderVpn();
  }
}

function openVpnPanel() {
  const ui = state.vpnUi;
  ui.open = true;
  renderVpn();
  if (!ui.loaded && !ui.loading) refreshVpnState(false);
  else if (ui.loaded) refreshVpnState(true);
  setTimeout(() => {
    const panel = $('#vpnPanel');
    if (!panel || !ui.open) return;
    try { panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
  }, 60);
}

function closeVpnPanel() {
  state.vpnUi.open = false;
  renderVpn();
}

async function vpnTogglePower(desired) {
  const ui = state.vpnUi;
  const st = state.vpn;
  if (!st || ui.powerBusy) return;
  if (!st.available) {
    renderVpn();
    toast('Ядро Arman VPN не найдено', 'error', 5000);
    return;
  }
  const target = typeof desired === 'boolean' ? desired : !st.enabled;
  if (target && !st.account) {
    ui.loginError = '';
    if (!ui.open) openVpnPanel();
    renderVpn();
    const em = $('#vpnEmail');
    if (em) em.focus();
    toast('Сначала войдите в аккаунт Firefox Account', 'info', 4200);
    return;
  }
  ui.powerBusy = true;
  renderVpn();
  try {
    const next = await api.vpn.power(target);
    if (next) state.vpn = next;
    toast(target ? 'VPN включён — трафик лаунчера идёт через Arman VPN' : 'VPN выключен', target ? 'success' : 'info', 3200);
  } catch (e) {
    toast('Не удалось переключить VPN: ' + (e.message || e), 'error', 6500);
    try { state.vpn = await api.vpn.state(); } catch {}
  } finally {
    ui.powerBusy = false;
    renderVpn();
  }
}

async function vpnSubmitLogin() {
  const ui = state.vpnUi;
  if (ui.loginBusy) return;
  const email = String(($('#vpnEmail') && $('#vpnEmail').value) || '').trim();
  const pass = String(($('#vpnPassword') && $('#vpnPassword').value) || '');
  if (!email || !email.includes('@')) { ui.loginError = 'Введите email от Firefox Account'; renderVpn(); return; }
  if (!pass) { ui.loginError = 'Введите пароль от Firefox Account'; renderVpn(); return; }
  ui.loginError = '';
  ui.loginBusy = true;
  ui.signinError = '';
  ui.signinKey = '';
  renderVpn();
  try {
    const sn = await api.vpn.signinStart(email, pass);
    if (!state.vpn) state.vpn = {};
    if (sn) state.vpn.signin = sn;
    state.vpn.signinNotice = '';
    const pw = $('#vpnPassword'); if (pw) pw.value = '';
  } catch (e) {
    ui.loginError = e.message || String(e);
  } finally {
    ui.loginBusy = false;
    renderVpn();
  }
  if (state.vpn && state.vpn.signin && state.vpn.signin.step === 'done') refreshVpnState(true);
}

async function vpnSubmitSignin() {
  const ui = state.vpnUi;
  const st = state.vpn;
  const sn = st && st.signin;
  if (!sn || !sn.id || ui.signinBusy) return;
  let val = '';
  if (sn.step === 'need_email_link') {
    val = 'ok';
  } else {
    const inp = $('#vpnSigninValue');
    val = String((inp && inp.value) || '').trim();
    if (!val) { ui.signinError = 'Введите код подтверждения'; renderVpn(); return; }
  }
  ui.signinError = '';
  ui.signinBusy = true;
  renderVpn();
  try {
    const upd = await api.vpn.signinAnswer(sn.id, val);
    if (state.vpn && upd) state.vpn.signin = upd;
    const inp = $('#vpnSigninValue'); if (inp) inp.value = '';
    ui.signinKey = '';
    ui.signinError = '';
  } catch (e) {
    ui.signinError = e.message || String(e);
  } finally {
    ui.signinBusy = false;
    renderVpn();
  }
  if (state.vpn && state.vpn.signin && state.vpn.signin.step === 'done') refreshVpnState(true);
}

async function vpnCancelSignin() {
  const ui = state.vpnUi;
  if (ui.signinBusy) return;
  const sn = state.vpn && state.vpn.signin;
  ui.signinBusy = true;
  renderVpn();
  try {
    const next = await api.vpn.signinCancel((sn && sn.id) || '');
    if (next) state.vpn = next;
    ui.signinError = '';
    ui.signinKey = '';
    ui.loginError = '';
  } catch (e) {
    toast(e.message || String(e), 'error', 6000);
  } finally {
    ui.signinBusy = false;
    renderVpn();
  }
}

async function vpnRetry() {
  const ui = state.vpnUi;
  if (ui.powerBusy) return;
  ui.powerBusy = true;
  renderVpn();
  try {
    const st = await api.vpn.retry();
    if (st) state.vpn = st;
  } catch (e) {
    toast(e.message || String(e), 'error', 6000);
  } finally {
    ui.powerBusy = false;
    renderVpn();
  }
}

async function vpnLogout() {
  const st = state.vpn;
  const acc = st && st.account;
  if (!acc || !acc.id) return;
  const ok = await uiConfirm({
    title: 'Выйти из аккаунта VPN?',
    text: `Аккаунт ${acc.email} будет удалён из встроенного VPN лаунчера, VPN выключится.`,
    confirm: 'Выйти',
    danger: true,
  });
  if (!ok) return;
  const ui = state.vpnUi;
  ui.powerBusy = true;
  renderVpn();
  try {
    const next = await api.vpn.removeAccount(acc.id);
    if (next) state.vpn = next;
    ui.loginError = '';
    ui.signinError = '';
    ui.signinKey = '';
  } catch (e) {
    toast(e.message || String(e), 'error', 6000);
  } finally {
    ui.powerBusy = false;
    renderVpn();
  }
}

function bindVpn() {
  on('#vpnClose', 'click', () => closeVpnPanel());
  on('#vpnPowerBtn', 'click', () => vpnTogglePower());
  on('#vpnLoginBtn', 'click', () => vpnSubmitLogin());
  on('#vpnPassword', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); vpnSubmitLogin(); }
  });
  on('#vpnEmail', 'keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const pw = $('#vpnPassword');
      if (pw) pw.focus();
    }
  });
  on('#vpnSigninConfirm', 'click', () => vpnSubmitSignin());
  on('#vpnSigninValue', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); vpnSubmitSignin(); }
  });
  on('#vpnSigninCancel', 'click', () => vpnCancelSignin());
  on('#vpnRetryBtn', 'click', () => vpnRetry());
  on('#vpnLogoutBtn', 'click', () => vpnLogout());
  on('#vpnSiteLink', 'click', () => {
    Promise.resolve(api.shell.openExternal('https://github.com/armanlife/arman-vpn-client')).catch(() => {});
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.vpnUi.open) closeVpnPanel();
  });
  api.on('vpn:changed', (s) => {
    if (s) {
      state.vpn = s;
      state.vpnUi.loaded = true;
      state.vpnUi.loadError = '';
    }
    renderVpn();
  });
  renderVpn();
  refreshVpnState(true);
}

/* ---------- Старт ---------- */

async function init() {
  bindGlobal();
  bindMods();
  bindModpacks();
  bindCatalog(CATALOG_DEFS.mod);
  bindCatalog(CATALOG_DEFS.shader);
  bindCatalog(CATALOG_DEFS.resourcepack);
  bindPacks('shader');
  bindPacks('resourcepack');
  bindBoost();
  bindSkins();
  bindSocial();
  bindGroups();
  bindServer();
  bindDetails();
  bindProfile();
  bindAccounts();
  bindConfirm();
  bindAi();
  bindOpenCode();
  bindUpdates();
  bindSettings();
  bindVpn();
  bindMigration();
  bindPerf();
  bindAppEvents();

  try {
    await refreshInfo();
  } catch (e) {
    toast('Не удалось загрузить данные приложения: ' + e.message, 'error', 9000);
  }
  try { maybeShowOpenCodePrompt(); } catch {}
  try { await loadUpdates(); } catch {}
  await loadMods();
  await loadPacks('shader');
  await loadPacks('resourcepack');
  loadAiHistory();
  loadSocial();
  loadServer();
  refreshBoost();
  refreshFps();
  initPerf();
}

init();

})();
