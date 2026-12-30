const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = ch => cb => ipcRenderer.on(ch, (_e, ...a) => cb(...a));

contextBridge.exposeInMainWorld('api', {
  pathForFile: f => webUtils.getPathForFile(f), // drag & drop upload
  quit: () => ipcRenderer.send('app:quit'),
  menu: items => ipcRenderer.invoke('menu:popup', items), // native right-click menu: [{ id, label, enabled } | { sep: true }]
  servers: {
    list: () => ipcRenderer.invoke('servers:list'),
    save: s => ipcRenderer.invoke('servers:save', s),
    import: () => ipcRenderer.invoke('servers:import'),
    export: envId => ipcRenderer.invoke('servers:export', envId), // none: all your own servers
    delete: id => ipcRenderer.invoke('servers:delete', id),
    setLogPaths: (id, paths) => ipcRenderer.invoke('servers:setLogPaths', id, paths),
    setAlerts: (id, alerts) => ipcRenderer.invoke('servers:setAlerts', id, alerts),
    refreshName: id => ipcRenderer.invoke('servers:refreshName', id),
    notifications: id => ipcRenderer.invoke('servers:notifications', id),
    markRead: (id, how, noteId) => ipcRenderer.invoke('servers:markRead', id, how, noteId), // noteId: one notification, else all
  },
  vcenter: {
    list: () => ipcRenderer.invoke('vc:list'),
    probe: (address, id) => ipcRenderer.invoke('vc:probe', address, id), // certificate fingerprint at that address
    save: v => ipcRenderer.invoke('vc:save', v),
    delete: id => ipcRenderer.invoke('vc:delete', id),
    tree: id => ipcRenderer.invoke('vc:tree', id), // datacenters → folders → VMs
    cloneNames: (id, prefix, count, start) => ipcRenderer.invoke('vc:cloneNames', id, prefix, count, start), // free <prefix>N names
    move: (id, dest, items) => ipcRenderer.invoke('vc:move', id, dest, items), // items: [{ id, name, folder }]
    createFolder: (id, parent, name) => ipcRenderer.invoke('vc:createFolder', id, parent, name), // → new folder id
    snapshots: (id, vm) => ipcRenderer.invoke('vc:snapshots', id, vm), // [{ id, name, description, created, memory, current, depth }]
    snapCounts: (id, vms) => ipcRenderer.invoke('vc:snapCounts', id, vms), // { vmId: count }, VMs with snapshots only
    bulk: (id, vms, opts) => ipcRenderer.invoke('vc:bulk', id, vms, opts), // opts: { action, snapshot, name, description, memory } → [{ name, error }]
    tasks: ids => ipcRenderer.invoke('vc:tasks', ids), // → { tasks, errors, history: on }
    history: () => ipcRenderer.invoke('vc:history'), // recorded tasks and actions, newest first
    tasksStop: () => ipcRenderer.send('vc:tasksStop'),
    tasksUndock: (ids, theme) => ipcRenderer.invoke('vc:tasksUndock', ids, theme),
    tasksDock: () => ipcRenderer.send('vc:tasksDock'),
    tasksClose: () => ipcRenderer.send('vc:tasksClose'),
    onTasksClosed: on('vc:tasksClosed'),
    hostname: (name, windows) => ipcRenderer.invoke('vc:hostname', name, windows), // guest hostname a clone would get
    specs: id => ipcRenderer.invoke('vc:specs', id), // vCenter customization spec names
    clone: (id, opts) => ipcRenderer.invoke('vc:clone', id, opts), // { source, sourceName, name, folder, powerOn, customize, spec, userId, adminPassword, timeZone }
    customize: (id, vms, opts) => ipcRenderer.invoke('vc:customize', id, vms, opts), // powered-off VMs; opts as clone → [{ name, error }]
    onCloneProgress: on('vc:cloneProgress'), // (name, percent)
    onBulkProgress: on('vc:bulkProgress'), // (opts.jobId of bulk / customize, VM index, 'busy' | 'end', error)
    vmInfo: (id, vm) => ipcRenderer.invoke('vc:vmInfo', id, vm), // guest OS and IP
    origin: (id, vm) => ipcRenderer.invoke('vc:origin', id, vm), // → { from: { kind, name } | null, custom }
    power: (id, vm, name, action) => ipcRenderer.invoke('vc:power', id, vm, name, action),
  },
  groups: {
    list: () => ipcRenderer.invoke('groups:list'),
    save: (oldName, name, color, env, parent) => ipcRenderer.invoke('groups:save', oldName, name, color, env, parent),
    colors: () => ipcRenderer.invoke('groups:colors'),
    delete: name => ipcRenderer.invoke('groups:delete', name),
  },
  users: {
    list: () => ipcRenderer.invoke('users:list'),
    save: u => ipcRenderer.invoke('users:save', u),
    delete: id => ipcRenderer.invoke('users:delete', id),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    setAi: a => ipcRenderer.invoke('settings:setAi', a), // { provider, key?, model }
    setUpdates: u => ipcRenderer.invoke('settings:setUpdates', u),
    setLog: a => ipcRenderer.invoke('settings:setLog', a),
    setActions: a => ipcRenderer.invoke('settings:setActions', a), // { actMaxDays, actMaxMB } // { logToFile, logDir, logMaxMB, logKeep }
    pickLogDir: cur => ipcRenderer.invoke('settings:pickLogDir', cur),
    pickKeyFile: cur => ipcRenderer.invoke('settings:pickKeyFile', cur),
    saveRecording: (name, text) => ipcRenderer.invoke('rec:save', name, text), // -> saved file path (in the logs & recordings folder)
    setAvail: a => ipcRenderer.invoke('settings:setAvail', a), // { on, intervalSec, notifyApp, notifyOs, followEnv, awakeMin }
    setVcHist: p => ipcRenderer.invoke('settings:setVcHist', p), // { on, by, count, days }
    setRdpClient: c => ipcRenderer.invoke('settings:setRdpClient', c), // 'freerdp' | 'windowsapp'
    pickVncViewer: () => ipcRenderer.invoke('settings:pickVncViewer'),
    setVncViewer: p => ipcRenderer.invoke('settings:setVncViewer', p), // '' = system default
  },
  mcp: {
    get: () => ipcRenderer.invoke('mcp:get'), // { on, run, url, error }
    set: (on, run) => ipcRenderer.invoke('mcp:set', on, run),
    copyCommand: () => ipcRenderer.invoke('mcp:copyCommand'),
  },
  envs: {
    list: () => ipcRenderer.invoke('envs:list'), // { list: [{ id, key, name, color, shared, builtin, readOnly, vars }], groups: { name: envId }, parents: { name: parent group } }
    save: env => ipcRenderer.invoke('envs:save', env), // returns the id
    delete: id => ipcRenderer.invoke('envs:delete', id),
    yamlPick: () => ipcRenderer.invoke('envs:yamlPick'), // path, or '' when canceled
    yamlRead: src => ipcRenderer.invoke('envs:yamlRead', src), // link or path -> { env, cluster, nodes, skipped, exists, username, savedUser }
    yamlImport: plan => ipcRenderer.invoke('envs:yamlImport', plan), // returns the environment's id
  },
  account: {
    get: () => ipcRenderer.invoke('account:get'),
    signIn: () => ipcRenderer.invoke('account:signIn'),
    signOut: () => ipcRenderer.invoke('account:signOut'),
    syncNow: () => ipcRenderer.invoke('account:syncNow'),
    backupNow: () => ipcRenderer.invoke('account:backupNow'),
    restore: () => ipcRenderer.invoke('account:restore'),
    lastBackup: () => ipcRenderer.invoke('account:lastBackup'), // { updatedAt, version, files } of the last upload
    setBackup: b => ipcRenderer.invoke('account:setBackup', b), // { onChange, periodic, every: 'day' | 'week' }
    onChanged: on('cloud:changed'), // team or synced config changed: reload lists
  },
  team: {
    create: () => ipcRenderer.invoke('team:create'),
    setMembers: a => ipcRenderer.invoke('team:setMembers', a), // { admins: [emails], members: [emails] }
    publish: (kind, id) => ipcRenderer.invoke('team:publish', kind, id), // kind: server|script|deployment|vars
    copyToPersonal: (kind, id) => ipcRenderer.invoke('team:copyToPersonal', kind, id),
  },
  update: { get: () => ipcRenderer.invoke('update:get'), check: () => ipcRenderer.invoke('update:check'), cancel: () => ipcRenderer.invoke('update:cancel'), install: () => ipcRenderer.invoke('update:install'), download: () => ipcRenderer.invoke('update:download'), onState: on('update:state'), onOpen: on('ui:update') }, // state: see updater.js
  mute: { list: () => ipcRenderer.invoke('mute:list'), set: (ids, on) => ipcRenderer.invoke('mute:set', ids, on) }, // per-server notification mute
  chist: { // command History panel undocked into its own window (cmdhist.html); key: LOCAL or a server id
    open: (key, title, bounds) => ipcRenderer.invoke('chist:open', key, title, bounds),
    close: key => ipcRenderer.send('chist:close', key),
    state: (key, st) => ipcRenderer.send('chist:state', key, st),
    op: (key, op, arg) => ipcRenderer.send('chist:op', key, op, arg),
    onState: on('chist:state'),
    onOp: on('chist:op'),
    onClosed: on('chist:closed'),
    onBounds: on('chist:bounds'),
  },
  hist: { // per-server History (Log Console filtered to one server)
    bounds: (sid, rect, meta) => ipcRenderer.invoke('hist:bounds', sid, rect, meta), // rect null = hide
    undock: (sid, meta) => ipcRenderer.invoke('hist:undock', sid, meta),
    closeWin: sid => ipcRenderer.send('hist:closeWin', sid),
    destroy: sid => ipcRenderer.send('hist:destroy', sid),
    request: (sid, op) => ipcRenderer.send('hist:request', sid, op),
    onRequest: on('ui:hist'),
  },
  ui: { onSettings: on('ui:settings'), onDock: on('ui:dock'), onServersChanged: on('servers:changed') }, // application menu → Settings…
  feedback: {
    send: text => ipcRenderer.invoke('feedback:send', text),
    onOpen: on('ui:feedback'), // Help → Send Feedback…
  },
  avail: {
    get: () => ipcRenderer.invoke('avail:get'),
    scope: ids => ipcRenderer.invoke('avail:scope', ids), // null = every server
    onUpdate: on('avail:update'),
  },
  actions: {
    all: () => ipcRenderer.invoke('actions:all'),
    clear: () => ipcRenderer.invoke('actions:clear'),
    download: csv => ipcRenderer.invoke('actions:download', csv), // save dialog; resolves to the path or null
    onAction: on('log:action'),
    onCleared: on('actions:cleared'),
  },
  log: {
    all: () => ipcRenderer.invoke('log:all'),
    clear: () => ipcRenderer.send('log:clear'),
    openFolder: () => ipcRenderer.invoke('log:openFolder'),
    clearFile: () => ipcRenderer.invoke('log:clearFile'),
    toggleConsole: () => ipcRenderer.send('log:toggleConsole'),
    openConsole: () => ipcRenderer.send('log:openConsole'),
    dockMode: () => ipcRenderer.invoke('log:dockMode'),
    dock: mode => ipcRenderer.invoke('log:dock', mode), // 'undocked' | 'bottom' | 'right'
    close: () => ipcRenderer.send('log:close'),
    onLine: on('log:line'),
    debug: on => ipcRenderer.invoke('log:debug', on), // on: true/false sets it, undefined reads it
  },
  ssh: {
    connect: serverId => ipcRenderer.invoke('ssh:connect', serverId),
    disconnect: connId => ipcRenderer.send('ssh:disconnect', connId),
    shell: (connId, cols, rows, cwd) => ipcRenderer.invoke('ssh:shell', connId, cols, rows, cwd),
    write: (id, d) => ipcRenderer.send('ssh:write', id, d),
    resize: (id, c, r) => ipcRenderer.send('ssh:resize', id, c, r),
    closeShell: id => ipcRenderer.send('ssh:closeShell', id),
    metrics: connId => ipcRenderer.invoke('ssh:metrics', connId),
    io: connId => ipcRenderer.invoke('ssh:io', connId), // network + disk I/O rates
    netq: (connId, target) => ipcRenderer.invoke('ssh:netq', connId, target), // ping from the server + latency from here
    top: (connId, sortBy) => ipcRenderer.invoke('ssh:top', connId, sortBy),
    os: connId => ipcRenderer.invoke('ssh:os', connId),
    shellHist: connId => ipcRenderer.invoke('ssh:shellHist', connId), // [{ c, t? }] newest first
    kill: (connId, pid, force) => ipcRenderer.invoke('ssh:kill', connId, pid, force),
    inventory: (connId, section) => ipcRenderer.invoke('inv:get', connId, section),
    service: (connId, name, action, domain) => ipcRenderer.invoke('inv:service', connId, name, action, domain),
    onData: on('ssh:data'),
    onClosed: on('ssh:closed'),
    onConnClosed: on('ssh:connClosed'),
    onHostKeyReplaced: on('ssh:hostKeyReplaced'),
  },
  docker: {
    list: connId => ipcRenderer.invoke('docker:list', connId),
    stats: (connId, sudo) => ipcRenderer.invoke('docker:stats', connId, sudo),
    action: (connId, action, name, sudo) => ipcRenderer.invoke('docker:action', connId, action, name, sudo),
  },
  sniff: {
    ifaces: connId => ipcRenderer.invoke('sniff:ifaces', connId),
    start: (connId, opts) => ipcRenderer.invoke('sniff:start', connId, opts), // opts.id: picked by the page, so it listens before the first packet
    stop: id => ipcRenderer.send('sniff:stop', id),
    packet: (id, n) => ipcRenderer.invoke('sniff:packet', id, n),
    stream: (id, n, hex) => ipcRenderer.invoke('sniff:stream', id, n, hex), // the whole TCP connection of packet n
    save: id => ipcRenderer.invoke('sniff:save', id),
    open: id => ipcRenderer.invoke('sniff:open', id),
    close: id => ipcRenderer.send('sniff:close', id), // stops it and deletes its temporary file
    onData: on('sniff:data'),
    onEnd: on('sniff:end'),
  },
  plugins: {
    state: on => ipcRenderer.send('plugins:state', on),
    onToggle: cb => ipcRenderer.on('ui:plugin', (_e, id, on) => cb(id, on)),
  },
  parallels: {
    has: connId => ipcRenderer.invoke('parallels:has', connId),
    host: connId => ipcRenderer.invoke('parallels:host', connId),
    run: (connId, op, args) => ipcRenderer.invoke('parallels:run', connId, op, args),
    snapshots: (connId, id) => ipcRenderer.invoke('parallels:snapshots', connId, id),
    screen: ip => ipcRenderer.invoke('parallels:screen', ip),
    info: (connId, vm, os, guest) => ipcRenderer.invoke('parallels:info', connId, vm, os, guest),
    identity: (connId, name, os, keepRunning) => ipcRenderer.invoke('parallels:identity', connId, name, os, keepRunning),
  },
  screens: {
    list: connId => ipcRenderer.invoke('screens:list', connId),
    action: (connId, action, id, name) => ipcRenderer.invoke('screens:action', connId, action, id, name),
  },
  maint: {
    dropCaches: connId => ipcRenderer.invoke('maint:dropCaches', connId),
    scanDisk: connId => ipcRenderer.invoke('maint:scanDisk', connId),
    cleanDisk: (connId, ids) => ipcRenderer.invoke('maint:cleanDisk', connId, ids),
  },
  sftp: {
    list: (connId, dir) => ipcRenderer.invoke('sftp:list', connId, dir),
    mkdir: (connId, dir) => ipcRenderer.invoke('sftp:mkdir', connId, dir),
    delete: (connId, p) => ipcRenderer.invoke('sftp:delete', connId, p),
    download: (connId, p, isDir, xferId, resumeTo) => ipcRenderer.invoke('sftp:download', connId, p, isDir, xferId, resumeTo),
    upload: (connId, dir, locals, xferId, resume, perms) => ipcRenderer.invoke('sftp:upload', connId, dir, locals, xferId, resume, perms), // perms: null | { keep } | { mode: '644' }
    read: (connId, file) => ipcRenderer.invoke('sftp:read', connId, file),
    rename: (connId, from, to) => ipcRenderer.invoke('sftp:rename', connId, from, to),
    copy: (connId, src, dir) => ipcRenderer.invoke('sftp:copy', connId, src, dir),
    chmod: (connId, file, mode) => ipcRenderer.invoke('sftp:chmod', connId, file, mode),
    cancel: xferId => ipcRenderer.invoke('sftp:cancel', xferId),
    openLocal: f => ipcRenderer.invoke('sftp:openLocal', f),
    revealLocal: f => ipcRenderer.invoke('sftp:revealLocal', f),
    onProgress: on('sftp:progress'),
  },
  logs: {
    read: (connId, file, n) => ipcRenderer.invoke('logs:read', connId, file, n),
    load: (connId, file, n, id) => ipcRenderer.invoke('logs:load', connId, file, n, id), // streamed: n lines or 'all'; data arrives on onData(id)
    tail: (connId, file, n) => ipcRenderer.invoke('logs:tail', connId, file, n),
    stop: id => ipcRenderer.send('logs:stop', id),
    attach: (tailId, viewId) => ipcRenderer.invoke('logs:attach', tailId, viewId),
    onData: on('logs:data'),
    onEnd: on('logs:end'),
  },
  scripts: {
    list: () => ipcRenderer.invoke('scripts:list'),
    save: sc => ipcRenderer.invoke('scripts:save', sc),
    delete: id => ipcRenderer.invoke('scripts:delete', id),
    reorder: ids => ipcRenderer.invoke('scripts:reorder', ids),
    restoreBuiltins: () => ipcRenderer.invoke('scripts:restoreBuiltins'),
    import: () => ipcRenderer.invoke('scripts:import'),
    export: () => ipcRenderer.invoke('scripts:export'),
    globals: () => ipcRenderer.invoke('scripts:globals'),
    setGlobals: v => ipcRenderer.invoke('scripts:setGlobals', v),
  },
  help: { manual: hash => ipcRenderer.invoke('help:manual', hash) },
  notes: { get: start => ipcRenderer.invoke('notes:get', start), onOpen: on('ui:version') }, // What's new / Help → Version
  deploy: {
    list: () => ipcRenderer.invoke('deploy:list'),
    save: d => ipcRenderer.invoke('deploy:save', d),
    delete: id => ipcRenderer.invoke('deploy:delete', id),
    pickFiles: () => ipcRenderer.invoke('deploy:pickFiles'),
    run: d => ipcRenderer.invoke('deploy:run', d),
    cancel: runId => ipcRenderer.send('deploy:cancel', runId),
    onEvent: on('deploy:event'),
  },
  apps: {
    list: () => ipcRenderer.invoke('apps:list'),
    save: doc => ipcRenderer.invoke('apps:save', doc),
    exportFile: () => ipcRenderer.invoke('apps:export'), // -> path, or null if cancelled
    importFile: () => ipcRenderer.invoke('apps:import'), // -> { doc, added, skipped }, or null if cancelled
    known: () => ipcRenderer.invoke('apps:known'),
    matching: (when, ids) => ipcRenderer.invoke('apps:matching', when, ids),
    check: (appId, serverId) => ipcRenderer.invoke('apps:check', appId, serverId),
    setEnabled: on => ipcRenderer.invoke('apps:setEnabled', on),
    connectLogs: (connId, serverId) => ipcRenderer.invoke('apps:connectLogs', connId, serverId),
    matchRules: rules => ipcRenderer.invoke('apps:matchRules', rules), // -> ids of the servers an assign set's rules pick
    onEvent: on('apps:event'),
    onStatus: on('apps:status'),
    onChanged: on('apps:changed'), // applications.json saved: open server pages resync their app logs
  },
  rdp: { open: serverId => ipcRenderer.invoke('rdp:open', serverId), active: () => ipcRenderer.invoke('rdp:active'), onActive: on('rdp:active') },
  remote: { open: serverId => ipcRenderer.invoke('remote:open', serverId) },
  ai: {
    suggest: (connId, req) => ipcRenderer.invoke('ai:suggest', connId, req),
    script: a => ipcRenderer.invoke('ai:script', a), // { request, script: {name, description, command, vars}, globals: [names] }
    analyze: (connId, a) => ipcRenderer.invoke('ai:analyze', connId, a), // { kind: 'logs'|'terminal', question, text, source }
    models: a => ipcRenderer.invoke('ai:models', a), // { provider, key? }
    test: a => ipcRenderer.invoke('ai:test', a),     // { provider, key?, model? }
  },
});
