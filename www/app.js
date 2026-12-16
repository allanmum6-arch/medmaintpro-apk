/* MedMaint Pro — offline phone app.
   Works from a saved copy of the user's data. Everything done on site is put in an "outbox"
   and sent to the hospital server when the phone is back in range (Sync). */
'use strict';

// ───────────────────────── helpers ─────────────────────────
function h(tag, props) {
  var el = document.createElement(tag);
  if (props) Object.keys(props).forEach(function (k) {
    if (k === 'class') el.className = props[k];
    else if (k === 'on') Object.keys(props.on).forEach(function (ev) { el.addEventListener(ev, props.on[ev]); });
    else if (k === 'value') el.value = props[k];
    else if (props[k] !== false && props[k] != null) el.setAttribute(k, props[k]);
  });
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i]; if (c == null || c === false) continue;
    if (Array.isArray(c)) { c.forEach(function (x) { if (x != null && x !== false) el.appendChild(typeof x === 'string' || typeof x === 'number' ? document.createTextNode(String(x)) : x); }); continue; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}
function uid() { return (crypto.randomUUID ? crypto.randomUUID() : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)); }
function toast(m) { var t = document.getElementById('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast._t); toast._t = setTimeout(function () { t.style.display = 'none'; }, 3500); }
function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function fmt(ts) { try { return new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ts || ''; } }

// ───────────────────────── storage (IndexedDB) ─────────────────────────
var DB = null;
function dbOpen() {
  return new Promise(function (res, rej) {
    if (DB) return res(DB);
    var rq; var timer = setTimeout(function () { rej(new Error('Saved data store did not open')); }, 4000);
    try { rq = indexedDB.open('medmaint-mobile', 1); } catch (e) { clearTimeout(timer); return rej(e); }
    rq.onblocked = function () { clearTimeout(timer); rej(new Error('Saved data store is blocked')); };
    rq.onupgradeneeded = function () { var d = rq.result; d.createObjectStore('kv'); d.createObjectStore('outbox', { keyPath: 'opId' }); };
    rq.onsuccess = function () { clearTimeout(timer); DB = rq.result; res(DB); };
    rq.onerror = function () { clearTimeout(timer); rej(rq.error); };
  });
}
function tx(store, mode, fn) {
  return dbOpen().then(function (d) {
    return new Promise(function (res, rej) {
      var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
      t.oncomplete = function () { res(out && out.result !== undefined ? out.result : undefined); };
      t.onerror = function () { rej(t.error); };
    });
  });
}
var kvGet = function (k) { return tx('kv', 'readonly', function (s) { return s.get(k); }); };
var kvSet = function (k, v) { return tx('kv', 'readwrite', function (s) { return s.put(v, k); }); };
var obAll = function () { return tx('outbox', 'readonly', function (s) { return s.getAll(); }).then(function (a) { return (a || []).sort(function (x, y) { return x.createdAt < y.createdAt ? -1 : 1; }); }); };
var obPut = function (op) { return tx('outbox', 'readwrite', function (s) { return s.put(op); }); };
var obDel = function (id) { return tx('outbox', 'readwrite', function (s) { return s.delete(id); }); };

// ───────────────────────── session ─────────────────────────
var CFG = {}; try { CFG = JSON.parse(localStorage.getItem('mm_cfg') || '{}'); } catch (e) { CFG = {}; }
function saveCfg() { localStorage.setItem('mm_cfg', JSON.stringify(CFG)); }
function tokenExp(t) { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000; } catch (e) { return 0; } }
function tokenOk() { return !!CFG.token && tokenExp(CFG.token) > Date.now() + 30000; }
var BOOT = null, OUTBOX = [], SYNC = { busy: false, msg: '', online: null };

function normServer(s) {
  s = String(s || '').trim().replace(/\/+$/, '');
  if (s && !/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s;
}
function rawFetch(path, opts) {
  opts = opts || {};
  var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, opts.timeout || 20000);
  var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (CFG.token) headers.Authorization = 'Bearer ' + CFG.token;
  return fetch(CFG.server + path, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: ctl.signal })
    .then(function (r) { clearTimeout(to); return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b }; }); })
    .catch(function (e) { clearTimeout(to); var err = new Error('offline'); err.offline = true; throw err; });
}

