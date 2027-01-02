'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function invoke(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res) throw new Error('Нет ответа от приложения');
  if (res.ok === false) throw new Error(res.error || 'Неизвестная ошибка');
  return res.data;
}

function on(channel, cb) {
  const listener = (_e, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  app: {
    info: () => invoke('app:info'),
    openSecond: () => invoke('app:openSecond'),
  },
  settings: {
    update: (patch) => invoke('settings:update', patch),
    pickJava: () => invoke('settings:pickJava'),
    pickMcDir: () => invoke('settings:pickMcDir'),
    testProxy: (url) => invoke('settings:testProxy', url),
  },
  vpn: {
    state: () => invoke('vpn:state'),
    power: (on) => invoke('vpn:power', !!on),
    signinStart: (email, password) => invoke('vpn:signinStart', { email, password }),
    signinAnswer: (id, value) => invoke('vpn:signinAnswer', { id, value }),
    signinCancel: (id) => invoke('vpn:signinCancel', id),
    removeAccount: (id) => invoke('vpn:removeAccount', id),
    retry: () => invoke('vpn:retry'),
  },
  versions: {
    list: (opts) => invoke('versions:list', opts || {}),
    install: (id, opts) => invoke('versions:install', id, opts || {}),
    loaderVersions: (mc, loader) => invoke('versions:loaderVersions', { mc, loader }),
    installLoader: (args) => invoke('versions:installLoader', args || {}),
    rename: (oldId, newName) => invoke('versions:rename', { oldId, newName }),
    remove: (id) => invoke('versions:delete', id),
  },
  accounts: {
    list: () => invoke('accounts:list'),
    add: (nick, opts) => invoke('accounts:add', { nick, login: (opts && opts.login) || '', password: (opts && opts.password) || '' }),
    loginMicrosoft: () => invoke('accounts:loginMicrosoft'),
    cancelMicrosoft: () => invoke('accounts:cancelMicrosoft'),
    switch: (id) => invoke('accounts:switch', id),
    remove: (id) => invoke('accounts:remove', id),
  },
  migration: {
    detect: () => invoke('migration:detect'),
    transfer: (sourceId) => invoke('migration:transfer', { sourceId }),
    deleteLauncher: (sourceId) => invoke('migration:delete', { sourceId }),
  },
  shell: {
    open: (kind) => invoke('shell:open', kind),
    openExternal: (url) => invoke('shell:openExternal', url),
  },
  ui: {
    setTitlebar: (opts) => invoke('ui:titlebar', opts),
  },
  mods: {
    list: () => invoke('mods:list'),
    counts: () => invoke('mods:counts'),
    pickFiles: () => invoke('mods:pickFiles'),
    pickFolder: () => invoke('mods:pickFolder'),
    importPaths: (paths) => invoke('mods:importPaths', paths),
    importUrls: (urls) => invoke('mods:importUrls', urls),
    toggle: (fileName) => invoke('mods:toggle', fileName),
    remove: (fileName) => invoke('mods:delete', fileName),
    removeAll: () => invoke('mods:deleteAll'),
  },
  modpacks: {
    search: (args) => invoke('modpacks:search', args || {}),
    versions: (id) => invoke('modpacks:versions', id),
    install: (args) => invoke('modpacks:install', args || {}),
  },
  catalog: {
    search: (args) => invoke('catalog:search', args),
    install: (args) => invoke('catalog:install', args),
    details: (args) => invoke('catalog:details', args),
    versions: (args) => invoke('catalog:versions', args || {}),
    translate: (texts) => invoke('catalog:translate', texts),
  },
  packs: {
    list: (kind) => invoke('packs:list', kind),
    pickFiles: (kind) => invoke('packs:pickFiles', kind),
    importPaths: (paths, kind) => invoke('packs:importPaths', { paths, kind }),
    importUrls: (urls, kind) => invoke('packs:importUrls', { urls, kind }),
    toggle: (kind, fileName) => invoke('packs:toggle', kind, fileName),
    remove: (kind, fileName) => invoke('packs:delete', kind, fileName),
    activate: (kind, fileName) => invoke('packs:activate', kind, fileName),
    deactivate: (kind, fileName) => invoke('packs:deactivate', kind, fileName),
    irisStatus: () => invoke('packs:irisStatus'),
    ensureIris: () => invoke('packs:ensureIris'),
    builtinShaderInfo: () => invoke('packs:builtinShaderInfo'),
    installBuiltinShader: () => invoke('packs:installBuiltinShader'),
    exportBuiltinShader: () => invoke('packs:exportBuiltinShader'),
  },
  boost: {
    status: () => invoke('boost:status'),
    apply: () => invoke('boost:apply'),
    rollback: (id) => invoke('boost:rollback', id),
    fpsStatus: () => invoke('boost:fpsStatus'),
    fpsApply: () => invoke('boost:fpsApply'),
    fpsRollback: (id) => invoke('boost:fpsRollback', id),
  },
  skins: {
    library: () => invoke('skins:library'),
    status: () => invoke('skins:status'),
    generate: (args) => invoke('skins:generate', args || {}),
    pickFiles: () => invoke('skins:pickFiles'),
    importPaths: (paths) => invoke('skins:importPaths', paths),
    catalogList: (args) => invoke('skins:catalogList', args || {}),
    catalogFetch: (args) => invoke('skins:catalogFetch', args || {}),
    downloadUrl: (url) => invoke('skins:downloadUrl', url),
    exportSkin: (id) => invoke('skins:export', id),
    lookup: (nick) => invoke('skins:lookup', nick),
    apply: (id) => invoke('skins:apply', id),
    clearApplied: () => invoke('skins:clearApplied'),
    remove: (id) => invoke('skins:remove', id),
    ensureMod: () => invoke('skins:ensureMod'),
    exportMod: () => invoke('skins:exportMod'),
  },
  friends: {
    list: () => invoke('friends:list'),
    add: (args) => invoke('friends:add', args),
    remove: (id) => invoke('friends:remove', id),
  },
  profile: {
    get: () => invoke('profile:get'),
    pickAvatar: () => invoke('profile:pickAvatar'),
    fromSkin: () => invoke('profile:fromSkin'),
    reset: () => invoke('profile:reset'),
  },
  ai: {
    history: () => invoke('ai:history'),
    newChat: () => invoke('ai:new'),
    send: (text) => invoke('ai:send', text),
    stop: () => invoke('ai:stop'),
    openCodeStatus: () => invoke('ai:openCodeStatus'),
    downloadOpenCode: () => invoke('ai:downloadOpenCode'),
  },
  social: {
    state: () => invoke('social:state'),
    setBio: (text) => invoke('social:setBio', text),
    add: (id) => invoke('social:add', id),
    remove: (id) => invoke('social:remove', id),
    send: (id, text) => invoke('social:send', id, text),
    read: (id) => invoke('social:read', id),
    getChat: (id) => invoke('social:getChat', id),
    requestBuild: (id) => invoke('social:requestBuild', id),
    getBundle: (id) => invoke('social:getBundle', id),
    checkBuild: (id, opts) => invoke('social:checkBuild', id, opts || {}),
    installBuild: (id, opts) => invoke('social:installBuild', id, opts || {}),
    accountStatus: () => invoke('social:accountStatus'),
    accountLogin: (login, password, nick) => invoke('social:accountLogin', login, password, nick),
    accountLogout: () => invoke('social:accountLogout'),
    accountQr: () => invoke('social:accountQr'),
  },
  launch: {
    start: (opts) => invoke('launch:start', opts || {}),
    stop: () => invoke('launch:stop'),
    status: () => invoke('launch:status'),
  },
  server: {
    status: () => invoke('server:status'),
    worlds: () => invoke('server:worlds'),
    start: (opts) => invoke('server:start', opts || {}),
    stop: () => invoke('server:stop'),
    log: () => invoke('server:log'),
  },
  groups: {
    state: () => invoke('groups:state'),
    create: (name) => invoke('groups:create', name),
    remove: (id) => invoke('groups:remove', id),
    setActive: (id) => invoke('groups:setActive', id),
    invite: (id, friendId) => invoke('groups:invite', id, friendId),
    respondInvite: (gid, accept) => invoke('groups:respondInvite', gid, !!accept),
    send: (id, text) => invoke('groups:send', id, text),
    localWorlds: () => invoke('groups:localWorlds'),
    shareWorld: (gid, opts) => invoke('groups:shareWorld', gid, opts || {}),
    syncWorld: (gid, wid) => invoke('groups:syncWorld', gid, wid),
    startServer: (gid, wid, opts) => invoke('groups:startServer', gid, wid, opts || {}),
    installMod: (gid, wid, opts) => invoke('groups:installMod', gid, wid, opts || {}),
    listMods: (gid, wid) => invoke('groups:listMods', gid, wid),
    removeMod: (gid, wid, fileName) => invoke('groups:removeMod', gid, wid, fileName),
    removeAllMods: (gid, wid) => invoke('groups:removeAllMods', gid, wid),
  },
  radmin: {
    scan: () => invoke('radmin:scan'),
    open: () => invoke('radmin:open'),
  },
  perf: {
    status: () => invoke('perf:status'),
    startRecord: () => invoke('perf:record:start'),
    stopRecord: (opts) => invoke('perf:record:stop', opts || {}),
    setOverlay: (on) => invoke('perf:overlay:set', !!on),
    list: () => invoke('perf:list'),
    get: (id) => invoke('perf:get', id),
    remove: (id) => invoke('perf:delete', id),
    overlayInteractive: (on) => invoke('perf:overlayInteractive', !!on),
  },
  backup: {
    create: () => invoke('backup:create'),
    list: () => invoke('backups:list'),
  },
  integrity: {
    check: () => invoke('integrity:check'),
  },
  updates: {
    state: () => invoke('updates:state'),
    check: () => invoke('updates:check'),
    download: () => invoke('updates:download'),
    install: () => invoke('updates:install'),
    postpone: () => invoke('updates:postpone'),
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  on,
});
