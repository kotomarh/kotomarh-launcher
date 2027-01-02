(function () {
  'use strict';

  var B = window.Kotomarh || null;

  var state = null, stateSig = '', stateLoadedAt = 0;
  var page = 'home';
  var versionsData = null, modsData = null, shadersData = null, packsData = null;
  var modalOpen = false;
  var busyPoll = null;
  var ui = {
    versionTab: 'installed', versionSearch: '', versionFilter: 'all', modSearch: '', packTab: 'shaders',
    modsTab: 'installed', modrinthQuery: '', modrinthLoader: '', modrinthVersion: '', modrinthTarget: '',
    modrinthItems: null, modrinthTotal: 0, modrinthLoading: false, modrinthInstalling: '', modrinthError: '', modrinthAutoStarted: false,
    modKeysData: null, modKeysLoading: false, keySearch: ''
  };

  var LOADER_NAMES = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };

  function loaderLabel(ld) {
    return LOADER_NAMES[ld] || '';
  }

  var NAV = [
    { id: 'home', label: 'Главная', icon: 'home' },
    { id: 'versions', label: 'Версии', icon: 'cube' },
    { id: 'mods', label: 'Моды', icon: 'puzzle' },
    { id: 'packs', label: 'Паки', icon: 'layers' },
    { id: 'accounts', label: 'Аккаунты', icon: 'user' },
    { id: 'friends', label: 'Друзья', icon: 'user' },
    { id: 'groups', label: 'Группы', icon: 'layers' },
    { id: 'settings', label: 'Настройки', icon: 'gear' }
  ];

  var ICONS = {
    home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/>',
    cube: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 22V12"/><path d="M21 7l-9 5-9-5"/>',
    puzzle: '<path d="M4 8h4a2 2 0 1 1 4 0h4v4a2 2 0 1 1 0 4v4h-4a2 2 0 1 0-4 0H4v-4a2 2 0 1 0 0-4z"/>',
    layers: '<path d="M12 2l10 6-10 6L2 8z"/><path d="M2 12l10 6 10-6"/><path d="M2 17l10 6 10-6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    play: '<path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 15h10l1-15"/><path d="M10 11v6M14 11v6"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    upload: '<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 20h16"/>',
    download: '<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    sparkles: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
    gamepad: '<path d="M7 8h10a5 5 0 0 1 5 5l-1 4a2 2 0 0 1-3.5 1L15 16H9l-2.5 2A2 2 0 0 1 3 17l-1-4a5 5 0 0 1 5-5z"/><path d="M8 11v4M6 13h4"/><circle cx="16" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="18" cy="14" r=".9" fill="currentColor" stroke="none"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v5"/><circle cx="12" cy="17.5" r=".7" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r=".7" fill="currentColor" stroke="none"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'
  };

  function icon(name) {
    return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      if (c === '&') return '&amp;';
      if (c === '<') return '&lt;';
      if (c === '>') return '&gt;';
      if (c === '"') return '&quot;';
      return '&#39;';
    });
  }

  function closestEl(el, sel) {
    while (el && el.nodeType === 1) {
      var m = el.matches || el.webkitMatchesSelector || el.msMatchesSelector;
      if (m && m.call(el, sel)) return el;
      el = el.parentElement;
    }
    return null;
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' Б';
    if (n < 1048576) return Math.round(n / 1024) + ' КБ';
    return (n / 1048576).toFixed(1).replace('.', ',') + ' МБ';
  }

  function loadingHtml(text) {
    return '<div class="loading"><span class="spinner"></span><span>' + esc(text || 'Загрузка…') + '</span></div>';
  }

  function emptyHtml(ic, title, text) {
    return '<div class="empty">' + icon(ic) + '<b>' + esc(title) + '</b><span class="small">' + esc(text) + '</span></div>';
  }

  function pageHead(title, sub, right) {
    return '<div class="page-head"><div><h1>' + esc(title) + '</h1>' + (sub ? '<p>' + esc(sub) + '</p>' : '') + '</div>' + (right || '') + '</div>';
  }

  function kvRow(k, v) {
    return '<div class="kv"><span>' + esc(k) + '</span><span>' + esc(v) + '</span></div>';
  }

  // ---- bridge wrapper (max 3 arguments) ----
  function api(method, a, b, c) {
    if (!B || typeof B[method] !== 'function') return { ok: false, error: 'Мост Kotomarh недоступен. Откройте экран внутри приложения.' };
    var raw;
    try {
      if (arguments.length === 1) raw = B[method]();
      else if (arguments.length === 2) raw = B[method](a);
      else if (arguments.length === 3) raw = B[method](a, b);
      else raw = B[method](a, b, c);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
    if (raw && typeof raw === 'object') return raw;
    try {
      var r = JSON.parse(raw);
      return (r && typeof r === 'object') ? r : { ok: false, error: 'Пустой ответ лаунчера' };
    } catch (e2) {
      return { ok: false, error: 'Некорректный ответ лаунчера' };
    }
  }

  function report(res, okMsg) {
    if (res && res.ok) {
      if (okMsg) toast(okMsg, 'ok');
      return true;
    }
    toast((res && res.error) || 'Неизвестная ошибка', 'err');
    return false;
  }

  // ---- toast ----
  function toast(msg, kind) {
    var root = document.getElementById('toastRoot');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.innerHTML = icon(kind === 'err' ? 'alert' : (kind === 'ok' ? 'check' : 'info')) + '<span>' + esc(msg) + '</span>';
    root.appendChild(el);
    while (root.children.length > 3) root.removeChild(root.firstChild);
    setTimeout(function () { el.className += ' show'; }, 20);
    setTimeout(function () {
      el.className = el.className.replace(' show', '');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }, 3400);
  }

  window.kotomarhToast = function (m) { toast(String(m == null ? '' : m)); };
  window.kotomarhOnResume = function () { resumeRefresh(); };
  window.kotomarhNavigate = function (p) { go(p); };
  window.KotomarhUI = {
    api: api, toast: toast, esc: esc, icon: icon, loadingHtml: loadingHtml, emptyHtml: emptyHtml,
    pageHead: pageHead, closestEl: closestEl, formatBytes: formatBytes,
    getState: function () { return state; },
    getPage: function () { return page; }
  };

  // ---- modal ----
  function openModal(html) {
    var root = document.getElementById('modalRoot');
    root.innerHTML = '<div class="modal-backdrop" id="modalBackdrop"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    modalOpen = true;
    var bd = document.getElementById('modalBackdrop');
    bd.addEventListener('click', function (e) { if (e.target === bd) closeModal(); });
    return root.querySelector('.modal');
  }

  function closeModal() {
    var root = document.getElementById('modalRoot');
    if (root) root.innerHTML = '';
    modalOpen = false;
  }

  function confirmDialog(o) {
    return new Promise(function (resolve) {
      var m = openModal(
        '<div class="modal-title">' + esc(o.title || 'Подтвердите действие') + '</div>' +
        '<div class="modal-text">' + esc(o.text || '') + '</div>' +
        '<div class="modal-actions"><button type="button" class="btn ghost" data-m="0">' + esc(o.cancel || 'Отмена') + '</button>' +
        '<button type="button" class="btn ' + (o.danger ? 'danger' : 'primary') + '" data-m="1">' + esc(o.ok || 'Продолжить') + '</button></div>'
      );
      var done = false;
      function finish(v) { if (done) return; done = true; closeModal(); resolve(v); }
      m.addEventListener('click', function (e) {
        var b = closestEl(e.target, '[data-m]');
        if (!b) return;
        finish(b.getAttribute('data-m') === '1');
      });
    });
  }

  // ---- state helpers ----
  function currentProfile() {
    if (!state) return null;
    var ps = state.profiles || [], i;
    for (i = 0; i < ps.length; i++) if (ps[i].selected) return ps[i];
    return ps.length ? ps[0] : null;
  }

  function stateSignature(s) {
    try {
      return JSON.stringify([s.accounts, s.selectedAccount, s.authBusy, s.profiles, s.selectedProfileKey, s.selectedVersion, s.settings, s.controls, s.selectedControl, s.installedVersions, s.counts, s.shadersEnabled, s.activeShader, s.builtinShaderInstalled, s.hasVersionList, s.busy]);
    } catch (e) { return ''; }
  }

  function accountsPending() {
    return !!(state && !state.authBusy && (!state.accounts || !state.accounts.length) && stateLoadedAt && (Date.now() - stateLoadedAt) < 6500);
  }

  function updateTopAccount() {
    var el = document.getElementById('topAccount');
    if (!el) return;
    var acc = '';
    if (state && state.accounts) {
      for (var i = 0; i < state.accounts.length; i++) if (state.accounts[i].selected) acc = state.accounts[i].name;
    }
    var accLabel = acc || (state && state.authBusy ? 'Вход в аккаунт…' : (accountsPending() ? 'Проверяем аккаунт…' : 'Войти в аккаунт'));
    el.className = 'account-chip' + (acc ? ' on' : '');
    el.innerHTML = '<span class="dot"></span><span>' + esc(accLabel) + '</span>';
    var rv = document.getElementById('railVersion');
    if (rv && state) rv.textContent = 'v' + (state.versionName || '') + ' · PojavLauncher core';
  }

  function fetchState(showErr) {
    var r = api('getState');
    if (r && r.ok) {
      state = r;
      if (!stateLoadedAt) stateLoadedAt = Date.now();
      stateSig = stateSignature(r);
      updateTopAccount();
      return true;
    }
    if (showErr !== false) toast((r && r.error) || 'Не удалось получить состояние', 'err');
    return false;
  }

  function refreshState(rerender) {
    var r = api('getState');
    if (!(r && r.ok)) { toast((r && r.error) || 'Не удалось получить состояние', 'err'); return false; }
    state = r;
    if (!stateLoadedAt) stateLoadedAt = Date.now();
    stateSig = stateSignature(r);
    updateTopAccount();
    if (rerender !== false && !modalOpen) renderPage();
    return true;
  }

  function versionDisplay(raw, eff) {
    if (raw === 'latest-release') return 'Последний релиз' + (eff && eff !== 'latest-release' ? ' (' + eff + ')' : '');
    if (raw === 'latest-snapshot') return 'Последний снапшот' + (eff && eff !== 'latest-snapshot' ? ' (' + eff + ')' : '');
    return raw || eff || 'не выбрана';
  }

  // ---- navigation ----
  function renderNav() {
    var rn = document.getElementById('railNav'), bn = document.getElementById('bottomNav');
    if (rn) {
      rn.innerHTML = NAV.map(function (n) {
        return '<button type="button" class="rail-item' + (n.id === page ? ' active' : '') + '" data-nav="' + n.id + '">' + icon(n.icon) + '<span>' + esc(n.label) + '</span></button>';
      }).join('');
    }
    if (bn) {
      bn.innerHTML = NAV.map(function (n) {
        return '<button type="button" class="bnav-item' + (n.id === page ? ' active' : '') + '" data-nav="' + n.id + '">' + icon(n.icon) + '<span>' + esc(n.label) + '</span></button>';
      }).join('');
    }
  }

  function updateNavActive() {
    var els = document.querySelectorAll('[data-nav]'), i;
    for (i = 0; i < els.length; i++) {
      var on = els[i].getAttribute('data-nav') === page;
      els[i].className = els[i].className.replace(/\s*active/g, '') + (on ? ' active' : '');
    }
  }

  function go(p) {
    var ok = false, i;
    for (i = 0; i < NAV.length; i++) if (NAV[i].id === p) ok = true;
    if (!ok) return;
    if (modalOpen) closeModal();
    page = p;
    updateNavActive();
    window.scrollTo(0, 0);
    renderPage();
  }

  function syncSocialPage() {
    if (window.KotomarhSocial && typeof window.KotomarhSocial.setPage === 'function') {
      try { window.KotomarhSocial.setPage(page); } catch (e) {}
    }
  }

  function renderPage() {
    syncSocialPage();
    if (!state) {
      var v = document.getElementById('view');
      if (v) v.innerHTML = '<div class="empty">' + icon('alert') + '<b>Нет связи с лаунчером</b><span class="small">Откройте этот экран внутри приложения Kotomarh Launcher.</span><button type="button" class="btn primary" data-act="retry-state">Повторить</button></div>';
      return;
    }
    if (page === 'home') renderHome();
    else if (page === 'versions') { if (versionsData) renderVersions(); else fetchVersions(true); }
    else if (page === 'mods') { if (modsData) renderMods(); else fetchMods(true); }
    else if (page === 'packs') { if (shadersData && packsData) renderPacks(); else fetchPacks(true); }
    else if (page === 'accounts') renderAccounts();
    else if (page === 'friends' || page === 'groups') {
      if (window.KotomarhSocial) window.KotomarhSocial.render(page, document.getElementById('view'));
      else document.getElementById('view').innerHTML = '<div class="empty"><b>Социальный модуль не загружен</b></div>';
    }
    else if (page === 'settings') renderSettings();
  }

  function poll() {
    if (document.hidden || modalOpen) return;
    var ae = document.activeElement;
    var typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT');
    var r = api('getState');
    if (!(r && r.ok)) return;
    var sig = stateSignature(r);
    if (sig !== stateSig) {
      state = r;
      if (!stateLoadedAt) stateLoadedAt = Date.now();
      stateSig = sig;
      updateTopAccount();
      if (!typing && !modalOpen) renderPage();
    }
  }

  function resumeRefresh() {
    refreshState(false);
    if (window.KotomarhSocial) window.KotomarhSocial.onResume();
    if (page === 'versions') fetchVersions(false);
    else if (page === 'mods') fetchMods(false);
    else if (page === 'packs') fetchPacks(false);
    else if (page === 'friends' || page === 'groups') { if (window.KotomarhSocial) window.KotomarhSocial.render(page, document.getElementById('view')); }
    else if (!modalOpen) renderPage();
  }

  // ---- HOME ----
  function renderHome() {
    var v = document.getElementById('view');
    if (!state) { v.innerHTML = loadingHtml('Загрузка лаунчера…'); return; }
    var s = state, st = s.settings || {};
    var profiles = s.profiles || [];
    var cur = currentProfile();
    var selAcc = null, i;
    for (i = 0; i < (s.accounts || []).length; i++) if (s.accounts[i].selected) selAcc = s.accounts[i];
    var rawVer = cur ? (cur.lastVersionId || '') : '';
    var effVer = cur ? (cur.effectiveVersion || '') : '';
    var verLabel = (cur && cur.loader && cur.mcVersion) ? cur.mcVersion : versionDisplay(rawVer, effVer);
    var installedNow = !!(cur && cur.installed);
    var canPlay = !!cur && !!selAcc && !s.busy;
    var authBusy = !!s.authBusy;
    var accPending = accountsPending();
    var accStateText = authBusy ? 'выполняется вход…' : (accPending ? 'проверяем…' : 'не выбран');
    var note, noteCls = 'hero-note';
    if (s.busy) note = 'Идёт загрузка или установка файлов. Дождитесь завершения — лаунчер сам запустит игру.';
    else if (!cur) { note = 'Создайте профиль, чтобы выбрать версию Minecraft.'; noteCls += ' warn'; }
    else if (!selAcc) {
      note = authBusy ? 'Выполняется вход в аккаунт Microsoft… Подождите немного.'
        : (accPending ? 'Проверяем сохранённые аккаунты…' : 'Аккаунт не выбран — добавьте его во вкладке «Аккаунты».');
      if (!accPending || authBusy) noteCls += ' warn';
    }
    else if (!installedNow) note = 'Перед первым запуском версия и библиотеки будут скачаны автоматически.';
    else note = 'Версия установлена. Можно играть.';

    var chips = profiles.map(function (p) {
      return '<button type="button" class="chip' + (p.selected ? ' active' : '') + '" data-act="select-profile" data-key="' + esc(p.key) + '">' + (p.selected ? icon('check') : '') + esc(p.name || 'Профиль') + '</button>';
    }).join('') || '<span class="muted small">Профилей пока нет</span>';

    var html = '';
    html += '<section class="card hero"><div class="hero-glow"></div>';
    html += '<div class="hero-top"><div><div class="eyebrow">KOTOMARH LAUNCHER</div><div class="hero-title">Minecraft Java Edition</div></div><span class="pill">v' + esc(s.versionName || '') + '</span></div>';
    html += '<div class="chips-row">' + chips + '<button type="button" class="chip add" data-act="new-profile">' + icon('plus') + 'Профиль</button></div>';
    html += '<div class="profile-box"><div class="profile-main">';
    html += '<div class="profile-name">' + esc(cur ? cur.name : 'Нет профиля') + '</div>';
    html += '<div class="meta-line">' + icon('cube') + '<span>Версия: <b>' + esc(verLabel) + '</b></span>' + (cur && cur.loader ? '<span class="badge info">' + esc(loaderLabel(cur.loader)) + '</span>' : '<span class="badge warn">без загрузчика</span>') + (installedNow ? '<span class="badge ok">установлена</span>' : '<span class="badge warn">скачается при запуске</span>') + '</div>';
    html += '<div class="meta-line">' + icon('user') + '<span>Аккаунт: <b>' + esc(selAcc ? selAcc.name : accStateText) + '</b></span>' + (selAcc && selAcc.type === 'microsoft' ? '<span class="badge info">Microsoft</span>' : (selAcc ? '<span class="badge">офлайн</span>' : (authBusy ? '<span class="badge info">вход…</span>' : (accPending ? '<span class="badge info">загрузка…</span>' : '')))) + '</div>';
    if (cur) html += '<div class="btn-row" style="margin-top:8px;margin-bottom:0"><button type="button" class="btn small ' + (cur.loader ? '' : 'primary') + '" data-act="install-loader">' + icon('puzzle') + (cur.loader ? 'Сменить загрузчик' : 'Установить загрузчик') + '</button></div>';
    html += '</div><div class="profile-tools">';
    html += '<button type="button" class="icon-btn" title="Редактор профиля Pojav" aria-label="Редактор профиля Pojav" data-act="open-native" data-page="profile_editor">' + icon('edit') + '</button>';
    if (cur && profiles.length > 1) html += '<button type="button" class="icon-btn danger" title="Удалить профиль" aria-label="Удалить профиль" data-act="delete-profile" data-key="' + esc(cur.key) + '">' + icon('trash') + '</button>';
    html += '</div></div>';
    html += '<button type="button" class="play-btn" data-act="play"' + (canPlay ? '' : ' disabled') + '>' + (s.busy ? '<span class="spinner" style="border-color:rgba(7,17,10,.3);border-top-color:#07110a"></span> Подготовка…' : icon('play') + ' ИГРАТЬ') + '</button>';
    html += '<div class="' + noteCls + '">' + esc(note) + '</div>';
    if (s.busy) html += '<div class="note warn" style="margin-top:10px">' + icon('info') + '<div>Не закрывайте приложение во время загрузки. Прогресс виден на экране загрузки PojavLauncher.</div></div>';
    html += '</section>';

    var tiles = [
      ['go', 'mods', 'Моды', 'установленные', 'puzzle', ''],
      ['open-native', 'mods_catalog', 'Каталог модов', 'Modrinth', 'search', 'c1'],
      ['go', 'packs', 'Ресурспаки', 'и шейдеры', 'layers', 'c2'],
      ['go', 'accounts', 'Аккаунты', 'вход и офлайн', 'user', ''],
      ['go', 'settings', 'Настройки', 'память и игра', 'gear', 'c2'],
      ['open-native', 'controls', 'Управление', 'PE-раскладка', 'gamepad', ''],
      ['open-native', 'gamepad', 'Геймпад', 'маппинг кнопок', 'gamepad', 'c1'],
      ['open-native', 'profile_editor', 'Профиль Pojav', 'редактор', 'edit', '']
    ];
    html += '<div class="section-title">Быстрые действия</div><div class="tiles">';
    html += tiles.map(function (t) {
      return '<button type="button" class="tile" data-act="' + t[0] + '" data-page="' + t[1] + '"><span class="tile-ic ' + t[5] + '">' + icon(t[4]) + '</span><span class="tile-label">' + esc(t[2]) + '</span><span class="tile-sub">' + esc(t[3]) + '</span></button>';
    }).join('');
    html += '</div>';
    var shOn = !!s.shadersEnabled, activeSh = s.activeShader || '', inst = !!s.builtinShaderInstalled;
    html += '<div class="section-title">Kotomarh Shaders</div>';
    html += '<section class="card shader-card"><div class="row"><div class="orb">' + icon('sparkles') + '</div><div style="min-width:0"><div class="card-title">Kotomarh Shaders <span class="pill accent">v' + esc(s.builtinShaderVersion || '') + '</span></div><div class="muted small">Фирменный набор шейдеров: мягкий свет, вода и атмосфера.</div></div></div>';
    html += '<div class="shader-status">' + (inst ? '<span class="badge ok">' + icon('check') + 'установлен</span>' : '<span class="badge">не установлен</span>') + (shOn && activeSh ? '<span class="badge accent">' + icon('sparkles') + 'активен: ' + esc(activeSh) + '</span>' : '<span class="badge">шейдеры выключены</span>') + '</div>';
    html += '<div class="btn-row">';
    html += '<button type="button" class="btn ' + (inst ? 'ghost' : 'primary') + '" data-act="shader-install">' + icon('download') + (inst ? 'Переустановить' : 'Установить') + '</button>';
    if (inst && !(shOn && activeSh === s.builtinShaderName)) html += '<button type="button" class="btn primary" data-act="shader-activate" data-name="' + esc(s.builtinShaderName) + '">' + icon('play') + 'Включить</button>';
    if (shOn) html += '<button type="button" class="btn ghost" data-act="shader-disable">' + icon('x') + 'Выключить шейдеры</button>';
    html += '</div><div class="muted small" style="margin-top:10px">Шейдер применяется через Iris или OptiFine (config/iris.properties). Для эффекта в игре нужен Iris/OptiFine-совместимый загрузчик.</div></section>';

    var c = s.counts || {};
    html += '<div class="stats">';
    html += '<button type="button" class="stat" data-act="go" data-page="mods"><b>' + (c.mods || 0) + '</b><span>Модов</span></button>';
    html += '<button type="button" class="stat" data-act="go" data-page="packs"><b>' + (c.resourcePacks || 0) + '</b><span>Ресурспаков</span></button>';
    html += '<button type="button" class="stat" data-act="go" data-page="packs"><b>' + (c.shaderPacks || 0) + '</b><span>Шейдеров</span></button>';
    html += '</div>';

    var ctrlOpts = '<option value="">Как в Pojav по умолчанию (' + esc(s.defaultControlFile || 'default.json') + ')</option>';
    ctrlOpts += (s.controls || []).map(function (ct) {
      return '<option value="' + esc(ct.file) + '"' + (cur && cur.controlFile === ct.file ? ' selected' : '') + '>' + esc(ct.label) + '</option>';
    }).join('');
    var defRel = st.defaultCtrlRel || '';
    var defKey = defRel === 'kotomarh-pe-phone.json' ? 'phone' : (defRel === 'kotomarh-pe-tablet.json' ? 'tablet' : 'pojav');
    var defOpts = '<option value="phone"' + (defKey === 'phone' ? ' selected' : '') + '>Kotomarh PE — телефон</option>' +
      '<option value="tablet"' + (defKey === 'tablet' ? ' selected' : '') + '>Kotomarh PE — планшет</option>' +
      '<option value="pojav"' + (defKey === 'pojav' ? ' selected' : '') + '>Стандарт Pojav</option>';
    html += '<div class="section-title">Управление в игре</div>';
    html += '<section class="card"><div class="card-title">' + icon('gamepad') + 'PE-раскладка</div>';
    html += '<div class="muted small" style="margin-top:4px">Минималистичное управление в стиле PE: джойстик, прыжок, красться, инвентарь, меню и клавиатура. Для телефона и планшета — свои размеры и позиции.</div>';
    html += '<label class="field"><span>Раскладка профиля «' + esc(cur ? cur.name : '—') + '»</span><select id="profileCtrl" class="input">' + ctrlOpts + '</select></label>';
    html += '<label class="field"><span>Раскладка по умолчанию</span><select id="setDefaultCtrl" class="input">' + defOpts + '</select></label>';
    html += '<div class="btn-row"><button type="button" class="btn" data-act="reset-controls">' + icon('refresh') + 'Сбросить PE-раскладки</button><button type="button" class="btn ghost" data-act="import-control">' + icon('upload') + 'Импорт .json</button></div></section>';

    html += '<div class="section-title">Границы версии</div>';
    html += '<section class="card"><div class="card-title">' + icon('info') + 'Что осталось в PC-версии</div><div class="muted small" style="margin-top:6px;line-height:1.6">ИИ-помощник, VPN и серверная панель PC-версии в Android-версию не переносились. Здесь доступны запуск Java Edition через ядро PojavLauncher, профили с Fabric/Forge/NeoForge, моды, ресурспаки, шейдеры, аккаунты, друзья, группы и настройки. Раздавать сервер или мир с Android нельзя — можно смотреть общие миры друзей, копировать адрес для подключения и скачивать сборки.</div></section>';

    v.innerHTML = html;
  }

  // ---- VERSIONS ----
  function fetchVersions(showLoading) {
    if (showLoading) {
      var v = document.getElementById('view');
      if (v && page === 'versions') v.innerHTML = loadingHtml('Загружаем список версий…');
    }
    var r = api('getVersions');
    if (r && r.ok) {
      versionsData = r;
      if (page === 'versions') renderVersions();
    } else if (page === 'versions') {
      if (showLoading) {
        versionsData = { ok: true, hasList: false, installed: [], downloadable: [], profileVersion: '' };
        renderVersions();
      }
      if (showLoading) toast((r && r.error) || 'Не удалось получить список версий', 'err');
    }
  }

  function versionTypeBadge(type) {
    if (type === 'release') return '<span class="badge ok">релиз</span>';
    if (type === 'snapshot') return '<span class="badge info">снапшот</span>';
    if (type === 'old_beta') return '<span class="badge warn">Beta</span>';
    if (type === 'old_alpha') return '<span class="badge">Alpha</span>';
    return '<span class="badge">' + esc(type || 'версия') + '</span>';
  }

  function filterDownloadable() {
    var q = ui.versionSearch.replace(/^\s+|\s+$/g, '').toLowerCase();
    var f = ui.versionFilter;
    return (versionsData.downloadable || []).filter(function (x) {
      if (q && x.id.toLowerCase().indexOf(q) < 0) return false;
      if (f === 'release' && x.type !== 'release') return false;
      if (f === 'snapshot' && x.type !== 'snapshot') return false;
      if (f === 'old' && !(x.type === 'old_beta' || x.type === 'old_alpha')) return false;
      if (f === 'installed' && !x.installed) return false;
      return true;
    });
  }

  function renderVersions() {
    var v = document.getElementById('view');
    var d = versionsData;
    if (!d) { v.innerHTML = loadingHtml('Загружаем список версий…'); return; }
    var s = state || {}, cur = currentProfile();
    var inst = d.installed || [], dl = d.downloadable || [];
    var curRaw = d.profileVersion || (cur ? (cur.lastVersionId || '') : '');
    var curLabel = (cur && cur.loader && cur.mcVersion) ? (cur.mcVersion + ' · ' + loaderLabel(cur.loader)) : versionDisplay(curRaw, s.selectedVersion || '');
    var html = pageHead('Версии', 'Профиль «' + (cur ? cur.name : '—') + '»: ' + curLabel + ' · установлено: ' + inst.length,
      '<button type="button" class="btn" data-act="refresh-versions">' + icon('refresh') + 'Обновить список</button>');
    html += '<div class="tabs" style="margin-top:14px">' +
      '<button type="button" class="tab' + (ui.versionTab === 'installed' ? ' active' : '') + '" data-act="version-tab" data-tab="installed">Установленные <span class="muted">' + inst.length + '</span></button>' +
      '<button type="button" class="tab' + (ui.versionTab === 'downloadable' ? ' active' : '') + '" data-act="version-tab" data-tab="downloadable">Доступные <span class="muted">' + (d.hasList ? dl.length : '—') + '</span></button></div>';
    html += '<div id="versionsBody">' + versionsBodyHtml() + '</div>';
    v.innerHTML = html;
  }

  function versionsBodyHtml() {
    var d = versionsData;
    if (!d) return '';
    var cur = currentProfile();
    var curRaw = d.profileVersion || (cur ? (cur.lastVersionId || '') : '');
    var curEff = state ? (state.selectedVersion || '') : '';
    if (ui.versionTab === 'installed') return versionsInstalledHtml(curRaw, curEff);
    if (!d.hasList) {
      return '<div class="note warn" style="margin-top:12px">' + icon('info') + '<div>Список версий ещё не загружен. Нажмите «Загрузить список» — лаунчер запросит каталог версий Mojang. Нужен интернет.</div></div>' +
        '<div class="btn-row"><button type="button" class="btn primary" data-act="refresh-versions">' + icon('refresh') + 'Загрузить список</button></div>';
    }
    var filters = '<div class="row wrap" style="margin-top:12px">' +
      '<div class="search-wrap">' + icon('search') + '<input id="versionSearch" class="input" placeholder="Поиск: 1.20.4, 1.12…" value="' + esc(ui.versionSearch) + '" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '<select id="versionFilter" class="input" style="width:auto;min-width:150px">' +
      '<option value="all"' + (ui.versionFilter === 'all' ? ' selected' : '') + '>Все типы</option>' +
      '<option value="release"' + (ui.versionFilter === 'release' ? ' selected' : '') + '>Релизы</option>' +
      '<option value="snapshot"' + (ui.versionFilter === 'snapshot' ? ' selected' : '') + '>Снапшоты</option>' +
      '<option value="old"' + (ui.versionFilter === 'old' ? ' selected' : '') + '>Старые Beta/Alpha</option>' +
      '<option value="installed"' + (ui.versionFilter === 'installed' ? ' selected' : '') + '>Установленные</option></select></div>';
    return filters + '<div id="versionsList">' + versionsListHtml() + '</div>';
  }

  function versionsInstalledHtml(curRaw, curEff) {
    var inst = versionsData.installed || [];
    if (!inst.length) return emptyHtml('cube', 'Нет установленных версий', 'Выберите версию во вкладке «Доступные» — она скачается при первом запуске.');
    return '<div class="list">' + inst.map(function (id) {
      var exact = curRaw === id, isEff = curEff === id;
      return '<div class="item"><div class="item-ic cyan">' + icon('cube') + '</div><div class="item-main"><div class="item-title">' + esc(id) + '</div><div class="item-sub">' +
        (isEff ? '<span class="badge accent">в профиле</span>' : '') + '<span>установлена готова к запуску</span></div></div>' +
        '<div class="item-actions"><button type="button" class="btn small ' + (isEff ? 'ghost' : 'primary') + '" data-act="pick-version" data-version="' + esc(id) + '"' + (exact ? ' disabled' : '') + '>' + (exact ? 'Выбрана' : 'Выбрать') + '</button></div></div>';
    }).join('') + '</div>';
  }
  function versionsListHtml() {
    var d = versionsData;
    if (!d || !d.hasList) return '';
    var cur = currentProfile();
    var curRaw = d.profileVersion || (cur ? (cur.lastVersionId || '') : '');
    var list = filterDownloadable();
    var shown = list.slice(0, 120);
    var body;
    if (!shown.length) {
      body = emptyHtml('search', 'Версии не найдены', 'Измените запрос или фильтр.');
    } else {
      body = '<div class="list">' + shown.map(function (x) {
        var isCur = curRaw === x.id;
        var badges = versionTypeBadge(x.type);
        if (x.latestKind === 'release') badges += '<span class="badge accent">последний релиз</span>';
        else if (x.latestKind === 'snapshot') badges += '<span class="badge accent">последний снапшот</span>';
        if (x.installed) badges += '<span class="badge ok">' + icon('check') + 'установлена</span>';
        if (isCur) badges += '<span class="badge accent">в профиле</span>';
        return '<div class="item' + (isCur ? ' open' : '') + '"><div class="item-ic ' + (x.installed ? 'accent' : '') + '">' + icon(x.type === 'release' ? 'cube' : 'bolt') + '</div>' +
          '<div class="item-main"><div class="item-title">' + esc(x.id) + '</div><div class="item-sub">' + badges + '</div></div>' +
          '<div class="item-actions"><button type="button" class="btn small ' + (isCur ? 'ghost' : 'primary') + '" data-act="pick-version" data-version="' + esc(x.id) + '"' + (isCur ? ' disabled' : '') + '>' + (isCur ? 'Выбрана' : 'Выбрать') + '</button></div></div>';
      }).join('') + '</div>';
    }
    if (list.length > shown.length) body += '<div class="list-limit">Показаны первые ' + shown.length + ' из ' + list.length + ' — уточните поиск или фильтр.</div>';
    return body;
  }

  function updateVersionsBody() {
    var body = document.getElementById('versionsBody');
    if (body) body.innerHTML = versionsBodyHtml();
  }

  function updateVersionsList() {
    var el = document.getElementById('versionsList');
    if (el) el.innerHTML = versionsListHtml();
  }

  function doRefreshVersions() {
    var r = api('refreshVersions');
    if (!report(r)) return;
    toast('Обновляем список версий…');
    var tries = 0;
    if (busyPoll) clearInterval(busyPoll);
    busyPoll = setInterval(function () {
      tries++;
      var res = api('getVersions');
      if (res && res.ok && res.hasList) {
        clearInterval(busyPoll); busyPoll = null;
        versionsData = res;
        if (page === 'versions') renderVersions();
        toast('Список версий обновлён', 'ok');
        refreshState(false);
      } else if (tries > 25) {
        clearInterval(busyPoll); busyPoll = null;
        if (res && res.ok) versionsData = res;
        if (page === 'versions') renderVersions();
        toast('Список версий пока не загрузился. Проверьте интернет и повторите.', 'err');
      }
    }, 1500);
  }

  function doPickVersion(ver) {
    if (!state) return;
    var cur = currentProfile();
    if (!cur) return;
    var r = api('setProfileVersion', cur.key, ver);
    if (report(r, 'Версия выбрана: ' + ver)) {
      refreshState(false);
      fetchVersions(false);
    }
  }

  // ---- MODS ----
  var MOD_KEY_OPTIONS = [
    ['', 'Не назначено'],
    ['key.keyboard.r', 'R'], ['key.keyboard.g', 'G'], ['key.keyboard.b', 'B'], ['key.keyboard.h', 'H'],
    ['key.keyboard.j', 'J'], ['key.keyboard.k', 'K'], ['key.keyboard.l', 'L'], ['key.keyboard.m', 'M'],
    ['key.keyboard.n', 'N'], ['key.keyboard.t', 'T'], ['key.keyboard.y', 'Y'], ['key.keyboard.u', 'U'],
    ['key.keyboard.i', 'I'], ['key.keyboard.o', 'O'], ['key.keyboard.p', 'P'], ['key.keyboard.f', 'F'],
    ['key.keyboard.v', 'V'], ['key.keyboard.c', 'C'], ['key.keyboard.x', 'X'], ['key.keyboard.z', 'Z'],
    ['key.keyboard.q', 'Q'], ['key.keyboard.e', 'E'], ['key.keyboard.1', '1'], ['key.keyboard.2', '2'],
    ['key.keyboard.3', '3'], ['key.keyboard.4', '4'], ['key.keyboard.5', '5'], ['key.keyboard.6', '6'],
    ['key.keyboard.7', '7'], ['key.keyboard.8', '8'], ['key.keyboard.9', '9'], ['key.keyboard.0', '0'],
    ['key.keyboard.space', 'Пробел'], ['key.keyboard.tab', 'Tab'], ['key.keyboard.left.shift', 'Left Shift'],
    ['key.keyboard.left.control', 'Left Ctrl'], ['key.keyboard.left.alt', 'Left Alt'], ['key.keyboard.right.shift', 'Right Shift'],
    ['key.keyboard.right.control', 'Right Ctrl'], ['key.keyboard.backspace', 'Backspace'], ['key.keyboard.enter', 'Enter'],
    ['key.keyboard.f1', 'F1'], ['key.keyboard.f2', 'F2'], ['key.keyboard.f3', 'F3'], ['key.keyboard.f4', 'F4'],
    ['key.keyboard.f5', 'F5'], ['key.keyboard.f6', 'F6'], ['key.keyboard.f7', 'F7'], ['key.keyboard.f8', 'F8'],
    ['key.keyboard.f9', 'F9'], ['key.keyboard.f10', 'F10'], ['key.keyboard.f11', 'F11'], ['key.keyboard.f12', 'F12'],
    ['key.mouse.left', 'ЛКМ (мышь)'], ['key.mouse.right', 'ПКМ (мышь)'], ['key.mouse.middle', 'СКМ (мышь)'],
    ['key.mouse.4', 'Мышь 4'], ['key.mouse.5', 'Мышь 5']
  ];

  function keyBindingLabel(binding) {
    if (!binding) return 'Не назначено';
    for (var i = 0; i < MOD_KEY_OPTIONS.length; i++) if (MOD_KEY_OPTIONS[i][0] === binding) return MOD_KEY_OPTIONS[i][1];
    return String(binding).replace(/^key\.keyboard\./, '').replace(/^key\.mouse\./, 'мышь ').replace(/^key\.scancode\./, 'сцанкод ');
  }

  function modKeySelectHtml(option, binding) {
    var found = false, opts = '';
    for (var i = 0; i < MOD_KEY_OPTIONS.length; i++) {
      var o = MOD_KEY_OPTIONS[i];
      if (o[0] === binding) found = true;
      opts += '<option value="' + esc(o[0]) + '"' + (o[0] === binding ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }
    if (!found && binding) opts += '<option value="' + esc(binding) + '" selected>' + esc(keyBindingLabel(binding)) + '</option>';
    return '<select class="input" style="max-width:210px;min-height:36px;padding:6px 8px" data-modkey-option="' + esc(option) + '">' + opts + '</select>';
  }

  function fetchModKeys() {
    if (ui.modKeysLoading) return;
    ui.modKeysLoading = true;
    if (page === 'mods' && ui.modsTab === 'keys') renderMods();
    setTimeout(function () {
      var r = api('getModKeys');
      ui.modKeysLoading = false;
      if (r && r.ok) ui.modKeysData = r;
      else {
        ui.modKeysData = null;
        toast((r && r.error) || 'Не удалось прочитать клавиши модов', 'err');
      }
      if (page === 'mods' && ui.modsTab === 'keys') renderMods();
    }, 40);
  }

  function modKeysTabHtml() {
    return '<section class="card" style="margin-top:12px">' +
      '<div class="card-title">' + icon('gamepad') + 'Клавиши модов</div>' +
      '<div class="muted small" style="margin-top:6px;line-height:1.45">Лаунчер читает установленные моды и их файлы локализации: показывает клавиши, которые добавляет мод, и предметы мода. Кнопка «На экран» добавляет выбранную клавишу как сенсорную кнопку поверх игры (до 15 кнопок); кнопки видны во время игры и появляются при следующем запуске лаунчера. Автоматически клавиши не добавляются — ставьте на экран только те, что нужны. Старые автоматически добавленные кнопки TACZ один раз удаляются при обновлении до 0.1.27; если поставить их заново через «На экран», они сохранятся. Привязки сохраняются в options.txt и применяются после перезапуска игры.</div>' +
      '<div class="btn-row" style="margin-top:10px"><button type="button" class="btn" data-act="keys-reload">' + icon('refresh') + 'Обновить список</button></div>' +
      '<div class="search-wrap" style="margin-top:10px">' + icon('search') + '<input id="modKeySearch" class="input" placeholder="Поиск: мод, предмет или действие (например, перезарядка)" value="' + esc(ui.keySearch) + '" autocomplete="off" autocorrect="off" spellcheck="false"></div>' +
      '</section><div class="section-title">Моды и клавиши</div><div id="modKeysBody" class="list"></div>';
  }

  function updateModKeysBody() {
    var el = document.getElementById('modKeysBody');
    if (!el) return;
    if (ui.modKeysLoading && !ui.modKeysData) { el.innerHTML = loadingHtml('Читаем моды и привязки клавиш…'); return; }
    if (!ui.modKeysData) { el.innerHTML = loadingHtml('Читаем моды и привязки клавиш…'); return; }
    var mods = (ui.modKeysData.mods || []).slice();
    var q = String(ui.keySearch || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    function matchMod(m) {
      if (!q) return true;
      var hay = [m.name || '', m.file || '', m.id || ''].join(' ').toLowerCase();
      if (hay.indexOf(q) >= 0) return true;
      var ks = m.keys || [], its = m.items || [];
      for (var i = 0; i < ks.length; i++) {
        if (((ks[i].label || '') + ' ' + (ks[i].option || '') + ' ' + (ks[i].binding || '')).toLowerCase().indexOf(q) >= 0) return true;
      }
      for (var j = 0; j < its.length; j++) if (String(its[j] || '').toLowerCase().indexOf(q) >= 0) return true;
      return false;
    }
    mods = mods.filter(matchMod);
    mods.sort(function (a, b) {
      var ka = (a.keys || []).length ? 0 : 1, kb = (b.keys || []).length ? 0 : 1;
      if (ka !== kb) return ka - kb;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    if (!mods.length) {
      el.innerHTML = emptyHtml('gamepad', q ? 'Ничего не найдено' : 'Клавиши модов не найдены', q ? 'Попробуйте другое название предмета или мода.' : 'Установите моды с поддержкой клавиш или обновите список.');
      return;
    }
    el.innerHTML = mods.map(function (m) {
      var ks = m.keys || [], its = m.items || [];
      var keysHtml = '';
      if (ks.length) {
        keysHtml = '<div style="margin-top:8px">' + ks.map(function (k) {
          return '<div class="row between" style="gap:10px;padding:6px 0;border-top:1px solid var(--line);align-items:flex-start">' +
            '<div style="min-width:0;flex:1"><div class="small" style="color:var(--text)">' + esc(k.label || k.option || 'Клавиша') + '</div>' +
            '<div class="muted" style="font-size:11px;word-break:break-all">' + esc(k.option || '') + '</div></div>' +
            '<div style="display:flex;flex-direction:column;gap:6px;align-items:stretch">' +
            modKeySelectHtml(k.option || '', k.binding || '') +
            '<button type="button" class="btn' + (k.onScreen ? ' primary' : '') + '" style="min-height:34px;padding:6px 8px;font-size:12px" data-act="toggle-screen-key" data-option="' + esc(k.option || '') + '" data-label="' + esc(k.label || '') + '">' + (k.onScreen ? 'Убрать с экрана' : 'На экран') + '</button>' +
            '</div></div>';
        }).join('') + '</div>';
      }
      var itemsHtml = '';
      if (its.length) {
        var prev = its.slice(0, 18).join(', ');
        if (its.length > 18) prev += ' и ещё ' + (its.length - 18);
        itemsHtml = '<div class="muted small" style="margin-top:8px;line-height:1.4">Предметы/блоки мода: ' + esc(prev) + '</div>';
      }
      return '<div class="item" style="display:block"><div class="row between" style="align-items:flex-start;gap:8px">' +
        '<div style="min-width:0"><div class="item-title">' + esc(m.name || m.id || m.file || 'Мод') + '</div>' +
        '<div class="item-sub"><span>' + esc(m.file || '') + '</span>' +
        (ks.length ? '<span class="badge accent">' + ks.length + ' клав.</span>' : '<span class="badge">нет клавиш</span>') +
        (its.length ? '<span class="badge info">' + its.length + ' предм.</span>' : '') + '</div></div></div>' +
        keysHtml + itemsHtml + '</div>';
    }).join('');
  }

  function fetchMods(showLoading) {
    if (showLoading) {
      var v = document.getElementById('view');
      if (v && page === 'mods') v.innerHTML = loadingHtml('Читаем папку модов…');
    }
    var r = api('getMods');
    if (r && r.ok) {
      modsData = r;
      if (page === 'mods') renderMods();
    } else if (page === 'mods') {
      if (showLoading) { modsData = { ok: true, items: [], dir: '' }; renderMods(); }
      if (showLoading) toast((r && r.error) || 'Не удалось прочитать моды', 'err');
    }
  }

  function formatCount(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (Math.round(n / 100000) / 10).toString().replace('.', ',') + ' млн';
    if (n >= 1000) return (Math.round(n / 100) / 10).toString().replace('.', ',') + ' тыс.';
    return String(n);
  }

  function detectLoaderFromVersion(v) {
    v = String(v || '').toLowerCase();
    if (v.indexOf('neoforge') >= 0) return 'neoforge';
    if (v.indexOf('fabric') >= 0) return 'fabric';
    if (v.indexOf('quilt') >= 0) return 'quilt';
    if (v.indexOf('forge') >= 0) return 'forge';
    return '';
  }

  function detectMcVersion(v) {
    v = String(v || '');
    var re = /(\d+\.\d+(?:\.\d+)?)/g, m, best = '';
    while ((m = re.exec(v)) !== null) {
      if (m[1].substring(0, 2) === '1.') best = m[1];
    }
    return best;
  }

  function ensureModrinthDefaults() {
    var cur = currentProfile() || {};
    var seed = cur.lastVersionId || cur.effectiveVersion || (state ? state.selectedVersion : '') || '';
    ui.modrinthLoader = cur.loader || detectLoaderFromVersion(seed);
    ui.modrinthVersion = cur.mcVersion || detectMcVersion(seed);
    var target = (cur.key || '') + '|' + ui.modrinthLoader + '|' + ui.modrinthVersion;
    if (ui.modrinthTarget !== target) {
      ui.modrinthTarget = target;
      ui.modrinthItems = null;
      ui.modrinthTotal = 0;
      ui.modrinthError = '';
      ui.modrinthAutoStarted = false;
    }
  }

  function modrinthBodyHtml() {
    if (ui.modrinthLoading) return loadingHtml('Ищем моды в Modrinth…');
    if (ui.modrinthError) {
      return '<div class="note warn">' + icon('alert') + '<div>' + esc(ui.modrinthError) + '</div></div>' +
        '<div class="btn-row"><button type="button" class="btn" data-act="modrinth-search">' + icon('refresh') + 'Повторить</button></div>';
    }
    var items = ui.modrinthItems;
    if (items === null) return emptyHtml('search', 'Каталог Modrinth', 'Введите название мода и нажмите «Найти» — файл скачается в папку mods под версию и загрузчик активного профиля.');
    if (!items.length) return emptyHtml('search', 'Ничего не найдено', 'Попробуйте другое название, версию Minecraft или загрузчик.');
    var html = '<div class="list">' + items.map(function (m) {
      var busy = ui.modrinthInstalling === m.id;
      var desc = m.description || '';
      if (desc.length > 150) desc = desc.substring(0, 147) + '…';
      return '<div class="item"><div class="item-ic cyan">' + icon('puzzle') + '</div>' +
        '<div class="item-main"><div class="item-title">' + esc(m.title || m.id) + '</div>' +
        '<div class="item-sub"><span>' + esc(m.author || 'автор неизвестен') + '</span><span>' + formatCount(m.downloads) + ' загрузок</span></div>' +
        '<div class="muted small" style="margin-top:4px;line-height:1.4">' + esc(desc) + '</div></div>' +
        '<div class="item-actions"><button type="button" class="btn small primary" data-act="modrinth-install" data-id="' + esc(m.id) + '"' + (ui.modrinthInstalling ? ' disabled' : '') + '>' +
        (busy ? '<span class="spinner"></span>' : icon('download')) + (busy ? 'Ставим…' : 'Установить') + '</button></div></div>';
    }).join('') + '</div>';
    if (ui.modrinthTotal > items.length) {
      html += '<div class="list-limit">Показаны первые ' + items.length + ' из ' + ui.modrinthTotal + ' — уточните запрос или версию.</div>';
    }
    return html;
  }

  function modrinthTabHtml() {
    ensureModrinthDefaults();
    var cur = currentProfile() || {};
    var ld = cur.loader || '';
    var mc = cur.mcVersion || '';
    if (!ld) {
      return '<section class="card" style="margin-top:12px"><div class="note warn">' + icon('alert') + '<div>В профиле «' + esc(cur.name || '—') + '» не установлен загрузчик модов (' + esc(versionDisplay(cur.lastVersionId || '', cur.effectiveVersion || '')) + '). Моды ставятся только под версию и загрузчик активного профиля — установите Fabric, Forge или NeoForge прямо в этот профиль или создайте новый.</div></div>' +
        '<div class="btn-row"><button type="button" class="btn primary" data-act="install-loader">' + icon('puzzle') + 'Установить загрузчик в профиль</button>' +
        '<button type="button" class="btn ghost" data-act="new-profile">' + icon('plus') + 'Новый профиль</button></div></section>';
    }
    var lname = loaderLabel(ld) || ld;
    return '<section class="card" style="margin-top:12px">' +
      '<div class="shader-status" style="margin-top:0"><span class="badge accent">' + icon('cube') + esc(cur.name || 'Профиль') + '</span><span class="badge info">Minecraft ' + esc(mc || '—') + '</span><span class="badge ok">' + esc(lname) + '</span></div>' +
      '<div class="muted small" style="margin-top:8px">Моды ищутся и устанавливаются только под версию <b>' + esc(mc || '—') + '</b> и загрузчик <b>' + esc(lname) + '</b> активного профиля. Для другой сборки переключите профиль.</div>' +
      '<div class="search-wrap" style="margin-top:10px">' + icon('search') + '<input id="mrQuery" class="input" placeholder="Название мода, например Sodium" value="' + esc(ui.modrinthQuery || '') + '" autocomplete="off" autocorrect="off" spellcheck="false"></div>' +
      '<div class="btn-row"><button type="button" class="btn primary" data-act="modrinth-search"' + (ui.modrinthLoading ? ' disabled' : '') + '>' + icon('search') + 'Найти</button></div></section>' +
      '<div class="section-title">Результаты</div><div id="mrBody">' + modrinthBodyHtml() + '</div>';
  }

  function renderMods() {
    var v = document.getElementById('view');
    if (!modsData) { v.innerHTML = loadingHtml('Читаем папку модов…'); return; }
    var items = modsData.items || [];
    var tab = ui.modsTab || 'installed';
    var html = pageHead('Моды', 'Каталог Modrinth и файлы .jar в папке mods');
    html += '<div class="tabs"><button type="button" class="tab' + (tab === 'installed' ? ' active' : '') + '" data-act="mods-tab" data-tab="installed">Установленные <span class="muted">' + items.length + '</span></button>' +
      '<button type="button" class="tab' + (tab === 'catalog' ? ' active' : '') + '" data-act="mods-tab" data-tab="catalog">Каталог Modrinth</button>' +
      '<button type="button" class="tab' + (tab === 'keys' ? ' active' : '') + '" data-act="mods-tab" data-tab="keys">Клавиши модов</button></div>';
    if (tab === 'catalog') {
      html += modrinthTabHtml();
      v.innerHTML = html;
      maybeAutoSearchModrinth();
      return;
    }
    if (tab === 'keys') {
      html += modKeysTabHtml();
      v.innerHTML = html;
      if (!ui.modKeysData && !ui.modKeysLoading) fetchModKeys();
      else updateModKeysBody();
      return;
    }
    html += '<section class="card" style="margin-top:12px"><div class="btn-row" style="margin-top:0">' +
      '<button type="button" class="btn primary" data-act="import-mod">' + icon('upload') + 'Импорт .jar</button>' +
      '<button type="button" class="btn" data-act="open-game-dir">' + icon('folder') + 'Папка игры</button></div>' +
      '<div class="note" style="margin-top:12px">' + icon('info') + '<div>Моды работают с Fabric, Quilt, Forge и NeoForge. Во вкладке «Каталог Modrinth» моды ставятся под версию и загрузчик активного профиля. Отключённый мод получает расширение .jar.disabled.</div></div>' +
      '<div class="search-wrap" style="margin-top:12px">' + icon('search') + '<input id="modSearch" class="input" placeholder="Поиск по установленным модам" value="' + esc(ui.modSearch) + '" autocomplete="off" autocorrect="off" spellcheck="false"></div>' +
      '</section>';
    html += '<div class="section-title">Файлы <span class="badge">' + items.length + '</span></div><div class="list" id="modsBody"></div>';
    v.innerHTML = html;
    updateModsBody();
  }

  function maybeAutoSearchModrinth() {
    if (ui.modrinthLoading || ui.modrinthInstalling) return;
    ensureModrinthDefaults();
    var cur = currentProfile();
    if (!cur || !cur.loader) return;
    if (ui.modrinthItems !== null || ui.modrinthError) return;
    if (ui.modrinthAutoStarted) return;
    ui.modrinthAutoStarted = true;
    startModrinthSearch();
  }

  function startModrinthSearch() {
    ensureModrinthDefaults();
    var cur = currentProfile() || {};
    var qEl = document.getElementById('mrQuery');
    if (qEl) ui.modrinthQuery = qEl.value;
    var q = ui.modrinthQuery || '', ld = cur.loader || '', gv = cur.mcVersion || '';
    if (!ld) { toast('В активном профиле нет загрузчика модов', 'err'); return; }
    ui.modrinthLoading = true;
    ui.modrinthError = '';
    ui.modrinthItems = null;
    if (page === 'mods') renderMods();
    setTimeout(function () {
      var r = api('searchMods', q, ld, gv);
      ui.modrinthLoading = false;
      if (r && r.ok) {
        ui.modrinthItems = r.items || [];
        ui.modrinthTotal = r.total || ui.modrinthItems.length;
        ui.modrinthError = '';
      } else {
        ui.modrinthItems = null;
        ui.modrinthError = (r && r.error) || 'Не удалось выполнить поиск';
      }
      if (page === 'mods' && ui.modsTab === 'catalog') renderMods();
    }, 40);
  }

  function startModrinthInstall(id) {
    if (!id || ui.modrinthInstalling) return;
    var cur = currentProfile() || {};
    if (!cur.loader) { toast('В активном профиле нет загрузчика модов', 'err'); return; }
    ui.modrinthInstalling = id;
    if (page === 'mods') renderMods();
    setTimeout(function () {
      var r = api('installMod', id, cur.loader || '', cur.mcVersion || '');
      ui.modrinthInstalling = '';
      if (r && r.ok) {
        toast('Мод установлен: ' + (r.file || ''), 'ok');
        var mr = api('getMods');
        if (mr && mr.ok) modsData = mr;
        refreshState(false);
      } else {
        toast((r && r.error) || 'Не удалось установить мод', 'err');
      }
      if (page === 'mods') renderMods();
    }, 40);
  }

  function updateModsBody() {
    var el = document.getElementById('modsBody');
    if (!el || !modsData) return;
    var all = modsData.items || [];
    var q = ui.modSearch.replace(/^\s+|\s+$/g, '').toLowerCase();
    var items = all.filter(function (m) { return !q || (m.file || '').toLowerCase().indexOf(q) >= 0; });
    if (!all.length) {
      el.innerHTML = emptyHtml('puzzle', 'Пока нет модов', 'Импортируйте .jar-файл или установите мод из каталога.');
      return;
    }
    if (!items.length) {
      el.innerHTML = emptyHtml('search', 'Ничего не найдено', 'Попробуйте изменить запрос.');
      return;
    }
    el.innerHTML = items.map(function (m) {
      var name = (m.name || m.file || '').replace(/\.jar$/i, '').replace(/\.disabled$/i, '');
      return '<div class="item"><div class="item-ic ' + (m.enabled ? 'accent' : '') + '">' + icon('puzzle') + '</div>' +
        '<div class="item-main"><div class="item-title">' + esc(name) + '</div><div class="item-sub">' +
        (m.enabled ? '<span class="badge ok">включён</span>' : '<span class="badge">отключён</span>') +
        '<span>' + formatBytes(m.size) + '</span></div></div>' +
        '<div class="item-actions"><button type="button" class="switch' + (m.enabled ? ' on' : '') + '" data-act="toggle-mod" data-file="' + esc(m.file) + '" aria-label="Включить или отключить мод" aria-pressed="' + (m.enabled ? 'true' : 'false') + '"></button>' +
        '<button type="button" class="icon-btn danger" data-act="delete-mod" data-file="' + esc(m.file) + '" aria-label="Удалить мод">' + icon('trash') + '</button></div></div>';
    }).join('');
  }

  function reloadMods() {
    var r = api('getMods');
    if (r && r.ok) modsData = r;
    refreshState(false);
    if (page === 'mods') renderMods();
  }

  // ---- PACKS ----
  function fetchPacks(showLoading) {
    if (showLoading) {
      var v = document.getElementById('view');
      if (v && page === 'packs') v.innerHTML = loadingHtml('Читаем ресурспаки и шейдеры…');
    }
    var a = api('getShaders'), b = api('getResourcePacks');
    if (a && a.ok) shadersData = a;
    if (b && b.ok) packsData = b;
    if (page === 'packs') {
      if (shadersData && packsData) renderPacks();
      else if (showLoading) {
        toast((a && a.error) || (b && b.error) || 'Не удалось прочитать папки ресурспаков и шейдеров', 'err');
        if (!shadersData) shadersData = { ok: true, items: [], shadersEnabled: false, shaderPackSetting: '', builtinInstalled: false, builtinName: 'Kotomarh Shaders.zip', builtinVersion: '' };
        if (!packsData) packsData = { ok: true, items: [] };
        renderPacks();
      }
    }
  }

  function reloadPacks() {
    var a = api('getShaders'), b = api('getResourcePacks');
    if (a && a.ok) shadersData = a;
    if (b && b.ok) packsData = b;
    refreshState(false);
    if (page === 'packs') renderPacks();
  }

  function renderPacks() {
    var v = document.getElementById('view');
    if (!shadersData || !packsData) { v.innerHTML = loadingHtml('Читаем ресурспаки и шейдеры…'); return; }
    var sh = shadersData, pk = packsData;
    var shCount = (sh.items || []).length, pkCount = (pk.items || []).length;
    var status = sh.shadersEnabled ? ('включены' + (sh.shaderPackSetting ? ' · ' + sh.shaderPackSetting : '')) : 'выключены';
    var html = pageHead('Ресурспаки и шейдеры', 'Шейдеры: ' + status);
    html += '<div class="tabs"><button type="button" class="tab' + (ui.packTab === 'shaders' ? ' active' : '') + '" data-act="pack-tab" data-tab="shaders">Шейдеры <span class="muted">' + shCount + '</span></button>' +
      '<button type="button" class="tab' + (ui.packTab === 'resourcepacks' ? ' active' : '') + '" data-act="pack-tab" data-tab="resourcepacks">Ресурспаки <span class="muted">' + pkCount + '</span></button></div>';
    html += ui.packTab === 'shaders' ? shadersTabHtml() : packsTabHtml();
    v.innerHTML = html;
  }

  function shadersTabHtml() {
    var sh = shadersData;
    var items = sh.items || [];
    var builtin = sh.builtinName || 'Kotomarh Shaders.zip';
    var inst = !!sh.builtinInstalled;
    var active = !!sh.shadersEnabled, activePack = sh.shaderPackSetting || '';
    var builtinActive = active && activePack === builtin;
    var html = '<section class="card shader-card" style="margin-top:12px"><div class="row">' +
      '<div class="orb">' + icon('sparkles') + '</div><div style="min-width:0"><div class="card-title">Kotomarh Shaders <span class="pill accent">v' + esc(sh.builtinVersion || '') + '</span></div>' +
      '<div class="muted small">Фирменный набор шейдеров Kotomarh: мягкий свет, вода и атмосфера.</div></div></div>' +
      '<div class="shader-status">' + (inst ? '<span class="badge ok">' + icon('check') + 'установлен</span>' : '<span class="badge">не установлен</span>') +
      (builtinActive ? '<span class="badge accent">' + icon('sparkles') + 'активен</span>' : '') +
      (active ? '' : '<span class="badge">шейдеры выключены</span>') + '</div>' +
      '<div class="btn-row">' +
      '<button type="button" class="btn ' + (inst ? 'ghost' : 'primary') + '" data-act="install-builtin">' + icon('download') + (inst ? 'Переустановить' : 'Установить') + '</button>' +
      (inst && !builtinActive ? '<button type="button" class="btn primary" data-act="activate-shader" data-name="' + esc(builtin) + '">' + icon('play') + 'Включить</button>' : '') +
      (active ? '<button type="button" class="btn ghost" data-act="disable-shaders">' + icon('x') + 'Выключить шейдеры</button>' : '') +
      '<button type="button" class="btn ghost" data-act="import-shader">' + icon('upload') + 'Импорт .zip</button></div>' +
      '<div class="muted small" style="margin-top:10px">Активный шейдер записывается в config/iris.properties и применяется в игре через Iris или OptiFine. Без Iris/OptiFine шейдеры не отрисуются.</div></section>';
    html += '<div class="section-title">Установленные шейдеры <span class="badge">' + items.length + '</span></div>';
    if (!items.length) {
      html += emptyHtml('sparkles', 'Шейдеров пока нет', 'Установите Kotomarh Shaders или импортируйте .zip-архив шейдера.');
    } else {
      html += '<div class="list">' + items.map(function (it) {
        var nm = it.name || it.file || '';
        return '<div class="item' + (it.active ? ' open' : '') + '"><div class="item-ic ' + (it.active ? 'accent' : 'amber') + '">' + icon('sparkles') + '</div>' +
          '<div class="item-main"><div class="item-title">' + esc(nm) + '</div><div class="item-sub">' +
          (it.active ? '<span class="badge accent">активен</span>' : '') + (it.builtin ? '<span class="badge info">Kotomarh</span>' : '') +
          (it.enabledOnDisk ? '' : '<span class="badge warn">файл .disabled</span>') + '<span>' + formatBytes(it.size || 0) + '</span></div></div>' +
          '<div class="item-actions">' + (it.active ? '' : '<button type="button" class="btn small primary" data-act="activate-shader" data-name="' + esc(nm) + '">Включить</button>') +
          '<button type="button" class="icon-btn danger" data-act="delete-shader" data-name="' + esc(nm) + '" aria-label="Удалить шейдер">' + icon('trash') + '</button></div></div>';
      }).join('') + '</div>';
    }
    return html;
  }

  function packsTabHtml() {
    var items = packsData.items || [];
    var html = '<section class="card" style="margin-top:12px"><div class="btn-row" style="margin-top:0">' +
      '<button type="button" class="btn primary" data-act="import-resourcepack">' + icon('upload') + 'Импорт .zip</button>' +
      '<button type="button" class="btn ghost" data-act="open-game-dir">' + icon('folder') + 'Папка игры</button></div>' +
      '<div class="muted small" style="margin-top:10px">Ресурспаки подключаются в options.txt как file/&lt;имя&gt;. Если игра уже запущена, перезапустите её. Архивы .zip при отключении получают расширение .disabled.</div></section>';
    html += '<div class="section-title">Ресурспаки <span class="badge">' + items.length + '</span></div>';
    if (!items.length) {
      html += emptyHtml('layers', 'Ресурспаков пока нет', 'Импортируйте .zip-архив ресурспака.');
    } else {
      html += '<div class="list">' + items.map(function (it) {
        var nm = it.name || it.file || '';
        return '<div class="item' + (it.enabled ? ' open' : '') + '"><div class="item-ic ' + (it.enabled ? 'accent' : '') + '">' + icon('layers') + '</div>' +
          '<div class="item-main"><div class="item-title">' + esc(nm) + '</div><div class="item-sub">' +
          (it.enabled ? '<span class="badge ok">включён</span>' : '<span class="badge">отключён</span>') +
          '<span>' + (it.directory ? 'папка' : 'zip') + '</span><span>' + formatBytes(it.size || 0) + '</span></div></div>' +
          '<div class="item-actions"><button type="button" class="switch' + (it.enabled ? ' on' : '') + '" data-act="toggle-pack" data-file="' + esc(it.file) + '" aria-label="Включить или отключить ресурспак" aria-pressed="' + (it.enabled ? 'true' : 'false') + '"></button>' +
          '<button type="button" class="icon-btn danger" data-act="delete-pack" data-file="' + esc(it.file) + '" aria-label="Удалить ресурспак">' + icon('trash') + '</button></div></div>';
      }).join('') + '</div>';
    }
    return html;
  }

  // ---- ACCOUNTS ----
  function renderAccounts() {
    var v = document.getElementById('view');
    if (!state) { v.innerHTML = loadingHtml('Загрузка…'); return; }
    var s = state, list = s.accounts || [];
    var html = pageHead('Аккаунты', 'Активный аккаунт используется при запуске игры');
    html += '<section class="card"><div class="card-title">' + icon('user') + 'Сохранённые аккаунты <span class="badge">' + list.length + '</span></div>';
    if (!list.length) {
      if (s.authBusy) html += '<div class="loading"><span class="spinner"></span><span>Выполняется вход в аккаунт Microsoft…</span></div>';
      else if (accountsPending()) html += '<div class="loading"><span class="spinner"></span><span>Загружаем аккаунты…</span></div>';
      else html += emptyHtml('user', 'Аккаунтов пока нет', 'Добавьте офлайн-ник или войдите через Microsoft.');
    } else {
      html += '<div class="list">' + list.map(function (a) {
        return '<div class="item' + (a.selected ? ' open' : '') + '"><div class="item-ic ' + (a.selected ? 'accent' : '') + '">' + icon('user') + '</div>' +
          '<div class="item-main"><div class="item-title">' + esc(a.name) + '</div><div class="item-sub">' +
          (a.type === 'microsoft' ? '<span class="badge info">Microsoft</span>' : '<span class="badge">офлайн</span>') +
          (a.selected ? '<span class="badge accent">активный</span>' : '') + '</div></div>' +
          '<div class="item-actions">' + (a.selected ? '' : '<button type="button" class="btn small" data-act="select-account" data-name="' + esc(a.name) + '">Выбрать</button>') +
          '<button type="button" class="icon-btn danger" data-act="delete-account" data-name="' + esc(a.name) + '" aria-label="Удалить аккаунт">' + icon('trash') + '</button></div></div>';
      }).join('') + '</div>';
    }
    html += '</section>';

    html += '<section class="card"><div class="card-title">' + icon('plus') + 'Офлайн-аккаунт</div>' +
      '<div class="muted small" style="margin-top:4px">Ник для одиночной игры и серверов без проверки лицензии: 3–16 символов, латиница, цифры и «_».</div>' +
      '<div class="offline-form"><input id="offlineName" class="input" maxlength="16" placeholder="Ник (например, Steve)" autocomplete="off" autocapitalize="off" spellcheck="false">' +
      '<button type="button" class="btn primary" data-act="add-offline">' + icon('plus') + 'Добавить</button></div></section>';

    html += '<section class="card"><div class="card-title">' + icon('shield') + 'Аккаунт Microsoft</div>' +
      '<div class="muted small" style="margin-top:4px">Лицензионный вход через браузер и код устройства. Откроется экран входа PojavLauncher; после входа аккаунт появится в списке. Токены хранятся только в приватной папке приложения.</div>' +
      '<div class="btn-row"><button type="button" class="btn primary" data-act="open-native" data-page="ms_login">' + icon('external') + 'Войти через Microsoft</button></div></section>';

    html += '<div class="note" style="margin-top:12px">' + icon('info') + '<div>Пароль от Microsoft вводится только на официальной странице входа и в лаунчере не хранится. Для офлайн-игры достаточно ника.</div></div>';
    v.innerHTML = html;
  }

  // ---- SETTINGS ----
  function rangeLabel(key, val) {
    var n = Math.round(Number(val) || 0);
    if (key === 'allocation') return n + ' МБ';
    if (key === 'resolutionRatio' || key === 'buttonscale') return n + '%';
    return String(val);
  }

  function renderSettings() {
    var v = document.getElementById('view');
    if (!state) { v.innerHTML = loadingHtml('Загрузка настроек…'); return; }
    var s = state, st = s.settings || {};
    var ramMax = st.ramMaxMb || 4096, ram = st.ramMb || 1024;
    var defRel = st.defaultCtrlRel || '';
    var defKey = defRel === 'kotomarh-pe-phone.json' ? 'phone' : (defRel === 'kotomarh-pe-tablet.json' ? 'tablet' : 'pojav');
    var ramPct = ramMax > 256 ? Math.round((ram - 256) / (ramMax - 256) * 100) : 0;
    var res = st.resolutionRatio || 100;
    var bs = st.buttonSize || 100;
    var resPct = Math.round((res - 25) / 75 * 100);
    var bsPct = Math.round((bs - 50) / 150 * 100);
    var html = pageHead('Настройки', 'Память, рендерер, управление и обслуживание лаунчера');
    var perf = !!st.performanceMode;

    html += '<section class="card"><div class="card-title">' + icon('bolt') + 'Режим производительности ' + (perf ? '<span class="badge ok">включён</span>' : '<span class="badge">выключен</span>') + '</div>' +
      '<div class="muted small" style="margin-top:6px;line-height:1.45">Максимальная оптимизация для слабых и средних планшетов: Sustained Performance Mode Android, MobileGlues, 75% разрешение, стандартный объём памяти, отключение VSync и привязка к производительным ядрам. В Minecraft ограничиваются дальность прорисовки и симуляции (8 чанков), тени, облака, сглаживание, лишние частицы и фоновая подгрузка. Перед включением сохраняются ваши настройки; при выключении они и параметры options.txt восстанавливаются.</div>' +
      '<div class="btn-row"><button type="button" class="btn ' + (perf ? 'ghost' : 'primary') + '" data-act="toggle-performance">' + icon(perf ? 'refresh' : 'bolt') + (perf ? 'Выключить и восстановить настройки' : 'Включить режим производительности') + '</button></div>' +
      (perf ? '<div class="note" style="margin-top:10px">' + icon('info') + '<div>Режим применяется при каждом запуске игры для активного профиля. Если вы вручную измените память, рендерер или разрешение, при следующем запуске режим снова выставит оптимизированные значения.</div></div>' : '') + '</section>';

    html += '<section class="card"><div class="card-title">' + icon('bolt') + 'Память и производительность</div>';
    html += '<div class="field"><div class="row between"><span style="color:var(--text)">Память для Java</span><span class="set-value" id="r_allocationVal">' + esc(rangeLabel('allocation', ram)) + '</span></div>' +
      '<input type="range" data-range-key="allocation" min="256" max="' + ramMax + '" step="128" value="' + ram + '" style="--fill:' + ramPct + '%">' +
      '<div class="muted small">На устройстве: ' + esc(Math.round((st.deviceRamMb || 0) / 1024 * 10) / 10) + ' ГБ · максимум ' + ramMax + ' МБ · по умолчанию ' + esc(st.ramDefaultMb || 1024) + ' МБ. Больше памяти — стабильнее тяжёлые сборки, но выше нагрузка на систему.</div></div>';
    html += '<div class="field"><span>Рендерер</span><div class="seg">' +
      '<button type="button" class="seg-btn' + (st.renderer === 'opengles_mobileglues' ? ' active' : '') + '" data-act="set-renderer" data-value="opengles_mobileglues"><b>MobileGlues (OpenGL ES 3)</b><span>Современный рендерер: шейдеры модов и Sodium, рекомендуется</span></button>' +
      '<button type="button" class="seg-btn' + (st.renderer !== 'vulkan_zink' && st.renderer !== 'opengles_mobileglues' ? ' active' : '') + '" data-act="set-renderer" data-value="opengles2"><b>GL4ES (OpenGL 2)</b><span>Старый совместимый режим, может падать на шейдерах</span></button>' +
      '<button type="button" class="seg-btn' + (st.renderer === 'vulkan_zink' ? ' active' : '') + '" data-act="set-renderer" data-value="vulkan_zink"><b>Zink (Vulkan)</b><span>Экспериментально, на части устройств не запускается</span></button></div>' +
      '<div class="muted small">MobileGlues использует OpenGL ES 3 и поддерживает современные шейдеры. Если не запускается — вернитесь на GL4ES.</div></div>';
    html += '<div class="field"><div class="row between"><span style="color:var(--text)">Масштаб разрешения</span><span class="set-value" id="r_resolutionRatioVal">' + res + '%</span></div>' +
      '<input type="range" data-range-key="resolutionRatio" min="25" max="100" step="5" value="' + res + '" style="--fill:' + resPct + '%">' +
      '<div class="muted small">Ниже — выше FPS. 100% — нативное разрешение экрана.</div></div>';
    html += '<div class="field"><div class="row between"><span style="color:var(--text)">Размер кнопок управления</span><span class="set-value" id="r_buttonscaleVal">' + bs + '%</span></div>' +
      '<input type="range" data-range-key="buttonscale" min="50" max="200" step="5" value="' + bs + '" style="--fill:' + bsPct + '%">' +
      '<div class="muted small">Масштаб экранных кнопок Pojav, включая PE-раскладку.</div></div>';
    html += '</section>';

    html += '<section class="card"><div class="card-title">' + icon('monitor') + 'Аргументы Java</div>' +
      '<label class="field"><span>Дополнительные параметры JVM (через пробел)</span><textarea id="javaArgsInput" class="input" rows="2" placeholder="-XX:+UseG1GC" spellcheck="false">' + esc(st.javaArgs || '') + '</textarea></label>' +
      '<div class="btn-row"><button type="button" class="btn primary" data-act="save-javaargs">' + icon('check') + 'Сохранить</button></div>' +
      '<div class="muted small" style="margin-top:8px">Параметр org.lwjgl.opengl.libname=… удаляется автоматически: рендерер выбирается выше.</div></section>';

    html += '<section class="card"><div class="card-title">' + icon('gamepad') + 'Управление</div>' +
      '<label class="field"><span>Раскладка по умолчанию (если у профиля не выбрана своя)</span><select id="setDefaultCtrl" class="input">' +
      '<option value="phone"' + (defKey === 'phone' ? ' selected' : '') + '>Kotomarh PE — телефон</option>' +
      '<option value="tablet"' + (defKey === 'tablet' ? ' selected' : '') + '>Kotomarh PE — планшет</option>' +
      '<option value="pojav"' + (defKey === 'pojav' ? ' selected' : '') + '>Стандарт Pojav</option></select></label>' +
      '<div class="muted small" style="margin-top:6px">Текущий файл по умолчанию: ' + esc(defRel || '—') + '. При первом запуске выбрана PE-раскладка под форм-фактор устройства.</div>' +
      '<div class="btn-row"><button type="button" class="btn" data-act="reset-controls">' + icon('refresh') + 'Сбросить PE-раскладки</button>' +
      '<button type="button" class="btn ghost" data-act="import-control">' + icon('upload') + 'Импорт .json</button>' +
      '<button type="button" class="btn ghost" data-act="open-native" data-page="controls">' + icon('edit') + 'Редактор Pojav</button>' +
      '<button type="button" class="btn ghost" data-act="open-native" data-page="gamepad">' + icon('gamepad') + 'Геймпад</button></div></section>';

    html += '<section class="card"><div class="card-title">' + icon('folder') + 'Файлы и обслуживание</div><div class="btn-row">' +
      '<button type="button" class="btn" data-act="open-native" data-page="settings">' + icon('gear') + 'Настройки Pojav</button>' +
      '<button type="button" class="btn" data-act="open-game-dir">' + icon('folder') + 'Папка игры</button>' +
      '<button type="button" class="btn" data-act="share-logs">' + icon('external') + 'Поделиться логом</button>' +
      '<button type="button" class="btn" data-act="install-jar">' + icon('upload') + 'Установить .jar</button>' +
      '<button type="button" class="btn" data-act="refresh-versions">' + icon('refresh') + 'Обновить список версий</button></div>' +
      kvRow('Папка игры', s.gameDir || '—') + '</section>';

    html += '<section class="card"><div class="card-title">' + icon('info') + 'О приложении</div>' +
      kvRow('Версия', 'Kotomarh Launcher ' + (s.versionName || '')) +
      kvRow('Android', s.androidVersion || '—') +
      kvRow('Устройство', s.deviceModel || '—') +
      kvRow('Форм-фактор', s.isTablet ? 'планшет' : 'телефон') +
      kvRow('Пакет', 'ru.kotomarh.launcher') +
      kvRow('Ядро', 'PojavLauncher (LGPL-3.0)') +
      kvRow('Данные', s.storageRoot || '—') +
      '<div class="note" style="margin-top:12px">' + icon('info') + '<div>Android-версия на ядре PojavLauncher. ИИ-помощник, VPN и серверная панель PC-лаунчера сюда не переносились. Друзья, чаты, группы, ссылки на миры друзей и скачивание своей/дружеской сборки доступны в разделах «Друзья» и «Группы»; запуск сервера на Android недоступен.</div></div></section>';
    v.innerHTML = html;
  }

  // ---- ACTIONS ----
  var launchPreparing = false;
  function doPlayNow() {
    var r = api('launch');
    if (!report(r)) { refreshState(false); return; }
    toast('Запуск ' + (r.versionId || '') + ': проверяем файлы…', 'ok');
    refreshState(false);
    setTimeout(function () { refreshState(false); }, 900);
    setTimeout(function () { poll(); }, 2600);
  }
  function doPlay() {
    if (launchPreparing) return;
    if (window.KotomarhSocial && typeof window.KotomarhSocial.ensureLaunchDeps === 'function') {
      launchPreparing = true;
      window.KotomarhSocial.ensureLaunchDeps(function (res) {
        launchPreparing = false;
        if (res && res.added && res.added.length) toast('Установлены обязательные моды: ' + res.added.join(', '), 'ok');
        else if (res && res.error) toast('Не удалось установить обязательные моды: ' + res.error + '. Запуск продолжается.', 'err');
        if (res && res.disabled && res.disabled.length) toast('Несовместимые с Android моды отключены: ' + res.disabled.join(', '), 'ok');
        doPlayNow();
      });
      return;
    }
    doPlayNow();
  }

  function isLoaderVersionId(id) {
    var s = String(id || '').toLowerCase();
    return /^(neoforge|neoforged|forge|fabric|quilt)[-_]/.test(s) || /-(forge|neoforge|fabric|quilt)([-_]|$)/.test(s);
  }

  function mcBaseFromVersionId(id) {
    var s = String(id || '').replace(/^\s+|\s+$/g, '');
    if (!s) return '';
    var l = s.toLowerCase(), m;
    if ((m = l.match(/^(?:neoforged?)-(\d+)\.(\d+)(?:\.\d+)?/))) return '1.' + m[1] + (m[2] === '0' ? '' : '.' + m[2]);
    if ((m = s.match(/(?:^|[-_+])(1\.\d+(?:\.\d+)?)(?:$|[-_+])/))) return m[1];
    if (/^\d+\.\d+(?:\.\d+)?$/.test(s)) return s;
    return '';
  }

  function npVersionSelectHtml(selected) {
    var out = '', seen = {};
    function add(v, label) {
      if (!v || seen[v]) return;
      seen[v] = true;
      out += '<option value="' + esc(v) + '"' + (v === selected ? ' selected' : '') + '>' + esc(label || v) + '</option>';
    }
    add('latest-release', 'Последний релиз (авто)');
    add('latest-snapshot', 'Последний снапшот (авто)');
    (state.installedVersions || []).forEach(function (v) {
      if (!isLoaderVersionId(v)) add(v, v + ' — установлена');
    });
    var d = versionsData;
    if (d && d.hasList && d.downloadable) {
      d.downloadable.forEach(function (x) {
        if (x && x.type === 'release') add(x.id, x.id + (x.latestKind === 'release' ? ' — последний релиз' : ''));
      });
    }
    if (selected) {
      var s2 = isLoaderVersionId(selected) ? (mcBaseFromVersionId(selected) || selected) : selected;
      add(s2, s2);
    }
    return out;
  }

  function openNewProfileModal() {
    if (!state) return;
    var cur = currentProfile();
    var seed = '';
    if (cur) seed = cur.loader ? (cur.mcVersion || '') : (cur.lastVersionId || cur.mcVersion || '');
    if (!seed || seed === 'latest-release' || seed === 'latest-snapshot') {
      var sv = state.selectedVersion || '';
      if (/^[0-9]/.test(sv)) seed = sv;
    }
    if (!seed) seed = (state.installedVersions && state.installedVersions.length) ? state.installedVersions[0] : 'latest-release';
    if (isLoaderVersionId(seed)) seed = mcBaseFromVersionId(seed) || '';
    if (!seed) seed = 'latest-release';
    var hasAll = !!(versionsData && versionsData.hasList);
    var m = openModal(
      '<div class="modal-title">Новый профиль</div>' +
      '<div class="modal-text">Профиль хранит версию Minecraft, загрузчик модов и раскладку управления.</div>' +
      '<label class="field"><span>Название</span><input id="npName" class="input" maxlength="40" placeholder="Например, Выживание" autocomplete="off"></label>' +
      '<div class="field"><span>Загрузчик модов</span><div class="chips-row" id="npLoaders">' +
      '<button type="button" class="chip active" data-np-loader="vanilla">Без загрузчика</button>' +
      '<button type="button" class="chip" data-np-loader="fabric">Fabric</button>' +
      '<button type="button" class="chip" data-np-loader="forge">Forge</button>' +
      '<button type="button" class="chip" data-np-loader="neoforge">NeoForge</button>' +
      '</div></div>' +
      '<label class="field"><span>Версия Minecraft</span><select id="npVersion" class="input">' + npVersionSelectHtml(seed) + '</select></label>' +
      '<div id="npLoadWrap" style="margin-bottom:8px">' + (hasAll ? '' : '<button type="button" class="chip add" id="npLoadAll">' + icon('refresh') + 'Загрузить все версии Mojang</button>') + '</div>' +
      '<div class="note" id="npNote" style="margin-top:4px">' + icon('info') + '<div>Чистая Java Edition без модовых загрузчиков.</div></div>' +
      '<div class="modal-actions"><button type="button" class="btn ghost" data-m="0">Отмена</button><button type="button" class="btn primary" data-m="1">Создать</button></div>'
    );
    var npLoader = 'vanilla';
    function setNote() {
      var el = document.getElementById('npNote');
      if (!el) return;
      var txt;
      if (npLoader === 'fabric') txt = 'Fabric установится сразу: лаунчер скачает загрузчик для выбранной версии, и профиль будет готов к запуску.';
      else if (npLoader === 'forge') txt = 'Forge установится официальным установщиком в автоматическом режиме: лаунчер скачает библиотеки, покажет прогресс и сам вернётся к списку профилей.';
      else if (npLoader === 'neoforge') txt = 'NeoForge установится официальным установщиком в автоматическом режиме (Minecraft 1.20.2–1.21.1): дождитесь завершения, лаунчер вернётся сам.';
      else txt = 'Чистая Java Edition без модовых загрузчиков.';
      el.innerHTML = icon(npLoader === 'vanilla' ? 'info' : 'bolt') + '<div>' + esc(txt) + '</div>';
    }
    m.addEventListener('click', function (e) {
      var ldBtn = closestEl(e.target, '[data-np-loader]');
      if (ldBtn) {
        npLoader = ldBtn.getAttribute('data-np-loader') || 'vanilla';
        var chips = m.querySelectorAll('[data-np-loader]');
        for (var i = 0; i < chips.length; i++) {
          var c = chips[i];
          c.className = 'chip' + (c.getAttribute('data-np-loader') === npLoader ? ' active' : '');
        }
        setNote();
        return;
      }
      var loadBtn = closestEl(e.target, '#npLoadAll');
      if (loadBtn) {
        loadBtn.disabled = true;
        loadBtn.innerHTML = 'Загружаем список…';
        setTimeout(function () {
          var lr = api('getVersions');
          if (lr && lr.ok) {
            versionsData = lr;
            var selEl = document.getElementById('npVersion');
            var keep = selEl ? selEl.value : seed;
            if (selEl) selEl.innerHTML = npVersionSelectHtml(keep);
            var wrap = document.getElementById('npLoadWrap');
            if (wrap) wrap.innerHTML = '';
          } else {
            loadBtn.disabled = false;
            loadBtn.innerHTML = icon('refresh') + 'Загрузить все версии Mojang';
            toast((lr && lr.error) || 'Не удалось получить список версий', 'err');
          }
        }, 30);
        return;
      }
      var b = closestEl(e.target, '[data-m]');
      if (!b) return;
      if (b.getAttribute('data-m') === '0') { closeModal(); return; }
      var nameEl = document.getElementById('npName'), verEl = document.getElementById('npVersion');
      var name = nameEl ? nameEl.value.replace(/^\s+|\s+$/g, '') : '';
      var ver = verEl ? verEl.value : 'latest-release';
      if (!ver) { toast('Выберите версию Minecraft', 'err'); return; }
      var r = api('createProfile', name, ver, npLoader);
      if (!(r && r.ok)) { report(r); return; }
      closeModal();
      if (r.pending) toast('Установка ' + (loaderLabel(npLoader) || npLoader) + ' запущена. Дождитесь завершения — лаунчер вернётся сам.', 'ok');
      else if (r.existing) toast('Профиль создан на установленной версии ' + (r.versionId || ''), 'ok');
      else toast('Профиль создан', 'ok');
      refreshState(true);
    });
  }

  function openLoaderModal() {
    if (!state) return;
    var cur = currentProfile();
    if (!cur) { toast('Сначала создайте профиль', 'err'); return; }
    var mc = cur.mcVersion || '';
    if (!mc) {
      var raw = cur.lastVersionId || '';
      if (/^[0-9]/.test(raw)) mc = raw;
    }
    var initial = (cur.loader === 'fabric' || cur.loader === 'forge' || cur.loader === 'neoforge') ? cur.loader : 'forge';
    var chips = [['fabric', 'Fabric'], ['forge', 'Forge'], ['neoforge', 'NeoForge']];
    var m = openModal(
      '<div class="modal-title">Загрузчик модов</div>' +
      '<div class="modal-text">Профиль «' + esc(cur.name || '—') + '» · Minecraft <b>' + esc(mc || '—') + '</b>' + (cur.loader ? ' · сейчас: <b>' + esc(loaderLabel(cur.loader) || cur.loader) + '</b>' : '') + '</div>' +
      '<div class="field"><span>Выберите загрузчик</span><div class="chips-row" id="ldChips">' +
      chips.map(function (c) {
        return '<button type="button" class="chip' + (c[0] === initial ? ' active' : '') + '" data-ld="' + c[0] + '">' + c[1] + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="note" id="ldNote" style="margin-top:4px">' + icon('info') + '<div></div></div>' +
      '<div class="modal-actions"><button type="button" class="btn ghost" data-m="0">Отмена</button><button type="button" class="btn primary" data-m="1">Установить</button></div>'
    );
    var ld = initial;
    function upd() {
      var el = document.getElementById('ldNote');
      if (!el) return;
      var txt;
      if (ld === 'fabric') txt = 'Fabric установится сразу: лаунчер скачает загрузчик для Minecraft ' + (mc || '') + ', и профиль будет готов к запуску.';
      else if (ld === 'quilt') txt = 'Quilt установится сразу, как Fabric.';
      else if (ld === 'forge') txt = 'Forge установится официальным установщиком в автоматическом режиме. Экран установки покажет прогресс, затем лаунчер вернётся сам.';
      else txt = 'NeoForge установится официальным установщиком в автоматическом режиме (Minecraft 1.20.2–1.21.1). Дождитесь завершения — лаунчер вернётся сам.';
      el.innerHTML = icon('info') + '<div>' + esc(txt) + '</div>';
    }
    upd();
    m.addEventListener('click', function (e) {
      var chip = closestEl(e.target, '[data-ld]');
      if (chip) {
        ld = chip.getAttribute('data-ld') || 'forge';
        var cs = m.querySelectorAll('[data-ld]');
        for (var i = 0; i < cs.length; i++) cs[i].className = 'chip' + (cs[i].getAttribute('data-ld') === ld ? ' active' : '');
        upd();
        return;
      }
      var b = closestEl(e.target, '[data-m]');
      if (!b) return;
      if (b.getAttribute('data-m') === '0') { closeModal(); return; }
      b.disabled = true;
      var r = api('installLoader', cur.key, ld);
      if (!(r && r.ok)) { b.disabled = false; report(r); return; }
      closeModal();
      if (r.pending) toast('Установка ' + (loaderLabel(ld) || ld) + ' запущена. Дождитесь завершения — лаунчер вернётся сам.', 'ok');
      else if (r.existing) toast((loaderLabel(ld) || ld) + ' уже установлен в профиле', 'ok');
      else toast((loaderLabel(ld) || ld) + ' установлен в профиль', 'ok');
      refreshState(true);
    });
  }

  function doDeleteProfile(key) {
    confirmDialog({ title: 'Удалить профиль?', text: 'Профиль будет удалён из списка. Файлы игры, моды и настройки папки останутся на месте.', ok: 'Удалить', danger: true }).then(function (yes) {
      if (!yes) return;
      var r = api('deleteProfile', key);
      if (report(r, 'Профиль удалён')) refreshState(true);
    });
  }

  function doAddOffline() {
    var inp = document.getElementById('offlineName');
    if (!inp) return;
    var name = inp.value.replace(/^\s+|\s+$/g, '');
    if (!name) { toast('Введите ник', 'err'); return; }
    var r = api('addOfflineAccount', name);
    if (report(r, 'Аккаунт добавлен: ' + name)) {
      inp.value = '';
      refreshState(true);
    }
  }

  function doDeleteAccount(name) {
    confirmDialog({ title: 'Удалить аккаунт?', text: 'Аккаунт «' + name + '» будет удалён с устройства. Если он активный, выбор сбросится.', ok: 'Удалить', danger: true }).then(function (yes) {
      if (!yes) return;
      var r = api('deleteAccount', name);
      if (report(r, 'Аккаунт удалён')) refreshState(true);
    });
  }

  function doSetProfileControl(val) {
    var cur = currentProfile();
    if (!cur) return;
    var r = api('setProfileControl', cur.key, val || '');
    if (report(r, 'Раскладка профиля сохранена')) refreshState(true);
    else refreshState(true);
  }

  function doSetDefaultCtrl(val) {
    var r = api('setSetting', 'defaultCtrl', val);
    if (report(r, 'Раскладка по умолчанию обновлена')) refreshState(false);
    else refreshState(true);
  }

  function doResetControls() {
    var r = api('resetControls');
    if (report(r, 'PE-раскладки восстановлены')) {
      refreshState(false);
      if (page === 'home' || page === 'settings') renderPage();
    }
  }

  function doSaveJavaArgs() {
    var el = document.getElementById('javaArgsInput');
    if (!el) return;
    var r = api('setSetting', 'javaArgs', el.value);
    if (report(r, 'Аргументы Java сохранены')) refreshState(true);
  }

  function doShaderInstall() {
    var r = api('installBuiltinShader');
    if (report(r, 'Kotomarh Shaders установлены')) {
      reloadPacks();
      refreshState(false);
      if (page === 'home') renderPage();
    }
  }

  function doActivateShader(name) {
    var r = api('activateShader', name);
    if (report(r, 'Шейдер включён: ' + name)) {
      reloadPacks();
      refreshState(false);
      if (page === 'home') renderPage();
    }
  }

  function doDisableShaders() {
    var r = api('disableShaders');
    if (report(r, 'Шейдеры выключены')) {
      reloadPacks();
      refreshState(false);
      if (page === 'home') renderPage();
    }
  }

  function doDeleteShader(name) {
    confirmDialog({ title: 'Удалить шейдер?', text: 'Файл или папка шейдера «' + name + '» будет удалена из shaderpacks.', ok: 'Удалить', danger: true }).then(function (yes) {
      if (!yes) return;
      var r = api('deleteShader', name);
      if (report(r, 'Шейдер удалён')) { reloadPacks(); refreshState(false); if (page === 'home') renderPage(); }
    });
  }

  function doDeletePack(file) {
    confirmDialog({ title: 'Удалить ресурспак?', text: 'Ресурспак «' + file + '» будет удалён из resourcepacks и отключён в options.txt.', ok: 'Удалить', danger: true }).then(function (yes) {
      if (!yes) return;
      var r = api('deleteResourcePack', file);
      if (report(r, 'Ресурспак удалён')) { reloadPacks(); refreshState(false); if (page === 'home') renderPage(); }
    });
  }

  function doDeleteMod(file) {
    confirmDialog({ title: 'Удалить мод?', text: 'Файл «' + file + '» будет удалён из папки mods.', ok: 'Удалить', danger: true }).then(function (yes) {
      if (!yes) return;
      var r = api('deleteMod', file);
      if (report(r, 'Мод удалён')) { reloadMods(); refreshState(false); }
    });
  }

  function onViewClick(e) {
    var el = closestEl(e.target, '[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    var r;
    if (act === 'retry-state') { if (fetchState(true)) renderPage(); return; }
    if (act === 'go') { go(el.getAttribute('data-page')); return; }
    if (act === 'open-native') {
      var np = el.getAttribute('data-page');
      if (np === 'mods_catalog') { ui.modsTab = 'catalog'; ensureModrinthDefaults(); go('mods'); return; }
      report(api('openNative', np)); return;
    }
    if (act === 'select-profile') {
      r = api('selectProfile', el.getAttribute('data-key'));
      if (report(r)) refreshState(true);
      return;
    }
    if (act === 'new-profile') { openNewProfileModal(); return; }
    if (act === 'install-loader') { openLoaderModal(); return; }
    if (act === 'delete-profile') { doDeleteProfile(el.getAttribute('data-key')); return; }
    if (act === 'play') { doPlay(); return; }
    if (act === 'shader-install' || act === 'install-builtin') { doShaderInstall(); return; }
    if (act === 'shader-activate' || act === 'activate-shader') { doActivateShader(el.getAttribute('data-name')); return; }
    if (act === 'shader-disable' || act === 'disable-shaders') { doDisableShaders(); return; }
    if (act === 'delete-shader') { doDeleteShader(el.getAttribute('data-name')); return; }
    if (act === 'reset-controls') { doResetControls(); return; }
    if (act === 'import-control') { report(api('importFile', 'control')); return; }
    if (act === 'version-tab') { ui.versionTab = el.getAttribute('data-tab') || 'installed'; renderVersions(); return; }
    if (act === 'refresh-versions') { doRefreshVersions(); return; }
    if (act === 'pick-version') { doPickVersion(el.getAttribute('data-version')); return; }
    if (act === 'mods-tab') {
      ui.modsTab = el.getAttribute('data-tab') || 'installed';
      if (ui.modsTab === 'catalog') ensureModrinthDefaults();
      renderMods();
      return;
    }
    if (act === 'modrinth-search') { startModrinthSearch(); return; }
    if (act === 'modrinth-install') { startModrinthInstall(el.getAttribute('data-id')); return; }
    if (act === 'import-mod') { report(api('importFile', 'mod')); return; }
    if (act === 'toggle-mod') {
      r = api('toggleMod', el.getAttribute('data-file'));
      if (report(r)) reloadMods();
      return;
    }
    if (act === 'delete-mod') { doDeleteMod(el.getAttribute('data-file')); return; }
    if (act === 'pack-tab') { ui.packTab = el.getAttribute('data-tab') || 'shaders'; renderPacks(); return; }
    if (act === 'import-shader') { report(api('importFile', 'shader')); return; }
    if (act === 'import-resourcepack') { report(api('importFile', 'resourcepack')); return; }
    if (act === 'toggle-pack') {
      r = api('toggleResourcePack', el.getAttribute('data-file'));
      if (report(r)) { reloadPacks(); refreshState(false); if (page === 'home') renderPage(); }
      return;
    }
    if (act === 'delete-pack') { doDeletePack(el.getAttribute('data-file')); return; }
    if (act === 'select-account') {
      r = api('selectAccount', el.getAttribute('data-name'));
      if (report(r)) refreshState(true);
      return;
    }
    if (act === 'delete-account') { doDeleteAccount(el.getAttribute('data-name')); return; }
    if (act === 'add-offline') { doAddOffline(); return; }
    if (act === 'set-renderer') {
      r = api('setSetting', 'renderer', el.getAttribute('data-value'));
      if (report(r)) refreshState(true);
      return;
    }
    if (act === 'toggle-performance') {
      var curPerf = !!(state && state.settings && state.settings.performanceMode);
      r = api('setSetting', 'performanceMode', curPerf ? '0' : '1');
      if (report(r, curPerf ? 'Режим производительности выключен, настройки восстановлены' : 'Режим производительности включён')) refreshState(true);
      return;
    }
    if (act === 'keys-reload') {
      ui.modKeysData = null;
      fetchModKeys();
      return;
    }
    if (act === 'toggle-screen-key') {
      var scOpt = el.getAttribute('data-option') || '';
      var scLab = el.getAttribute('data-label') || '';
      var scOn = false;
      if (ui.modKeysData && ui.modKeysData.mods) {
        for (var sm = 0; sm < ui.modKeysData.mods.length; sm++) {
          var sks = ui.modKeysData.mods[sm].keys || [];
          for (var sk = 0; sk < sks.length; sk++) if (sks[sk].option === scOpt) scOn = !!sks[sk].onScreen;
        }
      }
      var scNew = !scOn;
      r = api('setScreenKey', scOpt, scLab, scNew);
      if (report(r, scNew ? 'Кнопка добавлена на игровой экран (появится при следующем запуске)' : 'Кнопка убрана с игрового экрана')) {
        var cnt = 0;
        if (ui.modKeysData && ui.modKeysData.mods) {
          for (var tm = 0; tm < ui.modKeysData.mods.length; tm++) {
            var tks = ui.modKeysData.mods[tm].keys || [];
            for (var tk = 0; tk < tks.length; tk++) {
              if (tks[tk].option === scOpt) tks[tk].onScreen = scNew;
              if (tks[tk].onScreen) cnt++;
            }
          }
        }
        ui.modKeysData.screenCount = cnt;
        updateModKeysBody();
      }
      return;
    }
    if (act === 'save-javaargs') { doSaveJavaArgs(); return; }
    if (act === 'open-game-dir') { report(api('openGameDir')); return; }
    if (act === 'share-logs') { report(api('shareLogs')); return; }
    if (act === 'install-jar') { report(api('installJar')); return; }
  }

  function onViewInput(e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'versionSearch') {
      ui.versionSearch = t.value;
      updateVersionsList();
      return;
    }
    if (t.id === 'modSearch') {
      ui.modSearch = t.value;
      updateModsBody();
      return;
    }
    if (t.id === 'modKeySearch') {
      ui.keySearch = t.value;
      updateModKeysBody();
      return;
    }
    if (t.id === 'mrQuery') { ui.modrinthQuery = t.value; return; }
    if (t.getAttribute && t.getAttribute('data-range-key')) {
      var key = t.getAttribute('data-range-key');
      var min = parseFloat(t.min), max = parseFloat(t.max), val = parseFloat(t.value);
      var pct = max > min ? Math.round((val - min) / (max - min) * 100) : 0;
      t.style.setProperty('--fill', pct + '%');
      var lab = document.getElementById('r_' + key + 'Val');
      if (lab) lab.textContent = rangeLabel(key, val);
    }
  }

  function onViewChange(e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'profileCtrl') { doSetProfileControl(t.value); return; }
    if (t.id === 'setDefaultCtrl') { doSetDefaultCtrl(t.value); return; }
    if (t.id === 'versionFilter') {
      ui.versionFilter = t.value;
      updateVersionsList();
      return;
    }
    if (t.getAttribute && t.getAttribute('data-modkey-option')) {
      var mkOpt = t.getAttribute('data-modkey-option');
      var mkRes = api('setModKey', mkOpt, t.value);
      if (report(mkRes, 'Клавиша сохранена — применится после перезапуска игры')) {
        if (ui.modKeysData && ui.modKeysData.mods) {
          for (var mi = 0; mi < ui.modKeysData.mods.length; mi++) {
            var mks = ui.modKeysData.mods[mi].keys || [];
            for (var ki = 0; ki < mks.length; ki++) if (mks[ki].option === mkOpt) mks[ki].binding = t.value;
          }
        }
      }
      return;
    }
    if (t.getAttribute && t.getAttribute('data-range-key')) {
      var key = t.getAttribute('data-range-key');
      var r = api('setSetting', key, t.value);
      if (report(r)) refreshState(false);
      else refreshState(true);
    }
  }

  function onViewKeyDown(e) {
    if (e.key === 'Enter' && e.target && e.target.id === 'offlineName') {
      e.preventDefault();
      doAddOffline();
    }
  }

  // ---- INIT ----
  function init() {
    renderNav();
    updateNavActive();

    document.addEventListener('click', function (e) {
      var nav = closestEl(e.target, '[data-nav]');
      if (nav) { go(nav.getAttribute('data-nav')); return; }
      var g = closestEl(e.target, '[data-goto]');
      if (g) { go(g.getAttribute('data-goto')); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modalOpen) closeModal();
    });

    var view = document.getElementById('view');
    view.addEventListener('click', onViewClick);
    view.addEventListener('input', onViewInput);
    view.addEventListener('change', onViewChange);
    view.addEventListener('keydown', onViewKeyDown);

    fetchState(false);
    renderPage();
    schedulePoll();
    [350, 1000, 2200, 4000, 5200, 6500].forEach(function (ms) {
      setTimeout(quickAccountsRefresh, ms);
    });
  }

  function quickAccountsRefresh() {
    if (!state || state.authBusy || (state.accounts && state.accounts.length)) return;
    var ae = document.activeElement;
    var typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT');
    if (typing || modalOpen) return;
    refreshState(true);
  }

  function schedulePoll() {
    setTimeout(function () {
      poll();
      schedulePoll();
    }, (state && state.authBusy) ? 1000 : 3200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();