// ───────────────────────── view = saved data + things waiting in the outbox ─────────────────────────
function view() {
  if (BOOT && !(BOOT.user && Array.isArray(BOOT.workOrders))) BOOT = null;
  var v = JSON.parse(JSON.stringify(BOOT || { assets: [], workOrders: [], comments: [], pmSchedules: [], departments: [], user: CFG.user || {} }));
  OUTBOX.forEach(function (op) {
    if (op.status === 'failed') return;
    var p = op.payload;
    if (op.type === 'wo.create') {
      v.workOrders.unshift({ id: op.tmpId, wn: 'NEW', title: p.title, description: p.description || '', assetId: p.assetId || '', deptCode: p.deptCode || '', priority: p.priority || 'Routine', status: 'Open', assignedTo: '', createdAt: p.occurredAt, labourHours: 0, requestedBy: (v.user || {}).name, pending: true });
    } else if (op.type === 'wo.take') {
      var tw = v.workOrders.find(function (x) { return x.id === op.woId; });
      if (tw) { tw.assignedTo = (v.user || {}).name; tw.hasPending = true; }
    } else if (op.type === 'wo.progress') {
      var w = v.workOrders.find(function (x) { return x.id === op.woId; });
      if (w) { if (p.status) w.status = p.status; w.labourHours = (w.labourHours || 0) + (parseFloat(p.hoursSpent) || 0); w.hasPending = true; }
    } else if (op.type === 'wo.comment') {
      v.comments.push({ id: op.opId, workOrderId: op.woId, author: (v.user || {}).name, role: (v.user || {}).role, text: p.text, createdAt: p.occurredAt || op.createdAt, pending: true });
    } else if (op.type === 'pm.complete') {
      var m = v.pmSchedules.find(function (x) { return x.id === op.pmId; }); if (m) m.pendingDone = true;
    }
  });
  return v;
}

// ───────────────────────── outbox + sync ─────────────────────────
function queue(op) {
  op.opId = uid(); op.createdAt = new Date().toISOString(); op.status = 'pending'; op.userId = (CFG.user || {}).id;
  return obPut(op).then(refreshOutbox).then(function () { toast('Saved on this phone. It will sync when you have signal.'); sync(false); });
}
function refreshOutbox() { return obAll().then(function (a) { OUTBOX = a; }); }

function opRequest(op, idMap) {
  var wid = op.woId ? (idMap[op.woId] || op.woId) : null;
  if (wid && /^tmp-/.test(wid)) return null;                       // the fault it belongs to has not been created yet
  if (op.type === 'wo.create') return { path: '/api/work-orders', body: op.payload };
  if (op.type === 'wo.take') return { path: '/api/work-orders/' + wid + '/take', body: {} };
  if (op.type === 'wo.progress') return { path: '/api/work-orders/' + wid + '/progress', body: op.payload };
  if (op.type === 'wo.comment') return { path: '/api/work-orders/' + wid + '/comments', body: { text: op.payload.text } };
  if (op.type === 'pm.complete') return { path: '/api/pm-schedules/' + op.pmId + '/complete', body: op.payload };
  return null;
}

async function sync(manual) {
  if (SYNC.busy) return;
  if (!CFG.server || !CFG.token) return;
  if (!tokenOk()) { SYNC.msg = 'Sign in again to sync'; SYNC.online = null; render(); return; }
  SYNC.busy = true; SYNC.msg = 'Syncing…'; render();
  try {
    await refreshOutbox();
    var idMap = (await kvGet('idmap')) || {};
    for (var i = 0; i < OUTBOX.length; i++) {
      var op = OUTBOX[i];
      if (op.userId !== (CFG.user || {}).id) continue;
      if (op.status === 'failed' && !(manual && op.retry)) continue;
      var rq = opRequest(op, idMap);
      if (!rq) { op.status = 'failed'; op.error = 'The fault it belongs to could not be sent'; await obPut(op); continue; }
      var r = await rawFetch(rq.path, { method: 'POST', body: rq.body, headers: { 'X-Idempotency-Key': op.opId } });
      if (r.status === 401) { CFG.token = ''; saveCfg(); throw Object.assign(new Error('auth'), { auth: true }); }
      if (r.ok) {
        if (op.type === 'wo.create' && r.body && r.body.id) { idMap[op.tmpId] = r.body.id; await kvSet('idmap', idMap); }
        await obDel(op.opId);
      } else { op.status = 'failed'; op.retry = false; op.error = (r.body && r.body.error) || ('Server said ' + r.status); await obPut(op); }
    }
    var b = await rawFetch('/api/mobile/bootstrap');
    if (b.status === 401) { CFG.token = ''; saveCfg(); throw Object.assign(new Error('auth'), { auth: true }); }
    if (b.ok && !(b.body && b.body.user && Array.isArray(b.body.workOrders) && Array.isArray(b.body.assets))) {
      SYNC.online = true; SYNC.msg = 'Server needs updating'; toast('The hospital server software is out of date. Ask your administrator to update it (UPDATE MedMaint.bat), then sync again.'); SYNC.busy = false; render(); return;
    }
    if (b.ok) { BOOT = b.body; await kvSet('boot', BOOT); CFG.lastSync = new Date().toISOString(); CFG.user = b.body.user; saveCfg(); }
    SYNC.online = true; SYNC.msg = '';
    await refreshOutbox();
    var failed = OUTBOX.filter(function (o) { return o.status === 'failed'; }).length;
    if (failed) toast(failed + ' item(s) were refused by the server. Open Outbox.'); else if (manual) toast('Synced');
  } catch (e) {
    if (e.auth) { SYNC.msg = 'Session expired. Sign in to sync.'; SYNC.online = null; }
    else { SYNC.online = false; SYNC.msg = ''; if (manual) toast('No connection to the hospital server. Your work stays saved on this phone.'); }
  }
  SYNC.busy = false; render();
}
window.addEventListener('online', function () { sync(false); });
setInterval(function () { if (!document.hidden && OUTBOX.some(function (o) { return o.status === 'pending'; })) sync(false); }, 60000);

