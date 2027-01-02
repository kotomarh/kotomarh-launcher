/* Kotomarh Launcher — Android social subsystem (friends, chats, groups, build sync).
   Works with the same ntfy.sh relay protocol as the PC launcher. ES5 only. */
(function () {
  'use strict';

  var B = window.Kotomarh || null;
  var S = null;
  var pageName = '';
  var activeChat = '';
  var activeGroup = '';
  var overlay = null; // {type, id}
  var httpSeq = 0;
  var pendingHttp = {};
  var pendingJar = {};
  var pendingBuild = {};
  var polling = false;
  var lastPollReq = 0;
  var pubQueue = [];
  var pubBusy = false;
  var lastPubAt = 0;
  var installState = null;
  var pollTimer = null;
  var presenceTimer = null;
  var syncSrc = '';
  var syncParts = {};
  var syncDone = {};
  var syncPublishTimer = null;
  var syncWantTimer = null;
  var syncKickTimer = null;
  var syncLastKey = '';
  var syncPublishForce = false;
  var SYNC_CHUNK = 2200;
  var SYNC_MAX_TOTAL = 90;
  var PRESENCE_EVERY_MS = 25 * 60 * 1000;
  var PRESENCE_DAY_LIMIT = 30;
  var AUTH_REFRESH_MS = 6 * 60 * 60 * 1000;
  var PUB_GAP_MS = 1800;

  function now() { return Date.now(); }
  function UI() { return window.KotomarhUI || {}; }
  function esc(v) { var u = UI(); return u.esc ? u.esc(v) : String(v == null ? '' : v); }
  function icon(n) { var u = UI(); return u.icon ? u.icon(n) : ''; }
  function toast(m, k) { var u = UI(); if (u.toast) u.toast(m, k); else if (window.kotomarhToast) window.kotomarhToast(m, k); }
  function bridgeCall(name) {
    if (!B || typeof B[name] !== 'function') return { ok: false, error: 'Мост недоступен' };
    try {
      var args = Array.prototype.slice.call(arguments, 1);
      var r = B[name].apply(B, args);
      return typeof r === 'string' ? JSON.parse(r) : r;
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  function deriveId(login, pass) { return bridgeCall('socialDeriveId', login, pass); }
  function randomHex(len) { var r = bridgeCall('socialRandomHex', len); return (r && r.ok && r.hex) ? String(r.hex).toLowerCase() : ''; }
  function copyText(t) { if (t && B && B.copyText) { try { B.copyText(String(t)); } catch (e) {} } }

  function hex12(id) { return String(id || '').replace(/[^0-9a-fA-F]/g, '').slice(0, 12).toLowerCase(); }
  function fmtId(hex) {
    var h = hex12(hex).toUpperCase();
    return 'KM-' + h.slice(0, 4) + '-' + h.slice(4, 8) + '-' + h.slice(8, 12);
  }
  function normalizeKmId(input) {
    var s = String(input || '').trim().toUpperCase();
    var m = s.match(/KM[-_ ]?([0-9A-F]{4})[-_ ]?([0-9A-F]{4})[-_ ]?([0-9A-F]{4})/);
    if (m) return 'KM-' + m[1] + '-' + m[2] + '-' + m[3];
    var h = hex12(s);
    if (h.length === 12) return fmtId(h);
    return '';
  }
  function inboxTopic(id) { return 'kotomarh1i' + hex12(id); }
  function presenceTopic(id) { return 'kotomarh1p' + hex12(id); }
  function groupTopic(gid) { return 'kotomarh1g' + String(gid || '').slice(1).toLowerCase(); }
  function authTopicFromKey(key) { return 'kotomarh1a' + String(key || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 24); }

  function emptyState() {
    return {
      version: 1,
      account: { linked: false, login: '', password: '', id: '', nick: '' },
      bio: '', friends: [], chats: {}, unread: {}, groups: {}, invites: [], bundles: {},
      buildTmp: {}, seen: [], dayKey: '', dayCount: 0,
      lastInboxAt: 0, lastPresenceAt: 0, lastGroupAt: 0, presenceAt: 0, blockedUntil: 0, blockedReason: '', authAt: 0,
      lastWantAt: 0, removedFriends: {}, lastSyncAt: 0
    };
  }
  function normalizeState(o) {
    var d = emptyState();
    if (!o || typeof o !== 'object') return d;
    d.account = (o.account && o.account.linked) ? o.account : d.account;
    d.bio = String(o.bio || '');
    if (Array.isArray(o.friends)) d.friends = o.friends;
    d.chats = (o.chats && typeof o.chats === 'object') ? o.chats : {};
    d.unread = (o.unread && typeof o.unread === 'object') ? o.unread : {};
    d.groups = (o.groups && typeof o.groups === 'object') ? o.groups : {};
    if (Array.isArray(o.invites)) d.invites = o.invites;
    d.bundles = (o.bundles && typeof o.bundles === 'object') ? o.bundles : {};
    d.buildTmp = (o.buildTmp && typeof o.buildTmp === 'object') ? o.buildTmp : {};
    if (Array.isArray(o.seen)) d.seen = o.seen;
    d.dayKey = o.dayKey || ''; d.dayCount = o.dayCount || 0;
    d.lastInboxAt = o.lastInboxAt || 0; d.lastPresenceAt = o.lastPresenceAt || 0;
    d.lastGroupAt = o.lastGroupAt || 0; d.presenceAt = o.presenceAt || 0; d.blockedUntil = o.blockedUntil || 0;
    d.authAt = o.authAt || 0;
    d.blockedReason = String(o.blockedReason || '');
    d.lastWantAt = o.lastWantAt || 0;
    d.removedFriends = (o.removedFriends && typeof o.removedFriends === 'object') ? o.removedFriends : {};
    d.lastSyncAt = o.lastSyncAt || 0;
    return d;
  }
  function loadState() {
    if (S) return S;
    var raw = '';
    try {
      if (B && B.socialStorageLoad) {
        var r = JSON.parse(B.socialStorageLoad());
        if (r && r.ok) raw = r.data || '';
      }
    } catch (e) { raw = ''; }
    if (raw) { try { S = normalizeState(JSON.parse(raw)); } catch (e2) { S = emptyState(); } }
    else S = emptyState();
    return S;
  }
  function saveState() {
    if (!S) return;
    if (S.seen.length > 700) S.seen = S.seen.slice(S.seen.length - 700);
    try { if (B && B.socialStorageSave) B.socialStorageSave(JSON.stringify(S)); } catch (e) {}
  }
  function resetSocialData() {
    var acc = S.account;
    S = emptyState();
    S.account = acc;
    syncDone = {};
    syncParts = {};
    syncLastKey = '';
    syncPublishForce = false;
  }
  function myId() { return normalizeKmId(S.account && S.account.id); }
  function myNick() { return (S.account && S.account.nick) || 'Kotomarh'; }

  function friendById(id) {
    var n = normalizeKmId(id);
    for (var i = 0; i < S.friends.length; i++) if (normalizeKmId(S.friends[i].id) === n) return S.friends[i];
    return null;
  }
  function isOnline(f) { return !!(f && f.lastSeen && now() - f.lastSeen < 25 * 60 * 1000); }
  function chatMessages(id) { var k = hex12(id); if (!S.chats[k]) S.chats[k] = []; return S.chats[k]; }
  function seenHas(id) { return !!id && S.seen.indexOf(id) >= 0; }
  function markSeen(id) { if (!id || S.seen.indexOf(id) >= 0) return; S.seen.push(id); }

  // ---- account sync (friends + groups across PC and Android) ----
  function b64EncodeUtf8(s) { return btoa(unescape(encodeURIComponent(String(s)))); }
  function b64DecodeUtf8(s) { return decodeURIComponent(escape(atob(String(s)))); }
  function syncTopicNow() {
    if (!S || !S.account || !S.account.linked) return '';
    var k = bridgeCall('socialAuthKey', S.account.login, S.account.password || '');
    if (!k || !k.ok || !k.key) return '';
    return authTopicFromKey(k.key);
  }
  function ensureSyncSrc() {
    if (!syncSrc) syncSrc = 'an-' + (randomHex(4) || String(now()));
    return syncSrc;
  }
  function buildAccountSnapshot() {
    var me = myId(), friends = [], rem = [], groups = [], i, k;
    for (i = 0; i < S.friends.length; i++) {
      var f = S.friends[i];
      var fid = normalizeKmId(f && f.id);
      if (!fid || fid === me) continue;
      friends.push({ id: fid, nick: String((f && f.nick) || '').slice(0, 32), addedAt: Number(f && f.addedAt) || now() });
    }
    var remMap = S.removedFriends || {};
    for (k in remMap) if (remMap.hasOwnProperty(k)) {
      var rid = normalizeKmId(k);
      if (rid && Number(remMap[k])) rem.push({ id: rid, at: Number(remMap[k]) });
    }
    for (var gid in S.groups) if (S.groups.hasOwnProperty(gid)) {
      var g = S.groups[gid];
      if (!g || !/^g[0-9a-f]{12}$/.test(String(g.id || ''))) continue;
      var members = [], msgs = [], worlds = [];
      var srcM = g.members || [];
      for (i = 0; i < srcM.length && i < 120; i++) if (srcM[i]) members.push({ id: normalizeKmId(srcM[i].id) || String(srcM[i].id || ''), nick: String(srcM[i].nick || '').slice(0, 32) });
      var srcMsg = (g.messages || []).slice(-80);
      for (i = 0; i < srcMsg.length; i++) if (srcMsg[i] && srcMsg[i].text) msgs.push({ mid: String(srcMsg[i].mid || ''), fromId: normalizeKmId(srcMsg[i].fromId) || String(srcMsg[i].fromId || ''), nick: String(srcMsg[i].nick || '').slice(0, 32), text: String(srcMsg[i].text).slice(0, 1500), at: Number(srcMsg[i].at) || now() });
      var srcW = g.worlds || [];
      for (i = 0; i < srcW.length; i++) if (srcW[i] && /^w[0-9a-f]{8}$/.test(String(srcW[i].id || ''))) {
        var w = srcW[i], b = w.build && typeof w.build === 'object' ? w.build : {};
        worlds.push({
          id: String(w.id), title: String(w.title || w.worldName || 'Мир').slice(0, 80), worldName: String(w.worldName || '').slice(0, 120),
          ownerId: normalizeKmId(w.ownerId) || String(w.ownerId || ''), ownerNick: String(w.ownerNick || '').slice(0, 32),
          build: { buildName: String(b.buildName || '').slice(0, 60), mc: String(b.mc || '').slice(0, 30), loader: String(b.loader || '').slice(0, 30), loaderVersion: String(b.loaderVersion || '').slice(0, 40) },
          port: Number(w.port) || 0, sharedAt: Number(w.sharedAt) || 0, updatedAt: Number(w.updatedAt) || 0,
          play: (w.play && w.play.byId) ? { byId: normalizeKmId(w.play.byId) || String(w.play.byId), byNick: String(w.play.byNick || '').slice(0, 32), at: Number(w.play.at) || 0 } : null
        });
      }
      groups.push({
        id: String(g.id), name: String(g.name || 'Группа').slice(0, 50), ownerId: normalizeKmId(g.ownerId) || String(g.ownerId || ''),
        ownerNick: String(g.ownerNick || '').slice(0, 32), token: String(g.token || ''), createdAt: Number(g.createdAt) || now(),
        members: members, messages: msgs, worlds: worlds
      });
    }
    return { v: 1, at: now(), friends: friends, remFriends: rem, groups: groups };
  }
  function snapshotContentKey(snap) {
    snap = snap || {};
    return JSON.stringify({ friends: snap.friends || [], remFriends: snap.remFriends || [], groups: snap.groups || [] });
  }
  function publishAccountSnapshot(force) {
    if (!S || !S.account || !S.account.linked || !myId()) return;
    if (blockedActive()) return;
    var topic = syncTopicNow();
    if (!topic) return;
    var snapObj;
    try { snapObj = buildAccountSnapshot(); } catch (e) { return; }
    var key = snapshotContentKey(snapObj);
    if (!force && key === syncLastKey) return;
    var b64;
    try { b64 = b64EncodeUtf8(JSON.stringify(snapObj)); } catch (e) { return; }
    var total = Math.ceil(b64.length / SYNC_CHUNK);
    if (!total || total > SYNC_MAX_TOTAL) return;
    var snap = 's' + (randomHex(4) || '') + '-' + now().toString(36);
    var src = ensureSyncSrc(), at = now();
    syncLastKey = key;
    for (var idx = 0; idx < total; idx++) {
      (function (i) {
        publish(topic, { t: 'acc-sync', v: 1, src: src, snap: snap, at: at, idx: i, total: total, data: b64.slice(i * SYNC_CHUNK, (i + 1) * SYNC_CHUNK) }, function (r) {
          if (!r || !r.ok) syncLastKey = '';
        });
      })(idx);
    }
  }
  function scheduleSyncPublish(ms, force) {
    if (force) syncPublishForce = true;
    if (syncPublishTimer) return;
    syncPublishTimer = setTimeout(function () {
      syncPublishTimer = null;
      var f = syncPublishForce;
      syncPublishForce = false;
      publishAccountSnapshot(f);
    }, Math.max(100, Number(ms) || 1500));
  }
  function scheduleSyncWant(ms) {
    if (blockedActive()) return;
    if (syncWantTimer) clearTimeout(syncWantTimer);
    syncWantTimer = setTimeout(function () {
      syncWantTimer = null;
      if (blockedActive()) return;
      var topic = syncTopicNow();
      if (!topic) return;
      publish(topic, { t: 'acc-sync-want', v: 1, src: ensureSyncSrc(), at: now() }, function (r) {
        if (r && r.ok) { S.lastWantAt = now(); saveState(); }
      });
    }, Math.max(100, Number(ms) || 1800));
  }
  function accountSyncKick() {
    if (!S || !S.account || !S.account.linked) return;
    if (blockedActive()) return;
    if (syncKickTimer) return;
    syncKickTimer = setTimeout(function () {
      syncKickTimer = null;
      if (blockedActive()) return;
      lastPollReq = 0;
      pollAll(true);
      scheduleSyncPublish(600);
      scheduleSyncWant(900);
    }, 1500);
  }
  function normRemoteWorld(w, defOwner, defNick) {
    if (!w || !/^w[0-9a-f]{8}$/.test(String(w.id || ''))) return null;
    var b = (w.build && typeof w.build === 'object') ? w.build : {};
    var oid = normalizeKmId(w.ownerId) || normalizeKmId(defOwner) || String(w.ownerId || defOwner || '');
    return {
      id: String(w.id), title: String(w.title || w.worldName || 'Мир').slice(0, 80), worldName: String(w.worldName || '').slice(0, 120),
      ownerId: oid, ownerNick: String(w.ownerNick || defNick || '').slice(0, 32),
      build: { buildName: String(b.buildName || '').slice(0, 60), mc: String(b.mc || '').slice(0, 30), loader: String(b.loader || '').slice(0, 30), loaderVersion: String(b.loaderVersion || '').slice(0, 40) },
      port: Number(w.port) || 0, sharedAt: Number(w.sharedAt) || now(), updatedAt: Number(w.updatedAt) || now(),
      play: (w.play && w.play.byId) ? { byId: normalizeKmId(w.play.byId) || String(w.play.byId), byNick: String(w.play.byNick || '').slice(0, 32), at: Number(w.play.at) || 0 } : null
    };
  }
  function mergeSyncGroups(list) {
    if (!list || !list.length) return false;
    var changed = false, me = myId(), gi, mi, wi, k;
    for (gi = 0; gi < list.length && gi < 80; gi++) {
      var raw = list[gi];
      if (!raw || typeof raw !== 'object') continue;
      var gid = String(raw.id || '');
      if (!/^g[0-9a-f]{12}$/.test(gid)) continue;
      var token = String(raw.token || '');
      if (!/^[0-9a-f]{8,48}$/.test(token)) continue;
      var name = String(raw.name || 'Группа').slice(0, 50) || 'Группа';
      var ownerId = normalizeKmId(raw.ownerId) || String(raw.ownerId || '');
      var ownerNick = String(raw.ownerNick || '').slice(0, 32);
      var members = [], srcM = raw.members || [];
      for (mi = 0; mi < srcM.length && mi < 120; mi++) {
        var mm = srcM[mi];
        if (!mm) continue;
        var mid = normalizeKmId(mm.id);
        if (!mid) continue;
        members.push({ id: mid, nick: String(mm.nick || '').slice(0, 32) });
      }
      if (me && !members.some(function (x) { return x.id === me; })) members.push({ id: me, nick: myNick() });
      var g = S.groups[gid];
      if (!g) {
        g = { id: gid, name: name, ownerId: ownerId, ownerNick: ownerNick, token: token, createdAt: Number(raw.createdAt) || now(), members: members, messages: [], worlds: [], hosts: {}, unread: 0 };
        S.groups[gid] = g;
        changed = true;
      } else {
        for (mi = 0; mi < members.length; mi++) {
          var ex = null;
          for (k = 0; k < g.members.length; k++) if (normalizeKmId(g.members[k].id) === members[mi].id) { ex = g.members[k]; break; }
          if (!ex) { g.members.push({ id: members[mi].id, nick: members[mi].nick }); changed = true; }
          else if (members[mi].nick && ex.nick !== members[mi].nick) { ex.nick = members[mi].nick; changed = true; }
        }
        if (raw.ownerId && ownerId && normalizeKmId(g.ownerId) === ownerId && raw.name && g.name !== name) { g.name = name; changed = true; }
        if (!g.ownerNick && ownerNick) { g.ownerNick = ownerNick; changed = true; }
      }
      if (!g.messages) g.messages = [];
      if (!g.worlds) g.worlds = [];
      if (!g.hosts) g.hosts = {};
      var srcMsg = raw.messages || [];
      for (mi = 0; mi < srcMsg.length && mi < 80; mi++) {
        var sm = srcMsg[mi];
        if (!sm || typeof sm.text !== 'string' || !sm.text) continue;
        var smid = String(sm.mid || '');
        if (!smid) continue;
        var dup = false;
        for (k = 0; k < g.messages.length; k++) if (g.messages[k].mid === smid) { dup = true; break; }
        if (dup) continue;
        g.messages.push({ mid: smid, fromId: normalizeKmId(sm.fromId) || String(sm.fromId || ''), nick: String(sm.nick || '').slice(0, 32), text: String(sm.text).slice(0, 1500), at: Number(sm.at) || now() });
        changed = true;
      }
      if (g.messages.length > 400) g.messages = g.messages.slice(g.messages.length - 400);
      var srcW = raw.worlds || [];
      for (wi = 0; wi < srcW.length; wi++) {
        var nw = normRemoteWorld(srcW[wi], raw.ownerId, raw.ownerNick);
        if (!nw) continue;
        var cur = null;
        for (k = 0; k < g.worlds.length; k++) if (g.worlds[k].id === nw.id) { cur = g.worlds[k]; break; }
        if (!cur) { g.worlds.push(nw); changed = true; continue; }
        if (cur.ownerId && nw.ownerId && normalizeKmId(cur.ownerId) !== normalizeKmId(nw.ownerId)) continue;
        if ((nw.updatedAt || 0) < (Number(cur.updatedAt) || 0)) continue;
        if (cur.title !== nw.title) { cur.title = nw.title; changed = true; }
        if (nw.worldName && cur.worldName !== nw.worldName) { cur.worldName = nw.worldName; changed = true; }
        if (nw.ownerNick && cur.ownerNick !== nw.ownerNick) { cur.ownerNick = nw.ownerNick; changed = true; }
        if (nw.port && Number(cur.port) !== nw.port) { cur.port = nw.port; changed = true; }
        if (nw.build && JSON.stringify(cur.build || {}) !== JSON.stringify(nw.build)) { cur.build = nw.build; changed = true; }
        if (nw.updatedAt > (Number(cur.updatedAt) || 0)) { cur.updatedAt = nw.updatedAt; changed = true; }
        if (nw.play && (!cur.play || Number(cur.play.at) !== Number(nw.play.at))) { cur.play = nw.play; changed = true; }
      }
    }
    return changed;
  }
  function applyAccountSnapshot(snap) {
    if (!snap || typeof snap !== 'object' || !S) return;
    var changed = false, added = [], i, k;
    if (!S.removedFriends || typeof S.removedFriends !== 'object') S.removedFriends = {};
    var rem = snap.remFriends || [];
    for (i = 0; i < rem.length && i < 500; i++) {
      var rr = rem[i]; if (!rr) continue;
      var rid = normalizeKmId(rr.id), at = Number(rr.at) || 0;
      if (!rid || !at) continue;
      if (at > (Number(S.removedFriends[rid]) || 0)) { S.removedFriends[rid] = at; changed = true; }
      var before = S.friends.length;
      S.friends = S.friends.filter(function (f) { return !(f && normalizeKmId(f.id) === rid && (Number(f.addedAt) || 0) <= at); });
      if (S.friends.length !== before) {
        changed = true;
        delete S.chats[hex12(rid)]; delete S.unread[hex12(rid)]; delete S.bundles[hex12(rid)];
      }
    }
    var rfs = snap.friends || [];
    for (i = 0; i < rfs.length && i < 500; i++) {
      var rf = rfs[i]; if (!rf) continue;
      var fid = normalizeKmId(rf.id); if (!fid || fid === myId()) continue;
      var addedAt = Number(rf.addedAt) || now();
      var tomb = Number(S.removedFriends[fid]) || 0;
      if (tomb && tomb >= addedAt) continue;
      if (tomb) { delete S.removedFriends[fid]; changed = true; }
      var f = friendById(fid);
      if (!f) {
        f = { id: fid, nick: String(rf.nick || fid).slice(0, 32), addedAt: addedAt, lastSeen: 0 };
        S.friends.push(f); added.push(fid); changed = true;
      } else if (rf.nick && f.nick !== rf.nick && (!f.nick || f.nick === f.id || rf.nick !== rf.id)) {
        f.nick = String(rf.nick).slice(0, 32); changed = true;
      }
    }
    if (mergeSyncGroups(snap.groups || [])) changed = true;
    if (changed) {
      saveState();
      if (pageName) refreshView();
      for (k = 0; k < added.length; k++) sendHello(added[k]);
      if (added.length) pollAll(true);
      try { syncLastKey = snapshotContentKey(buildAccountSnapshot()); } catch (eKey) {}
    }
  }
  function handleSyncPayload(p, evId) {
    if (!p || typeof p !== 'object') return;
    if (p.src && p.src === ensureSyncSrc()) return;
    if (p.t === 'acc-sync-want') {
      var wk = 'w:' + String(p.src || '') + ':' + String(p.at || '');
      if (syncDone[wk]) return;
      syncDone[wk] = now();
      scheduleSyncPublish(500 + Math.floor(Math.random() * 1200), true);
      return;
    }
    if (p.t !== 'acc-sync' || p.v !== 1) return;
    var src = String(p.src || '').slice(0, 32), snap = String(p.snap || '').slice(0, 48);
    var idx = Number(p.idx), total = Number(p.total), data = String(p.data || '');
    if (!snap || Math.floor(idx) !== idx || Math.floor(total) !== total || total < 1 || total > SYNC_MAX_TOTAL || idx < 0 || idx >= total || !data) return;
    var key = src + ':' + snap;
    if (syncDone[key]) return;
    var rec = syncParts[key];
    if (!rec) {
      var keys = [], kk; for (kk in syncParts) if (syncParts.hasOwnProperty(kk)) keys.push(kk);
      if (keys.length > 40) { for (kk = 0; kk < keys.length; kk++) if (now() - (syncParts[keys[kk]].at || 0) > 300000) delete syncParts[keys[kk]]; }
      rec = { total: total, parts: [], got: 0, at: now() };
      syncParts[key] = rec;
    }
    if (rec.total !== total) { delete syncParts[key]; return; }
    if (rec.parts[idx] == null) { rec.parts[idx] = data; rec.got++; }
    if (rec.got < total) return;
    delete syncParts[key];
    syncDone[key] = now();
    var doneKeys = [], dk;
    for (dk in syncDone) if (syncDone.hasOwnProperty(dk)) doneKeys.push(dk);
    if (doneKeys.length > 150) {
      doneKeys.sort(function (a, b) { return (syncDone[a] || 0) - (syncDone[b] || 0); });
      for (dk = 0; dk < doneKeys.length - 100; dk++) delete syncDone[doneKeys[dk]];
    }
    try {
      var obj = JSON.parse(b64DecodeUtf8(rec.parts.join('')));
      applyAccountSnapshot(obj);
    } catch (e) {}
  }

  // ---- async bridge HTTP ----
  window.kotomarhHttpResult = function (reqId, resultJson) {
    var cb = pendingHttp[reqId];
    if (!cb) return;
    delete pendingHttp[reqId];
    var o;
    try { o = typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson; } catch (e) { o = { ok: false, error: 'Некорректный ответ сети' }; }
    try { cb(o || { ok: false, error: 'Нет ответа' }); } catch (e2) {}
  };
  window.kotomarhJarResult = function (reqId, resultJson) {
    var cb = pendingJar[reqId];
    if (!cb) return;
    delete pendingJar[reqId];
    var o;
    try { o = typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson; } catch (e) { o = { ok: false, error: 'Ошибка загрузки' }; }
    try { cb(o || { ok: false, error: 'Нет ответа' }); } catch (e2) {}
  };
  function httpAsync(method, url, body, ct, timeout, cb) {
    if (!B || typeof B.socialHttpAsync !== 'function') { cb({ ok: false, error: 'Сетевой мост недоступен' }); return; }
    var id = 'h' + (++httpSeq);
    pendingHttp[id] = cb;
    var done = false;
    setTimeout(function () {
      if (pendingHttp[id]) { delete pendingHttp[id]; done = true; cb({ ok: false, error: 'Таймаут сети' }); }
    }, 27000);
    try {
      var r = B.socialHttpAsync(id, method, url, body == null ? '' : body, ct || 'text/plain; charset=utf-8', timeout || 10);
      var pr = typeof r === 'string' ? JSON.parse(r) : r;
      if (!pr || !pr.ok) { if (pendingHttp[id]) { delete pendingHttp[id]; cb({ ok: false, error: (pr && pr.error) || 'Ошибка сети' }); } }
    } catch (e) {
      if (pendingHttp[id]) { delete pendingHttp[id]; cb({ ok: false, error: String(e && e.message || e) }); }
    }
  }
  function installJarAsync(fileName, url, sha1, cb) {
    if (!B || typeof B.installBuildJarAsync !== 'function') { cb({ ok: false, error: 'Загрузчик модов недоступен' }); return; }
    var id = 'j' + (++httpSeq);
    pendingJar[id] = cb;
    setTimeout(function () { if (pendingJar[id]) { delete pendingJar[id]; cb({ ok: false, error: 'Таймаут загрузки' }); } }, 120000);
    try {
      var r = B.installBuildJarAsync(id, fileName, url, sha1 || '');
      var pr = typeof r === 'string' ? JSON.parse(r) : r;
      if (!pr || !pr.ok) { if (pendingJar[id]) { delete pendingJar[id]; cb({ ok: false, error: (pr && pr.error) || 'Ошибка' }); } }
    } catch (e) {
      if (pendingJar[id]) { delete pendingJar[id]; cb({ ok: false, error: String(e && e.message || e) }); }
    }
  }

  // ---- ntfy publish queue + quota handling ----
  function blockedActive() { return !!(S && S.blockedUntil && now() < S.blockedUntil); }
  function pruneBlock() {
    if (S && S.blockedUntil && now() >= S.blockedUntil) { S.blockedUntil = 0; S.blockedReason = ''; }
  }
  function localTimeText(ts) {
    var d = new Date(ts || now()), h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function nextUtcMidnightMs() {
    var d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  }
  function parseRetryAfter(res) {
    var ra = res && res.retryAfter;
    if (!ra) return 0;
    ra = String(ra).replace(/^\s+|\s+$/g, '');
    if (/^\d+$/.test(ra)) return Number(ra) || 0;
    var t = Date.parse(ra);
    if (!isNaN(t)) return Math.max(0, Math.round((t - Date.now()) / 1000));
    return 0;
  }
  function parseHttpError(res) {
    var out = { daily: false, burst: false, retryAfterSec: parseRetryAfter(res), code: 0 };
    var status = res && res.status ? Number(res.status) : 0;
    if (status === 429) {
      var bodyTxt = String((res && res.body) || '');
      try {
        var o = JSON.parse(bodyTxt);
        if (o) {
          out.code = Number(o.code) || 0;
          if (out.code === 42908) out.daily = true;
          if (out.code === 42901) out.burst = true;
        }
      } catch (e) {}
      if (out.code === 42908 || /daily (message )?limit|daily quota|message limit|limit.*(day|daily)/i.test(bodyTxt)) out.daily = true;
      else if (out.code === 42901 || /too many requests|rate.?limit/i.test(bodyTxt)) out.burst = true;
    }
    return out;
  }
  function dailyQuotaText() {
    return 'Суточный лимит ntfy.sh исчерпан (бесплатно около 250 сообщений в сутки на IP). Сброс примерно в ' + localTimeText(S && S.blockedUntil) + ' по местному времени.';
  }
  function noteHttpError(res) {
    if (!S) return;
    var p = parseHttpError(res);
    if (!p.daily && !p.burst) return;
    var until, reason;
    if (p.daily) {
      var def = nextUtcMidnightMs() - now() + 2000;
      var raMs = p.retryAfterSec > 0 ? p.retryAfterSec * 1000 : 0;
      until = now() + Math.max(def, raMs);
      reason = 'daily';
    } else {
      until = now() + (p.retryAfterSec > 0 ? Math.max(3000, p.retryAfterSec * 1000) : 20000);
      reason = 'burst';
    }
    if (until > (S.blockedUntil || 0)) S.blockedUntil = until;
    S.blockedReason = reason;
    saveState();
  }
  function ntfyErrorText(res) {
    if (blockedActive()) {
      if (S.blockedReason === 'daily') return dailyQuotaText();
      var sec = Math.max(1, Math.ceil((S.blockedUntil - now()) / 1000));
      return 'Слишком много запросов к ntfy.sh. Повторите через ' + sec + ' с.';
    }
    var p = parseHttpError(res);
    if (p.daily) {
      var d = new Date();
      var until = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0) + 2000;
      return 'Суточный лимит ntfy.sh исчерпан (бесплатно около 250 сообщений в сутки на IP). Сброс примерно в ' + localTimeText(until) + ' по местному времени.';
    }
    if (p.burst) return 'Слишком много запросов к ntfy.sh. Повторите через ' + (p.retryAfterSec || 20) + ' с.';
    if (res && res.error) return String(res.error);
    if (res && res.status) return 'ntfy.sh ответил ошибкой ' + res.status;
    return 'Сервис ntfy.sh временно недоступен, попробуйте позже.';
  }
  function bumpDayCount() {
    if (!S) return;
    var day = new Date().toISOString().slice(0, 10);
    if (S.dayKey !== day) { S.dayKey = day; S.dayCount = 0; }
    S.dayCount = (Number(S.dayCount) || 0) + 1;
  }
  function publish(topic, payload, cb) {
    if (!S) loadState();
    pruneBlock();
    if (blockedActive()) {
      if (cb) cb({ ok: false, error: ntfyErrorText(null) });
      return;
    }
    pubQueue.push({ topic: topic, payload: payload, cb: cb });
    pumpPublish();
  }
  function pumpPublish() {
    if (pubBusy || !pubQueue.length) return;
    if (blockedActive()) {
      var errTxt = ntfyErrorText(null);
      while (pubQueue.length) { var q0 = pubQueue.shift(); if (q0.cb) q0.cb({ ok: false, error: errTxt }); }
      return;
    }
    var wait = Math.max(0, PUB_GAP_MS - (now() - lastPubAt));
    if (wait > 0) { setTimeout(pumpPublish, wait); return; }
    var item = pubQueue.shift();
    pubBusy = true;
    lastPubAt = now();
    httpAsync('PUT', 'https://ntfy.sh/' + item.topic, JSON.stringify(item.payload), 'text/plain; charset=utf-8', 9, function (res) {
      pubBusy = false;
      var ok = !!(res && res.ok && res.status >= 200 && res.status < 300);
      if (!ok && res && res.status === 429) {
        noteHttpError(res);
        var errTxt = ntfyErrorText(res);
        while (pubQueue.length) { var q = pubQueue.shift(); if (q.cb) q.cb({ ok: false, error: errTxt }); }
      }
      if (ok) { bumpDayCount(); saveState(); }
      if (item.cb) item.cb(ok ? { ok: true } : { ok: false, error: ntfyErrorText(res) });
      if (pubQueue.length) setTimeout(pumpPublish, 200);
    });
  }

  // ---- presence ----
  function ownBuild() {
    var st = null;
    var u = UI();
    if (u.getState) st = u.getState();
    if (!st) { try { st = JSON.parse(B.getState()); } catch (e) { st = null; } }
    var profiles = (st && st.profiles) || [];
    var key = (st && st.selectedProfileKey) || '';
    var cur = null, i;
    for (i = 0; i < profiles.length; i++) if (profiles[i].key === key || profiles[i].selected) cur = profiles[i];
    if (!cur && profiles.length) cur = profiles[0];
    var mods = (st && st.counts && st.counts.mods) || 0;
    return {
      buildName: cur ? (cur.lastVersionId || cur.effectiveVersion || '—') : '—',
      mc: cur ? (cur.mcVersion || '') : '',
      loader: cur ? (cur.loader || '') : '',
      loaderVersion: '', modsCount: mods, modsHash: '', playing: false, lanPort: 0
    };
  }
  function myPresence() {
    var b = ownBuild();
    return {
      v: 1, from: { id: myId(), nick: myNick() }, at: now(), bio: S.bio || '',
      stats: { totalSec: 0, sessions: 0, byVersion: {} },
      build: b,
      server: { running: false, port: 0, world: '', players: 0, maxPlayers: 0, upnp: false, build: b },
      lanIp: '', publicIp: '', radminIp: ''
    };
  }
  function publishPresence(force) {
    if (!S || !S.account || !S.account.linked || !myId()) return;
    if (blockedActive()) return;
    var t = now();
    if (!force && t - (S.presenceAt || 0) < PRESENCE_EVERY_MS) return;
    var day = new Date().toISOString().slice(0, 10);
    if (S.dayKey !== day) { S.dayKey = day; S.dayCount = 0; }
    if (S.dayCount >= 230) return;
    if (!force && S.dayCount >= PRESENCE_DAY_LIMIT) return;
    var p = myPresence();
    p.t = 'presence';
    if (force) p.at = t;
    publish(presenceTopic(myId()), p, function (r) { if (r && r.ok) { S.presenceAt = now(); saveState(); } });
  }
  function sendHello(toId) {
    var p = myPresence();
    p.t = 'hello';
    publish(inboxTopic(toId), p);
  }

  // ---- poll ----
  function parseNdjson(body) {
    var out = [], lines = String(body || '').split('\n'), i;
    for (i = 0; i < lines.length; i++) {
      var l = lines[i].replace(/^\s+|\s+$/g, '');
      if (!l) continue;
      try { var o = JSON.parse(l); if (o && o.event === 'message') out.push(o); } catch (e) {}
    }
    return out;
  }
  function pollAll(force) {
    if (!S) loadState();
    if (!S.account || !S.account.linked || !myId()) return;
    if (polling) return;
    pruneBlock();
    if (blockedActive()) return;
    var t = now();
    if (!force && t - lastPollReq < 7000) return;
    lastPollReq = t;
    polling = true;
    var pending = 1;
    var finished = false;
    function doneOne() {
      pending--;
      if (pending <= 0 && !finished) { finished = true; polling = false; saveState(); }
    }
    function netFail(res) {
      if (res && res.status === 429) noteHttpError(res);
    }
    // inbox
    var sinceIn = S.lastInboxAt ? Math.max(0, Math.floor((S.lastInboxAt - 20000) / 1000)) : Math.floor((t - 6 * 3600 * 1000) / 1000);
    httpAsync('GET', 'https://ntfy.sh/' + inboxTopic(myId()) + '/json?poll=1&since=' + sinceIn, '', '', 12, function (res) {
      if (res && res.ok && res.status >= 200 && res.status < 300) {
        var msgs = parseNdjson(res.body), i;
        for (i = 0; i < msgs.length; i++) handleInboxEvent(msgs[i]);
        S.lastInboxAt = now();
      } else netFail(res);
      doneOne();
      refreshView();
    });
    // presence
    if (S.friends.length) {
      pending++;
      var topics = [], i;
      for (i = 0; i < S.friends.length; i++) topics.push(presenceTopic(S.friends[i].id));
      var sinceP = S.lastPresenceAt ? Math.max(0, Math.floor((S.lastPresenceAt - 15000) / 1000)) : Math.floor((t - 60000) / 1000);
      httpAsync('GET', 'https://ntfy.sh/' + topics.join(',') + '/json?poll=1&since=' + sinceP, '', '', 10, function (res2) {
        if (res2 && res2.ok && res2.status >= 200 && res2.status < 300) {
          var arr = parseNdjson(res2.body), j;
          for (j = 0; j < arr.length; j++) handlePresenceEvent(arr[j]);
          S.lastPresenceAt = now();
        } else netFail(res2);
        doneOne();
      });
    }
    // groups
    var gids = [], k;
    for (k in S.groups) if (S.groups.hasOwnProperty(k)) gids.push(k);
    if (gids.length) {
      pending++;
      var gt = [], q;
      for (q = 0; q < gids.length; q++) gt.push(groupTopic(gids[q]));
      var sinceG = S.lastGroupAt ? Math.max(0, Math.floor((S.lastGroupAt - 20000) / 1000)) : Math.floor((t - 3600 * 1000) / 1000);
      httpAsync('GET', 'https://ntfy.sh/' + gt.join(',') + '/json?poll=1&since=' + sinceG, '', '', 10, function (res3) {
        if (res3 && res3.ok && res3.status >= 200 && res3.status < 300) {
          var arr3 = parseNdjson(res3.body), z;
          for (z = 0; z < arr3.length; z++) handleGroupEvent(arr3[z]);
          S.lastGroupAt = now();
        } else netFail(res3);
        doneOne();
      });
    }
    // account sync snapshot (auth topic)
    var stopic = syncTopicNow();
    if (stopic) {
      pending++;
      var sinceS = S.lastSyncAt ? Math.max(0, Math.floor((S.lastSyncAt - 30000) / 1000)) : Math.floor((t - 7 * 24 * 3600 * 1000) / 1000);
      httpAsync('GET', 'https://ntfy.sh/' + stopic + '/json?poll=1&since=' + sinceS, '', '', 12, function (res4) {
        if (res4 && res4.ok && res4.status >= 200 && res4.status < 300) {
          var arr4 = parseNdjson(res4.body), y;
          for (y = 0; y < arr4.length; y++) {
            var sp = parsePayload(arr4[y]);
            if (sp) handleSyncPayload(sp, arr4[y].id || '');
          }
          S.lastSyncAt = now();
        } else netFail(res4);
        doneOne();
      });
    }
    setTimeout(function () { if (polling) { polling = false; } }, 20000);
  }

  function parsePayload(obj) {
    try {
      if (typeof obj.message === 'string') return JSON.parse(obj.message);
      if (obj.message && typeof obj.message === 'object') return obj.message;
    } catch (e) {}
    return null;
  }
  function topicToGid(topic) {
    var t = String(topic || '');
    if (t.indexOf('kotomarh1g') !== 0) return '';
    var h = t.substring(10);
    if (!/^[0-9a-f]{12}$/.test(h)) return '';
    return 'g' + h;
  }
  function handleInboxEvent(ev) {
    if (seenHas(ev.id)) return;
    markSeen(ev.id);
    var p = parsePayload(ev);
    if (!p) return;
    var fromId = normalizeKmId(p.from && p.from.id);
    if (!fromId) return;
    var me = myId();
    if (fromId === me) {
      if (p.t === 'build-part' || p.t === 'build-fail') handleBuildMessage(p, fromId, (p.from && p.from.nick) || myNick());
      return;
    }
    var fromNick = (p.from && p.from.nick) || fromId;
    if (p.t === 'hello' || p.t === 'presence') {
      var f = friendById(fromId);
      var isHello = p.t === 'hello';
      if (!f && isHello) {
        f = { id: fromId, nick: fromNick, addedAt: now() };
        if (S.removedFriends) delete S.removedFriends[fromId];
        S.friends.push(f);
        scheduleSyncPublish(1200);
      }
      if (f) {
        applyFriendPresence(f, p, fromNick, isHello);
        if (isHello) { sendHello(fromId); publishPresence(false); }
        saveState();
        toast((isHello ? 'Новый друг: ' : '') + f.nick, 'ok');
      }
      return;
    }
    if (p.t === 'msg') { handleFriendMessage(fromId, fromNick, p); return; }
    if (p.t === 'build-part' || p.t === 'build-fail') { handleBuildMessage(p, fromId, fromNick); return; }
    if (p.t === 'grp-invite') { handleInboxInvite(p, fromId, fromNick); return; }
  }
  function applyFriendPresence(f, p, nick, allowNickUpdate) {
    f.lastSeen = now();
    if (nick && (!f.nick || allowNickUpdate)) f.nick = String(nick).slice(0, 32);
    if (typeof p.bio === 'string') f.bio = p.bio.slice(0, 140);
    if (p.stats) f.stats = p.stats;
    if (p.build && typeof p.build === 'object') f.build = p.build;
    if (p.server && typeof p.server === 'object') f.server = p.server;
    if (typeof p.lanIp === 'string') f.lanIp = p.lanIp;
    if (typeof p.publicIp === 'string') f.publicIp = p.publicIp;
    if (typeof p.radminIp === 'string') f.radminIp = p.radminIp;
  }
  function handlePresenceEvent(ev) {
    var p = parsePayload(ev);
    if (!p || (p.t !== 'presence' && p.t !== 'hello')) return;
    var fromId = normalizeKmId(p.from && p.from.id);
    if (!fromId || fromId === myId()) return;
    var f = friendById(fromId);
    if (!f) return;
    applyFriendPresence(f, p, (p.from && p.from.nick) || f.nick, true);
    saveState();
    refreshView();
  }
  function handleFriendMessage(fromId, fromNick, p) {
    var f = friendById(fromId);
    if (!f) { f = { id: fromId, nick: fromNick, addedAt: now(), lastSeen: now() }; S.friends.push(f); }
    f.lastSeen = now();
    if (fromNick) f.nick = fromNick;
    var arr = chatMessages(fromId);
    var mid = String(p.mid || (fromId + ':' + (p.at || now())));
    for (var i = 0; i < arr.length; i++) if (arr[i].mid === mid) return;
    arr.push({ mid: mid, from: 'them', text: String(p.text == null ? '' : p.text).slice(0, 1500), at: p.at || now() });
    if (arr.length > 300) { arr.splice(0, arr.length - 300); S.chats[hex12(fromId)] = arr; }
    if (!(overlay && overlay.type === 'chat' && overlay.id === fromId)) {
      S.unread[hex12(fromId)] = (S.unread[hex12(fromId)] || 0) + 1;
    }
    saveState();
    if (!(overlay && overlay.type === 'chat' && overlay.id === fromId)) toast('Сообщение от ' + f.nick, 'ok');
    refreshView();
  }
  function handleBuildMessage(p, fromId, fromNick) {
    var reqId = String(p.reqId || '');
    if (!reqId) return;
    if (p.t === 'build-fail') {
      delete S.buildTmp[reqId];
      if (pendingBuild[reqId]) { var cbF = pendingBuild[reqId]; delete pendingBuild[reqId]; cbF({ ok: false, error: p.reason || 'Не удалось получить сборку' }); }
      saveState();
      refreshView();
      return;
    }
    var tmp = S.buildTmp[reqId];
    if (!tmp) tmp = { from: fromId, nick: fromNick, total: Number(p.total) || 0, parts: {}, at: now() };
    tmp.total = Number(p.total) || tmp.total;
    tmp.parts[String(p.idx)] = String(p.data == null ? '' : p.data);
    S.buildTmp[reqId] = tmp;
    var have = 0, i;
    for (i = 0; i < tmp.total; i++) if (typeof tmp.parts[String(i)] === 'string') have++;
    if (tmp.total > 0 && have >= tmp.total) {
      var full = '';
      for (i = 0; i < tmp.total; i++) full += tmp.parts[String(i)];
      var parsed = null;
      try { parsed = JSON.parse(full); } catch (e) {}
      delete S.buildTmp[reqId];
      if (parsed && parsed.build) {
        var bId = normalizeKmId((parsed.from && parsed.from.id) || fromId) || fromId;
        S.bundles[hex12(bId)] = {
          at: now(), fromId: bId, fromNick: (parsed.from && parsed.from.nick) || tmp.nick || fromNick,
          build: parsed.build, profile: parsed.profile || {}
        };
        if (pendingBuild[reqId]) { var cb = pendingBuild[reqId]; delete pendingBuild[reqId]; cb({ ok: true }); }
        toast('Сборка получена: ' + (parsed.build.buildName || '') + ' (' + (parsed.build.modsCount || ((parsed.build.mods || []).length)) + ' мод.)', 'ok');
      } else {
        if (pendingBuild[reqId]) { var cb2 = pendingBuild[reqId]; delete pendingBuild[reqId]; cb2({ ok: false, error: 'Повреждённые данные сборки' }); }
      }
    }
    saveState();
    refreshView();
  }

  // ---- account ----
  function publishAuthRecord(force) {
    if (!S || !S.account || !S.account.linked || !myId()) return;
    var k = bridgeCall('socialAuthKey', S.account.login, S.account.password || '');
    if (!k || !k.ok || !k.key) return;
    var topic = authTopicFromKey(k.key);
    if (!topic) return;
    if (!force && now() - (S.authAt || 0) < AUTH_REFRESH_MS) return;
    publish(topic, {
      t: 'auth', v: 1, login: S.account.login, id: myId(), nick: myNick(), updatedAt: now()
    }, function (r) { if (r && r.ok) { S.authAt = now(); saveState(); } });
  }
  /** explicitId — существующий KM-ID (из QR-кода ПК или найденный по логину+паролю на ПК). */
  function linkAccount(login, pass, nick, explicitId) {
    login = String(login || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    pass = String(pass || '');
    if (!/^[a-z0-9_.-]{3,32}$/.test(login)) { toast('Логин: 3–32 латинских букв, цифр, точки, дефиса или подчёркивания', 'err'); return false; }
    if (pass.length < 4 || pass.length > 64) { toast('Пароль: от 4 до 64 символов', 'err'); return false; }
    var id = normalizeKmId(explicitId);
    if (!id) {
      var r = deriveId(login, pass);
      if (!r || !r.ok || !r.id) { toast((r && r.error) || 'Не удалось вычислить KM-ID', 'err'); return false; }
      id = normalizeKmId(r.id) || fmtId(r.id);
    }
    var oldId = myId();
    if (oldId && oldId !== id) resetSocialData();
    var n = String(nick || '').replace(/^\s+|\s+$/g, '').slice(0, 24);
    if (!n) n = (oldId === id && S.account.nick) ? S.account.nick : login;
    S.account = { linked: true, login: login, password: pass, id: id, nick: n };
    S.lastSyncAt = 0;
    saveState();
    lastPollReq = 0;
    publishPresence(true);
    publishAuthRecord(true);
    try { ensureSyncSrc(); syncLastKey = ''; scheduleSyncPublish(700); scheduleSyncWant(1000); } catch (eSync) {}
    pollAll(true);
    var v = document.getElementById('view');
    if (pageName && v) render(pageName, v);
    toast('Kotomarh-аккаунт подключён: ' + id, 'ok');
    return true;
  }
  function logoutAccount() {
    resetSocialData();
    S.account = { linked: false, login: '', password: '', id: '', nick: '' };
    saveState();
    var v = document.getElementById('view');
    if (pageName && v) render(pageName, v);
    toast('Вы вышли из Kotomarh-аккаунта', 'ok');
  }
  function doManualLogin(login, pass, nick) {
    login = String(login || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    pass = String(pass || '');
    if (!/^[a-z0-9_.-]{3,32}$/.test(login)) { toast('Логин: 3–32 латинских букв, цифр, точки, дефиса или подчёркивания', 'err'); return; }
    if (pass.length < 4 || pass.length > 64) { toast('Пароль: от 4 до 64 символов', 'err'); return; }
    var btn = document.querySelector('[data-sact="acc-login"]');
    if (btn) {
      if (btn.disabled) return;
      btn.disabled = true;
    }
    function finish(explicitId) {
      var ok = linkAccount(login, pass, nick || '', explicitId || '');
      if (ok) {
        var l = document.getElementById('socLogin'), p = document.getElementById('socPass'), n = document.getElementById('socNick');
        if (l) l.value = ''; if (p) p.value = ''; if (n) n.value = '';
      } else {
        var b = document.querySelector('[data-sact="acc-login"]');
        if (b) b.disabled = false;
      }
    }
    var keyRes = bridgeCall('socialAuthKey', login, pass);
    var key = keyRes && keyRes.ok ? String(keyRes.key || '') : '';
    if (!key) { finish(''); return; }
    var topic = authTopicFromKey(key);
    var since = Math.floor((now() - 7 * 24 * 3600 * 1000) / 1000);
    httpAsync('GET', 'https://ntfy.sh/' + topic + '/json?poll=1&since=' + since, '', '', 10, function (res) {
      var found = '';
      if (res && res.ok && res.status >= 200 && res.status < 300) {
        var msgs = parseNdjson(res.body), i;
        for (i = 0; i < msgs.length; i++) {
          var p = parsePayload(msgs[i]);
          if (!p || p.t !== 'auth') continue;
          if (String(p.login || '').replace(/^\s+|\s+$/g, '').toLowerCase() !== login) continue;
          var id = normalizeKmId(p.id);
          if (id) found = id;
        }
      }
      finish(found);
    });
  }
  function ensureGameAccountFromQr(nick, login) {
    var cand = String(nick || '').replace(/^\s+|\s+$/g, '');
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(cand)) cand = String(login || '').replace(/^\s+|\s+$/g, '');
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(cand)) {
      toast('Kotomarh-аккаунт привязан, но ник для Minecraft не подошёл (3–16 символов: латиница, цифры, «_»). Добавьте игровой аккаунт во вкладке «Аккаунты».', 'err');
      return;
    }
    var st = bridgeCall('getState');
    var list = (st && st.ok && st.accounts) ? st.accounts : [];
    var i;
    for (i = 0; i < list.length; i++) {
      var acc = list[i];
      if (String(acc && acc.name || '').toLowerCase() !== cand.toLowerCase()) continue;
      if (acc.selected) {
        toast('Игровой офлайн-аккаунт «' + acc.name + '» уже добавлен и выбран', 'ok');
        return;
      }
      var sr = bridgeCall('selectAccount', acc.name);
      if (sr && sr.ok) toast('Игровой офлайн-аккаунт «' + acc.name + '» уже добавлен и выбран', 'ok');
      else toast((sr && sr.error) || 'Не удалось выбрать игровой аккаунт', 'err');
      return;
    }
    var r = bridgeCall('addOfflineAccount', cand);
    if (r && r.ok) toast('Офлайн-аккаунт Minecraft «' + cand + '» добавлен и выбран', 'ok');
    else toast('Kotomarh-аккаунт привязан, но игровой аккаунт не создан: ' + ((r && r.error) || 'неизвестная ошибка') + '. Добавьте его во вкладке «Аккаунты».', 'err');
  }
  function parseAccountQr(payload) {
    var s = String(payload || '').replace(/^\s+|\s+$/g, '');
    var jsonStr = '';
    if (s.indexOf('kotomarh://account') === 0) {
      var q = s.indexOf('?d=');
      if (q < 0) { toast('Неверный QR-код Kotomarh', 'err'); return; }
      try { jsonStr = decodeURIComponent(s.substring(q + 3)); } catch (e) { toast('Не удалось разобрать QR-код', 'err'); return; }
    } else if (s.charAt(0) === '{') {
      jsonStr = s;
    } else { toast('Это не QR-код Kotomarh-аккаунта', 'err'); return; }
    var o;
    try { o = JSON.parse(jsonStr); } catch (e2) { toast('Повреждённый QR-код', 'err'); return; }
    if (!o || o.t !== 'kotomarh-account') { toast('Это не QR-код Kotomarh-аккаунта', 'err'); return; }
    var login = String(o.login || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var pass = String(o.password || '');
    var explicit = normalizeKmId(o.id);
    if (o.id && !explicit) { toast('Некорректный KM-ID в QR-коде', 'err'); return; }
    if (linkAccount(login, pass, o.nick || login, explicit)) {
      ensureGameAccountFromQr(o.nick || login, login);
    }
  }
  window.kotomarhQrResult = function (payload, error) {
    if (error) { toast(String(error), 'err'); return; }
    parseAccountQr(payload);
  };

  // ---- friends actions ----
  function addFriend() {
    var inp = document.getElementById('socFriendId');
    var id = normalizeKmId(inp ? inp.value : '');
    if (!id) { toast('Введите KM-ID вида KM-XXXX-XXXX-XXXX', 'err'); return; }
    if (!S.account.linked) { toast('Сначала войдите в Kotomarh-аккаунт', 'err'); return; }
    if (id === myId()) { toast('Это ваш собственный KM-ID', 'err'); return; }
    if (friendById(id)) { toast('Этот друг уже добавлен', 'err'); return; }
    var f = { id: id, nick: id, addedAt: now(), lastSeen: 0 };
    S.friends.push(f);
    if (S.removedFriends) delete S.removedFriends[id];
    saveState();
    scheduleSyncPublish(900);
    sendHello(id);
    pollAll(true);
    refreshView();
    toast('Запрос дружбе отправлен на ' + id, 'ok');
  }
  function openFriendChat(id) {
    id = normalizeKmId(id);
    if (!friendById(id)) return;
    activeChat = id;
    S.unread[hex12(id)] = 0;
    saveState();
    overlay = { type: 'chat', id: id };
    renderOverlay();
  }
  function sendFriendMessage() {
    var inp = document.getElementById('socChatInput');
    var text = String(inp ? inp.value : '').replace(/^\s+|\s+$/g, '');
    if (!text) return;
    if (!S.account.linked) { toast('Сначала войдите в Kotomarh-аккаунт', 'err'); return; }
    var id = activeChat;
    var f = friendById(id);
    if (!f) return;
    text = text.slice(0, 1500);
    var mid = 'm' + (randomHex(8) || (now() + ''));
    var arr = chatMessages(id);
    arr.push({ mid: mid, from: 'me', text: text, at: now() });
    inp.value = '';
    saveState();
    renderOverlay();
    publish(inboxTopic(id), { t: 'msg', mid: mid, from: { id: myId(), nick: myNick() }, text: text, at: now() }, function (r) {
      if (r && !r.ok) toast('Не отправлено: ' + (r.error || 'нет сети'), 'err');
    });
  }
  function requestBuild(targetId, cb) {
    targetId = normalizeKmId(targetId);
    if (!targetId) return;
    if (!S.account.linked) { toast('Сначала войдите в Kotomarh-аккаунт', 'err'); return; }
    var reqId = 'br' + (randomHex(8) || (now() + ''));
    pendingBuild[reqId] = function (res) {
      if (cb) cb(res);
      if (!res.ok) toast('Не удалось получить сборку: ' + (res.error || 'нет ответа'), 'err');
      refreshView();
    };
    publish(inboxTopic(targetId), { t: 'build-req', reqId: reqId, from: { id: myId(), nick: myNick() }, at: now(), device: 'android' }, function (r) {
      if (!r || !r.ok) {
        if (pendingBuild[reqId]) { var c = pendingBuild[reqId]; delete pendingBuild[reqId]; c({ ok: false, error: (r && r.error) || 'нет сети' }); }
      }
    });
    setTimeout(function () {
      if (pendingBuild[reqId]) {
        var c2 = pendingBuild[reqId]; delete pendingBuild[reqId];
        c2({ ok: false, error: 'ПК не ответил. Убедитесь, что на ПК запущен Kotomarh Launcher с тем же аккаунтом.' });
      }
    }, 35000);
    toast('Запрос сборки отправлен…', 'ok');
    refreshView();
  }
  // Kotomarh: fallback-поиск модов сборки на Modrinth и установка зависимостей.
  // Некоторые jar'ы с ПК перепакованы и не находятся по SHA-1, поэтому ищем
  // подходящий файл по имени, а обязательные зависимости ставим по project_id.
  var MOD_WORD_DICT = {
    create: 1, connected: 1, liquid: 1, fuel: 1, linear: 1, bearing: 1,
    sophisticated: 1, backpacks: 1, core: 1, kotlin: 1, 'for': 1, forge: 1,
    advanced: 1, crafting: 1, biomes: 1, plenty: 1, falling: 1, tree: 1,
    glitch: 1, terra: 1, blender: 1, anvil: 1, interiors: 1, space: 1,
    aeroworks: 1, o: 1
  };
  var MOD_NOISE_RE = /^(mc\d.*|v\d.*|all|release|neoforge|neoforged|forge|fabric|quilt|jar|universal)$/i;
  function modDecodeName(name) {
    var s = String(name == null ? '' : name);
    try { s = decodeURIComponent(s); } catch (e) {}
    return s;
  }
  function modNormFileName(name) {
    return modDecodeName(name).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').toLowerCase();
  }
  function modLoaderKey(loader) {
    var l = String(loader || '').toLowerCase().replace(/[^a-z]/g, '');
    if (l === 'neoforged') l = 'neoforge';
    if (l === 'minecraftforge') l = 'forge';
    return l;
  }
  function modIsNoiseToken(t) {
    t = String(t || '');
    if (!t) return true;
    if (/^\d/.test(t)) return true;
    return MOD_NOISE_RE.test(t);
  }
  function modCamelWords(t) {
    var s = String(t || '');
    s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    return s.split(/\s+/);
  }
  function modSplitCompound(word) {
    var orig = String(word || '');
    var w = orig.toLowerCase();
    if (!w || w.length < 4 || MOD_WORD_DICT[w]) return [orig];
    var n = w.length, best = [], prev = [], i, j;
    for (i = 0; i <= n; i++) { best[i] = 1e9; prev[i] = -1; }
    best[0] = 0;
    for (i = 1; i <= n; i++) {
      for (j = 0; j < i; j++) {
        if (best[j] < 1e8 && MOD_WORD_DICT[w.slice(j, i)] && best[j] + 1 < best[i]) {
          best[i] = best[j] + 1;
          prev[i] = j;
        }
      }
    }
    if (best[n] >= 1e8 || best[n] <= 1) return [orig];
    var out = [], k = n;
    while (k > 0) { var p = prev[k]; out.unshift(w.slice(p, k)); k = p; }
    return out;
  }
  function modQueryCandidates(fileName) {
    var base = modDecodeName(fileName).replace(/\.jar$/i, '');
    var rawTokens = base.split(/[\s_\-]+/).filter(function (x) { return !!x; });
    var words = [], i, j, k;
    for (i = 0; i < rawTokens.length; i++) {
      if (modIsNoiseToken(rawTokens[i])) continue;
      var camel = modCamelWords(rawTokens[i]);
      for (j = 0; j < camel.length; j++) {
        if (modIsNoiseToken(camel[j])) continue;
        var parts = modSplitCompound(camel[j]);
        for (k = 0; k < parts.length; k++) words.push(parts[k]);
      }
    }
    var human = words.join(' ').replace(/^\s+|\s+$/g, '');
    var out = [];
    if (human) out.push(human);
    var rawFirst = rawTokens.length ? rawTokens[0] : '';
    if (rawFirst && rawFirst.toLowerCase() !== human.toLowerCase() && human.toLowerCase().indexOf(rawFirst.toLowerCase()) !== 0) out.push(rawFirst);
    return out;
  }
  function modVersionToken(fileName) {
    var base = modDecodeName(fileName).replace(/\.jar$/i, '');
    var toks = base.split(/[\s_\-]+/), i;
    for (i = 0; i < toks.length; i++) {
      if (/^(mc|v)/i.test(toks[i])) continue;
      var m = toks[i].match(/^(\d+(?:\.\d+)+)/);
      if (m) return m[1];
    }
    return '';
  }
  function modNormVersion(v) {
    return String(v == null ? '' : v).toLowerCase().replace(/^\s+/, '').replace(/^v/, '').replace(/^\s+|\s+$/g, '');
  }
  function modFileSha1(file) {
    return (file && file.hashes && file.hashes.sha1) ? String(file.hashes.sha1).toLowerCase() : '';
  }
  function modCdnUrl(url) {
    return /^https:\/\/cdn(-raw)?\.modrinth\.com\//.test(String(url || ''));
  }
  function modTargetFromFile(file, name, projectId) {
    var url = file && file.url ? String(file.url) : '';
    var sha1 = modFileSha1(file);
    if (!modCdnUrl(url) || !sha1) return null;
    return { name: name || (file && file.filename) || (sha1 + '.jar'), url: url, sha1: sha1, projectId: projectId || '' };
  }
  function modHttpJson(method, url, body, timeout, cb) {
    httpAsync(method, url, body || '', body ? 'application/json' : '', timeout || 15, function (res) {
      if (!(res && res.ok && res.status >= 200 && res.status < 300)) { cb(null); return; }
      var o = null;
      try { o = JSON.parse(res.body); } catch (e) { o = null; }
      cb(o);
    });
  }
  function modrinthSearch(query, cache, cb) {
    var key = 's|' + query;
    if (cache[key]) { cb(cache[key]); return; }
    var url = 'https://api.modrinth.com/v2/search?limit=5&index=relevance&query=' + encodeURIComponent(query);
    modHttpJson('GET', url, '', 15, function (o) {
      var hits = (o && Array.isArray(o.hits)) ? o.hits : [];
      cache[key] = hits;
      cb(hits);
    });
  }
  function modrinthProjectVersions(projectId, loader, mc, cache, cb) {
    var key = 'v|' + projectId + '|' + loader + '|' + mc;
    if (cache[key]) { cb(cache[key]); return; }
    var url = 'https://api.modrinth.com/v2/project/' + encodeURIComponent(projectId) + '/version';
    var qs = [];
    if (loader) qs.push('loaders=' + encodeURIComponent(JSON.stringify([loader])));
    if (mc) qs.push('game_versions=' + encodeURIComponent(JSON.stringify([mc])));
    if (qs.length) url += '?' + qs.join('&');
    modHttpJson('GET', url, '', 15, function (o) {
      var list = Array.isArray(o) ? o : [];
      cache[key] = list;
      cb(list);
    });
  }
  function modCollectDeps(version, seen, queue) {
    var deps = (version && Array.isArray(version.dependencies)) ? version.dependencies : [];
    for (var i = 0; i < deps.length; i++) {
      var d = deps[i];
      if (d && d.dependency_type === 'required' && d.project_id && !seen[d.project_id]) {
        seen[d.project_id] = true;
        queue.push(String(d.project_id));
      }
    }
  }
  function modFindExactFile(versions, fileName) {
    var want = modNormFileName(fileName);
    for (var i = 0; i < versions.length; i++) {
      var v = versions[i], files = (v && v.files) ? v.files : [];
      for (var j = 0; j < files.length; j++) {
        if (files[j] && modNormFileName(files[j].filename) === want) return { version: v, file: files[j] };
      }
    }
    return null;
  }
  function modFindVersionFile(versions, verToken) {
    var want = modNormVersion(verToken);
    if (!want) return null;
    var found = [];
    for (var i = 0; i < versions.length; i++) {
      var v = versions[i], files = (v && v.files) ? v.files : [];
      if (!v || modNormVersion(v.version_number) !== want || !files.length) continue;
      var f = null, j;
      for (j = 0; j < files.length; j++) if (files[j] && files[j].primary) { f = files[j]; break; }
      if (!f) f = files[0];
      if (f) found.push({ version: v, file: f });
    }
    return found.length === 1 ? found[0] : null;
  }
  function modResolveBySearch(fileName, loader, mc, cache, cb) {
    var candidates = modQueryCandidates(fileName);
    var verToken = modVersionToken(fileName);
    if (verToken && mc && modNormVersion(verToken) === modNormVersion(mc)) verToken = '';
    var ci = 0;
    function nextQuery() {
      if (ci >= candidates.length) { cb(null); return; }
      var q = candidates[ci++];
      modrinthSearch(q, cache, function (hits) {
        if (!hits.length) { nextQuery(); return; }
        var hi = 0, verHit = null, verCount = 0;
        function nextHit() {
          if (hi >= hits.length) {
            if (verCount === 1 && verHit) cb(verHit);
            else nextQuery();
            return;
          }
          var hit = hits[hi++];
          var pid = hit && hit.project_id ? String(hit.project_id) : '';
          if (!pid) { nextHit(); return; }
          modrinthProjectVersions(pid, loader, mc, cache, function (versions) {
            var exact = modFindExactFile(versions, fileName);
            if (exact) { cb({ version: exact.version, file: exact.file, projectId: pid }); return; }
            if (verToken) {
              var vf = modFindVersionFile(versions, verToken);
              if (vf) { verCount++; verHit = { version: vf.version, file: vf.file, projectId: pid }; }
            }
            nextHit();
          });
        }
        nextHit();
      });
    }
    nextQuery();
  }

  function installBundle(id) {
    id = normalizeKmId(id);
    if (installingRunning()) { toast('Установка уже идёт — дождитесь завершения', 'err'); return; }
    var b = S.bundles[hex12(id)];
    if (!b || !b.build) { toast('Сначала запросите сборку', 'err'); return; }
    var mods = Array.isArray(b.build.mods) ? b.build.mods : (Array.isArray(b.mods) ? b.mods : []);
    if (!mods.length && (Number(b.build.modsCount) || 0) > 0) {
      // Кэш сборки мог сохраниться до обновления ПК, когда список файлов ещё не передавался.
      installState = { id: id, total: 0, done: 0, added: [], failed: [], unresolved: [], text: 'Обновление сборки с ПК…', running: true };
      refreshView();
      requestBuild(id, function (res) {
        installState = null;
        refreshView();
        if (res && res.ok) installBundle(id);
        else {
          installState = { id: id, total: 0, done: 0, added: [], failed: [], unresolved: [], text: 'Не удалось обновить сборку', running: false };
          refreshView();
        }
      });
      return;
    }
    if (!mods.length) { toast('В этой сборке нет модов для установки', 'err'); return; }
    var hashes = [], i;
    for (i = 0; i < mods.length; i++) if (mods[i] && mods[i].sha1) hashes.push(String(mods[i].sha1).toLowerCase());
    var state0 = { id: id, total: 0, done: 0, added: [], failed: [], unresolved: [], text: 'Поиск модов на Modrinth…', running: true };
    installState = state0;
    refreshView();
    function finish(text, kind, toastText) {
      state0.running = false;
      state0.text = text;
      toast(toastText || text, kind);
      refreshView();
    }
    if (!hashes.length) {
      state0.unresolved = mods.map(function (m) { return m.file || m.sha1 || '?'; });
      finish('Не удалось установить: у модов нет SHA-1', 'err', 'Не удалось установить моды: в сборке нет хешей файлов');
      return;
    }
    var loader = modLoaderKey(b.build.loader);
    var mc = String(b.build.mc || '');
    httpAsync('POST', 'https://api.modrinth.com/v2/version_files', JSON.stringify({ hashes: hashes, algorithm: 'sha1' }), 'application/json', 20, function (res) {
      if (!(res && res.ok && res.status >= 200 && res.status < 300)) {
        finish('Modrinth недоступен: ' + ((res && res.error) || 'нет сети'), 'err');
        return;
      }
      var map = null;
      try { map = JSON.parse(res.body); } catch (e) { map = null; }
      if (!map || typeof map !== 'object') { finish('Некорректный ответ Modrinth', 'err'); return; }
      var targets = [], targetKeys = {}, nextDownload = 0, unmatched = [];
      var seenProjects = {}, installedProjects = {}, depQueue = [], cache = {};
      function enqueueTarget(t) {
        if (!t || !t.url) return false;
        var key = String(t.url) + '|' + String(t.sha1 || '') + '|' + String(t.name || '');
        if (targetKeys[key]) return false;
        targetKeys[key] = true;
        targets.push(t);
        state0.total = targets.length;
        return true;
      }
      function addProjectDeps(v, pid) {
        if (pid) { seenProjects[pid] = true; installedProjects[pid] = true; }
        modCollectDeps(v, seenProjects, depQueue);
      }
      for (i = 0; i < mods.length; i++) {
        var m = mods[i] || {};
        var sha = String(m.sha1 || '').toLowerCase();
        var v = sha ? map[sha] : null;
        if (!v || !v.files || !v.files.length) { unmatched.push(m.file || sha || '?'); continue; }
        var file = null, j;
        for (j = 0; j < v.files.length; j++) {
          var ff = v.files[j];
          if (ff && ff.hashes && String(ff.hashes.sha1 || '').toLowerCase() === sha) { file = ff; break; }
        }
        if (!file) file = v.files[0];
        var t = modTargetFromFile(file, m.file || (file && file.filename) || (sha + '.jar'), v.project_id || '');
        if (!t) { state0.unresolved.push(m.file || sha); continue; }
        enqueueTarget(t);
        addProjectDeps(v, v.project_id ? String(v.project_id) : '');
      }
      function downloadPending(cb) {
        if (nextDownload >= targets.length) { cb(); return; }
        state0.total = targets.length;
        state0.text = 'Скачивание модов: ' + state0.done + ' / ' + state0.total;
        refreshView();
        var t = targets[nextDownload];
        installJarAsync(t.name, t.url, t.sha1, function (jr) {
          if (jr && jr.ok) state0.added.push(jr.file || t.name);
          else state0.failed.push(t.name + (jr && jr.error ? ' (' + jr.error + ')' : ''));
          nextDownload++;
          state0.done = nextDownload;
          state0.total = targets.length;
          state0.text = 'Скачивание модов: ' + state0.done + ' / ' + state0.total;
          refreshView();
          downloadPending(cb);
        });
      }
      function finishSummary() {
        state0.total = targets.length;
        state0.done = nextDownload;
        var summary = 'Готово: установлено ' + state0.added.length + ', ошибок ' + state0.failed.length + ', не найдено ' + state0.unresolved.length;
        var text = summary;
        if (state0.unresolved.length) {
          var names = state0.unresolved.slice(0, 4).map(function (n) { return String(n).replace(/\.jar$/i, ''); });
          text += ': ' + names.join(', ') + (state0.unresolved.length > 4 ? '…' : '');
        }
        if (!targets.length) finish('Не найдено подходящих файлов на Modrinth', 'err');
        else finish(text, state0.added.length ? 'ok' : 'err', summary);
      }
      function processDeps(depth, cb) {
        if (depth >= 12) { cb(); return; }
        var pid = '';
        while (depQueue.length) {
          var cand = depQueue.shift();
          if (cand && !installedProjects[cand]) { pid = String(cand); break; }
        }
        if (!pid) { cb(); return; }
        state0.text = 'Установка зависимостей…';
        refreshView();
        modrinthProjectVersions(pid, loader, mc, cache, function (versions) {
          if (versions && versions.length) {
            var pick = versions[0] || {};
            for (var vi = 0; vi < versions.length; vi++) {
              var vv = versions[vi] || {}, vfiles = vv.files || [], matched = false;
              for (var vf = 0; vf < vfiles.length; vf++) {
                var bn = String((vfiles[vf] && vfiles[vf].filename) || '').toLowerCase();
                if (!bn) continue;
                for (var ui = 0; ui < unmatched.length; ui++) {
                  var un = String(unmatched[ui] || '').split('/').pop().toLowerCase();
                  if (un === bn) { matched = true; break; }
                }
                if (matched) break;
              }
              if (matched) { pick = vv; break; }
            }
            var v = pick, files = v.files || [], f = null, z;
            for (z = 0; z < files.length; z++) if (files[z] && files[z].primary) { f = files[z]; break; }
            if (!f) f = files[0];
            var t3 = modTargetFromFile(f, f && f.filename, pid);
            if (t3) {
              enqueueTarget(t3);
              addProjectDeps(v, pid);
            }
          }
          processDeps(depth + 1, cb);
        });
      }
      function resolveUnmatched(pos) {
        if (pos >= unmatched.length) { finishSummary(); return; }
        state0.text = 'Поиск и установка модов: ' + (pos + 1) + ' / ' + unmatched.length;
        refreshView();
        var fname = unmatched[pos];
        modResolveBySearch(fname, loader, mc, cache, function (found) {
          if (found && found.file) {
            var t2 = modTargetFromFile(found.file, found.file.filename || fname, found.projectId);
            if (t2) {
              var fpid = found.projectId ? String(found.projectId) : '';
              if (!(fpid && installedProjects[fpid])) {
                enqueueTarget(t2);
                addProjectDeps(found.version, fpid);
              }
            } else {
              state0.unresolved.push(fname);
            }
          } else {
            state0.unresolved.push(fname);
          }
          processDeps(0, function () {
            downloadPending(function () { resolveUnmatched(pos + 1); });
          });
        });
      }
      processDeps(0, function () {
        downloadPending(function () { resolveUnmatched(0); });
      });
    });
  }
  function installingRunning() { return !!(installState && installState.running); }

  // ---- groups ----
  function createGroup(name) {
    name = String(name || '').replace(/^\s+|\s+$/g, '').slice(0, 48);
    if (!name) { toast('Введите название группы', 'err'); return; }
    if (!S.account.linked) { toast('Сначала войдите в Kotomarh-аккаунт', 'err'); return; }
    var gid = 'g' + (randomHex(6) || (now() + '').slice(-12));
    var token = randomHex(12) || randomHex(16);
    var g = {
      id: gid, name: name, ownerId: myId(), ownerNick: myNick(), token: token, createdAt: now(),
      members: [{ id: myId(), nick: myNick() }], messages: [], worlds: [], hosts: {}, unread: 0
    };
    S.groups[gid] = g;
    saveState();
    scheduleSyncPublish(900);
    closeOverlay();
    activeGroup = gid;
    overlay = { type: 'group', id: gid };
    renderOverlay();
  }
  function inviteFriendToGroup(gid, friendId) {
    var g = S.groups[gid];
    var f = friendById(friendId);
    if (!g || !f) return;
    publish(inboxTopic(f.id), {
      t: 'grp-invite', from: { id: myId(), nick: myNick() }, at: now(),
      group: { id: g.id, name: g.name, token: g.token, ownerId: g.ownerId, ownerNick: g.ownerNick, members: g.members }
    }, function (r) {
      if (r && r.ok) toast('Приглашение отправлено: ' + f.nick, 'ok');
      else toast('Не удалось отправить приглашение: ' + ((r && r.error) || 'нет сети'), 'err');
    });
  }
  function acceptInvite(gid) {
    var inv = null, i;
    for (i = 0; i < S.invites.length; i++) if (S.invites[i].gid === gid) { inv = S.invites[i]; break; }
    if (!inv) return;
    var me = myId(), members = [];
    var src = inv.members || [];
    for (i = 0; i < src.length; i++) if (src[i] && src[i].id) members.push({ id: normalizeKmId(src[i].id) || src[i].id, nick: src[i].nick || '' });
    var hasMe = false;
    for (i = 0; i < members.length; i++) if (members[i].id === me) hasMe = true;
    if (!hasMe) members.push({ id: me, nick: myNick() });
    var g = {
      id: inv.gid, name: inv.name || 'Группа', ownerId: normalizeKmId(inv.ownerId) || inv.ownerId, ownerNick: inv.ownerNick || inv.fromNick || '',
      token: inv.token, createdAt: now(), members: members, messages: [], worlds: [], hosts: {}, unread: 0
    };
    S.groups[g.id] = g;
    S.invites = S.invites.filter(function (x) { return x.gid !== g.id; });
    saveState();
    scheduleSyncPublish(900);
    var topic = groupTopic(g.id);
    publish(topic, { t: 'grp-join', gid: g.id, from: { id: me, nick: myNick() }, at: now() });
    publish(topic, { t: 'grp-sync', gid: g.id, name: g.name, ownerId: g.ownerId, ownerNick: g.ownerNick, members: g.members, from: { id: me, nick: myNick() }, at: now() });
    lastPollReq = 0;
    pollAll(true);
    refreshView();
    toast('Вы вступили в группу «' + g.name + '»', 'ok');
  }
  function declineInvite(gid) {
    S.invites = S.invites.filter(function (x) { return x.gid !== gid; });
    saveState();
    refreshView();
  }
  function openGroup(gid) {
    if (!S.groups[gid]) return;
    activeGroup = gid;
    S.groups[gid].unread = 0;
    saveState();
    overlay = { type: 'group', id: gid };
    renderOverlay();
  }
  function leaveGroup(gid) {
    var g = S.groups[gid];
    if (!g) return;
    publish(groupTopic(gid), { t: 'grp-leave', gid: gid, from: { id: myId(), nick: myNick() }, at: now() });
    delete S.groups[gid];
    saveState();
    closeOverlay();
    refreshView();
    toast('Вы вышли из группы', 'ok');
  }
  function sendGroupMessage() {
    var inp = document.getElementById('socGroupInput');
    var text = String(inp ? inp.value : '').replace(/^\s+|\s+$/g, '');
    if (!text) return;
    var g = S.groups[activeGroup];
    if (!g) return;
    text = text.slice(0, 1500);
    var mid = 'm' + (randomHex(8) || (now() + ''));
    g.messages.push({ mid: mid, fromId: myId(), nick: myNick(), text: text, at: now() });
    if (g.messages.length > 400) g.messages.splice(0, g.messages.length - 400);
    inp.value = '';
    saveState();
    renderOverlay();
    publish(groupTopic(g.id), { t: 'grp-msg', gid: g.id, mid: mid, from: { id: myId(), nick: myNick() }, text: text, at: now() }, function (r) {
      if (r && !r.ok) toast('Не отправлено: ' + (r.error || 'нет сети'), 'err');
    });
  }
  function handleInboxInvite(p, fromId, fromNick) {
    var gr = p.group || {};
    var gid = String(gr.id || '');
    if (!/^g[0-9a-f]{12}$/.test(gid)) return;
    if (!/^[0-9a-f]{8,48}$/.test(String(gr.token || ''))) return;
    if (S.groups[gid]) return;
    var i;
    for (i = 0; i < S.invites.length; i++) if (S.invites[i].gid === gid) return;
    var members = [];
    if (Array.isArray(gr.members)) {
      for (i = 0; i < gr.members.length; i++) {
        if (gr.members[i] && gr.members[i].id) members.push({ id: normalizeKmId(gr.members[i].id) || gr.members[i].id, nick: gr.members[i].nick || '' });
      }
    }
    S.invites.push({
      gid: gid, name: String(gr.name || 'Группа').slice(0, 48), fromId: fromId, fromNick: fromNick,
      at: p.at || now(), token: String(gr.token), ownerId: normalizeKmId(gr.ownerId) || gr.ownerId || fromId,
      ownerNick: gr.ownerNick || fromNick, members: members
    });
    saveState();
    toast('Приглашение в группу «' + (gr.name || 'Группа') + '» от ' + fromNick, 'ok');
    refreshView();
  }
  function handleGroupEvent(ev) {
    if (seenHas(ev.id)) return;
    markSeen(ev.id);
    var gid = topicToGid(ev.topic);
    if (!gid) return;
    var g = S.groups[gid];
    if (!g) return;
    var p = parsePayload(ev);
    if (!p) return;
    var fromId = normalizeKmId(p.from && p.from.id);
    var fromNick = (p.from && p.from.nick) || fromId;
    if (p.t === 'grp-msg') {
      var mid = String(p.mid || '');
      for (var i = 0; i < g.messages.length; i++) if (g.messages[i].mid === mid) return;
      g.messages.push({ mid: mid, fromId: fromId, nick: fromNick, text: String(p.text == null ? '' : p.text).slice(0, 1500), at: p.at || now() });
      if (g.messages.length > 400) g.messages.splice(0, g.messages.length - 400);
      if (fromId !== myId() && !(overlay && overlay.type === 'group' && overlay.id === gid)) {
        g.unread = (g.unread || 0) + 1;
      }
    } else if (p.t === 'grp-sync') {
      if (Array.isArray(p.members)) {
        for (var j = 0; j < p.members.length; j++) {
          var mm = p.members[j];
          if (!mm || !mm.id) continue;
          var mid2 = normalizeKmId(mm.id) || mm.id;
          var found = false;
          for (var k = 0; k < g.members.length; k++) if ((normalizeKmId(g.members[k].id) || g.members[k].id) === mid2) { found = true; if (mm.nick) g.members[k].nick = mm.nick; break; }
          if (!found) g.members.push({ id: mid2, nick: mm.nick || '' });
        }
      }
      if (p.name && fromId && normalizeKmId(p.ownerId) === fromId) g.name = String(p.name).slice(0, 48);
      if (p.ownerNick) g.ownerNick = String(p.ownerNick).slice(0, 32);
    } else if (p.t === 'grp-join') {
      if (fromId) {
        var exists = false;
        for (var m = 0; m < g.members.length; m++) if (normalizeKmId(g.members[m].id) === fromId) exists = true;
        if (!exists) g.members.push({ id: fromId, nick: fromNick || '' });
        if (!(overlay && overlay.type === 'group' && overlay.id === gid)) {
          var s = false;
          for (var s2 = 0; s2 < g.members.length; s2++) if (normalizeKmId(g.members[s2].id) === fromId) s = true;
          if (s && fromId !== myId()) {
            g.members = g.members.map(function (x) { if (normalizeKmId(x.id) === fromId && !x.nick) x.nick = fromNick; return x; });
          }
        }
      }
    } else if (p.t === 'grp-leave') {
      var leaveId = normalizeKmId(p.byId || (p.from && p.from.id));
      if (leaveId) g.members = g.members.filter(function (x) { return normalizeKmId(x.id) !== leaveId; });
    } else if (p.t === 'grp-world' && p.world) {
      var w = p.world;
      if (w && /^w[0-9a-f]{8}$/.test(String(w.id || ''))) {
        var copy = {}; for (var key in w) if (w.hasOwnProperty(key)) copy[key] = w[key];
        if (fromId) g.hosts[fromId] = { port: copy.port || 0, at: now() };
        var repl = false;
        for (var wi = 0; wi < g.worlds.length; wi++) if (g.worlds[wi].id === copy.id) { g.worlds[wi] = copy; repl = true; break; }
        if (!repl) g.worlds.push(copy);
      }
    } else if (p.t === 'grp-play') {
      var wid = p.wid || (p.world && p.world.id);
      if (wid) {
        for (var wj = 0; wj < g.worlds.length; wj++) {
          if (g.worlds[wj].id === wid) {
            g.worlds[wj].play = { byId: fromId, byNick: fromNick, at: p.at || now() };
            if (p.port) g.worlds[wj].port = p.port;
          }
        }
      }
      if (fromId && p.port) g.hosts[fromId] = { port: p.port, at: now() };
    }
    saveState();
    refreshView();
  }
  function hostAddresses(ownerId, port) {
    var f = friendById(ownerId);
    var out = [];
    port = Number(port) || 0;
    if (!f || !port) return out;
    var ips = [];
    if (f.radminIp) ips.push(f.radminIp);
    if (f.lanIp) ips.push(f.lanIp);
    if (f.publicIp) ips.push(f.publicIp);
    for (var i = 0; i < ips.length; i++) {
      var a = String(ips[i]).replace(/^\s+|\s+$/g, '');
      if (a && out.indexOf(a + ':' + port) < 0) out.push(a + ':' + port);
    }
    return out;
  }

  // ---- CSS & rendering ----
  function ensureStyle() {
    if (document.getElementById('socialStyle')) return;
    var st = document.createElement('style');
    st.id = 'socialStyle';
    st.textContent =
      '.soc-card{margin-top:12px}' +
      '.soc-sub{color:var(--muted);font-size:12px;line-height:1.45;margin:4px 0 8px}' +
      '.soc-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}' +
      '.soc-item{display:flex;gap:10px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:12px;background:rgba(148,163,184,.04)}' +
      '.soc-item .grow{flex:1;min-width:0}' +
      '.soc-ava{width:38px;height:38px;flex:0 0 38px;border-radius:50%;background:linear-gradient(135deg,#a3e635,#4ade80);display:flex;align-items:center;justify-content:center;color:#0b0f14;font-weight:800;font-size:15px}' +
      '.soc-name{font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.soc-id{font-size:11px;color:var(--muted);font-family:monospace}' +
      '.soc-muted{color:var(--muted);font-size:12px;line-height:1.4}' +
      '.soc-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}' +
      '.soc-chip{font-size:10.5px;padding:2px 7px;border-radius:99px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}' +
      '.soc-chip.on{color:#4ade80;border-color:rgba(74,222,128,.45)}' +
      '.soc-chip.warn{color:#fbbf24;border-color:rgba(251,191,36,.45)}' +
      '.soc-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}' +
      '.soc-overlay{position:fixed;left:0;top:0;right:0;bottom:0;z-index:120;background:rgba(3,7,12,.72);display:flex;align-items:flex-end;justify-content:center}' +
      '@media(min-width:600px){.soc-overlay{align-items:center;padding:20px}}' +
      '.soc-modal{width:100%;max-width:540px;max-height:88vh;display:flex;flex-direction:column;background:#111823;border:1px solid var(--line);border-radius:18px 18px 0 0;box-shadow:0 20px 60px rgba(0,0,0,.55);overflow:hidden}' +
      '@media(min-width:600px){.soc-modal{border-radius:18px}}' +
      '.soc-mhead{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line)}' +
      '.soc-mhead h3{margin:0;font-size:16px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.soc-mbody{flex:1;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}' +
      '.soc-mfoot{padding:10px 12px;border-top:1px solid var(--line);display:flex;gap:8px;align-items:center}' +
      '.soc-mfoot .input{flex:1;min-width:0}' +
      '.soc-msgs{display:flex;flex-direction:column;gap:8px}' +
      '.soc-msg{max-width:84%;padding:7px 10px;border-radius:12px;background:rgba(148,163,184,.1);align-self:flex-start;word-break:break-word;font-size:13.5px;line-height:1.35}' +
      '.soc-msg.me{align-self:flex-end;background:rgba(163,230,53,.14);border:1px solid rgba(163,230,53,.22)}' +
      '.soc-msg .who{font-size:10.5px;color:var(--muted);margin-bottom:2px}' +
      '.soc-msg .tm{font-size:10px;color:var(--muted);margin-left:6px}' +
      '.soc-box{border:1px solid var(--line);border-radius:12px;padding:10px;background:rgba(148,163,184,.04)}' +
      '.soc-addr{display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap}' +
      '.soc-addr code{font-size:12px;padding:3px 6px;background:rgba(0,0,0,.3);border-radius:6px}' +
      '.soc-link{color:#a3e635;text-decoration:none}' +
      '.soc-hr{height:1px;background:var(--line);margin:10px 0}';
    document.head.appendChild(st);
  }
  function btn(label, act, attrs, cls) {
    return '<button type="button" class="btn ' + (cls || '') + '" data-sact="' + act + '"' + (attrs || '') + '>' + label + '</button>';
  }
  function chip(text, cls) { return '<span class="soc-chip ' + (cls || '') + '">' + esc(text) + '</span>'; }
  function fmtTime(at) {
    try {
      var d = new Date(at || Date.now());
      var h = String(d.getHours()), m = String(d.getMinutes());
      if (h.length < 2) h = '0' + h; if (m.length < 2) m = '0' + m;
      return h + ':' + m;
    } catch (e) { return ''; }
  }
  function buildChips(b, playing) {
    if (!b) return '';
    var out = '';
    if (playing) out += chip(playing, 'on');
    if (b.mc) out += chip('MC ' + b.mc);
    if (b.loader) out += chip(b.loader + (b.loaderVersion ? ' ' + b.loaderVersion : ''));
    if (b.modsCount) out += chip(b.modsCount + ' мод.');
    return out;
  }
  function accountCardHtml() {
    var me = S.account;
    if (!me || !me.linked) {
      return '<section class="card soc-card"><div class="card-title">' + icon('user') + 'Kotomarh-аккаунт</div>' +
        '<div class="soc-sub">Если у вас уже есть KM-ID на ПК, создавать аккаунт заново не нужно: нажмите «Сканировать QR с ПК» (на ПК: «Друзья» → «Показать QR для телефона») или введите тот же логин и пароль, который сохранили на ПК — телефон подключится к вашему KM-ID. Если ПК ещё не настроен, эти логин и пароль создадут новый KM-ID. При сканировании QR с ПК также автоматически создаётся офлайн-аккаунт Minecraft с ником из QR (если ник подходит: 3–16 символов, латиница, цифры и «_»).</div>' +
        '<div class="field"><span>Логин</span><input class="input" id="socLogin" autocomplete="off" placeholder="латиница, 3–32 символа"></div>' +
        '<div class="field"><span>Пароль</span><input class="input" id="socPass" type="password" autocomplete="off" placeholder="4–64 символа"></div>' +
        '<div class="field"><span>Ник (необязательно)</span><input class="input" id="socNick" autocomplete="off" placeholder="как показывать друзьям"></div>' +
        '<div class="soc-actions">' + btn(icon('user') + 'Войти', 'acc-login', '', 'primary') + btn(icon('upload') + 'Сканировать QR с ПК', 'acc-scan') + '</div></section>';
    }
    var id = normalizeKmId(me.id);
    return '<section class="card soc-card"><div class="card-title">' + icon('user') + 'Kotomarh-аккаунт</div>' +
      '<div class="soc-name">' + esc(me.nick || me.login) + '</div>' +
      '<div class="soc-id">' + esc(id) + ' · логин: ' + esc(me.login) + '</div>' +
      '<div class="soc-sub">Вход с телефона подключён. Друзья добавляют вас по KM-ID; на ПК и Android с тем же логином и паролем — один и тот же KM-ID.</div>' +
      '<div class="field"><span>О себе</span><input class="input" id="socBio" maxlength="140" placeholder="коротко о себе" value="' + esc(S.bio || '') + '"></div>' +
      '<div class="soc-actions">' + btn('Сохранить био', 'bio-save') + btn('Скопировать ID', 'acc-copy-id') + btn('QR с ПК', 'acc-scan') + btn('Выйти', 'acc-logout') + '</div></section>';
  }
  function ownBundleHtml() {
    var me = myId();
    if (!me) return '';
    var b = S.bundles[hex12(me)];
    var h = '<section class="card soc-card"><div class="card-title">' + icon('cube') + 'Моя сборка и моды</div>' +
      '<div class="soc-sub">Текущий профиль на телефоне: ' + esc(ownBuild().buildName || '—') + (ownBuild().mc ? ' · MC ' + esc(ownBuild().mc) : '') + (ownBuild().loader ? ' · ' + esc(ownBuild().loader) : '') + '.</div>' +
      '<div class="soc-sub">Свою сборку с ПК можно скачать на телефон: ПК должен быть запущен с тем же Kotomarh-аккаунтом и открытой страницей «Друзья». Android не раздаёт сервер и мир, но может скачать сборку и моды.</div>' +
      '<div class="soc-actions">' + btn(icon('download') + 'Запросить мою сборку с ПК', 'own-build-request', '', 'primary') + '</div>';
    if (b && b.build) {
      var bc = b.build;
      var bmods = Array.isArray(bc.mods) ? bc.mods : (Array.isArray(b.mods) ? b.mods : []);
      var staleBundle = !bmods.length && (Number(bc.modsCount) || 0) > 0;
      h += '<div class="soc-box" style="margin-top:10px"><div class="soc-name">' + esc(bc.buildName || 'Сборка с ПК') + '</div><div class="soc-chips">' + buildChips(bc, '') + '</div>' +
        '<div class="soc-muted" style="margin-top:6px">Модов в сборке: ' + esc(bmods.length || bc.modsCount || 0) + ' · получено ' + esc(fmtTime(b.at)) + '</div>' +
        (staleBundle ? '<div class="soc-muted" style="margin-top:4px">Список файлов не загружен — при установке сборка автоматически обновится с ПК.</div>' : '') +
        '<div class="soc-actions">' + btn(icon('download') + (staleBundle ? 'Обновить и установить моды' : 'Установить моды из сборки'), 'bundle-install', ' data-id="' + esc(me) + '"', 'primary') + '</div></div>';
    }
    if (installState && installState.id === me) h += '<div class="soc-muted" style="margin-top:8px">' + esc(installState.text || 'Установка…') + '</div>';
    h += '</section>';
    return h;
  }
  function friendItemHtml(f) {
    var id = normalizeKmId(f.id);
    var on = isOnline(f);
    var srv = f.server || {};
    var chips = chip(on ? 'в сети' : 'не в сети', on ? 'on' : '');
    if (f.build && f.build.mc) chips += chip('MC ' + f.build.mc + (f.build.loader ? ' · ' + f.build.loader : ''));
    if (srv.running && srv.port) chips += chip('сервер: ' + (srv.world || 'мир') + ' · ' + srv.port, 'on');
    var un = S.unread[hex12(id)] || 0;
    return '<div class="soc-item"><div class="soc-ava">' + esc(String(f.nick || '?').charAt(0).toUpperCase()) + '</div>' +
      '<div class="grow"><div class="soc-name">' + esc(f.nick || id) + '</div><div class="soc-id">' + esc(id) + '</div>' +
      '<div class="soc-chips">' + chips + '</div></div>' +
      '<div style="display:flex;flex-direction:column;gap:5px">' +
      '<button type="button" class="btn small" data-sact="friend-chat" data-id="' + esc(id) + '">Чат' + (un ? ' (' + un + ')' : '') + '</button>' +
      '<button type="button" class="btn small ghost" data-sact="friend-open" data-id="' + esc(id) + '">Профиль</button>' +
      '</div></div>';
  }
  function renderFriends(view) {
    var h = UI().pageHead ? UI().pageHead('Друзья', 'Kotomarh-аккаунт, друзья, чаты и сборки') : '<div class="page-head"><h1>Друзья</h1></div>';
    h += accountCardHtml();
    if (blockedActive()) h += '<section class="card soc-card"><div class="soc-sub">' + esc(ntfyErrorText(null)) + '</div></section>';
    if (S.account.linked) {
      h += ownBundleHtml();
      h += '<section class="card soc-card"><div class="card-title">' + icon('user') + 'Добавить друга</div>' +
        '<div class="soc-sub">Попросите друга открыть «Друзья» и скопировать свой KM-ID.</div>' +
        '<div class="field"><span>KM-ID друга</span><input class="input" id="socFriendId" autocomplete="off" placeholder="KM-XXXX-XXXX-XXXX"></div>' +
        '<div class="soc-actions">' + btn(icon('plus') + 'Добавить', 'friend-add', '', 'primary') + btn(icon('refresh') + 'Обновить', 'refresh') + '</div></section>';
      h += '<section class="card soc-card"><div class="card-title">' + icon('user') + 'Мои друзья' + (S.friends.length ? ' (' + S.friends.length + ')' : '') + '</div>';
      if (!S.friends.length) h += '<div class="soc-sub">Пока нет друзей. Добавьте друга по KM-ID — после взаимного hello он появится в списке, и можно будет писать в чат и запрашивать его сборку.</div>';
      else {
        h += '<div class="soc-list">';
        var sorted = S.friends.slice().sort(function (a, b) { return (isOnline(b) ? 1 : 0) - (isOnline(a) ? 1 : 0); });
        for (var i = 0; i < sorted.length; i++) h += friendItemHtml(sorted[i]);
        h += '</div>';
      }
      h += '</section>';
    }
    h += '<div class="note" style="margin-top:12px">' + icon('info') + '<div>Друзья и группы работают через общий релей ntfy.sh. На Android нельзя запустить сервер или раздать мир — но можно переписываться, скачивать свою и дружеские сборки и копировать адреса миров/серверов друзей для подключения.</div></div>';
    view.innerHTML = h;
  }
  function inviteItemHtml(inv) {
    return '<div class="soc-item"><div class="soc-ava">' + esc(String(inv.name || 'Г').charAt(0).toUpperCase()) + '</div>' +
      '<div class="grow"><div class="soc-name">' + esc(inv.name) + '</div><div class="soc-muted">от ' + esc(inv.fromNick || inv.fromId) + '</div></div>' +
      '<div style="display:flex;flex-direction:column;gap:5px"><button type="button" class="btn small primary" data-sact="group-accept" data-gid="' + esc(inv.gid) + '">Принять</button>' +
      '<button type="button" class="btn small ghost" data-sact="group-decline" data-gid="' + esc(inv.gid) + '">Отклонить</button></div></div>';
  }
  function renderGroups(view) {
    var h = UI().pageHead ? UI().pageHead('Группы', 'Общие чаты и миры друзей') : '<div class="page-head"><h1>Группы</h1></div>';
    if (!S.account.linked) {
      h += '<section class="card soc-card"><div class="card-title">' + icon('layers') + 'Нужен Kotomarh-аккаунт</div><div class="soc-sub">Войдите по логину и паролю или отсканируйте QR с ПК на странице «Друзья».</div><div class="soc-actions">' + btn('Перейти в Друзья', 'go-friends', '', 'primary') + '</div></section>';
      view.innerHTML = h;
      return;
    }
    h += '<section class="card soc-card"><div class="card-title">' + icon('layers') + 'Группы</div>' +
      '<div class="soc-sub">Создавайте группы, приглашайте друзей, общайтесь в общем чате и смотрите общие миры. Запуск сервера и раздача мира на Android недоступны — только просмотр и копирование адреса.</div>' +
      '<div class="soc-actions">' + btn(icon('plus') + 'Создать группу', 'group-create', '', 'primary') + btn(icon('refresh') + 'Обновить', 'refresh') + '</div></section>';
    if (S.invites.length) {
      h += '<section class="card soc-card"><div class="card-title">' + icon('user') + 'Приглашения</div><div class="soc-list">';
      for (var i = 0; i < S.invites.length; i++) h += inviteItemHtml(S.invites[i]);
      h += '</div></section>';
    }
    var gids = [], k;
    for (k in S.groups) if (S.groups.hasOwnProperty(k)) gids.push(k);
    h += '<section class="card soc-card"><div class="card-title">' + icon('layers') + 'Мои группы' + (gids.length ? ' (' + gids.length + ')' : '') + '</div>';
    if (!gids.length) h += '<div class="soc-sub">Пока нет групп. Создайте группу и пригласите в неё друзей.</div>';
    else {
      h += '<div class="soc-list">';
      for (var j = 0; j < gids.length; j++) {
        var g = S.groups[gids[j]];
        h += '<div class="soc-item" data-sact="group-open" data-gid="' + esc(g.id) + '"><div class="soc-ava">' + esc(String(g.name || 'Г').charAt(0).toUpperCase()) + '</div>' +
          '<div class="grow"><div class="soc-name">' + esc(g.name) + '</div><div class="soc-muted">' + esc((g.members || []).length) + ' участн. · ' + esc((g.worlds || []).length) + ' миров' + (g.unread ? ' · новых сообщений: ' + g.unread : '') + '</div></div>' +
          '<div class="soc-muted">›</div></div>';
      }
      h += '</div>';
    }
    h += '</section>';
    h += '<div class="note" style="margin-top:12px">' + icon('alert') + '<div>Android-версия не может запустить сервер и раздавать свой мир (как и PC-версия — только через расшаренный мир на ПК). Зато можно зайти в группу, писать друзьям и скопировать адрес мира или сервера, чтобы подключиться в Minecraft.</div></div>';
    view.innerHTML = h;
  }

  // ---- overlays ----
  function closeOverlay() {
    overlay = null;
    activeChat = ''; activeGroup = '';
    var el = document.getElementById('socialOverlay');
    if (el && el.parentNode) el.parentNode.removeChild(el);
    if (pageName && document.getElementById('view')) refreshView();
  }
  function overlayTyping() {
    var el = document.getElementById('socialOverlay');
    if (!el) return false;
    var ae = document.activeElement;
    return !!(ae && el.contains(ae) && /INPUT|TEXTAREA/.test(ae.tagName));
  }
  function renderOverlay() {
    if (!overlay) return;
    var el = document.getElementById('socialOverlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'socialOverlay';
      el.className = 'soc-overlay';
      document.body.appendChild(el);
    }
    var html = '';
    if (overlay.type === 'chat') html = chatOverlayHtml(overlay.id);
    else if (overlay.type === 'friend') html = friendOverlayHtml(overlay.id);
    else if (overlay.type === 'group') html = groupOverlayHtml(overlay.id);
    else if (overlay.type === 'group-create') html = groupCreateHtml();
    else if (overlay.type === 'group-invite') html = groupInviteHtml(overlay.id);
    else if (overlay.type === 'group-accept') html = groupAcceptHtml(overlay.id);
    el.innerHTML = html;
    var body = el.querySelector('.soc-mbody');
    if (body) body.scrollTop = body.scrollHeight;
  }
  function modalWrap(title, bodyHtml, footHtml) {
    return '<div class="soc-modal"><div class="soc-mhead"><h3>' + title + '</h3><button type="button" class="btn small ghost" data-sact="overlay-close">Закрыть</button></div>' +
      '<div class="soc-mbody">' + bodyHtml + '</div>' + (footHtml ? '<div class="soc-mfoot">' + footHtml + '</div>' : '') + '</div>';
  }
  function chatOverlayHtml(id) {
    id = normalizeKmId(id);
    var f = friendById(id) || { id: id, nick: id };
    var arr = chatMessages(id);
    var h = '<div class="soc-msgs">';
    if (!arr.length) h += '<div class="soc-muted">Сообщений пока нет. Напишите первым — друг увидит сообщение, когда откроет Kotomarh Launcher.</div>';
    for (var i = 0; i < arr.length; i++) {
      var m = arr[i];
      h += '<div class="soc-msg' + (m.from === 'me' ? ' me' : '') + '">' + (m.from === 'me' ? '' : '<div class="who">' + esc(f.nick) + '</div>') + esc(m.text) + '<span class="tm">' + esc(fmtTime(m.at)) + '</span></div>';
    }
    h += '</div>';
    return modalWrap(icon('chat') + ' ' + esc(f.nick || id), h,
      '<input class="input" id="socChatInput" placeholder="Сообщение…" autocomplete="off"><button type="button" class="btn primary small" data-sact="chat-send">Отправить</button>');
  }
  function serverBlockHtml(f, id) {
    var srv = f.server || {};
    var h = '';
    if (srv.running && srv.port) {
      var addrs = hostAddresses(id, srv.port);
      h += '<div class="soc-box"><div class="soc-name">Сервер друга запущен</div><div class="soc-muted">Мир: ' + esc(srv.world || '—') + ' · порт ' + esc(srv.port) + '</div>';
      if (addrs.length) {
        for (var i = 0; i < addrs.length; i++) h += '<div class="soc-addr"><code>' + esc(addrs[i]) + '</code><button type="button" class="btn small ghost" data-sact="copy-addr" data-text="' + esc(addrs[i]) + '">Копировать</button></div>';
      } else {
        h += '<div class="soc-muted" style="margin-top:6px">Адрес появится, когда друг опубликует IP (Radmin/LAN/публичный). Порт: ' + esc(srv.port) + '</div>';
      }
      h += '</div>';
    }
    return h;
  }
  function friendOverlayHtml(id) {
    id = normalizeKmId(id);
    var f = friendById(id);
    if (!f) return modalWrap('Друг', '<div class="soc-muted">Друг не найден</div>', '');
    var b = f.build || {};
    var h = '<div class="soc-box"><div class="soc-name">' + esc(f.nick || id) + '</div><div class="soc-id">' + esc(id) + '</div>' +
      '<div class="soc-chips">' + chip(isOnline(f) ? 'в сети' : 'не в сети', isOnline(f) ? 'on' : '') + chip('MC ' + (b.mc || '?') + (b.loader ? ' · ' + b.loader : '')) + '</div>' +
      (f.bio ? '<div class="soc-sub" style="margin-top:8px">' + esc(f.bio) + '</div>' : '') + '</div>';
    h += serverBlockHtml(f, id);
    var bundle = S.bundles[hex12(id)];
    h += '<div class="soc-box"><div class="soc-name">Сборка друга</div>';
    if (bundle && bundle.build) {
      var fmods = Array.isArray(bundle.build.mods) ? bundle.build.mods : (Array.isArray(bundle.mods) ? bundle.mods : []);
      var fstale = !fmods.length && (Number(bundle.build.modsCount) || Number(b.modsCount) || 0) > 0;
      h += '<div class="soc-muted">Получена ' + esc(fmtTime(bundle.at)) + ': ' + esc(bundle.build.buildName || '—') + '</div><div class="soc-chips">' + buildChips(bundle.build, '') + '</div>' +
        (fstale ? '<div class="soc-muted" style="margin-top:4px">Список файлов не загружен — при установке сборка запросится заново у друга/ПК.</div>' : '') +
        '<div class="soc-actions">' + btn(icon('download') + (fstale ? 'Обновить и установить моды' : 'Установить моды'), 'bundle-install', ' data-id="' + esc(id) + '"', 'primary') + '</div>';
      if (installState && installState.id === id) h += '<div class="soc-muted" style="margin-top:6px">' + esc(installState.text || '') + '</div>';
    } else {
      h += '<div class="soc-muted">Сборка ещё не получена. Друг должен быть в сети (или запущен его ПК) — запросите сборку, и моды можно будет установить.</div>';
    }
    h += '<div class="soc-actions">' + btn(icon('download') + 'Запросить сборку', 'friend-build-request', ' data-id="' + esc(id) + '"') + '</div></div>';
    return modalWrap(icon('user') + ' ' + esc(f.nick || id), h,
      '<button type="button" class="btn primary" style="flex:1" data-sact="open-chat" data-id="' + esc(id) + '">' + icon('chat') + ' Открыть чат</button>');
  }
  function groupOverlayHtml(gid) {
    var g = S.groups[gid];
    if (!g) return modalWrap('Группа', '<div class="soc-muted">Группа не найдена</div>', '');
    var h = '<div class="soc-box"><div class="soc-chips">';
    for (var i = 0; i < (g.members || []).length; i++) {
      var mm = g.members[i];
      h += chip((mm.nick || mm.id || '?') + (normalizeKmId(mm.id) === myId() ? ' (вы)' : ''));
    }
    h += '</div></div>';
    var worlds = g.worlds || [];
    if (worlds.length) {
      h += '<div class="soc-box"><div class="soc-name">Общие миры</div>';
      for (var w = 0; w < worlds.length; w++) {
        var wo = worlds[w];
        var addrs = hostAddresses(wo.ownerId || g.ownerId, wo.port);
        h += '<div style="margin-top:8px"><div class="soc-name">' + esc(wo.title || wo.worldName || 'Мир') + '</div>' +
          '<div class="soc-muted">от ' + esc(wo.ownerNick || '—') + (wo.build && wo.build.mc ? ' · MC ' + esc(wo.build.mc) + (wo.build.loader ? ' · ' + esc(wo.build.loader) : '') : '') + (wo.port ? ' · порт ' + esc(wo.port) : '') + '</div>';
        if (addrs.length) {
          for (var a = 0; a < addrs.length; a++) h += '<div class="soc-addr"><code>' + esc(addrs[a]) + '</code><button type="button" class="btn small ghost" data-sact="copy-addr" data-text="' + esc(addrs[a]) + '">Копировать</button></div>';
        } else {
          h += '<div class="soc-muted">Адрес пока недоступен: владелец мира должен быть в сети (Radmin/LAN/публичный IP).</div>';
        }
        h += '</div>';
      }
      h += '</div>';
    }
    h += '<div class="soc-box"><div class="soc-name">Чат группы</div><div class="soc-msgs">';
    if (!g.messages.length) h += '<div class="soc-muted">Сообщений пока нет.</div>';
    for (var j = 0; j < g.messages.length; j++) {
      var m = g.messages[j];
      var mine = normalizeKmId(m.fromId) === myId();
      h += '<div class="soc-msg' + (mine ? ' me' : '') + '">' + (mine ? '' : '<div class="who">' + esc(m.nick || m.fromId) + '</div>') + esc(m.text) + '<span class="tm">' + esc(fmtTime(m.at)) + '</span></div>';
    }
    h += '</div></div>';
    h += '<div class="soc-actions">' + btn(icon('user') + 'Пригласить друга', 'group-invite', ' data-gid="' + esc(gid) + '"') + btn('Выйти из группы', 'group-leave', ' data-gid="' + esc(gid) + '"', 'ghost') + '</div>';
    return modalWrap(icon('layers') + ' ' + esc(g.name), h,
      '<input class="input" id="socGroupInput" placeholder="Сообщение в группу…" autocomplete="off"><button type="button" class="btn primary small" data-sact="group-send">Отправить</button>');
  }
  function groupCreateHtml() {
    return modalWrap(icon('plus') + ' Новая группа',
      '<div class="soc-sub">Название группы увидят приглашённые друзья.</div><input class="input" id="socGroupName" maxlength="48" placeholder="Например, «Выходные»">',
      '<button type="button" class="btn primary" style="flex:1" data-sact="group-create-save">Создать</button>');
  }
  function groupInviteHtml(gid) {
    var g = S.groups[gid];
    if (!g) return modalWrap('Пригласить', '<div class="soc-muted">Группа не найдена</div>', '');
    var h = '<div class="soc-list">';
    var has = false;
    for (var i = 0; i < S.friends.length; i++) {
      var f = S.friends[i];
      if (!isOnline(f)) continue;
      has = true;
      h += '<div class="soc-item"><div class="soc-ava">' + esc(String(f.nick || '?').charAt(0).toUpperCase()) + '</div><div class="grow"><div class="soc-name">' + esc(f.nick) + '</div><div class="soc-id">' + esc(normalizeKmId(f.id)) + '</div></div>' +
        '<button type="button" class="btn small primary" data-sact="group-invite-friend" data-gid="' + esc(gid) + '" data-id="' + esc(normalizeKmId(f.id)) + '">Пригласить</button></div>';
    }
    if (!has) h += '<div class="soc-muted">Нет друзей в сети. Приглашать можно и офлайн-друзей — они увидят приглашение при следующем запуске.</div>';
    // show offline friends too
    for (var j = 0; j < S.friends.length; j++) {
      var fo = S.friends[j];
      if (isOnline(fo)) continue;
      h += '<div class="soc-item"><div class="soc-ava">' + esc(String(fo.nick || '?').charAt(0).toUpperCase()) + '</div><div class="grow"><div class="soc-name">' + esc(fo.nick) + '</div><div class="soc-id">' + esc(normalizeKmId(fo.id)) + '</div></div>' +
        '<button type="button" class="btn small" data-sact="group-invite-friend" data-gid="' + esc(gid) + '" data-id="' + esc(normalizeKmId(fo.id)) + '">Пригласить</button></div>';
    }
    if (!S.friends.length) h += '<div class="soc-muted">Сначала добавьте друзей на странице «Друзья».</div>';
    h += '</div>';
    return modalWrap('Пригласить в «' + esc(g.name) + '»', h, '');
  }
  function groupAcceptHtml(gid) {
    var inv = null;
    for (var i = 0; i < S.invites.length; i++) if (S.invites[i].gid === gid) { inv = S.invites[i]; break; }
    if (!inv) return modalWrap('Приглашение', '<div class="soc-muted">Приглашение не найдено</div>', '');
    var members = inv.members || [];
    var names = [];
    for (var j = 0; j < members.length; j++) names.push(members[j].nick || members[j].id);
    return modalWrap('Приглашение в группу',
      '<div class="soc-box"><div class="soc-name">' + esc(inv.name) + '</div><div class="soc-muted">Пригласил: ' + esc(inv.fromNick || inv.fromId) + '</div>' +
      '<div class="soc-muted" style="margin-top:6px">Участники: ' + esc(names.join(', ') || '—') + '</div></div>' +
      '<div class="soc-sub">После вступления вы сможете писать в общий чат, видеть общие миры и копировать адреса для подключения. Запускать сервер на Android нельзя.</div>',
      '<button type="button" class="btn primary" style="flex:1" data-sact="group-accept-do" data-gid="' + esc(gid) + '">Вступить</button><button type="button" class="btn ghost" data-sact="group-decline-do" data-gid="' + esc(gid) + '">Отклонить</button>');
  }

  function setPage(p) {
    if (p === 'friends' || p === 'groups') {
      pageName = p;
      return;
    }
    pageName = '';
    if (overlay) closeOverlay();
    else {
      var el = document.getElementById('socialOverlay');
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
  }

  function refreshView() {
    // The app owns navigation: never redraw social content over another tab (e.g. Accounts).
    var appPage = (window.KotomarhUI && typeof window.KotomarhUI.getPage === 'function')
      ? window.KotomarhUI.getPage() : pageName;
    if (appPage !== 'friends' && appPage !== 'groups') {
      if (pageName || overlay || document.getElementById('socialOverlay')) setPage(appPage);
      return;
    }
    pageName = appPage;
    var v = document.getElementById('view');
    if (v && !activePageTyping()) render(pageName, v);
    if (overlay && !overlayTyping()) renderOverlay();
  }
  function activePageTyping() {
    var ae = document.activeElement;
    if (!ae) return false;
    var overlayEl = document.getElementById('socialOverlay');
    if (overlayEl && overlayEl.contains(ae)) return false;
    return /INPUT|TEXTAREA|SELECT/.test(ae.tagName);
  }

  function handleAction(act, el, ev) {
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    if (act === 'acc-login') {
      var l = document.getElementById('socLogin'), p = document.getElementById('socPass'), n = document.getElementById('socNick');
      doManualLogin(l ? l.value : '', p ? p.value : '', n ? n.value : '');
    } else if (act === 'acc-scan') {
      bridgeCall('scanQr');
    } else if (act === 'acc-logout') {
      logoutAccount();
    } else if (act === 'acc-copy-id') {
      copyText(myId()); toast('KM-ID скопирован', 'ok');
    } else if (act === 'bio-save') {
      var b = document.getElementById('socBio');
      S.bio = String(b ? b.value : '').replace(/^\s+|\s+$/g, '').slice(0, 140);
      saveState(); publishPresence(true); toast('Био сохранено', 'ok'); refreshView();
    } else if (act === 'friend-add') {
      addFriend();
    } else if (act === 'refresh') {
      lastPollReq = 0; pollAll(true); refreshView();
    } else if (act === 'friend-add' || act === 'friend-chat') {
      openFriendChat(el.getAttribute('data-id'));
    } else if (act === 'friend-chat') {
      openFriendChat(el.getAttribute('data-id'));
    } else if (act === 'friend-open') {
      overlay = { type: 'friend', id: normalizeKmId(el.getAttribute('data-id')) };
      renderOverlay();
    } else if (act === 'open-chat') {
      openFriendChat(el.getAttribute('data-id'));
    } else if (act === 'chat-send') {
      sendFriendMessage();
    } else if (act === 'own-build-request') {
      requestBuild(myId(), function (res) {
        if (res && res.ok) refreshView();
      });
    } else if (act === 'friend-build-request') {
      var fid = normalizeKmId(el.getAttribute('data-id'));
      requestBuild(fid, function (res) {
        if (res && res.ok) { overlay = { type: 'friend', id: fid }; renderOverlay(); }
      });
    } else if (act === 'bundle-install') {
      installBundle(el.getAttribute('data-id'));
    } else if (act === 'go-friends') {
      if (window.kotomarhNavigate) window.kotomarhNavigate('friends');
    } else if (act === 'group-create') {
      overlay = { type: 'group-create', id: '' };
      renderOverlay();
      var gi = document.getElementById('socGroupName'); if (gi) try { gi.focus(); } catch (e) {}
    } else if (act === 'group-create-save') {
      var gn = document.getElementById('socGroupName');
      createGroup(gn ? gn.value : '');
    } else if (act === 'group-open') {
      openGroup(el.getAttribute('data-gid'));
    } else if (act === 'group-invite') {
      overlay = { type: 'group-invite', id: el.getAttribute('data-gid') };
      renderOverlay();
    } else if (act === 'group-invite-friend') {
      inviteFriendToGroup(el.getAttribute('data-gid'), el.getAttribute('data-id'));
    } else if (act === 'group-accept') {
      overlay = { type: 'group-accept', id: el.getAttribute('data-gid') };
      renderOverlay();
    } else if (act === 'group-accept-do') {
      var ag = el.getAttribute('data-gid');
      closeOverlay();
      acceptInvite(ag);
      if (S.groups[ag]) { activeGroup = ag; overlay = { type: 'group', id: ag }; renderOverlay(); }
    } else if (act === 'group-decline-do') {
      var dg = el.getAttribute('data-gid');
      closeOverlay();
      declineInvite(dg);
    } else if (act === 'group-send') {
      sendGroupMessage();
    } else if (act === 'group-leave') {
      leaveGroup(el.getAttribute('data-gid'));
    } else if (act === 'copy-addr') {
      copyText(el.getAttribute('data-text'));
      toast('Адрес скопирован', 'ok');
    } else if (act === 'overlay-close') {
      closeOverlay();
    }
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.id === 'socialOverlay') { closeOverlay(); return; }
    var el = t && t.closest ? t.closest('[data-sact]') : null;
    if (!el) return;
    handleAction(el.getAttribute('data-sact'), el, e);
  });
  document.addEventListener('keydown', function (e) {
    var key = e.key || e.keyCode;
    if (key === 'Escape' || key === 27) {
      if (overlay) { closeOverlay(); return; }
    }
    if (key !== 'Enter' && key !== 13) return;
    var ae = document.activeElement;
    if (!ae || !ae.id) return;
    if (ae.id === 'socLogin' || ae.id === 'socPass' || ae.id === 'socNick') {
      var b = document.querySelector('[data-sact="acc-login"]');
      if (b) handleAction('acc-login', b, e);
    } else if (ae.id === 'socFriendId') {
      var b2 = document.querySelector('[data-sact="friend-add"]');
      if (b2) handleAction('friend-add', b2, e);
    } else if (ae.id === 'socChatInput') {
      e.preventDefault(); sendFriendMessage();
    } else if (ae.id === 'socGroupInput') {
      e.preventDefault(); sendGroupMessage();
    } else if (ae.id === 'socGroupName') {
      e.preventDefault();
      var b3 = document.querySelector('[data-sact="group-create-save"]');
      if (b3) handleAction('group-create-save', b3, e);
    } else if (ae.id === 'socBio') {
      var b4 = document.querySelector('[data-sact="bio-save"]');
      if (b4) handleAction('bio-save', b4, e);
    }
  });

  function render(page, viewEl) {
    if (!viewEl) return;
    ensureStyle();
    loadState();
    pageName = page;
    if (page === 'friends') renderFriends(viewEl);
    else if (page === 'groups') renderGroups(viewEl);
    if (S.account.linked) {
      if (now() - lastPollReq > 7500) setTimeout(function () { pollAll(false); }, 60);
      publishPresence(false);
    }
  }
  function onResume() {
    loadState();
    if (S.account && S.account.linked) {
      lastPollReq = 0;
      setTimeout(function () { pollAll(true); publishPresence(false); }, 80);
    }
  }

  function ensureLaunchDeps(cb) {
    if (typeof cb !== 'function') cb = function () {};
    var r = bridgeCall('getMods');
    if (!r || !r.ok) { cb({ ok: false, added: [], disabled: [], error: (r && r.error) || 'Не удалось прочитать список модов' }); return; }
    var items = Array.isArray(r.items) ? r.items : [];
    var hasIpn = false, hasKff = false, i;
    var disabled = [], sableDisabled = [], heavyDisabled = [];
    // Sable (Rapier physics) extracts a native .so into external storage and System.load()s it;
    // Android linker namespace blocks that dlopen, so any world creation/load crashes. Disable it and
    // the mods that hard-require it on Android.
    var sableBad = /^(sable[._-]|createpropulsion[._-]|create[_-]submarine[._-]|linearbearing[._-]|aeroworks[._-]|tracks[._-]|create[_-]aeronautics|aeronautics[._-]|simulated[._-]|offroad[._-]|dev[._](?:eriksonn|ryanhcode|simulated_team)[._])/;
    // InventoryParticles pre-renders every item/fluid image on ForkJoinPool workers. On Android
    // (especially with MobileGlues) this stalls the game and can crash the JVM right after join.
    var heavyBad = /^inventoryparticles/;
    for (i = 0; i < items.length; i++) {
      var it = items[i] || {};
      if (it.enabled === false) continue;
      var raw = String(it.file || it.name || '');
      var low = raw.toLowerCase();
      if (low.indexOf('inventoryprofilesnext') >= 0 || low.indexOf('libipn') >= 0) hasIpn = true;
      if (low.indexOf('kotlinforforge') >= 0) hasKff = true;
      if (sableBad.test(low)) {
        var tr = bridgeCall('toggleMod', it.file || it.name);
        if (tr && tr.ok) { var sn = raw.replace(/\.jar$/i, ''); disabled.push(sn); sableDisabled.push(sn); }
        continue;
      }
      if (heavyBad.test(low)) {
        var thr = bridgeCall('toggleMod', it.file || it.name);
        if (thr && thr.ok) { var hn = raw.replace(/\.jar$/i, ''); disabled.push(hn); heavyDisabled.push(hn); }
        continue;
      }
    }
    function finishKff() {
      if (!hasIpn || hasKff) { cb({ ok: true, added: [], disabled: disabled }); return; }
      toast('Установка обязательного KotlinForForge…', 'ok');
      installJarAsync('kotlinforforge-5.12.0-all.jar',
        'https://cdn.modrinth.com/data/ordsPcFz/versions/uhJhCT7X/kotlinforforge-5.12.0-all.jar',
        'd10d062caf1aad9aec82d7852f2fee1781735c1f',
        function (jr) {
          if (jr && jr.ok) cb({ ok: true, added: ['KotlinForForge 5.12.0'], disabled: disabled, jr: jr });
          else cb({ ok: false, added: [], disabled: disabled, error: (jr && jr.error) || 'Не удалось скачать KotlinForForge' });
        });
    }
    if (sableDisabled.length) toast('Отключены несовместимые с Android моды Sable: ' + sableDisabled.join(', '), 'ok');
    if (heavyDisabled.length) toast('Отключены тяжёлые моды, вызывающие зависания на Android: ' + heavyDisabled.join(', '), 'ok');
    finishKff();
  }

  window.KotomarhSocial = {
    render: render,
    onResume: onResume,
    setPage: setPage,
    pollNow: function () { lastPollReq = 0; pollAll(true); },
    installBundle: installBundle,
    installingRunning: installingRunning,
    ensureLaunchDeps: ensureLaunchDeps
  };

  // initial load + timers
  try {
    loadState();
    pollTimer = setInterval(function () {
      if (!S || !S.account || !S.account.linked) return;
      if (document.hidden) return;
      pollAll(false);
    }, 9500);
    presenceTimer = setInterval(function () {
      if (!S || !S.account || !S.account.linked) return;
      if (document.hidden) return;
      pruneBlock();
      publishPresence(false);
      if (now() - (S.authAt || 0) > AUTH_REFRESH_MS) publishAuthRecord();
      if (!blockedActive()) {
        if (syncLastKey === '') scheduleSyncPublish(300);
        if (now() - (S.lastWantAt || 0) > 12 * 3600 * 1000) scheduleSyncWant(1500);
      }
    }, 60000);
    if (S.account && S.account.linked) setTimeout(function () { pollAll(true); publishAuthRecord(); accountSyncKick(); }, 1200);
  } catch (e0) {}
})();