// ───────────────────────── scanning + photos ─────────────────────────
async function scanCode() {
  var BS = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BarcodeScanner;
  var raw = '';
  if (BS) {
    try {
      try { var av = await BS.isGoogleBarcodeScannerModuleAvailable(); if (!av.available) { toast('Installing the scanner (needs internet once)…'); await BS.installGoogleBarcodeScannerModule(); } } catch (e) {}
      var res = await BS.scan({});
      raw = res && res.barcodes && res.barcodes[0] ? res.barcodes[0].rawValue : '';
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast('Scanner: ' + (e.message || e)); return null; }
  } else { raw = window.prompt('Scanner is only on the phone app.\nType or paste the asset ID:') || ''; }
  return findAsset(raw);
}
function findAsset(raw) {
  raw = String(raw || '').trim(); if (!raw) return null;
  var id = raw;
  try { var u = new URL(raw); id = u.searchParams.get('asset') || raw; } catch (e) {}
  var v = view(), low = id.toLowerCase();
  var a = v.assets.find(function (x) { return x.id.toLowerCase() === low; }) || v.assets.find(function (x) { return x.serial && x.serial.toLowerCase() === low; });
  if (!a) { toast('"' + id + '" is not in your equipment list. Sync, then try again.'); return null; }
  return a;
}
function pickPhoto(file) {
  return new Promise(function (res, rej) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 1600, s = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = function () { rej(new Error('Not a picture')); }; img.src = fr.result;
    };
    fr.onerror = function () { rej(new Error('Could not read the photo')); }; fr.readAsDataURL(file);
  });
}

// ───────────────────────── screens ─────────────────────────
var APP = document.getElementById('app');
function go(hash) { if (location.hash !== hash) location.hash = hash; render(); }
function shell(title, body, opts) {
  opts = opts || {};
  var v = BOOT || {};
  var pend = OUTBOX.filter(function (o) { return o.status === 'pending'; }).length;
  var st = SYNC.busy ? h('span', { class: 'chip' }, 'Syncing…') : SYNC.online === false ? h('span', { class: 'chip off' }, 'Offline') : SYNC.msg ? h('span', { class: 'chip err' }, SYNC.msg) : h('span', { class: 'chip' }, SYNC.online ? 'Online' : '…');
  var hd = h('header', null, opts.back ? h('button', { class: 'back', on: { click: function () { opts.back === true ? history.back() : go(opts.back); } } }, '‹') : null,
    h('h1', null, title), pend ? h('span', { class: 'chip off' }, pend + ' waiting') : null, st);
  var role = (CFG.user || {}).role;
  var tabs = [['#/', '🏠', 'Home'], ['#/scan', '📷', 'Scan'], ['#/wos', '🛠', role === 'nurse' ? 'My faults' : 'Tasks']];
  if (['admin', 'technician', 'leader'].indexOf(role) >= 0) tabs.push(['#/pms', '📅', 'PMs']);
  tabs.push(['#/outbox', '📤', 'Outbox']);
  var bar = h('div', { class: 'bar' }, tabs.map(function (t) {
    return h('button', { class: location.hash === t[0] || (t[0] === '#/' && (location.hash === '' || location.hash === '#')) ? 'on' : '', on: { click: function () { t[0] === '#/scan' ? doScan() : go(t[0]); } } }, h('span', null, t[1]), t[2]);
  }));
  APP.textContent = '';
  APP.appendChild(hd); APP.appendChild(h('main', null, body)); if (!opts.nobar) APP.appendChild(bar);
  window.scrollTo(0, 0);
}
async function doScan() { var a = await scanCode(); if (a) go('#/asset/' + encodeURIComponent(a.id)); }
function pri(p) { return h('span', { class: 'tag ' + p }, p); }
function stat(s) { return h('span', { class: 'tag ' + s }, s); }

function loginScreen(note) {
  var srv = h('input', { value: CFG.server || '', placeholder: 'e.g. 192.168.100.14:8300', autocapitalize: 'none', autocorrect: 'off' });
  var us = h('input', { placeholder: 'Username', autocapitalize: 'none', autocorrect: 'off', value: (CFG.user || {}).username || CFG.username || '' });
  var pw = h('input', { type: 'password', placeholder: 'Password' });
  var msg = h('div', { class: 'mut', style: 'color:#DC2626;margin-top:8px' }, note || '');
  var btn = h('button', { class: 'btn p', on: { click: async function () {
    var server = normServer(srv.value); if (!server || !us.value || !pw.value) { msg.textContent = 'Enter the server address, username and password'; return; }
    btn.disabled = true; msg.textContent = '';
    try {
      var old = CFG.server; CFG.server = server; CFG.token = '';
      var r = await rawFetch('/api/auth/login', { method: 'POST', body: { username: us.value.trim(), password: pw.value } });
      if (!r.ok) { CFG.server = old; msg.textContent = (r.body && r.body.error) || 'Login failed'; btn.disabled = false; return; }
      await refreshOutbox();
      var other = OUTBOX.filter(function (o) { return o.userId && o.userId !== r.body.user.id; }).length;
      if (other) { msg.textContent = 'This phone still has ' + other + ' unsent item(s) from another user. That user must sign in and sync first.'; btn.disabled = false; return; }
      CFG.token = r.body.token; CFG.user = r.body.user; CFG.username = us.value.trim(); saveCfg();
      SYNC.msg = ''; await sync(true); go('#/'); render();
    } catch (e) { msg.textContent = 'Cannot reach the server. Connect to the hospital WiFi and check the address.'; btn.disabled = false; }
  } } }, 'Sign in');
  APP.textContent = '';
  APP.appendChild(h('main', { style: 'padding-top:40px' }, h('h2', null, 'MedMaint Pro'), h('div', { class: 'mut' }, 'Sign in on the hospital WiFi the first time. After that the app works without signal.'),
    h('label', null, 'Server address'), srv, h('label', null, 'Username'), us, h('label', null, 'Password'), pw, msg, btn,
    (BOOT || CFG.user) && CFG.token === '' && OUTBOX.length ? h('div', { class: 'card mut', style: 'margin-top:14px' }, OUTBOX.length + ' item(s) are waiting on this phone. Sign in as the same user to send them.') : null));
}

function homeScreen() {
  var v = view(), role = v.user.role || (CFG.user || {}).role;
  var open = v.workOrders.filter(function (w) { return ['Completed', 'Verified'].indexOf(w.status) < 0; });
  var mine = open.filter(function (w) { return role === 'nurse' || w.assignedTo === v.user.name; });
  var due = v.pmSchedules.filter(function (p) { return !p.pendingDone && p.nextDue <= today(); });
  var pend = OUTBOX.filter(function (o) { return o.status === 'pending'; }).length, bad = OUTBOX.filter(function (o) { return o.status === 'failed'; }).length;
  var tiles = [h('button', { class: 'tile', on: { click: function () { go('#/wos'); } } }, h('b', null, role === 'nurse' ? open.length : mine.length), role === 'nurse' ? 'Open faults' : 'My open jobs')];
  if (['admin', 'technician', 'leader'].indexOf(role) >= 0) tiles.push(h('button', { class: 'tile', on: { click: function () { go('#/pms'); } } }, h('b', null, due.length), 'PMs due'));
  if (['technician', 'leader', 'dispatcher'].indexOf(role) >= 0) { var un = open.filter(function (w) { return !w.assignedTo; }).length; tiles.push(h('button', { class: 'tile', on: { click: function () { go('#/wos?f=un'); } } }, h('b', null, un), 'Unassigned faults')); }
  tiles.push(h('button', { class: 'tile', on: { click: function () { go('#/outbox'); } } }, h('b', null, pend + bad), 'Waiting to send'));
  tiles.push(h('button', { class: 'tile', on: { click: function () { go('#/assets'); } } }, h('b', null, v.assets.length), 'Equipment'));
  shell(v.hospital || 'MedMaint Pro', [
    h('div', { class: 'mut', style: 'margin-bottom:8px' }, 'Hello ' + (v.user.name || '') + (CFG.lastSync ? ' · saved copy from ' + fmt(CFG.lastSync) : ' · not synced yet')),
    h('button', { class: 'btn p', on: { click: doScan } }, '📷  Scan equipment'),
    h('button', { class: 'btn', on: { click: function () { go('#/fault'); } } }, '⚠️  Report a fault'),
    h('div', { class: 'grid', style: 'margin-top:8px' }, tiles),
    h('button', { class: 'btn', style: 'margin-top:12px', on: { click: function () { sync(true); } } }, '🔄  Sync now'),
    h('div', { class: 'card mut sm', style: 'margin-top:8px' }, 'Signed in as ', (v.user.role || ''), '. ', h('a', { href: '#/settings', on: { click: function (e) { e.preventDefault(); go('#/settings'); } } }, 'Settings / sign out'))
  ]);
}

function assetsScreen() {
  var v = view(), q = h('input', { placeholder: 'Search by name, ID, ward or serial' }), list = h('div');
  function draw() {
    list.textContent = ''; var t = q.value.toLowerCase();
    var items = v.assets.filter(function (a) { return !t || (a.id + ' ' + a.name + ' ' + a.location + ' ' + a.deptCode + ' ' + a.serial).toLowerCase().indexOf(t) >= 0; }).slice(0, 80);
    if (!items.length) list.appendChild(h('div', { class: 'empty' }, 'No equipment found'));
    items.forEach(function (a) { list.appendChild(h('div', { class: 'card', on: { click: function () { go('#/asset/' + encodeURIComponent(a.id)); } } }, h('div', { class: 'row' }, h('b', { class: 'sp' }, a.name), stat(a.status)), h('div', { class: 'mut' }, a.id + ' · ' + a.deptCode + (a.location ? ' · ' + a.location : '')))); });
  }
  q.addEventListener('input', draw); shell('Equipment', [q, h('div', { style: 'height:8px' }), list], { back: '#/' }); draw();
}

function assetScreen(id) {
  var v = view(), a = v.assets.find(function (x) { return x.id === id; });
  if (!a) { shell('Equipment', h('div', { class: 'empty' }, 'Not found on this phone'), { back: '#/' }); return; }
  var role = v.user.role;
  var wos = v.workOrders.filter(function (w) { return w.assetId === a.id && ['Completed', 'Verified'].indexOf(w.status) < 0; });
  var pms = v.pmSchedules.filter(function (p) { return p.assetId === a.id && !p.pendingDone; });
  var body = [h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { class: 'sp' }, a.name), stat(a.status)),
    h('div', { class: 'mut' }, a.id + ' · ' + a.deptCode + (a.location ? ' · ' + a.location : '')),
    h('div', { class: 'mut' }, [a.manufacturer, a.model, a.serial && 'S/N ' + a.serial].filter(Boolean).join(' · ')),
    a.lastPM ? h('div', { class: 'mut' }, 'Last PM: ' + a.lastPM) : null),
    h('button', { class: 'btn p', on: { click: function () { go('#/fault?asset=' + encodeURIComponent(a.id)); } } }, '⚠️  Report a fault on this equipment')];
  if (pms.length) { body.push(h('h3', null, 'Preventive maintenance')); pms.forEach(function (p) { body.push(h('div', { class: 'card', on: { click: function () { go('#/pm/' + p.id); } } }, h('div', { class: 'row' }, h('b', { class: 'sp' }, p.task), h('span', { class: 'tag ' + (p.nextDue <= today() ? 'High' : '') }, 'due ' + p.nextDue)), h('div', { class: 'mut' }, p.frequency))); }); }
  if (wos.length) { body.push(h('h3', null, 'Open work orders')); wos.forEach(function (w) { body.push(woCard(w)); }); }
  shell(a.name, body, { back: true });
}

function woCard(w) {
  return h('div', { class: 'card', on: { click: function () { go('#/wo/' + encodeURIComponent(w.id)); } } },
    h('div', { class: 'row' }, h('b', { class: 'sp' }, (w.wn || '') + ' ' + w.title), pri(w.priority)),
    h('div', { class: 'row mut' }, h('span', { class: 'sp' }, (w.assetId || w.deptCode || '') + (w.assignedTo ? ' · ' + w.assignedTo : '')), (w.pending || w.hasPending) ? h('span', { class: 'tag wait' }, 'not synced') : null, stat(w.status)));
}
function wosScreen(qs) {
  var v = view(), role = v.user.role, show = (qs || '').indexOf('f=un') >= 0 ? 'un' : 'open', list = h('div');
  var chips = h('div', { class: 'row', style: 'margin-bottom:8px' });
  function draw() {
    list.textContent = ''; chips.textContent = '';
    [['open', 'Open'], ['mine', role === 'nurse' ? 'All mine' : 'Assigned to me']].concat(role === 'nurse' ? [] : [['un', 'Unassigned']]).concat([['done', 'Closed']]).forEach(function (c) {
      chips.appendChild(h('button', { class: 'btn s ' + (show === c[0] ? 'p' : ''), on: { click: function () { show = c[0]; draw(); } } }, c[1]));
    });
    var items = v.workOrders.filter(function (w) {
      var closed = ['Completed', 'Verified'].indexOf(w.status) >= 0;
      if (show === 'un') return !closed && !w.assignedTo;
      return show === 'done' ? closed : show === 'mine' ? (!closed && (role === 'nurse' || w.assignedTo === v.user.name)) : !closed;
    });
    if (!items.length) list.appendChild(h('div', { class: 'empty' }, 'Nothing here'));
    items.forEach(function (w) { list.appendChild(woCard(w)); });
  }
  shell(role === 'nurse' ? 'My faults' : 'Work orders', [chips, list], { back: '#/' }); draw();
}

function woScreen(id) {
  var v = view(), w = v.workOrders.find(function (x) { return x.id === id; }), role = v.user.role;
  if (!w) { shell('Work order', h('div', { class: 'empty' }, 'Not found on this phone'), { back: '#/wos' }); return; }
  var closed = ['Completed', 'Verified'].indexOf(w.status) >= 0;
  var body = [h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { class: 'sp' }, w.title), pri(w.priority)),
    h('div', { class: 'mut' }, (w.wn || '') + ' · ' + (w.assetId || w.deptCode || '') + ' · ' + w.status), h('div', { class: 'mut' }, 'Raised ' + fmt(w.createdAt) + (w.requestedBy ? ' by ' + w.requestedBy : '') + (w.assignedTo ? ' · assigned to ' + w.assignedTo : '')),
    w.description && w.description !== w.title ? h('div', { style: 'margin-top:6px;white-space:pre-wrap' }, w.description) : null)];
  var mine = w.assignedTo === v.user.name;
  if (['technician', 'leader'].indexOf(role) >= 0 && !closed && !w.assignedTo) {
    body.push(h('button', { class: 'btn g', on: { click: function () { queue({ type: 'wo.take', woId: w.id, label: 'Take ' + (w.wn || 'new fault'), payload: { occurredAt: new Date().toISOString() } }).then(render); } } }, '🙋  Take this job'));
  }
  if (!closed && (role === 'admin' || (['technician', 'leader'].indexOf(role) >= 0 && mine))) {
    var note = h('textarea', { placeholder: 'What did you find / do?' });
    var st = h('select', null, ['In Progress', 'Pending Parts', 'Completed'].map(function (s) { return h('option', { value: s }, s === 'Completed' ? 'Completed (work finished)' : s); }));
    var hrs = h('input', { type: 'number', step: '0.25', min: '0', placeholder: 'Hours spent' });
    var pct = h('input', { type: 'number', min: '0', max: '100', placeholder: '% complete (optional)' });
    var trd = tradeSelect(w.category || '');
    var bt = h('button', { class: 'btn g', on: { click: function () {
      if (!note.value.trim()) { toast('Write what you did'); return; }
      if (st.value === 'Completed' && !(parseFloat(hrs.value) > 0) && !(w.labourHours > 0)) { toast('Enter the hours spent before completing'); return; }
      bt.disabled = true;
      queue({ type: 'wo.progress', woId: w.id, label: 'Update ' + (w.wn || 'new fault'), payload: { entry: note.value.trim(), status: st.value, hoursSpent: parseFloat(hrs.value) || 0, percentComplete: parseInt(pct.value) || (st.value === 'Completed' ? 100 : 0), category: trd.value || undefined, occurredAt: new Date().toISOString() } }).then(function () { go('#/wos'); });
    } } }, 'Save update');
    body.push(h('h3', null, 'Update this job'), h('div', { class: 'card' }, h('label', null, 'Note'), note, h('label', null, 'Status'), st, h('label', null, 'Trade'), trd, h('label', null, 'Hours spent'), hrs, h('label', null, 'Percent complete'), pct, bt));
  }
  body.push(h('h3', null, 'Discussion'));
  var cs = v.comments.filter(function (c) { return c.workOrderId === w.id; });
  if (!cs.length) body.push(h('div', { class: 'mut' }, 'No messages yet'));
  cs.forEach(function (c) { body.push(h('div', { class: 'msg' + (c.author === v.user.name ? ' me' : '') }, h('div', { class: 'mut sm' }, c.author + ' · ' + fmt(c.createdAt) + (c.pending ? ' · not synced' : '')), c.text || (c.hasSketch ? '[sketch. View on the web app]' : ''))); });
  var msg = h('textarea', { placeholder: 'Write a message…' });
  body.push(msg, h('button', { class: 'btn', on: { click: function () { if (!msg.value.trim()) return; queue({ type: 'wo.comment', woId: w.id, label: 'Message on ' + (w.wn || 'new fault'), payload: { text: msg.value.trim(), occurredAt: new Date().toISOString() } }).then(render); } } }, 'Send message'));
  shell(w.wn || 'Work order', body, { back: true });
}

var TRADES = [["Biomedical Engineering", ["Biomedical — Repair", "Biomedical — Preventive Maintenance", "Biomedical — Calibration", "Biomedical — Installation", "Biomedical — Inspection", "Biomedical — Equipment Overhaul"]], ["Electrical", ["Electrical — Fault Repair", "Electrical — Installation", "Electrical — Wiring & Cabling", "Electrical — Generator / UPS", "Electrical — Lighting", "Electrical — Solar / Inverter", "Electrical — Inspection / Testing"]], ["Plumbing", ["Plumbing — Leak Repair", "Plumbing — Pipe Installation", "Plumbing — Drainage / Sewerage", "Plumbing — Water Supply", "Plumbing — Hot Water System", "Plumbing — Medical Gas Piping", "Plumbing — Inspection"]], ["Civil Works", ["Civil — Structural Repair", "Civil — Roofing", "Civil — Painting & Plastering", "Civil — Flooring", "Civil — Doors & Windows", "Civil — Drainage / Groundwork", "Civil — Renovation / Remodelling", "Civil — Fencing / Security"]], ["HVAC & Refrigeration", ["HVAC — Air Conditioning Repair", "HVAC — Installation", "HVAC — Servicing / Cleaning", "HVAC — Cold Room / Refrigeration", "HVAC — Ventilation"]], ["ICT & Communications", ["ICT — Network / Cabling", "ICT — Computer / Printer Repair", "ICT — CCTV / Security Systems", "ICT — Telephone / Intercom", "ICT — Nurse Call System"]], ["Transport & Mechanical", ["Mechanical — Lift / Elevator", "Mechanical — Laundry Equipment", "Mechanical — Kitchen Equipment", "Transport — Vehicle Repair", "Transport — Wheelchair / Stretcher"]], ["Grounds & Waste", ["Grounds — Landscaping", "Grounds — Waste Disposal", "Grounds — Pest Control", "Grounds — Water Treatment"]], ["Other", ["Other — General Maintenance", "Other — Emergency Response", "Other — Contractor Works"]]];
function tradeSelect(def) {
  var s = h('select', null, h('option', { value: '' }, '— Select trade —'), TRADES.map(function (g) { return h('optgroup', { label: g[0] }, g[1].map(function (o) { return h('option', { value: o }, o); })); }));
  if (def) s.value = def;
  return s;
}

function faultScreen(qs) {
  var v = view(), role = v.user.role, p = new URLSearchParams(qs || '');
  var asset = h('select', null, h('option', { value: '' }, '— Not equipment / not listed —'), v.assets.map(function (a) { return h('option', { value: a.id }, a.name + ' (' + a.id + ')'); }));
  if (p.get('asset')) asset.value = p.get('asset');
  var title = h('input', { placeholder: 'What is wrong? (short)' });
  var desc = h('textarea', { placeholder: 'More about the fault (optional)' });
  var where = h('input', { placeholder: 'Where exactly? (ward, bed, room)' });
  var trade = tradeSelect(role === 'nurse' ? 'Biomedical — Repair' : '');
  var prio = h('select', null, [['Routine', 'Routine'], ['High', 'Urgent'], ['Critical', 'Critical (equipment unusable)']].filter(function (x) { return role !== 'nurse' || x[0] !== 'Critical'; }).map(function (x) { return h('option', { value: x[0] }, x[1]); }));
  var scanBtn = h('button', { class: 'btn', on: { click: function () { scanCode().then(function (a) { if (a) asset.value = a.id; }); } } }, '📷  Scan equipment label');
  var save = h('button', { class: 'btn p', on: { click: function () {
    if (!title.value.trim()) { toast('Say what is wrong'); return; }
    if (!trade.value) { toast('Choose the trade'); return; }
    var a = v.assets.find(function (x) { return x.id === asset.value; });
    var tmp = 'tmp-' + uid(); save.disabled = true;
    queue({ type: 'wo.create', tmpId: tmp, label: 'New fault: ' + title.value.trim(), payload: { title: title.value.trim(), description: (desc.value.trim() + (where.value.trim() ? '\nLocation: ' + where.value.trim() : '')).trim(), assetId: asset.value || '', category: trade.value, deptCode: a ? a.deptCode : (v.user.deptCode || ''), priority: prio.value, occurredAt: new Date().toISOString() } }).then(function () { go('#/wos'); });
  } } }, 'Save fault report');
  shell('Report a fault', [scanBtn, h('label', null, 'Equipment'), asset, h('label', null, 'What is wrong?'), title, h('label', null, 'Details'), desc, h('label', null, 'Where?'), where, h('label', null, 'Trade (type of work)'), trade, h('label', null, 'How urgent?'), prio, save], { back: true });
}

function pmsScreen() {
  var v = view(), items = v.pmSchedules.filter(function (p) { return !p.pendingDone; }), list = h('div');
  if (!items.length) list.appendChild(h('div', { class: 'empty' }, 'No PMs assigned to you'));
  items.forEach(function (p) { list.appendChild(h('div', { class: 'card', on: { click: function () { go('#/pm/' + p.id); } } }, h('div', { class: 'row' }, h('b', { class: 'sp' }, p.task), h('span', { class: 'tag ' + (p.nextDue <= today() ? 'High' : '') }, 'due ' + p.nextDue)), h('div', { class: 'mut' }, p.assetId + ' ' + (p.assetName || '') + ' · ' + p.frequency))); });
  var done = v.pmSchedules.filter(function (p) { return p.pendingDone; });
  shell('Preventive maintenance', [list, done.length ? h('div', { class: 'mut' }, done.length + ' done on this phone, waiting to sync') : null], { back: '#/' });
}
function pmScreen(id) {
  var v = view(), p = v.pmSchedules.find(function (x) { return x.id === id; });
  if (!p) { shell('PM', h('div', { class: 'empty' }, 'Not found'), { back: '#/pms' }); return; }
  var date = h('input', { type: 'date', value: today(), max: today() });
  var res = h('select', null, ['Pass', 'Pass with remarks', 'Fail'].map(function (r) { return h('option', { value: r }, r); }));
  var find = h('textarea', { placeholder: 'What was checked and found (at least 10 characters)' });
  var hrs = h('input', { type: 'number', step: '0.25', min: '0', placeholder: 'Hours spent' });
  var parts = h('input', { placeholder: 'Parts used (optional)' });
  var file = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
  var prev = h('div'); var photo = '';
  file.addEventListener('change', function () { if (!file.files[0]) return; pickPhoto(file.files[0]).then(function (d) { photo = d; prev.textContent = ''; prev.appendChild(h('img', { class: 'photo', src: d })); }).catch(function (e) { toast(e.message); }); });
  var save = h('button', { class: 'btn g', on: { click: function () {
    if (find.value.trim().length < 10) { toast('Write what was checked and found'); return; }
    if (!(parseFloat(hrs.value) > 0)) { toast('Enter the hours spent'); return; }
    if (!photo) { toast('Take a photo of the signed service sheet'); return; }
    save.disabled = true;
    queue({ type: 'pm.complete', pmId: p.id, label: 'PM done: ' + p.task, payload: { doneDate: date.value, result: res.value, findings: find.value.trim(), hours: parseFloat(hrs.value), parts: parts.value.trim(), evidence: { filename: 'service-sheet.jpg', data: photo } } }).then(function () { go('#/pms'); });
  } } }, 'Save as done');
  shell('Complete PM', [h('div', { class: 'card' }, h('b', null, p.task), h('div', { class: 'mut' }, p.assetId + ' ' + (p.assetName || '') + ' · ' + p.frequency + ' · due ' + p.nextDue)),
    h('label', null, 'Date done'), date, h('label', null, 'Result'), res, h('label', null, 'What was checked and found'), find, h('label', null, 'Hours spent'), hrs, h('label', null, 'Parts used'), parts,
    h('label', null, 'Photo of the signed service sheet'), file, prev, save], { back: true });
}

function outboxScreen() {
  var body = [];
  if (!OUTBOX.length) body.push(h('div', { class: 'empty' }, 'Nothing waiting. Everything is sent.'));
  OUTBOX.forEach(function (o) {
    body.push(h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { class: 'sp' }, o.label || o.type), h('span', { class: 'tag ' + o.status }, o.status === 'failed' ? 'refused' : 'waiting')),
      h('div', { class: 'mut sm' }, 'Saved ' + fmt(o.createdAt)), o.error ? h('div', { class: 'sm', style: 'color:#DC2626;margin:4px 0' }, o.error) : null,
      o.status === 'failed' ? h('div', { class: 'row' }, h('button', { class: 'btn s', on: { click: function () { o.status = 'pending'; o.error = ''; o.retry = true; obPut(o).then(refreshOutbox).then(function () { sync(true); }); } } }, 'Try again'),
        h('button', { class: 'btn s d', on: { click: function () { if (confirm('Throw this item away? It will not be sent.')) obDel(o.opId).then(refreshOutbox).then(render); } } }, 'Discard')) : null));
  });
  body.push(h('button', { class: 'btn p', on: { click: function () { sync(true); } } }, '🔄  Sync now'));
  shell('Outbox', body, { back: '#/' });
}

function settingsScreen() {
  var pend = OUTBOX.length;
  shell('Settings', [h('div', { class: 'card' }, h('div', null, 'Server: ' + (CFG.server || '—')), h('div', null, 'User: ' + ((CFG.user || {}).name || '—')), h('div', { class: 'mut' }, 'Last sync: ' + (CFG.lastSync ? fmt(CFG.lastSync) : 'never'))),
    h('button', { class: 'btn d', on: { click: function () {
      if (pend && !confirm('You have ' + pend + ' unsent item(s). Signing out keeps them on this phone, but they only send when you sign in again as the same user. Sign out?')) return;
      CFG.token = ''; saveCfg(); render();
    } } }, 'Sign out'),
    h('div', { class: 'mut sm' }, 'Tip: sync before you leave the WiFi so you have the latest jobs and equipment.')], { back: '#/' });
}

// ───────────────────────── router ─────────────────────────
function render() {
  try { renderInner(); }
  catch (e) {
    APP.textContent = '';
    APP.appendChild(h('main', { style: 'padding-top:30px' }, h('h3', null, 'Something went wrong on this screen'), h('div', { class: 'card sm', style: 'word-break:break-word' }, String(e && e.stack || e)),
      h('button', { class: 'btn p', on: { click: function () { location.hash = '#/'; render(); } } }, 'Go to Home'),
      h('button', { class: 'btn', on: { click: function () { sync(true); } } }, 'Sync now')));
  }
}
function renderInner() {
  if (!CFG.server || !CFG.token || (!tokenOk() && !BOOT)) {
    if (CFG.token && BOOT && !tokenOk()) { /* expired but we still have data: carry on offline */ } else { loginScreen(); return; }
  }
  var hash = location.hash || '#/', parts = hash.slice(2).split('?'), path = parts[0].split('/'), qs = parts[1] || '';
  var r = path[0];
  if (r === '' ) homeScreen();
  else if (r === 'assets') assetsScreen();
  else if (r === 'asset') assetScreen(decodeURIComponent(path[1] || ''));
  else if (r === 'wos') wosScreen(qs);
  else if (r === 'wo') woScreen(decodeURIComponent(path[1] || ''));
  else if (r === 'fault') faultScreen(qs);
  else if (r === 'pms') pmsScreen();
  else if (r === 'pm') pmScreen(path[1]);
  else if (r === 'outbox') outboxScreen();
  else if (r === 'settings') settingsScreen();
  else homeScreen();
}
window.addEventListener('hashchange', render);
window.addEventListener('popstate', render);

window.onerror = function (m, src, l, c, e) { try { APP.textContent = ''; APP.appendChild(h('main', { style: 'padding-top:30px' }, h('h3', null, 'Something went wrong'), h('div', { class: 'card sm', style: 'word-break:break-word' }, String(m) + ' (line ' + l + ')'), h('button', { class: 'btn p', on: { click: function () { location.reload(); } } }, 'Try again'))); } catch (x) {} };
(async function init() {
  APP.textContent = 'Loading MedMaint Pro…'; APP.style.padding = '30px';
  try { BOOT = (await kvGet('boot')) || null; await refreshOutbox(); } catch (e) { BOOT = null; OUTBOX = []; }
  APP.style.padding = '';
  if (BOOT && !CFG.user) CFG.user = BOOT.user;
  render();
  if (CFG.token) sync(false);
})();
