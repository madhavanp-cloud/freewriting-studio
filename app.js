/* Freewriting Studio. Everything is kept in the browser's own storage, with a second copy in a folder of your choice. */
(function () {
  'use strict';

  var KEY = 'freewritingStudio.v1';
  var DAY = 24 * 60 * 60 * 1000;
  var MODULES = window.FS_MODULES, TECHS = window.FS_TECHNIQUES;
  var TECH = {};
  TECHS.forEach(function (t) { TECH[t.id] = t; });

  /* ---------- storage ---------- */

  function blank() {
    return {
      version: 1,
      sessions: [],   // freewrites, one per sitting
      morning: [],    // one per day: { id, date, text, goal, secondsTaken, reached }
      prompts: {},    // "2026-11-22": prompt written the day before
      promptTimes: {}, // when each prompt was last changed
      projects: [],   // { id, name, pipeline, steps: { stepKey: sessionId }, anchors: [] }
      gone: {},       // what was deleted on purpose, and when, so that it stays deleted everywhere
      settings: { agreement: true, chime: true, stall: 8, textSize: 20, theme: 'auto', lastGoal: {} },
      meta: { firstUse: Date.now(), lastExport: null, snooze: 0, tipDismissed: false }
    };
  }
  function tidy(d) {
    var b = blank();
    Object.keys(b).forEach(function (k) { if (d[k] == null) d[k] = b[k]; });
    ['settings', 'meta'].forEach(function (g) {
      Object.keys(b[g]).forEach(function (k) { if (d[g][k] === undefined) d[g][k] = b[g][k]; });
    });
    return d;
  }
  // Each tab holds its own copy of the writing, so two live tabs would overwrite each other.
  // The newest tab takes over; the older one hands across anything unsaved and stops.
  var OWNER = 'freewritingStudio.owner', TAB = uid();
  var released = false, unsaved = false, lastPersist = Date.now();
  var db = blank(), storageOK = true, damaged = false;
  try {
    localStorage.setItem(OWNER, TAB);
    var raw = localStorage.getItem(KEY);
    if (raw) {
      try { db = tidy(JSON.parse(raw)); }
      catch (e) { db = blank(); damaged = true; localStorage.setItem(KEY + '.damaged', raw); }   // put aside, not written over
    }
  } catch (e) { storageOK = false; }

  function isOwner() {
    try { var o = localStorage.getItem(OWNER); return !o || o === TAB; } catch (e) { return true; }
  }
  function release() {
    if (released) return;
    var carry = unsaved;
    released = true;
    clearTimeout(saveTimer); saveTimer = null;
    if (stopWriter) stopWriter();
    if (carry) {
      try {
        var raw = localStorage.getItem(KEY), stored = raw ? tidy(JSON.parse(raw)) : blank();
        mergeLists(stored, db, lastPersist);
        localStorage.setItem(KEY, JSON.stringify(stored));
      } catch (e) { /* storage is unavailable, so there is nowhere to hand it to */ }
    }
    route();
  }
  // Bring records from one copy into another; the more recently edited one wins.
  // since (optional): only records edited at or after that time.
  function mergeLists(into, from, since) {
    LISTS.forEach(function (k) {
      var byId = {};
      into[k].forEach(function (x) { byId[x.id] = x; });
      from[k].forEach(function (x) {
        if (since && (x.updated || 0) < since) return;
        if (into.gone[x.id] >= stampOf(x)) return;
        var mine = byId[x.id];
        if (!mine) into[k].push(x);
        else if ((x.updated || 0) > (mine.updated || 0)) into[k][into[k].indexOf(mine)] = x;
      });
    });
    mergePrompts(into, from);
  }

  /* ---------- combining this copy with the folder's ----------
     The newer version of each item is kept, and an item missing from one copy is never taken as deleted: only "gone"
     says so. If an item was changed in both places, both versions are kept. "base" holds the version of each item last
     seen in the folder, which is how that is known. */

  var LISTS = ['sessions', 'morning', 'projects'];
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function stampOf(x) { return x.updated || x.created || 0; }
  function isGone(x) { return db.gone[x.id] >= stampOf(x); }
  function forget(x) { db.gone[x.id] = Math.max(Date.now(), stampOf(x) + 1); }
  function each(d, fn) { LISTS.forEach(function (k) { (d[k] || []).slice().forEach(function (x) { if (x && x.id) fn(x, k); }); }); }
  function stamps(d) { var out = {}; each(d, function (x) { out[x.id] = stampOf(x); }); return out; }
  function canon(x) {   // the same content always comes out in the same order
    if (Array.isArray(x)) return x.map(canon);
    if (!x || typeof x !== 'object') return x;
    var out = {}; Object.keys(x).sort().forEach(function (k) { if (x[k] !== undefined) out[k] = canon(x[k]); }); return out;
  }
  function content(x) { var c = canon(x); delete c.updated; return JSON.stringify(c); }
  function pieces(x) {   // everything the person typed
    var out = [x.seed, x.source, x.text, x.name];
    (x.restates || []).forEach(function (r) { out.push(r.text); });
    (x.phases || []).forEach(function (p) { out.push(p.text); });
    (x.questions || []).forEach(function (q) { out.push(q.q, q.a); });
    (x.passes || []).forEach(function (p) { out.push(p.text); });
    return out.map(function (t) { return String(t || '').trim(); }).filter(Boolean);
  }
  function holds(big, small) {
    var b = pieces(big);
    return pieces(small).every(function (t) { return b.some(function (u) { return u.indexOf(t) > -1; }); });
  }
  function mergePrompts(into, from) {
    var changed = false, times = from.promptTimes || {}, all = {};
    [from.prompts, times].forEach(function (o) { Object.keys(o || {}).forEach(function (k) { all[k] = true; }); });
    Object.keys(all).forEach(function (k) {
      var a = into.prompts[k] || '', b = (from.prompts || {})[k] || '', ta = into.promptTimes[k] || 0, tb = times[k] || 0;
      if (a !== b && tb >= ta) {
        // Neither has a time, so there is no telling which is newer: keep both.
        var v = tb > ta ? b : a.indexOf(b) > -1 ? a : b.indexOf(a) > -1 ? b : [a, b].sort().join('\n');
        if (v !== a) { changed = true; if (v) into.prompts[k] = v; else delete into.prompts[k]; }
      }
      if (tb > ta) into.promptTimes[k] = tb;
    });
    return changed;
  }
  function bothChanged(o, m, base) {
    var seen = base && base[o.id];
    return seen != null && stampOf(o) !== seen && stampOf(m) !== seen && content(o) !== content(m);
  }
  // Two versions of a project become one: every step and every anchor from either is kept.
  function joinProjects(m, old) {
    Object.keys(old.steps || {}).forEach(function (k) { if (!m.steps[k]) m.steps[k] = old.steps[k]; });
    (old.anchors || []).forEach(function (a) {
      var mine = m.anchors.filter(function (x) { return x.id === a.id; })[0];
      if (!mine) return m.anchors.push(clone(a));
      if ((a.text || '').trim() && mine.text.indexOf(a.text.trim()) < 0) {
        var twin = clone(a); twin.id = a.id + '~' + stampOf(old);
        if (!m.anchors.some(function (x) { return x.id === twin.id; })) m.anchors.push(twin);
      }
    });
  }
  /* Brings "from" into db and says whether db changed. openId is the piece being written in, which is left in place. */
  function merge(from, base, openId) {
    var by = {}, changed = false;
    Object.keys(from.gone || {}).forEach(function (id) { if (!(db.gone[id] >= from.gone[id])) db.gone[id] = from.gone[id]; });
    each(db, function (x) { by[x.id] = x; });
    function put(x, k) { db[k].push(x); by[x.id] = x; changed = true; }
    each(from, function (o, k) {
      if (isGone(o)) return;
      var m = by[o.id];
      if (!m) return put(clone(o), k);
      if (content(m) === content(o)) { m.updated = Math.max(stampOf(m), stampOf(o)); return; }
      var so = stampOf(o), sm = stampOf(m), newer = so > sm, old = clone(newer ? m : o);
      var clash = k === 'morning' ? so !== sm && !(base && (base[o.id] === so || base[o.id] === sm)) : bothChanged(o, m, base);
      if (newer) {   // changes the same object, so whatever refers to it stays in step
        Object.keys(m).forEach(function (f) { delete m[f]; });
        Object.assign(m, clone(o)); changed = true;
      }
      if (!clash) return;
      if (k === 'projects') {
        var was = content(m); joinProjects(m, old);
        if (content(m) !== was) { m.updated = Math.max(so, sm) + 1; changed = true; }
      } else if (!holds(m, old)) {
        if (k === 'morning') {   // one page a day, so two different pages for a day become one
          if ((old.text || '').indexOf((m.text || '').trim()) > -1) m.text = old.text;
          else if (m.text.indexOf((old.text || '').trim()) < 0) m.text = old.text.replace(/\s+$/, '') + '\n\n' + m.text;
          m.updated = Math.max(so, sm) + 1; changed = true;
        } else {
          old.id += '~' + stampOf(old); old.seed = ((old.seed || '').trim() || techOf(old).name) + ' (other version)';
          delete old.projectId; delete old.stepKey;
          if (!by[old.id] && !isGone(old)) put(old, k);
        }
      }
    });
    LISTS.forEach(function (k) {
      var kept = db[k].filter(function (x) { return x.id === openId || !isGone(x); });
      if (kept.length !== db[k].length) { db[k] = kept; changed = true; }
    });
    return mergePrompts(db, from) || changed;
  }
  window.addEventListener('storage', function (e) {
    if (released) return;
    if (e.key === OWNER && !isOwner()) return release();
    if (e.key === KEY && e.newValue) {
      // the tab we took over from has handed across its last words
      try {
        var theirs = tidy(JSON.parse(e.newValue));
        if (unsaved) mergeLists(db, theirs); else { db = theirs; applyTextSize(); applyTheme(); route(); }
        disk.changed();
      } catch (err) { /* keep what we have */ }
    }
  });
  window.addEventListener('pageshow', function (e) { if (e.persisted && !isOwner()) release(); });

  var saveTimer = null, statusEl = null;
  function persist() {
    if (released) return;
    if (!isOwner()) return release();
    clearTimeout(saveTimer); saveTimer = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
      unsaved = false; lastPersist = Date.now();
      if (statusEl) statusEl.textContent = 'Saved on this device';
    } catch (e) {
      storageOK = false;
      if (statusEl) statusEl.textContent = 'Could not save. Export your work now.';
      toast('Could not save on this device. Please export your work.');
    }
    // Someone who never stops typing would keep putting the folder off, so it gets its turn every few seconds.
    disk.changed(Date.now() - (disk.status.when || 0) > 8000 ? 50 : 700);
  }
  function save() {
    if (released) return;
    unsaved = true;
    if (statusEl) statusEl.textContent = 'Saving...';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, Date.now() - lastPersist > 3000 ? 0 : 400);
  }
  window.addEventListener('pagehide', function () { if (stopWriter) stopWriter(); if (saveTimer) persist(); });
  // A locked phone or another app in front stops the clock, so only writing time counts.
  var AWAY = 'The timer paused while you were away.';
  var pauseNow = null, wentAway = false;   // pauseNow is set by whichever timer is running
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (pauseNow) { pauseNow(); wentAway = true; }
      if (saveTimer) persist();
      return;
    }
    if (!released && !isOwner()) return release();
    if (wentAway) { wentAway = false; toast(AWAY); }
  });
  if (navigator.storage && navigator.storage.persist) { navigator.storage.persist().catch(function () {}); }

  /* ---------- the folder: a second copy of everything, outside the browser ---------- */

  var TEST = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var BASE = KEY + '.folder', nextBase = null, waiting = false, drawLater = false, calm = false;
  function getBase() { try { return JSON.parse(localStorage.getItem(BASE)); } catch (e) { return null; } }
  function setBase(b) { try { if (b) localStorage.setItem(BASE, JSON.stringify(b)); else localStorage.removeItem(BASE); } catch (e) { /* it is only a memory aid */ } }
  function forFolder() {
    var out = { gone: canon(db.gone), prompts: canon(db.prompts), promptTimes: canon(db.promptTimes) };
    LISTS.forEach(function (k) {
      out[k] = db[k].map(canon).sort(function (a, b) { return (a.created || 0) - (b.created || 0) || (a.id < b.id ? -1 : 1); });
    });
    return out;
  }
  // True while a page must not be redrawn under the person's hands.
  function busy() {
    var on = document.activeElement;
    return !!stopWriter || !!document.querySelector('.overlay, .choices') || !!(on && app.contains(on) && (/^(TEXTAREA|INPUT)$/.test(on.tagName) || on.isContentEditable));
  }
  function openItem() {
    var at = location.hash.replace(/^#\/?/, '').split('/');
    return !busy() ? null : at[0] === 's' || at[0] === 'p' ? at[1] : at[0] === 'morning' && at[1] ? 'm' + at[1] : null;
  }
  // The piece being written in was changed somewhere else as well, and taking that in would disturb the writing.
  function mustWait(saved, base, id) {
    if (!id) return false;
    var mine = null, theirs = null;
    each(db, function (x) { if (x.id === id) mine = x; });
    each(saved, function (x) { if (x.id === id) theirs = x; });
    if (!theirs || isGone(theirs)) return false;
    return !mine || (content(mine) !== content(theirs) && (stampOf(theirs) > stampOf(mine) || (bothChanged(theirs, mine, base) && !holds(mine, theirs))));
  }
  function redraw() {
    if (busy()) { drawLater = true; return; }
    var y = window.scrollY;
    calm = true; route(); calm = false;
    window.scrollTo(0, y);
  }
  async function syncFolder(saved, files) {
    var nothing = { sessions: [], morning: [], projects: [], gone: {} };
    if (!released && !isOwner()) release();
    if (released) return { data: saved || nothing };   // the tab in use looks after the folder
    /* The first time a browser with work in it meets a folder with work in it, its own copy is put by first. */
    if (saved && !getBase() && totalItems(db) && totalItems(tidy(clone(saved)))) {
      await files('Before joining').write('freewriting-studio-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json',
        new Blob([JSON.stringify({ app: 'freewriting-studio', version: 1, exported: new Date().toISOString(), data: db }, null, 1)]));
      if (released) return { data: saved };
    }
    var id = openItem(), base = getBase();
    waiting = !!saved && mustWait(saved, base, id);
    if (waiting) return { data: saved, problem: 'This piece was also changed in another browser. Both versions will be saved as soon as you leave this page.' };
    if (saved && merge(saved, base, id)) {
      try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* the folder still gets it */ }
      drawLater = true;
    }
    if (drawLater) redraw();
    nextBase = stamps(db);
    return { data: forFolder() };
  }
  var disk = window.FolderSave({ app: 'Freewriting Studio', store: 'freewriting-studio-folder', file: 'freewriting-studio.json',
    folderName: TEST ? 'Freewriting Studio Test' : 'Freewriting Studio', sync: syncFolder, onStatus: showDisk,
    isEmpty: function (d) { return !totalItems(d) && !Object.keys(d.gone).length && !Object.keys(d.prompts || {}).length; } });
  function chooseFolder() {
    var was = getBase(); setBase(null);
    disk.choose().then(function (ok) { if (!ok) setBase(was); });
  }
  function showDisk(s) {
    if (s.state === 'ok' && nextBase) { setBase(nextBase); nextBase = null; }
    var time = s.when ? new Date(s.when).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
    if (s.state === 'ok' && statusEl && !saveTimer && statusEl.textContent === 'Saved on this device') statusEl.textContent += ' and in your folder';
    var info = document.getElementById('diskInfo');
    if (info) {
      if (s.state !== 'saving') document.getElementById('diskTitle').textContent = s.state === 'ok' ? 'Your writing is saved here and in your folder.' : 'Your writing lives only on this device.';
      info.textContent = s.state === 'ok' ? 'Everything you write goes to your folder "' + s.folder + '" by itself. Last saved there at ' + time + '.'
        : s.state === 'saving' ? 'Saving to your folder...'
        : s.state === 'unsupported' ? 'This browser cannot save to a folder. Chrome on your Mac can.'
        : s.state === 'none' ? 'Choose your Dropbox folder once. Everything you write is then saved there as well, by itself.'
        : 'Not saving to your folder just now.';
      var pickBtn = document.getElementById('diskPick');
      pickBtn.hidden = s.state === 'unsupported';
      pickBtn.textContent = s.state === 'none' ? 'Choose folder' : 'Change folder';
    }
    if (s.state === 'saving' || s.state === 'starting') return;
    var line = document.getElementById('disk'), atHome = !location.hash.replace(/^#\/?/, '');
    var phone = /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
    var say = released ? null
      : s.state === 'none' ? atHome && !phone && 'Your work is only in this browser. Choose your Dropbox folder once, and it is saved there as well.'
      : s.state === 'unsupported' ? atHome && !phone && 'This browser cannot save to a folder. Chrome on your Mac can.'
      : s.state === 'ask' ? 'Not saving to your folder. Chrome needs your permission again: choose "Allow on every visit" and it stops asking.'
      : s.state === 'missing' || s.state === 'error' ? 'Not saving to your folder. ' + s.text : null;
    line.textContent = ''; line.hidden = !say;
    document.body.classList.toggle('disknote', !!say);
    if (!say) return;
    add(line, [h('span', null, say),
      s.state === 'unsupported' || waiting ? null : s.state === 'none' ? h('button', { id: 'diskChoose', onclick: chooseFolder }, 'Choose folder')
        : [h('button', { id: 'diskAllow', onclick: function () { disk.allow().catch(function () {}); } }, s.state === 'ask' ? 'Allow saving' : 'Try again'),
          s.state === 'ask' ? null : h('button', { id: 'diskChoose', onclick: chooseFolder }, 'Choose the folder again')]]);
  }

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /* ---------- small helpers ---------- */

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function grow(t) {
    var y = window.scrollY;
    t.style.height = 'auto'; t.style.height = (t.scrollHeight + 2) + 'px';
    window.scrollTo(0, y);
  }
  function growAll(root) { Array.prototype.forEach.call(root.querySelectorAll('textarea'), grow); }
  function go(hash) { location.hash = hash; }
  function dateText(ts) {
    return new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function firstLine(s, n) {
    s = (s || '').trim().split('\n')[0];
    return s.length > (n || 70) ? s.slice(0, n || 70) + '...' : s;
  }
  function countWords(s) { s = (s || '').trim(); return s ? s.split(/\s+/).length : 0; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clockText(sec) {
    sec = Math.max(0, Math.round(sec));
    var hrs = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return (hrs ? hrs + ':' + pad2(m) : m) + ':' + pad2(s);
  }
  function minsText(sec) {
    var m = Math.round(sec / 60);
    return m < 1 ? 'under a minute' : m + (m === 1 ? ' minute' : ' minutes');
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  var toastTimer;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  function modal(title, body, buttons) {
    var overlay = h('div', { class: 'overlay' });
    function close() { overlay.remove(); if (keys) keys.focus(); }
    overlay.closeIt = close;
    var sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('h3', { class: 'serif' }, title), body);
    buttons.forEach(function (b) {
      sheet.appendChild(h('button', {
        class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''),
        onclick: function () { if (!b.run || b.run() !== false) close(); }
      }, b.label));
    });
    overlay.appendChild(sheet);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
    growAll(sheet);
    var first = sheet.querySelector('.btn.primary');
    if (first && FINE.matches && !sheet.querySelector('input, textarea')) first.focus({ preventScroll: true });
    return close;
  }
  function confirmBox(title, text, yesLabel, yes, danger) {
    modal(title, h('p', null, text), [
      { label: yesLabel, primary: !danger, danger: danger, run: yes },
      { label: 'Cancel' }
    ]);
  }

  /* ---------- goals ---------- */

  function copyGoal(g) { return { mode: g.mode, minutes: g.minutes, words: g.words, endOn: g.endOn || 'first' }; }
  function defaultGoal(techId) {
    var saved = db.settings.lastGoal[techId];
    return copyGoal(saved || (TECH[techId] && TECH[techId].goal) || TECH.free.goal);
  }
  function phaseGoal(t, k) {
    var p = t.phases[k], saved = p.kind === 'write' && db.settings.lastGoal[t.id + ':' + k];
    return copyGoal(saved || { mode: 'time', minutes: p.minutes, words: p.minutes * 40, endOn: 'first' });
  }
  function newPass() { return { id: uid(), text: '', goal: defaultGoal('gradual'), secondsTaken: 0, reached: false, created: Date.now() }; }
  function goalText(g) {
    var t = plural(g.minutes, 'minute'), w = plural(g.words, 'word');
    if (g.mode === 'time') return t;
    if (g.mode === 'words') return w;
    return t + ' and ' + w + (g.endOn === 'last' ? ', both done' : ', whichever comes first');
  }
  function goalMet(g, seconds, words) {
    var t = seconds >= g.minutes * 60, w = words >= g.words;
    if (g.mode === 'time') return t;
    if (g.mode === 'words') return w;
    return g.endOn === 'last' ? (t && w) : (t || w);
  }

  /* ---------- sound and screen ---------- */

  var audio = null;
  function unlockAudio() {
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) { audio = null; }
  }
  function chime() {
    if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
    if (!db.settings.chime || !audio) return;
    try {
      [[660, 0], [880, 0.22]].forEach(function (n) {
        var o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + n[1];
        o.type = 'sine'; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
        o.connect(g); g.connect(audio.destination); o.start(at); o.stop(at + 1);
      });
    } catch (e) { /* no sound, the toast still shows */ }
  }
  var wake = null;
  function keepAwake(on) {
    if (on) {
      if (wake || !navigator.wakeLock) return;
      navigator.wakeLock.request('screen').then(function (l) { wake = l; l.addEventListener('release', function () { wake = null; }); }, function () {});
    } else if (wake) { wake.release().catch(function () {}); wake = null; }
  }

  /* ---------- when you stall: Bag of Tricks and Navigate by Association ---------- */

  var STUCK = [
    ['Free-associate.', 'Take your last word. Write the word it brings to mind, then the next, until a direction opens. Then follow it in full sentences.'],
    ['Return to the seed.', 'Come back to where you started, and say it a different way.'],
    ['Make a metaphor.', 'What is this like? Write the comparison and follow where it goes.'],
    ['Change register.', 'Say the last thing again more formally, more casually or more bluntly.'],
    ['Get altitude.', 'Step back and write about the shape of the thing: what it\'s for, where it\'s heading.'],
    ['Repeat or recap.', 'Write out what you just said in other words. It often moves on by itself.'],
    ['Share a block.', 'Afterwards, not now: show someone a stretch of it and listen to what they notice.']
  ];
  function lastWord(text) {
    var m = (text || '').match(/([\p{L}\p{N}'’-]+)[^\p{L}\p{N}]*$/u);
    return m ? m[1] : '';
  }
  function nudgeText(text, seed, k) {
    var options = [], w = lastWord(text);
    if (w) options.push('Stalled? Free-associate from your last word, “' + w + '”: write the next word it brings, then the next.');
    if ((seed || '').trim()) options.push('Stalled? Come back to the seed, “' + firstLine(seed, 80) + '”, and say it another way.');
    STUCK.slice(2, 6).forEach(function (m) { options.push('Stalled? ' + m[0] + ' ' + m[1]); });
    return options[k % options.length];
  }
  function stuckBody(text, seed, restates) {
    var w = lastWord(text), now = restates && restates.length ? restates[restates.length - 1].text : seed;
    return h('div', null,
      h('p', { class: 'soft' }, 'The clock keeps running. Pick one and go straight back in.'),
      w ? h('div', { class: 'seed' }, h('span', { class: 'seed-label' }, 'Your last word'), h('p', null, w)) : null,
      (now || '').trim() ? h('div', { class: 'seed' }, h('span', { class: 'seed-label' }, 'Your seed'), h('p', null, now)) : null,
      h('ol', { class: 'rules stucklist' }, STUCK.map(function (m) { return h('li', null, h('b', null, m[0]), ' ', m[1]); })));
  }

  /* ---------- keyboard ---------- */

  var FINE = window.matchMedia('(hover: hover) and (pointer: fine)');   // a laptop: real keyboard and trackpad
  var ROOMY = window.matchMedia('(min-width: 900px)');
  var MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '\u2318' : 'Ctrl ';
  var keys = null;   // what the shortcuts do on the current screen: esc, side, stuck, next, focus
  function kbd(k) { return h('kbd', { 'aria-hidden': 'true' }, k); }
  document.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    if (e.key === 'Escape' && document.querySelector('.choices')) { e.preventDefault(); var back = document.querySelector('.pick[aria-expanded="true"]'); closeChoices(); if (back) back.focus({ preventScroll: true }); return; }
    var open = document.querySelectorAll('.overlay'), top = open[open.length - 1];
    // Holding Return down must not press the next screen's button as well
    if (e.key === 'Enter' && e.repeat && e.target.tagName === 'BUTTON') return e.preventDefault();
    if (top) { if (e.key === 'Escape') { e.preventDefault(); top.closeIt(); } return; }
    if (!keys) return;
    if (e.key === 'Escape') { if (keys.esc && keys.esc() !== false) e.preventDefault(); return; }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && keys.enter && e.target === document.body) { e.preventDefault(); if (!e.repeat) keys.enter(); return; }
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    var fn = e.key === '/' ? keys.side : e.key.toLowerCase() === 'j' ? keys.stuck : e.key === 'Enter' ? keys.next : null;
    if (!fn) return;
    e.preventDefault();
    if (!e.repeat) fn();
  });
  function applyTextSize() { document.documentElement.style.setProperty('--write', db.settings.textSize + 'px'); }
  var resizeTimer = null;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { growAll(document); }, 120); });

  /* ---------- the writing screen ---------- */

  var stopWriter = null;   // whatever screen has a timer running sets this, and leaving the screen calls it

  // The Freewriting Agreement: while locked() is true, nothing can be removed from the box.
  function guard(box, locked, onType) {
    var lastNote = 0;
    function blocked(e) {
      e.preventDefault();
      if (Date.now() - lastNote > 2500) { lastNote = Date.now(); toast('No deleting until the goal is reached. Keep going.'); }
    }
    box.addEventListener('beforeinput', function (e) {
      if (onType) onType();
      if (!locked()) return;
      var t = e.inputType || '';
      if (/^delete/.test(t) || t === 'historyUndo' || t === 'historyRedo') return blocked(e);
      if (t !== 'insertReplacementText' && box.selectionStart !== box.selectionEnd) return blocked(e);
    });
    box.addEventListener('keydown', function (e) {
      if (!locked()) return;
      if (e.key === 'Backspace' || e.key === 'Delete') blocked(e);
      else if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z' || e.key === 'x')) blocked(e);
    });
    box.addEventListener('cut', function (e) { if (locked()) blocked(e); });
    box.addEventListener('drop', function (e) { if (locked()) blocked(e); });
  }

  // rec: the saved object (a session or a morning entry). It needs text, goal, secondsTaken, reached.
  // opts: techId, seedLabel, seedHint, prompt, placeholder, readOnly, touch() called on every change.
  function writer(rec, opts) {
    var running = false, lastTick = 0, interval = null, lastSaved = 0, placed = false;
    var sr = opts.seedRec || rec;   // where the seed and its restatements live
    if (!sr.restates) sr.restates = [];
    var started = !!rec.startedAt || rec.secondsTaken > 0 || (!opts.prefilled && !!(rec.text || '').trim());
    var g = rec.goal, meter = inkMeter(rec), before = (rec.text || '').length;
    if (opts.timeOnly) g.mode = 'time';

    /* ----- before you start: one sentence and a full circle ----- */

    function startPage() {
      var about = null;
      if (opts.seedLabel && !opts.seedFixed && !opts.prompt) about = aboutField(sr.seed, opts.ask, function (v) { sr.seed = v; opts.touch(); }, begin);
      var page = scene({ circle: opts.circle, label: opts.label, begin: begin, links: opts.setupLinks,
        say: [opts.verb || 'Write', ' for ', h('span', { class: 'nb' }, goalPick(g, opts.touch, opts.timeOnly), about ? ',' : '.'), about ? [' about ', about.el, about.stop] : null],
        hint: opts.hint, extra: opts.setupExtra });
      if (about && !about.el.textContent && FINE.matches && opts.ask !== 'anything') setTimeout(function () { if (about.el.isConnected && !document.querySelector('.overlay')) about.el.focus({ preventScroll: true }); }, 0);
      return page;
    }

    /* ----- beside the text: the seed, and the sketch or notes this step needs ----- */

    function promptCard() { return h('div', { class: 'seed' }, h('span', { class: 'seed-label' }, 'Last night you left yourself this'), h('p', null, opts.prompt)); }
    function hasSeed() { return !!(opts.seedLabel && ((sr.seed || '').trim() || sr.restates.length)); }
    function seedCard() {
      if (!hasSeed()) return null;
      var card = h('div', { class: 'seed' }, h('span', { class: 'seed-label' }, opts.seedLabel));
      card.appendChild(h('p', null, sr.restates.length ? sr.restates[sr.restates.length - 1].text : sr.seed));
      if (sr.restates.length) {
        var earlier = [sr.seed].concat(sr.restates.slice(0, -1).map(function (r) { return r.text; })).filter(function (s) { return (s || '').trim(); });
        if (earlier.length) card.appendChild(h('ol', { class: 'earlier' }, earlier.map(function (s) { return h('li', null, s); })));
      }
      if (!opts.readOnly) card.appendChild(quietLink('Restate', restate));
      return card;
    }
    function sideParts() { return [opts.prompt ? promptCard() : null, seedCard(), opts.side ? opts.side() : null].filter(Boolean); }
    function drawSide() {
      var parts = sideParts();
      side.textContent = '';
      add(side, parts);
      sideBtn.hidden = !parts.length;
      if (!peek.hidden) { peek.textContent = ''; add(peek, sideParts()); }
    }
    function toggleSide() {
      if (sideBtn.hidden) return;
      if (ROOMY.matches) document.body.classList.toggle('noside');
      else { peek.hidden = !peek.hidden; drawSide(); }
    }
    function restate() {
      var inp = h('textarea', { class: 'small', placeholder: 'Say it a different way', 'aria-label': 'New wording' });
      modal('Restate it', h('div', null, h('p', { class: 'soft' }, 'The clock keeps running.'), inp), [
        { label: 'Use this wording', primary: true, run: function () {
          var v = inp.value.trim();
          if (!v) return false;
          if (!(sr.seed || '').trim()) sr.seed = v; else sr.restates.push({ text: v, at: Date.now() });
          opts.touch(); drawSide();
        } },
        { label: 'Cancel' }
      ]);
      setTimeout(function () { inp.focus(); }, 50);
    }
    function openStuck() {
      modal('Stuck?', stuckBody(rec.text, sr.seed, sr.restates), [{ label: 'Back to writing', primary: true }]);
    }

    /* ----- the circle, the clock and the words ----- */

    var bar = clockBar(hash(opts.id), function () { return rec.ink; }, (rec.reached || opts.readOnly) && !opts.auto);
    var goBtn = tool('Pause', 'Esc', function () { if (running) pause(); else begin(); }, 'go');
    var sideBtn = tool(opts.sideLabel || (opts.prompt ? 'Prompt' : 'Subject'), MOD + '/', toggleSide);
    var nextTool = opts.next ? tool(opts.next.label, MOD + '\u21A9', opts.next.run, 'nexttool') : null;
    var pace = h('div', { class: 'pace' });
    var nudge = h('p', { class: 'nudge', hidden: 'hidden', role: 'status' });
    var peek = h('div', { class: 'peek', hidden: 'hidden' });
    var tools = opts.readOnly ? null : h('div', { class: 'tools' }, goBtn, sideBtn, opts.noLock ? null : tool('Stuck?', MOD + 'J', openStuck), nextTool);
    bar.el.lastChild.appendChild(pace);

    function locked() { return db.settings.agreement && !rec.reached && !opts.readOnly && !opts.noLock; }

    function drawBar() {
      var n = countWords(rec.text), s = rec.secondsTaken || 0;
      bar.time.textContent = rec.reached || g.mode === 'words' ? clockText(s) : clockText(g.minutes * 60 - s) + ' left';
      var words = g.mode !== 'time' && !rec.reached ? n.toLocaleString('en-IN') + ' of ' + g.words.toLocaleString('en-IN') + ' words' : n.toLocaleString('en-IN') + (n === 1 ? ' word' : ' words');
      if (opts.countLines) words += ', ' + plural((rec.text || '').split('\n').filter(function (l) { return l.trim(); }).length, 'version');
      bar.words.textContent = words;
      bar.note.textContent = opts.readOnly ? '' : rec.reached ? (opts.noLock ? 'Time is up' : 'Goal reached') : running ? '' : 'Paused. Type to carry on.';
      bar.to(rec.reached ? 1 : progress(g, s, n));
      goBtn.firstChild.textContent = running ? 'Pause' : rec.reached && !opts.noLock ? 'Keep writing' : 'Continue';
      if (nextTool) nextTool.classList.toggle('ready', !!rec.reached);
      // Webber's yardstick is 1,000 to 2,000 words an hour; show the pace once there's a minute to judge by.
      pace.textContent = !running && s >= 60 && n ? Math.round(n / s * 3600).toLocaleString('en-IN') + ' words an hour' : '';
    }

    // After a pause in typing, offer one way back in: the last word, the seed, or a Bag of Tricks move.
    var lastInput = Date.now(), nudgeCount = 0;
    function checkStall(now) {
      var secs = db.settings.stall;
      if (!secs || !running || rec.reached || opts.noLock || opts.readOnly || !nudge.hidden) return;
      if (now - lastInput < secs * 1000) return;
      nudge.textContent = nudgeText(rec.text, sr.restates.length ? sr.restates[sr.restates.length - 1].text : sr.seed, nudgeCount++);
      nudge.hidden = false;
    }

    /* ----- the clock ----- */

    function tick() {
      var now = Date.now();
      if (now - lastTick > 5000) { lastTick = now; pause(); toast(AWAY); return; }   // the device slept
      rec.secondsTaken = (rec.secondsTaken || 0) + (now - lastTick) / 1000;
      lastTick = now;
      if (!rec.reached) meter.step(progress(g, rec.secondsTaken, countWords(rec.text)));
      check();
      drawBar();
      checkStall(now);
      if (now - lastSaved > 5000) { lastSaved = now; opts.touch(); }
    }
    function check() {
      if (rec.reached || !started) return;
      if (goalMet(g, rec.secondsTaken || 0, countWords(rec.text))) {
        rec.reached = true; rec.reachedAt = Date.now();
        chime(); toast(opts.noLock ? 'Time is up. Move on when you\'re ready.' : 'The circle is closed. Keep going if you like.');
        nudge.hidden = true;
        if (opts.onReached) opts.onReached();
        drawSide();
        opts.touch(); persist();
      }
    }
    function start() {
      if (running || opts.readOnly) return;
      unlockAudio();
      if (!started) {
        started = true; rec.startedAt = Date.now();
        db.settings.lastGoal[opts.techId] = copyGoal(g);
        if (opts.onStart) opts.onStart();
        reveal();
        window.scrollTo(0, 0);
      }
      running = true; pauseNow = pause; lastTick = Date.now(); lastInput = Date.now();
      interval = setInterval(tick, 250);
      keepAwake(true);
      drawBar(); quiet(true); opts.touch();
    }
    function begin() { closeChoices(); start(); focusBox(); }
    function pause() {
      if (!running) return;
      tick();
      if (!running) return;
      running = false; pauseNow = null; clearInterval(interval); interval = null;
      keepAwake(false); nudge.hidden = true;
      drawBar(); quiet(false); persist();
    }

    /* ----- the text itself ----- */

    var box = h('textarea', { class: 'writing', value: rec.text || '', placeholder: opts.placeholder || 'Start anywhere.',
      'aria-label': 'Your freewrite', spellcheck: 'false', autocapitalize: 'sentences' });
    if (opts.readOnly) box.readOnly = true;
    else guard(box, locked, function () { placed = true; if (!running) start(); });
    box.addEventListener('mousedown', function () { placed = true; });
    box.addEventListener('input', function () {
      lastInput = Date.now(); nudge.hidden = true;
      rec.text = box.value; meter.typed(box.value.length - before); before = box.value.length;
      grow(box); centre();
      check(); drawBar(); opts.touch();
    });
    function focusBox() {
      box.focus({ preventScroll: true });
      if (!placed && !opts.noLock) box.setSelectionRange(box.value.length, box.value.length);   // carry on from the end
      placed = true;
      centre();
    }
    // While the clock runs, only the text and the circle are on screen.
    function quiet(on) {
      var was = box.getBoundingClientRect().top;
      document.body.classList.toggle('writing', on);
      grow(box);
      window.scrollBy(0, box.getBoundingClientRect().top - was);
      if (on) centre();
      // If the first lines were showing, keep them clear of the menu that comes back on pause
      else if (was >= 0) window.scrollBy(0, box.getBoundingClientRect().top - (ROOMY.matches ? 190 : bar.el.offsetHeight + 80));
    }
    // Keep the line being typed near the middle of a laptop screen. Editing phases are left alone, so the page doesn't jump about.
    var mirror = null;
    function centre() {
      if (!running || opts.noLock || !FINE.matches) return;
      if (!mirror) { mirror = h('div', { class: 'writing mirror', 'aria-hidden': 'true' }); document.body.appendChild(mirror); }
      mirror.style.width = box.clientWidth + 'px';
      mirror.textContent = box.value.slice(0, box.selectionEnd);
      var mark = mirror.appendChild(h('span', null, '\u200B'));
      var off = box.getBoundingClientRect().top + mark.offsetTop - window.innerHeight * 0.45;
      if (Math.abs(off) > 3) window.scrollBy(0, off);
    }

    var side = h('aside', { class: 'side' });
    var desk = h('div', { class: 'desk' }, h('div', { class: 'leftcol' }, bar.el, side), h('div', { class: 'page' }, box));
    var mist = h('div', { class: 'mist', 'aria-hidden': 'true' });
    var root = h('div', { class: 'writer' });
    function reveal() { root.textContent = ''; add(root, [desk, tools, nudge, mist]); bar.el.appendChild(peek); drawSide(); setKeys(); }
    function setKeys() {
      keys = opts.readOnly ? null : {
        esc: function () { if (!running) return false; pause(); },
        side: toggleSide,
        stuck: function () { if (!opts.noLock) openStuck(); },
        next: function () { if (opts.next) opts.next.run(); },
        focus: function () { if (running) box.focus({ preventScroll: true }); }
      };
    }

    if (started || opts.readOnly || opts.auto) reveal(); else root.appendChild(startPage());
    later(function () { if (root.isConnected && (started || opts.readOnly)) drawBar(); });
    if (opts.auto) later(function () { if (root.isConnected) begin(); });

    stopWriter = function () {
      if (running) { tick(); running = false; clearInterval(interval); }
      keepAwake(false);
      if (mirror) mirror.remove();
      document.body.classList.remove('writing', 'noside');
      keys = null; stopWriter = null;
      if (opts.leave) opts.leave();
    };
    return { el: root, box: box, start: start };
  }

  /* ---------- lookups ---------- */

  function techOf(s) { return TECH[s.technique] || TECH.free; }
  function sessionName(s) { return firstLine(s.seed, 60) || techOf(s).name; }
  // A session is one of four shapes: plain (text), phased (phases), Hot Seat (questions) or Gradual Sketch (passes).
  function mainText(s) {
    if (s.phases) {
      for (var i = s.phases.length - 1; i >= 0; i--) if ((s.phases[i].text || '').trim()) return s.phases[i].text;
      return '';
    }
    if (s.questions) return s.questions.map(function (q) { return q.a || ''; }).filter(function (a) { return a.trim(); }).join('\n\n');
    if (s.passes) return s.passes.map(function (p) { return p.text || ''; }).join('\n\n');
    return s.text || '';
  }
  function contentText(s) {
    var out = [s.text];
    (s.phases || []).forEach(function (p) { out.push(p.text); });
    (s.questions || []).forEach(function (q) { out.push(q.q, q.a); });
    (s.passes || []).forEach(function (p) { out.push(p.text); });
    return out.filter(Boolean).join('\n');
  }
  function totalSeconds(s) {
    var n = s.secondsTaken || 0;
    [s.phases, s.questions, s.passes].forEach(function (list) { (list || []).forEach(function (x) { n += x.secondsTaken || x.seconds || 0; }); });
    return n;
  }
  function isEmpty(s) { return !contentText(s).trim(); }
  function finished(s) {
    if (s.phases) return !!s.done;
    if (s.questions) return !!(s.hs && s.hs.state === 'done');
    if (s.passes) return true;
    return !!s.reached;
  }
  function removeSession(s) { var k = db.sessions.indexOf(s); if (k >= 0) { forget(s); db.sessions.splice(k, 1); } }
  function sorted(list) { return list.slice().sort(function (a, b) { return b.updated - a.updated; }); }
  function techNum(t) { return t.num || (t.n ? String(t.n) : ''); }
  function inModule(n) { return TECHS.filter(function (t) { return t.module === n; }); }

  // step (optional): a project step, which can set the seed, the minutes and ready-made Hot Seat questions.
  // pre (optional): the goal and subject already chosen in the sentence on the home page.
  function newSession(techId, project, step, pre) {
    var t = TECH[techId] || TECH.free;
    var s = { id: uid(), technique: t.id, seed: (pre && pre.seed) || (step && step.seed) || t.seed || '', restates: [], created: Date.now(), updated: Date.now() };
    if (project) { s.projectId = project.id; s.stepKey = step.key; }
    if (t.phases) {
      s.phases = t.phases.map(function (p, k) { return { name: p.name, kind: p.kind, goal: phaseGoal(t, k), text: '', secondsTaken: 0, reached: false }; });
      s.phaseIndex = 0;
    } else if (t.id === 'hotseat') {
      s.questions = []; s.hs = { minutes: (db.settings.lastGoal.hotseat || t.goal).minutes, index: 0, state: 'setup' };
      if (step && step.questions) step.questions.forEach(function (n) { s.questions.push({ q: t.sets[0].questions[n], a: '', seconds: 0 }); });
    } else if (t.id === 'gradual') {
      s.passes = [newPass()];
    } else {
      s.goal = defaultGoal(t.id); s.text = ''; s.secondsTaken = 0; s.reached = false;
      if (step && step.minutes) s.goal = stepGoal(project, step);
      if (pre && pre.goal) s.goal = pre.goal;
    }
    db.sessions.push(s);
    if (project) { project.steps[step.key] = s.id; project.updated = Date.now(); }
    if (pre && pre.auto) goNow = s.id;
    persist();
    go('s/' + s.id);
  }

  /* ---------- circles: every freewrite leaves its own ---------- */

  var SLICES = 48;
  var STILL = window.matchMedia('(prefers-reduced-motion: reduce)');
  function later(fn) { setTimeout(fn, 0); }
  function hash(s) { var n = 7; for (var i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0; return n % 99991; }
  function progress(g, seconds, words) {
    var t = seconds / (g.minutes * 60), w = words / g.words;
    return Math.max(0, Math.min(1, g.mode === 'time' ? t : g.mode === 'words' ? w : g.endOn === 'last' ? Math.min(t, w) : Math.max(t, w)));
  }
  // Records how fast the words came, as rec.ink: one number for each part of the circle.
  function inkMeter(rec) {
    var recent = 14, at = -1, sum = 0, n = 0;
    return {
      typed: function (chars) { recent += Math.max(0, Math.min(20, chars)); },
      step: function (p) {   // four times a second while the clock runs
        recent *= 0.94;
        if (!rec.ink) { rec.ink = []; for (var i = 0; i < SLICES; i++) rec.ink.push(0.6); }
        var k = Math.min(SLICES - 1, Math.floor(p * SLICES));
        if (k < at) return;
        if (k !== at) { at = k; sum = n = 0; }
        sum += 0.12 + 0.88 * Math.min(1, recent / 21); n++;
        for (var j = k; j < SLICES; j++) rec.ink[j] = Math.round(sum / n * 100) / 100;
      }
    };
  }
  function circleOf(s) {
    var seed = hash(s.id), ink = null, p = 1;
    function join(list) { return list.some(function (x) { return x.ink; }) ? [].concat.apply([], list.map(function (x) { return x.ink || [0.75, 0.75, 0.75, 0.75]; })) : null; }
    if (s.phases) {
      ink = join(s.phases.filter(function (x) { return x.kind === 'write'; }));
      if (!s.done) p = ((s.phaseIndex || 0) + (s.phases[s.phaseIndex || 0].reached ? 1 : 0.4)) / s.phases.length;
    } else if (s.questions) {
      ink = join(s.questions);
      if (s.hs && s.hs.state !== 'done') p = s.hs.index / Math.max(1, s.questions.length);
    } else if (s.passes) ink = join(s.passes);
    else { ink = s.ink; if (!s.reached && s.goal) p = progress(s.goal, s.secondsTaken || 0, countWords(s.text)); }
    return { seed: seed, ink: ink, p: Math.max(0.06, Math.min(1, p)) };
  }
  // Paint circles only as they come into view, so a long wall stays quick.
  function circle(c, size, cls) {
    var cv = h('canvas', { 'aria-hidden': 'true', class: 'enso' + (cls ? ' ' + cls : ''), style: 'width:' + size + 'px;height:' + size + 'px' });
    function paint() { new window.Enso(cv, c.seed, c.ink, { size: size, upto: c.p, guide: c.p < 1 }).to(c.p); }
    if (window.IntersectionObserver) {
      var io = new IntersectionObserver(function (e) { if (e[0].isIntersecting) { io.disconnect(); paint(); } }, { rootMargin: '200px' });
      io.observe(cv);
    } else later(paint);
    return cv;
  }
  function paintRing(cv, c, slow) {
    var size = cv.parentNode.clientWidth;
    if (!size) return;
    var enso = new window.Enso(cv, c.seed, c.ink, { size: size, upto: c.p, guide: c.p < 1 });
    if (!slow || STILL.matches || document.hidden) return enso.to(c.p);
    var t0 = performance.now();
    (function step() {
      if (!cv.isConnected) return;
      var x = Math.min(1, (performance.now() - t0) / 1600);
      enso.to(c.p * (1 - Math.pow(1 - x, 2.4)));
      if (x < 1) requestAnimationFrame(step);
    })();
    setTimeout(function () { if (cv.isConnected) enso.to(c.p); }, 1700);
  }

  /* ---------- the sentence ---------- */

  var ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  var TENS = '0 0 twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  function inWords(n) {
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
    if (n < 1000 && n % 100 === 0) return ONES[n / 100] + ' hundred';
    if (n === 1000) return 'a thousand';
    if (n < 20000 && n % 1000 === 0) return ONES[n / 1000] + ' thousand';
    return n.toLocaleString('en-IN');
  }
  function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function minutesPhrase(n) { return n === 60 ? 'an hour' : inWords(n) + (n === 1 ? ' minute' : ' minutes'); }
  function goalPhrase(g) {
    var t = minutesPhrase(g.minutes), w = inWords(g.words) + (g.words === 1 ? ' word' : ' words');
    return g.mode === 'time' ? t : g.mode === 'words' ? w : t + (g.endOn === 'last' ? ' and ' : ' or ') + w;
  }
  function closeChoices() {
    document.querySelectorAll('.choices').forEach(function (x) { x.remove(); });
    document.querySelectorAll('.pick[aria-expanded="true"]').forEach(function (x) { x.setAttribute('aria-expanded', 'false'); });
  }
  // A phrase in the sentence that opens a short list. items: [text, function]
  function pick(text, items) {
    var btn = h('button', { class: 'pick', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, text);
    btn.addEventListener('click', function () {
      var was = btn.getAttribute('aria-expanded') === 'true';
      closeChoices();
      if (was) return;
      btn.setAttribute('aria-expanded', 'true');
      var box = h('div', { class: 'choices' }, items().map(function (it) {
        return h('button', { class: it[2] || null, onclick: function () { closeChoices(); it[1](); } }, it[0]);
      }));
      box.addEventListener('keydown', function (e) {
        var d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0, all = Array.prototype.slice.call(box.children);
        if (d) { e.preventDefault(); all[(all.indexOf(document.activeElement) + d + all.length) % all.length].focus(); }
      });
      document.body.appendChild(box);
      var r = btn.getBoundingClientRect(), say = btn.closest('.say').getBoundingClientRect(), up = say.top - box.offsetHeight - 14;
      box.style.left = Math.max(16, Math.min(r.left, window.innerWidth - box.offsetWidth - 16)) + 'px';
      box.style.top = Math.max(16, up >= 60 ? up : Math.min(say.bottom + 14, window.innerHeight - box.offsetHeight - 16)) + 'px';
      box.firstChild.focus({ preventScroll: true });
    });
    return btn;
  }
  function goalPick(g, changed, timeOnly) {
    var btn = pick(goalPhrase(g), function () {
      function use(mode, n) { return function () { g.mode = mode; g[mode === 'time' ? 'minutes' : 'words'] = n; set(); }; }
      return [5, 10, 15, 25].map(function (n) { return [minutesPhrase(n), use('time', n)]; })
        .concat(timeOnly ? [] : [500, 1000].map(function (n) { return [inWords(n) + ' words', use('words', n)]; }))
        .concat([['Something else', function () { goalDialog(g, set, timeOnly); }, 'more']]);
    });
    function set() { btn.textContent = goalPhrase(g); changed(); btn.focus({ preventScroll: true }); }
    return btn;
  }
  function goalDialog(g, done, timeOnly) {
    var d = copyGoal(g), body = h('div', { class: 'goalpick' });
    function num(field, unit, max) {
      var inp = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: String(max), value: String(d[field]), 'aria-label': unit });
      inp.addEventListener('input', function () { var v = parseInt(inp.value, 10); if (v > 0 && v <= max) d[field] = v; });
      inp.addEventListener('blur', function () { inp.value = String(d[field]); });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); body.closest('.sheet').querySelector('.btn.primary').click(); } });
      return h('label', { class: 'numfield' }, inp, h('span', null, unit));
    }
    function draw() {
      body.textContent = '';
      var seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Goal' }, [['time', 'Time'], ['words', 'Words'], ['both', 'Both']].map(function (m) {
        return h('button', { class: d.mode === m[0] ? 'on' : null, 'aria-pressed': String(d.mode === m[0]), onclick: function () { d.mode = m[0]; draw(); } }, m[1]);
      }));
      add(body, [timeOnly ? null : seg,
        h('div', { class: 'goalfields' }, d.mode !== 'words' ? num('minutes', 'minutes', 600) : null, d.mode !== 'time' ? num('words', 'words', 50000) : null),
        d.mode === 'both' ? h('div', { class: 'ticks' }, [['first', 'Stop at whichever comes first'], ['last', 'Stop only when both are done']].map(function (o) {
          var r = h('input', { type: 'radio', name: 'endOn', checked: d.endOn === o[0] });
          r.addEventListener('change', function () { d.endOn = o[0]; });
          return h('label', { class: 'tick' }, r, h('span', null, o[1]));
        })) : null]);
    }
    draw();
    modal('How long?', body, [{ label: 'Use this', primary: true, run: function () { g.mode = d.mode; g.minutes = d.minutes; g.words = d.words; g.endOn = d.endOn; later(done); } }, { label: 'Cancel' }]);
    later(function () { var i = body.querySelector('input[type=number]'); if (i) { i.focus(); i.select(); } });
  }
  // The part of the sentence you type into.
  function aboutField(value, ask, changed, enter) {
    var stop = h('span', null, '.');
    var f = h('span', { class: 'about', role: 'textbox', 'aria-label': 'What to write about', 'data-ask': ask, spellcheck: 'false' }, value || null);
    f.contentEditable = 'true';
    try { f.contentEditable = 'plaintext-only'; } catch (e) { /* older browsers keep plain editing */ }
    function look() { stop.hidden = /[.?!]$/.test(f.textContent.trim()); if (!f.textContent.trim() && f.firstChild) f.textContent = ''; }
    f.addEventListener('input', function () { look(); changed(f.textContent.replace(/\s+/g, ' ').trim()); });
    f.addEventListener('paste', function (e) { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData.getData('text') || '').replace(/\s+/g, ' ').trim()); });
    f.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!e.repeat) enter(); } });
    look();
    return { el: f, stop: stop };
  }
  // The home page and every start page: one sentence, one circle, and a way to begin.
  function scene(o) {
    var slow = o.slow !== false && !calm;
    var cv = h('canvas', { 'aria-hidden': 'true' });
    var ring = h('div', { class: 'ring', onclick: o.begin || null }, cv);
    var beginBtn = o.begin ? h('button', { class: 'begin', onclick: o.begin }, o.beginLabel || 'Begin', h('span', { class: 'ret' }, 'Return')) : null;
    later(function () { paintRing(cv, o.circle, slow); });
    keys = { enter: o.begin, focus: function () {} };
    return h('section', { class: 'scene' + (o.cls ? ' ' + o.cls : '') }, ring, o.top ? h('div', { class: 'whisper' }, o.top) : null,
      h('div', { class: 'scene-in' },
        o.label ? h('p', { class: 'where' }, o.label) : null,
        h('p', { class: 'say' }, o.say),
        o.hint ? h('p', { class: 'hint' }, o.hint) : null, o.extra,
        h('div', { class: 'under' }, beginBtn, o.links)));
  }
  function quietLink(text, fn) { return typeof fn === 'string' ? h('a', { class: 'quiet', href: '#' + fn }, text) : h('button', { class: 'quiet', onclick: fn }, text); }

  // The left-hand column: the circle, the clock and the words. The circle is a thumbnail while you write,
  // so it doesn't pull the eye; big is for looking back at a finished piece.
  function clockBar(seed, ink, big) {
    var size = !big ? 40 : ROOMY.matches ? 190 : 74, cv = h('canvas', { 'aria-hidden': 'true', class: 'enso', style: 'width:' + size + 'px;height:' + size + 'px' });
    var time = h('div', { class: 'time' }), words = h('div'), note = h('div', { class: 'state' }), enso = null, drawn = 0;
    return {
      el: h('div', { class: 'bar' + (big ? '' : ' small') }, cv, h('div', { class: 'count' }, time, words, note)), time: time, words: words, note: note,
      to: function (p) { if (!enso) enso = new window.Enso(cv, seed, ink(), { size: size, guide: true }); if (p >= drawn) { drawn = p; enso.to(p); } },
      fresh: function (s) { seed = s; enso = null; drawn = 0; }
    };
  }
  function tool(label, key, fn, cls) {
    return h('button', { class: 'tool' + (cls ? ' ' + cls : ''), onmousedown: function (e) { e.preventDefault(); }, onclick: fn }, h('span', null, label), key ? kbd(key) : null);
  }
  // On a laptop the tools stay out of sight while you write, and come back when you move the mouse.
  var toolsTimer = null;
  document.addEventListener('mousemove', function () {
    if (!document.body.classList.contains('writing')) return;
    document.body.classList.add('moving'); clearTimeout(toolsTimer);
    toolsTimer = setTimeout(function () { document.body.classList.remove('moving'); }, 1800);
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('.choices, .pick')) closeChoices(); });

  /* ---------- day and night ---------- */

  function isNight() { var t = db.settings.theme; return t === 'night' || (t !== 'day' && window.matchMedia('(prefers-color-scheme: dark)').matches); }
  function applyTheme() {
    var n = isNight(), b = document.getElementById('night');
    document.documentElement.classList.toggle('night', n);
    if (b) b.textContent = n ? 'Day' : 'Night';
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', n ? '#0b0b0b' : '#fdfdfc');
  }
  function setTheme(t) { db.settings.theme = t; persist(); applyTheme(); }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { applyTheme(); if (!document.body.classList.contains('writing')) route(); });

  /* ---------- screens ---------- */

  var app = document.getElementById('app');
  function show() {
    statusEl = null;
    app.textContent = '';
    for (var i = 0; i < arguments.length; i++) add(app, arguments[i]);
    growAll(app);
  }
  function wall(list) {
    return h('div', { class: 'wall' }, list.map(function (s) {
      var bits = [new Date(s.created).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), plural(countWords(mainText(s)).toLocaleString('en-IN'), 'word')];
      if (countWords(mainText(s)) === 1) bits[1] = '1 word';
      return h('a', { class: 'piece', href: '#s/' + s.id }, circle(circleOf(s), 150), h('b', null, sessionName(s)),
        h('span', null, bits.join(', ') + (finished(s) ? '' : ', unfinished')));
    }));
  }
  function backLink(hash, label) { return h('a', { class: 'back', href: '#' + hash }, '‹ ' + label); }
  function rowLink(hash, title, detail, count, num) {
    return h('li', null, h('a', { class: 'row', href: '#' + hash },
      num ? h('span', { class: 'num' }, num) : null,
      h('span', { class: 'grow' }, h('span', { class: 't' }, title), detail ? h('span', { class: 'd' }, detail) : null),
      count != null ? h('span', { class: 'n' }, count) : null,
      h('span', { class: 'chev' }, '›')));
  }

  var WAYS = [['free', 'freely'], ['outline', 'as an outline sketch'], ['lifecalling', 'around one big question'], ['hotseat', 'in the hot seat'], ['seed', 'from a seed'], ['onehour', 'by the one-hour recipe']];
  var plan = null;   // what the sentence on the home page currently says
  function home(quick) {
    if (!plan) plan = { way: 'free', goal: defaultGoal('free'), about: '' };
    var t = TECH[plan.way], way = WAYS.filter(function (w) { return w[0] === plan.way; })[0][1];
    function begin() { var p = plan; plan = null; newSession(p.way, null, null, { goal: p.goal, seed: p.about, auto: true }); }
    var wayPick = pick(way, function () {
      return WAYS.map(function (w) { return [w[1], function () { plan.way = w[0]; plan.goal = defaultGoal(w[0]); home(true); }]; })
        .concat([['All 26 techniques', function () { go('techniques'); }, 'more']]);
    });
    var about = aboutField(plan.about, 'anything', function (v) { plan.about = v; }, begin);
    var total = t.phases ? t.phases.reduce(function (a, p) { return a + p.minutes; }, 0) : 0;
    var say = ['Write ', total ? 'for ' + minutesPhrase(total) + ', ' : t.id === 'hotseat' ? '' : ['for ', h('span', { class: 'nb' }, goalPick(plan.goal, function () {}), ','), ' '], h('span', { class: 'nb' }, wayPick, ','), ' about ', about.el, about.stop];

    var top = [];
    if (damaged) top.push(h('p', null, 'The writing saved in this browser could not be read. It has been put aside, not deleted. ' + (disk.ready ? 'What you see now comes from your folder.' : 'Choose your folder, or import your latest export, to carry on.')));
    if (!storageOK) top.push(h('p', null, 'This browser is not letting Freewriting Studio save. If you are in Private Browsing, switch it off and open the app again.'));
    var since = Date.now() - (db.meta.lastExport || db.meta.firstUse);
    if (!disk.ready && totalItems(db) > 0 && since > 7 * DAY && Date.now() > (db.meta.snooze || 0)) {
      top.push(h('p', null, db.meta.lastExport ? 'It has been ' + inWords(Math.floor(since / DAY)) + ' days since your last backup. ' : 'You have not made a backup yet. ',
        quietLink('Export now', exportAll), ' ', quietLink('Tomorrow', function () { db.meta.snooze = Date.now() + DAY; persist(); route(); })));
    }
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var installed = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    if (ios && !installed && !db.meta.tipDismissed) {
      top.push(h('p', null, 'In Safari, tap Share, then "Add to Home Screen". The iPhone is then far less likely to clear your saved work. ',
        quietLink('Got it', function () { db.meta.tipDismissed = true; persist(); route(); })));
    }
    var open = sorted(db.sessions).filter(function (s) { return !finished(s) && !isEmpty(s) && Date.now() - s.updated < 3 * DAY; })[0];
    show(scene({ cls: 'home', slow: quick !== true, circle: { seed: hash(dayKey(new Date())), ink: null, p: 1 }, top: top.length ? top : null, say: say, begin: begin,
      links: open ? quietLink('or carry on with ' + sessionName(open), 's/' + open.id) : null }));
  }

  var GROUPS = [
    ['To loosen up', ['vision', 'agreement', 'authority', 'morning', 'reflection']],
    ['To find the question', ['hotseat', 'lifecalling', 'seed', 'feelgoals', 'sift']],
    ['To give it shape', ['outline', 'washaway', 'gradual', 'birdseye', 'trees']],
    ['To borrow a voice', ['reenter', 'someone', 'speak', 'imitation', 'phrase']],
    ['To finish something', ['onehour', 'alternate', 'clarify', 'relay', 'association', 'tricks']]
  ];
  function techniquesScreen() {
    var what = h('div', { class: 'what', 'aria-live': 'polite' }, 'What do you need today?');
    show(h('section', { class: 'plain' }, h('h1', null, 'Twenty-six ways in.'), h('div', { class: 'tech' }, GROUPS.map(function (g) {
      return h('div', null, h('h2', null, g[0]), g[1].map(function (id) {
        var t = TECH[id];
        function say() { what.textContent = t.summary; }
        return h('a', { href: '#t/' + id, onmouseenter: say, onfocus: say }, t.name.replace(/^The /, '').replace(' Exercise', ''), h('span', null, t.summary));
      }));
    })), what));
  }

  function techScreen(id) {
    var t = TECH[id];
    if (!t || t.hidden) return techniquesScreen();
    var past = sorted(db.sessions.filter(function (s) { return s.technique === t.id && !isEmpty(s); }));
    var goal = t.kind === 'reference' || t.phases || t.id === 'hotseat' || t.id === 'gradual' ? null : defaultGoal(t.id);
    var note = goal ? capital(goalText(goal)) + '. You can change that before you begin.'
      : t.phases ? plural(t.phases.reduce(function (a, p) { return a + p.minutes; }, 0), 'minute') + ' in all. Each writing phase can be switched to a word goal before it begins.'
      : t.id === 'hotseat' ? 'You write the questions first. The clock starts after.'
      : t.id === 'gradual' ? 'Each pass is ' + goalText(defaultGoal('gradual')) + '. Come back to the same sketch to add the next one.' : null;
    var begin = t.kind === 'morning' ? function () { go('morning'); } : function () { newSession(t.id); };
    if (t.kind !== 'reference') keys = { enter: begin, focus: function () {} };
    show(h('section', { class: 'plain technique' }, backLink('techniques', 'Techniques'),
      h('div', { class: 'two' },
        h('div', null, h('h1', null, t.name), h('p', { class: 'lede' }, t.summary),
          t.kind === 'reference' ? null : h('div', { class: 'under' }, h('button', { class: 'begin', onclick: begin }, 'Begin', h('span', { class: 'ret' }, 'Return'))),
          note ? h('p', { class: 'hint' }, note) : null),
        h('div', null,
          t.how ? h('ol', { class: 'steps' }, t.how.map(function (x) { return h('li', null, x); })) : null,
          t.phases ? h('ol', { class: 'steps' }, t.phases.map(function (p) {
            return h('li', null, h('b', null, p.name), ' ', h('span', { class: 'soft' }, minutesPhrase(p.minutes) + (p.kind === 'write' ? '' : p.kind === 'mark' ? ', no typing' : ', editing allowed')));
          })) : null,
          h('p', { class: 'timing' }, h('span', { class: 'tag' }, t.timing.book ? '[Book]' : '[Suggested]'), ' ', capital(t.timing.text.replace(/\s*\(book\)/i, '').replace(/,? suggested/i, ''))),
          t.module ? h('p', { class: 'timing' }, 'Exercise ' + techNum(t) + ', from module ' + t.module + ', ' + MODULES[t.module - 1].name) : null)),
      past.length ? [h('h2', null, past.length === 1 ? 'One you have written' : capital(inWords(past.length)) + ' you have written'), wall(past)] : null));
  }

  function sessionScreen(id, view) {
    var s = db.sessions.filter(function (x) { return x.id === id; })[0];
    if (!s) return home();
    if (!s.restates) s.restates = [];
    var t = techOf(s);
    if (view === 'end') return endScreen(s, t);
    if (s.phases && t.phases) return phasedScreen(s, t);
    if (s.questions) return hotSeatScreen(s, t);
    if (s.passes) return gradualScreen(s, t);
    var status = h('p', { class: 'status' }, 'Saves by itself');
    var step = stepOf(s);
    // Write Into / Rewrite Into: the passage shows until the timer starts, then closes until the goal is reached.
    var sourceWrap = h('div', { class: 'incol' }), sourceBefore = h('div');
    function drawSource(phase) {
      sourceWrap.textContent = sourceBefore.textContent = '';
      if (!t.source) return;
      if (phase === 'before') {
        var ta = h('textarea', { class: 'small', value: s.source || '', placeholder: 'Paste the passage here if you like. Read it once. It closes when you begin.', 'aria-label': 'The passage' });
        ta.addEventListener('input', function () { s.source = ta.value; grow(ta); s.updated = Date.now(); save(); });
        add(sourceBefore, ta);
      } else if (phase === 'after' && (s.source || '').trim()) {
        sourceWrap.appendChild(h('details', { class: 'earlier-phase chrome' }, h('summary', null, 'The passage'), textBlock(s.source)));
      } else if (phase === 'during' && (s.source || '').trim()) {
        sourceWrap.appendChild(h('p', { class: 'hint chrome' }, 'The passage is closed until you reach the goal.'));
      }
    }
    var startedAlready = !!s.startedAt || s.secondsTaken > 0;
    drawSource(!startedAlready ? 'before' : s.reached ? 'after' : 'during');
    var w = writer(s, {
      id: s.id, circle: circleOf(s), auto: goNow === s.id,
      techId: step && step.minutes ? stepGoalKey(projectOf(s), step) : t.id,
      side: function () { return projectAside(s); }, sideLabel: projectAside(s) ? 'Notes' : null,
      label: step ? projectOf(s).name + '. ' + step.name : t.id === 'free' ? null : t.name, hint: step && step.hint,
      where: step ? step.name : t.name, setupExtra: t.source ? sourceBefore : null, setupLinks: quietLink('Back', backHash(s, t)),
      seedLabel: plainLabel((step && step.seedLabel) || t.seedLabel || 'About'), ask: t.ask || 'anything',
      countLines: !!t.lines,
      onStart: function () { drawSource('during'); },
      onReached: function () { drawSource('after'); },
      next: { label: 'Finish', run: function () { if (!(s.text || '').trim()) return toast('Nothing written yet'); go('s/' + s.id + '/end'); } },
      touch: function () { s.updated = Date.now(); save(); },
      leave: function () { if (isEmpty(s)) removeSession(s); persist(); }
    });
    goNow = null;
    show(crumb(s, t, step ? step.name : t.name), sourceWrap, w.el, status, sessionFoot(s, t));
    statusEl = status;
  }
  var goNow = null;   // the freewrite that should start writing at once, without its own start page
  function plainLabel(x) { return x.replace(/\s*\(optional\)/i, ''); }
  function crumb(s, t, title) {
    return h('div', { class: 'chrome crumb' }, backFor(s, t), h('p', null, title + ', ' + dateText(s.created)));
  }
  function minutesSpent(sec) { var m = Math.round(sec / 60); return m < 1 ? 'under a minute' : minutesPhrase(m); }
  // The moment after: the closed circle, and what you did.
  function endScreen(s, t) {
    var words = countWords(mainText(s)), p = projectOf(s), said;
    if (s.questions) said = [capital(inWords(s.questions.length)) + (s.questions.length === 1 ? ' question' : ' questions') + ', ' + plural(countWords(mainText(s)), 'word') + ', ' + minutesSpent(totalSeconds(s)) + '.'];
    else said = [words.toLocaleString('en-IN') + (words === 1 ? ' word' : ' words') + ' in ' + minutesSpent(totalSeconds(s)) + (s.reached && db.settings.agreement ? ', without looking back.' : '.')];
    var c = circleOf(s);
    show(scene({ cls: 'end', circle: c, label: p ? p.name + '. ' + (stepOf(s) || {}).name : s.seed ? firstLine(s.seed, 60) : t.id === 'free' ? null : t.name, say: said,
      begin: function () { go(p ? 'p/' + p.id : 's/' + s.id); }, beginLabel: p ? 'Back to the project' : 'Read it',
      links: [p ? quietLink('Read it', 's/' + s.id) : null, !finished(s) ? quietLink('Keep writing', function () { goNow = s.id; go('s/' + s.id); }) : null, quietLink('Leave it for now', '')] }));
  }

  function sessionFoot(s, t, copyWhat) {
    return h('div', { class: 'chrome foot' },
      quietLink('Copy the text', function () { copyText(copyWhat ? copyWhat() : mainText(s)); }),
      quietLink('Export as a text file', function () { exportOne(s); }),
      quietLink('Delete', function () {
        confirmBox('Delete this ' + (s.questions ? 'Hot Seat' : s.passes ? 'sketch' : 'freewrite') + '?', 'It will be removed from this device' + (disk.ready ? ' and from your folder.' : '.'), 'Delete it', function () {
          if (stopWriter) { var stop = stopWriter; stopWriter = null; stop(); }
          removeSession(s); persist(); go(backHash(s, t));
        }, true);
      }));
  }
  function textBlock(text, cls) { return h('div', { class: 'pintext' + (cls ? ' ' + cls : '') }, (text || '').trim() || h('span', { class: 'soft' }, 'Nothing written.')); }

  // The same, with a little space between lines, so each beat reads as one even when it wraps.
  function beatsBlock(text) {
    var lines = (text || '').split('\n').filter(function (l) { return l.trim(); });
    return lines.length ? h('div', { class: 'pintext beats' }, lines.map(function (l) { return h('p', null, l); })) : textBlock('');
  }

  /* ---------- phased techniques: sketches and recipes ---------- */

  // Split a freewrite into passages to mark: by line, with long lines cut at sentence ends.
  function chunksOf(text) {
    var out = [];
    (text || '').split(/\n+/).forEach(function (para) {
      para = para.trim();
      if (!para) return;
      if (para.length <= 320) { out.push(para); return; }
      var sents = para.match(/[^.!?]+[.!?]+["'”’)\]]*\s*|[^.!?]+$/g) || [para];
      var buf = '';
      sents.forEach(function (x) {
        if (buf && (buf + x).length > 320) { out.push(buf.trim()); buf = ''; }
        buf += x;
      });
      if (buf.trim()) out.push(buf.trim());
    });
    return out;
  }
  function strongOf(m) { return (m.chunks || []).filter(function (c, k) { return m.flags[k] === 'strong'; }); }
  function discarded(t, upTo) {
    var d = {};
    t.phases.forEach(function (p, k) { if (k <= upTo && p.discards != null) d[p.discards] = true; });
    return d;
  }
  function enterPhase(s, t, i) {
    var p = t.phases[i], ph = s.phases[i];
    if (p.kind === 'mark' && !ph.chunks) {
      ph.chunks = [];
      p.markFrom.forEach(function (j) { ph.chunks = ph.chunks.concat(chunksOf(s.phases[j].text)); });
      ph.flags = {};
    }
    if (p.from != null && !ph.filled) {
      var text = s.phases[p.from].text || '';
      if (p.dropDead != null) {
        var m = s.phases[p.dropDead];
        if (m.chunks && m.chunks.length) text = m.chunks.filter(function (c, k) { return m.flags[k] !== 'dead'; }).join('\n\n');
      }
      ph.text = text; ph.filled = true;
    }
  }
  function pinnedPanel(s, t, i) {
    var p = t.phases[i], ph = s.phases[i], parts = [];
    if (p.pin != null) {
      var label = t.phases[p.pin].name;
      if (p.hidePin && !ph.reached) {
        parts.push(h('div', { class: 'pin' }, h('span', { class: 'seed-label' }, label),
          h('p', { class: 'soft facedown' }, 'Face-down. It turns over when you reach the goal.')));
      } else parts.push(h('div', { class: 'pin' }, h('span', { class: 'seed-label' }, label), beatsBlock(s.phases[p.pin].text)));
    }
    if (p.keep != null) {
      var strong = strongOf(s.phases[p.keep]);
      parts.push(h('div', { class: 'pin' }, h('span', { class: 'seed-label' }, 'Keep (' + strong.length + ')'),
        strong.length ? h('ul', { class: 'keep' }, strong.map(function (x) { return h('li', null, x); }))
          : h('p', { class: 'soft' }, 'Nothing was marked strong.')));
    }
    if (p.kind !== 'mark') parts = parts.concat(projectParts(s));
    return parts.length ? h('aside', { class: 'pinned' }, parts) : null;
  }
  function earlierPhases(s, t, upTo, skipPinned) {
    var gone = discarded(t, upTo), items = [];
    for (var k = 0; k < upTo; k++) {
      var p = t.phases[k];
      if (p.kind === 'mark' || k === skipPinned) continue;
      var label = p.name + ', ' + plural(countWords(s.phases[k].text), 'word') + (gone[k] ? ', set aside' : '');
      items.push(h('details', { class: 'earlier-phase' }, h('summary', null, label), textBlock(s.phases[k].text)));
    }
    return items.length ? h('div', { class: 'chrome earlier-list' }, h('h2', null, 'Earlier phases'), items) : null;
  }

  // A countdown for phases where you don't type (Reread and mark).
  function phaseClock(rec, opts) {
    var running = false, lastTick = 0, interval = null, lastSaved = 0;
    var bar = clockBar(hash(opts.id), function () { return null; });
    var btn = tool('Start the clock', null, function () { if (running) pause(); else start(); }, 'go');
    var tools = h('div', { class: 'tools' }, btn, opts.next);
    function draw() {
      var total = rec.goal.minutes * 60, s = rec.secondsTaken || 0;
      bar.time.textContent = rec.reached ? clockText(s) + ' taken' : clockText(total - s) + ' left';
      bar.note.textContent = rec.reached ? 'Time is up' : '';
      bar.to(rec.reached ? 1 : s / total);
      btn.firstChild.textContent = running ? 'Pause' : (s > 0 ? 'Continue the clock' : 'Start the clock');
    }
    function tick() {
      var now = Date.now();
      if (now - lastTick > 5000) { lastTick = now; pause(); toast(AWAY); return; }   // the device slept
      rec.secondsTaken = (rec.secondsTaken || 0) + (now - lastTick) / 1000; lastTick = now;
      if (!rec.reached && rec.secondsTaken >= rec.goal.minutes * 60) {
        rec.reached = true; chime(); toast('Time is up. Move on when you\'re ready.');
        if (opts.onReached) opts.onReached();
        opts.touch();
      }
      if (now - lastSaved > 5000) { lastSaved = now; opts.touch(); }
      draw();
    }
    function start() { if (running) return; unlockAudio(); running = true; pauseNow = pause; lastTick = Date.now(); interval = setInterval(tick, 250); keepAwake(true); draw(); }
    function pause() { if (!running) return; tick(); running = false; pauseNow = null; clearInterval(interval); keepAwake(false); draw(); opts.touch(); }
    later(draw);
    return { bar: bar.el, tools: tools, start: start, stop: function () { if (running) { tick(); running = false; clearInterval(interval); } keepAwake(false); } };
  }

  function markList(ph, touch, onFirst) {
    if (!ph.chunks.length) return h('p', { class: 'empty' }, 'There is nothing to mark: the freewrite is empty.');
    var count = h('p', { class: 'markcount' });
    function drawCount() {
      var st = 0, dd = 0;
      Object.keys(ph.flags).forEach(function (k) { if (ph.flags[k] === 'strong') st++; else if (ph.flags[k] === 'dead') dd++; });
      count.textContent = st + ' strong, ' + dd + ' dead weight, ' + (ph.chunks.length - st - dd) + ' unmarked';
    }
    var list = h('div', { class: 'chunks' }, ph.chunks.map(function (c, k) {
      var bs = h('button', { class: 'mark' }, 'Strong'), bd = h('button', { class: 'mark' }, 'Dead weight');
      var card = h('div', { class: 'chunk' }, h('p', null, c), h('div', { class: 'markbtns' }, bs, bd));
      function draw() {
        card.classList.toggle('is-strong', ph.flags[k] === 'strong');
        card.classList.toggle('is-dead', ph.flags[k] === 'dead');
        bs.setAttribute('aria-pressed', ph.flags[k] === 'strong' ? 'true' : 'false');
        bd.setAttribute('aria-pressed', ph.flags[k] === 'dead' ? 'true' : 'false');
      }
      function set(v) { onFirst(); if (ph.flags[k] === v) delete ph.flags[k]; else ph.flags[k] = v; draw(); drawCount(); touch(); }
      bs.addEventListener('click', function () { set('strong'); });
      bd.addEventListener('click', function () { set('dead'); });
      draw();
      return card;
    }));
    drawCount();
    return h('div', null, count, list);
  }

  function phasedScreen(s, t) {
    if (s.done) return phasedDone(s, t);
    var i = Math.min(s.phaseIndex || 0, t.phases.length - 1), p = t.phases[i], ph = s.phases[i];
    enterPhase(s, t, i);
    var last = i === t.phases.length - 1;
    var touch = function () { s.updated = Date.now(); save(); };
    function next() {
      function goOn() {
        if (last) s.done = true; else s.phaseIndex = i + 1;
        s.updated = Date.now(); persist();
        if (last) go('s/' + s.id + '/end'); else route();
      }
      if (!ph.reached) confirmBox(last ? 'Finish before the time is up?' : 'Move on before the time is up?',
        'You won\'t come back to this phase. What you wrote is kept.', last ? 'Finish' : 'Move on', goOn);
      else goOn();
    }
    var step = stepOf(s), place = p.name + ', ' + (i + 1) + ' of ' + t.phases.length;
    var name = step ? projectOf(s).name + '. ' + step.name : t.name;
    var status = h('p', { class: 'status' }, 'Saves by itself'), main;
    if (p.kind === 'mark') {
      var nextTool = tool('Next', MOD + '\u21A9', next, 'nexttool' + (ph.reached ? ' ready' : ''));
      var clock = phaseClock(ph, { id: s.id + i, touch: touch, next: nextTool, onReached: function () { nextTool.classList.add('ready'); } });
      main = h('div', { class: 'desk' }, h('div', { class: 'leftcol' }, clock.bar),
        h('div', { class: 'page' }, h('h1', { class: 'small' }, p.name), h('p', { class: 'hint' }, p.hint), markList(ph, touch, function () { clock.start(); }), clock.tools));
      stopWriter = function () { clock.stop(); keys = null; stopWriter = null; persist(); };
      keys = { next: next, focus: function () {} };
    } else {
      var c = circleOf(s); c.p = Math.max(0.06, i / t.phases.length) || 1; if (!i) c.p = 1;
      main = writer(ph, {
        id: s.id + i, circle: c, auto: goNow === s.id && i === 0,
        techId: t.id + ':' + i, seedRec: s, seedLabel: plainLabel(t.seedLabel || 'About'), ask: t.ask || 'anything', seedFixed: i > 0,
        label: [name + ', ' + (i + 1) + ' of ' + t.phases.length], verb: p.say || p.name, hint: p.hint,
        prefilled: p.kind === 'edit', noLock: p.kind === 'edit', timeOnly: p.kind !== 'write',
        placeholder: p.kind === 'edit' ? 'Nothing carried over. Write here.' : undefined,
        touch: touch,
        side: function () { return pinnedPanel(s, t, i); },
        sideLabel: p.pin != null && /sketch/i.test(t.phases[p.pin].name) ? 'Sketch' : p.keep != null ? 'Keep' : pinnedPanel(s, t, i) ? 'Notes' : null,
        where: place, setupLinks: [i ? quietLink('Skip this phase', next) : null, quietLink('Back', backHash(s, t))],
        next: { label: last ? 'Finish' : 'Next', run: next },
        leave: function () { if (!(s.phaseIndex || 0) && isEmpty(s)) removeSession(s); persist(); }
      }).el;
    }
    goNow = null;
    show(crumb(s, t, name + '. ' + place), main, status, earlierPhases(s, t, i, p.pin), sessionFoot(s, t));
    statusEl = status;
  }

  // A finished piece: its circle on the left, the text on the right, still open for changes.
  function readDesk(c, lines, content) {
    return h('div', { class: 'desk' }, h('div', { class: 'leftcol' }, h('div', { class: 'bar' }, circle(c, ROOMY.matches ? 190 : 74), h('div', { class: 'count' }, lines.map(function (l) { return h('div', null, l); })))),
      h('div', { class: 'page' }, content));
  }
  function phasedDone(s, t) {
    var lastPh = s.phases[s.phases.length - 1];
    var box = h('textarea', { class: 'writing', value: lastPh.text || '', 'aria-label': t.result ? 'Your summary' : 'The finished piece' });
    box.addEventListener('input', function () { lastPh.text = box.value; s.updated = Date.now(); grow(box); save(); });
    var status = h('p', { class: 'status' }, 'Saved on this device');
    show(crumb(s, t, firstLine(s.seed, 60) || t.name),
      readDesk(circleOf(s), [minutesSpent(totalSeconds(s)), plural(countWords(lastPh.text), 'word')], [h('p', { class: 'hint' }, t.result || 'The finished piece. You can still change it.'), box]),
      status, earlierPhases(s, t, s.phases.length - 1, null), sessionFoot(s, t));
    statusEl = status;
  }

  /* ---------- Hot Seat ---------- */

  function hotSeatScreen(s, t) {
    if (!s.hs) s.hs = { minutes: 1, index: 0, state: 'setup' };
    var touch = function () { s.updated = Date.now(); save(); };
    var step = stepOf(s), head = crumb(s, t, step ? step.name : t.name);
    goNow = null;
    if (s.hs.state === 'setup') return hotSeatSetup(s, t, head, touch);
    if (s.hs.state === 'done' || s.hs.index >= s.questions.length) { s.hs.state = 'done'; return hotSeatDone(s, t, head); }
    return hotSeatRun(s, t, head, touch);
  }

  function hotSeatSetup(s, t, head, touch) {
    var list = h('div', { class: 'qlist' });
    function ready() { return s.questions.some(function (q) { return q.q.trim(); }); }
    function begin() {
      if (!ready()) return toast('Write a question first');
      s.questions = s.questions.filter(function (q) { return q.q.trim(); });
      s.hs.state = 'running'; s.hs.index = 0; s.hs.auto = true;
      db.settings.lastGoal.hotseat = { mode: 'time', minutes: s.hs.minutes, words: 100, endOn: 'first' };
      persist(); route();
    }
    function drawList(focusLast) {
      list.textContent = '';
      s.questions.forEach(function (q, k) {
        var ta = h('textarea', { class: 'small', rows: '1', value: q.q, placeholder: 'A pointed question', 'aria-label': 'Question ' + (k + 1) });
        ta.addEventListener('input', function () { q.q = ta.value; grow(ta); touch(); });
        ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing) { e.preventDefault(); s.questions.splice(k + 1, 0, { q: '', a: '', seconds: 0 }); touch(); drawList(); list.querySelectorAll('textarea')[k + 1].focus(); } });
        list.appendChild(h('div', { class: 'setrow' }, h('span', { class: 'setnum' }, k + 1), ta,
          h('button', { class: 'quiet', 'aria-label': 'Remove question ' + (k + 1), onclick: function () { s.questions.splice(k, 1); touch(); drawList(); } }, 'Remove')));
      });
      if (list.isConnected) growAll(list);
      if (focusLast) { var all = list.querySelectorAll('textarea'); if (all.length) all[all.length - 1].focus(); }
    }
    function addQ(text) { s.questions.push({ q: text || '', a: '', seconds: 0 }); }
    if (!s.questions.length) addQ();
    drawList();
    var about = aboutField(s.seed, 'anything', function (v) { s.seed = v; touch(); }, function () { var f = list.querySelector('textarea'); if (f) f.focus(); });
    var minsPick = pick(capital(minutesPhrase(s.hs.minutes)), function () {
      return [1, 2, 3, 5].map(function (n) { return [minutesPhrase(n), function () { s.hs.minutes = n; minsPick.textContent = capital(minutesPhrase(n)); touch(); }]; });
    });
    stopWriter = function () { stopWriter = null; keys = null; if (isEmpty(s) && !(s.seed || '').trim()) removeSession(s); persist(); };
    keys = { next: begin, focus: function () {} };
    show(head, h('section', { class: 'plain hotsetup' },
      h('p', { class: 'say' }, 'Questions about ', about.el, about.stop, ' ', minsPick, ' each.'),
      h('p', { class: 'hint' }, 'Write them before the clock starts. Then each one gets its own circle, and the next comes up by itself.'),
      projectAside(s), list,
      h('div', { class: 'under' }, h('button', { class: 'begin', onclick: begin }, 'Begin', kbd(MOD + '\u21A9')), quietLink('Add a question', function () { addQ(); touch(); drawList(true); }),
        (t.sets || []).map(function (set) {
          return quietLink('Add the ' + inWords(set.questions.length) + ' column questions', function () { s.questions = s.questions.filter(function (q) { return q.q.trim(); }); set.questions.forEach(addQ); touch(); drawList(); });
        }))));
  }

  function hotSeatRun(s, t, head, touch) {
    var k = s.hs.index, total = s.questions.length;
    var running = false, lastTick = 0, interval = null, lastSaved = 0, before = 0, meter = null;
    var counter = h('p', { class: 'where' }), qEl = h('p', { class: 'hsq' });
    var bar = clockBar(1, function () { return q().ink; });
    var box = h('textarea', { class: 'writing hs', 'aria-label': 'Your answer', spellcheck: 'false', placeholder: 'Answer fast.' });
    var goBtn = tool('Pause', 'Esc', function () { if (running) pause(); else { start(); box.focus({ preventScroll: true }); } }, 'go');
    var nextBtn = tool('Next question', MOD + '\u21A9', function () { if (running) tick(); if (k < total) advance(false); }, 'nexttool');
    function q() { return s.questions[k]; }
    function load() {
      counter.textContent = 'Question ' + inWords(k + 1) + ' of ' + inWords(total);
      qEl.textContent = q().q;
      box.value = q().a || ''; before = box.value.length; grow(box);
      meter = inkMeter(q()); meter.step(0);
      bar.fresh(hash(s.id + k));
      nextBtn.firstChild.textContent = k === total - 1 ? 'Finish' : 'Next question';
      later(draw);
    }
    function draw() {
      if (k >= total) return;
      var limit = s.hs.minutes * 60, sec = q().seconds || 0;
      bar.time.textContent = clockText(limit - sec) + ' left';
      bar.words.textContent = plural(countWords(box.value), 'word');
      bar.note.textContent = running ? '' : 'Paused. Type to carry on.';
      bar.to(sec / limit);
      goBtn.firstChild.textContent = running ? 'Pause' : (sec > 0 || k > 0 ? 'Continue' : 'Start');
    }
    function tick() {
      var now = Date.now();
      if (now - lastTick > 5000) { lastTick = now; pause(); toast(AWAY); return; }   // the device slept
      q().seconds = (q().seconds || 0) + (now - lastTick) / 1000; lastTick = now;
      meter.step(q().seconds / (s.hs.minutes * 60));
      if (now - lastSaved > 5000) { lastSaved = now; touch(); }
      if (q().seconds >= s.hs.minutes * 60) { q().seconds = s.hs.minutes * 60; advance(true); return; }
      draw();
    }
    function start() { if (running) return; unlockAudio(); running = true; pauseNow = pause; lastTick = Date.now(); interval = setInterval(tick, 250); keepAwake(true); document.body.classList.add('writing'); draw(); }
    function pause() {
      if (!running) return;
      tick();
      if (!running) return;   // that tick finished the last question
      running = false; pauseNow = null; clearInterval(interval); keepAwake(false); document.body.classList.remove('writing'); draw(); persist();
    }
    function advance(auto) {
      if (auto) chime();
      k++; s.hs.index = k; touch();
      if (k >= total) {
        running = false; pauseNow = null; clearInterval(interval); keepAwake(false);
        s.hs.state = 'done'; persist(); stopWriter = null; go('s/' + s.id + '/end'); return;
      }
      lastTick = Date.now();
      load(); box.focus({ preventScroll: true });
    }
    guard(box, function () { return db.settings.agreement; }, function () { if (!running) start(); });
    box.addEventListener('input', function () { q().a = box.value; meter.typed(box.value.length - before); before = box.value.length; grow(box); touch(); });
    load();
    keys = { esc: function () { if (!running) return false; pause(); }, next: function () { nextBtn.click(); }, focus: function () { if (running) box.focus(); } };
    stopWriter = function () {
      if (running) { tick(); running = false; clearInterval(interval); }
      keepAwake(false); document.body.classList.remove('writing'); keys = null; stopWriter = null; persist();
    };
    var status = h('p', { class: 'status' }, 'Saves by itself');
    show(head, h('div', { class: 'desk hot' }, h('div', { class: 'leftcol' }, bar.el, h('aside', { class: 'side' }, projectAside(s))),
      h('div', { class: 'page' }, counter, qEl, box)), h('div', { class: 'tools' }, goBtn, nextBtn), status, sessionFoot(s, t));
    statusEl = status;
    if (s.hs.auto) { delete s.hs.auto; later(function () { start(); box.focus({ preventScroll: true }); }); }
  }

  function hotSeatDone(s, t, head) {
    show(head, readDesk(circleOf(s), [minutesSpent(totalSeconds(s)), plural(countWords(mainText(s)), 'word')],
      s.questions.map(function (q) { return h('div', { class: 'qa' }, h('p', { class: 'hsq small' }, q.q), textBlock(q.a)); })),
      h('div', { class: 'chrome foot' }, quietLink('Use these questions again', function () {
        var n = { id: uid(), technique: 'hotseat', seed: s.seed, restates: [], created: Date.now(), updated: Date.now(),
          questions: s.questions.map(function (q) { return { q: q.q, a: '', seconds: 0 }; }), hs: { minutes: s.hs.minutes, index: 0, state: 'setup' } };
        db.sessions.push(n); persist(); go('s/' + n.id);
      })),
      sessionFoot(s, t, function () { return bodyMarkdown(s, t); }));
  }

  /* ---------- Gradual Sketch ---------- */

  function gapText(text) {
    var el = h('div', { class: 'pintext' });
    (text || '').split(/(\[[^\]\n]*\])/).forEach(function (part) {
      if (/^\[[^\]\n]*\]$/.test(part)) el.appendChild(h('mark', { class: 'gap' }, part));
      else if (part) el.appendChild(document.createTextNode(part));
    });
    if (!(text || '').trim()) el.appendChild(h('span', { class: 'soft' }, 'Nothing written.'));
    return el;
  }
  function gradualScreen(s, t) {
    var touch = function () { s.updated = Date.now(); save(); };
    var cur = s.passes[s.passes.length - 1];
    // Today's pass stays open until its goal is reached; a pass from an earlier day is finished as it stands.
    var active = cur && !cur.reached && dayKey(new Date(cur.created)) === dayKey(new Date()) ? cur : null;
    var earlier = active ? s.passes.slice(0, -1) : s.passes;
    var gaps = 0;
    s.passes.forEach(function (p) { gaps += ((p.text || '').match(/\[[^\]\n]*\]/g) || []).length; });
    var passCards = function () {
      return earlier.map(function (p, k) {
        return h('div', { class: 'pass' }, h('p', { class: 'seed-label' }, 'Pass ' + inWords(k + 1) + ', ' + dateText(p.created)), gapText(p.text));
      });
    };
    var status = h('p', { class: 'status' }, 'Saves by itself'), body;
    if (active) {
      body = writer(active, {
        id: active.id, circle: { seed: hash(active.id), ink: null, p: 1 }, auto: goNow === s.id,
        side: function () { return earlier.length ? h('div', { class: 'pinned' }, passCards()) : null; }, sideLabel: earlier.length ? 'Passes' : null,
        label: 'Gradual Sketch, pass ' + inWords(s.passes.length), verb: 'Sketch', where: 'Pass ' + inWords(s.passes.length), hint: 'What you know so far. Put what you don\'t know in [square brackets].',
        techId: 'gradual', seedRec: s, seedLabel: plainLabel(t.seedLabel), ask: t.ask, seedFixed: s.passes.length > 1, setupLinks: quietLink('Back', backHash(s, t)),
        placeholder: 'What you know so far.', touch: touch,
        next: { label: 'Finish', run: function () { go('s/' + s.id + '/end'); } },
        leave: function () {
          if (!(active.text || '').trim() && s.passes.length > 1) s.passes.splice(s.passes.indexOf(active), 1);
          if (isEmpty(s)) removeSession(s);
          persist();
        }
      }).el;
    } else {
      body = readDesk(circleOf(s), [plural(s.passes.length, 'pass', 'passes'), gaps ? plural(gaps, 'gap') + ' still open' : ''], [passCards(),
        h('div', { class: 'under' }, h('button', { class: 'begin', onclick: function () { s.passes.push(newPass()); persist(); route(); } }, 'Add pass ' + inWords(s.passes.length + 1)))]);
    }
    goNow = null;
    show(crumb(s, t, firstLine(s.seed, 60) || t.name), body, status, sessionFoot(s, t));
    statusEl = status;
  }

  /* ---------- Projects ---------- */

  var PIPES = window.FS_PIPELINES;
  var COLUMN_STUDIO = 'https://shiny-platypus-5bd643.netlify.app/';
  function projectById(id) { return db.projects.filter(function (p) { return p.id === id; })[0]; }
  function projectOf(s) { var p = s && s.projectId ? projectById(s.projectId) : null; return p && PIPES[p.pipeline] ? p : null; }
  function stepOf(s) {
    var p = projectOf(s);
    return p ? PIPES[p.pipeline].steps.filter(function (st) { return st.key === s.stepKey; })[0] || null : null;
  }
  function backHash(s, t) { var p = projectOf(s); return p ? 'p/' + p.id : t.id === 'free' ? '' : 't/' + t.id; }
  function backFor(s, t) {
    var p = projectOf(s);
    return p ? backLink('p/' + p.id, p.name) : t.id === 'free' ? backLink('', 'Write') : backLink('t/' + t.id, t.name);
  }
  function stepSession(p, key) { var id = p.steps[key]; return id ? db.sessions.filter(function (x) { return x.id === id; })[0] : null; }
  function anchorsText(p) {
    return (p.anchors || []).filter(function (a) { return (a.text || '').trim(); }).map(function (a) {
      return '• ' + a.text.trim() + ((a.source || '').trim() ? ' (' + a.source.trim() + ')' : '') + (a.checked ? '' : ' [not checked yet]');
    }).join('\n');
  }
  function stepOutput(p, key) {
    if (key === 'anchors') return anchorsText(p);
    var s = stepSession(p, key);
    if (!s) return '';
    if (s.questions) return s.questions.filter(function (q) { return (q.a || '').trim(); }).map(function (q) { return q.q.trim() + '\n' + q.a.trim(); }).join('\n\n');
    // A sketch and its fill-in are both worth seeing later; a recipe hands on only its result.
    if (s.phases && s.phases.every(function (ph) { return ph.kind === 'write'; })) {
      return s.phases.filter(function (ph) { return (ph.text || '').trim(); }).map(function (ph) { return ph.name.toUpperCase() + '\n' + ph.text.trim(); }).join('\n\n');
    }
    return mainText(s);
  }
  // What earlier steps produced, shown beside a step that asks for it.
  function projectParts(s) {
    var step = stepOf(s), p = projectOf(s);
    if (!step || !step.show) return [];
    var steps = PIPES[p.pipeline].steps;
    return step.show.map(function (key) {
      var st = steps.filter(function (x) { return x.key === key; })[0], text = stepOutput(p, key);
      if (!st || !text.trim()) return null;
      return h('div', { class: 'pin' }, h('span', { class: 'seed-label' }, st.name), beatsBlock(text));
    }).filter(Boolean);
  }
  function projectAside(s) { var parts = projectParts(s); return parts.length ? h('aside', { class: 'pinned' }, parts) : null; }
  function stepState(p, st) {
    if (st.kind === 'anchors') {
      var filled = (p.anchors || []).filter(function (a) { return (a.text || '').trim(); });
      return filled.filter(function (a) { return a.checked; }).length >= 2 ? 'done' : filled.length ? 'going' : 'todo';
    }
    var s = stepSession(p, st.key);
    return !s ? 'todo' : finished(s) ? 'done' : 'going';
  }
  // A step keeps its own goal, apart from the one last used for the same technique elsewhere.
  function stepGoalKey(p, st) { return 'step:' + p.pipeline + ':' + st.key; }
  function stepGoal(p, st) {
    return copyGoal(db.settings.lastGoal[stepGoalKey(p, st)] || { mode: 'time', minutes: st.minutes, words: st.minutes * 40, endOn: 'first' });
  }
  function stepMinutes(p, st) {
    if (st.kind === 'anchors') return 'no timer';
    var t = TECH[st.tech], open = stepSession(p, st.key);
    if (st.minutes) {
      var g = (open && open.goal) || stepGoal(p, st);
      return g.mode === 'time' ? g.minutes + ' min' : goalText(g);
    }
    if (t.phases) return t.phases.reduce(function (a, q) { return a + q.minutes; }, 0) + ' min';
    if (st.questions) return st.questions.length + ' × 1 min';
    return goalText(defaultGoal(t.id));
  }
  function openStep(p, st) {
    if (st.kind === 'anchors') return go('p/' + p.id + '/anchors');
    var s = stepSession(p, st.key);
    if (s) return go('s/' + s.id);
    newSession(st.tech, p, st);
  }

  function stepCircle(p, st, size) {
    var state = stepState(p, st), s = st.kind === 'anchors' ? null : stepSession(p, st.key);
    if (state === 'todo') return h('span', { class: 'dot' + (st.optional ? ' faint' : ''), style: 'width:' + size + 'px;height:' + size + 'px' });
    var c = s ? circleOf(s) : { seed: hash(p.id + st.key), ink: null, p: 1 };
    if (state === 'going') c.p = Math.min(0.7, Math.max(0.2, c.p));
    return circle(c, size);
  }
  function projectsScreen() {
    var list = sorted(db.projects.filter(function (p) { return PIPES[p.pipeline]; }));
    show(h('section', { class: 'plain' }, h('h1', null, list.length ? 'A column or a scene, step by step.' : 'Nothing under way. Begin a column, or a scene.'),
      h('div', { class: 'under' }, Object.keys(PIPES).map(function (k) { return h('button', { class: 'begin', onclick: function () { newProject(k); } }, 'New ' + PIPES[k].name.toLowerCase()); })),
      h('div', { class: 'projects' }, list.map(function (p) {
        var steps = PIPES[p.pipeline].steps.filter(function (st) { return !st.optional; });
        var done = steps.filter(function (st) { return stepState(p, st) === 'done'; }).length;
        return h('a', { class: 'project', href: '#p/' + p.id }, h('b', null, p.name), h('span', { class: 'soft' }, PIPES[p.pipeline].name + ', ' + inWords(done) + ' of ' + inWords(steps.length) + ' steps done'),
          h('span', { class: 'path' }, steps.map(function (st) { return stepCircle(p, st, 46); })));
      }))));
  }
  function newProject(kind) {
    var inp = h('input', { type: 'text', placeholder: 'Working title', 'aria-label': 'Project name' });
    modal('New ' + PIPES[kind].name.toLowerCase(), h('div', null, h('p', { class: 'soft' }, PIPES[kind].blurb), inp), [
      { label: 'Create', primary: true, run: function () {
        var p = { id: uid(), name: inp.value.trim() || 'Untitled', pipeline: kind, steps: {}, anchors: [], created: Date.now(), updated: Date.now() };
        db.projects.push(p); persist(); go('p/' + p.id);
      } },
      { label: 'Cancel' }
    ]);
    setTimeout(function () { inp.focus(); }, 50);
  }

  function projectScreen(id) {
    var p = projectById(id);
    if (!p || !PIPES[p.pipeline]) return projectsScreen();
    var pipe = PIPES[p.pipeline];
    var name = h('input', { type: 'text', class: 'name', value: p.name, 'aria-label': 'Project name' });
    name.addEventListener('input', function () { p.name = name.value; p.updated = Date.now(); save(); });
    var next = pipe.steps.filter(function (st) { return !st.optional && stepState(p, st) !== 'done'; })[0];
    var rows = pipe.steps.map(function (st) {
      var state = stepState(p, st), s = st.kind === 'anchors' ? null : stepSession(p, st.key);
      var detail = [state === 'done' ? 'Done' : state === 'going' ? 'Under way' : st.optional ? 'Only if you need it' : null, stepMinutes(p, st)];
      if (s && countWords(mainText(s))) detail.push(plural(countWords(mainText(s)), 'word'));
      if (st.kind === 'anchors' && p.anchors.length) detail.push(p.anchors.filter(function (a) { return a.checked && (a.text || '').trim(); }).length + ' checked');
      return h('li', { class: st === next ? 'step-next' : state }, h('button', { onclick: function () { openStep(p, st); } }, stepCircle(p, st, 58),
        h('span', null, h('b', null, st.name), h('span', { class: 'soft' }, detail.filter(Boolean).join(', ')))));
    });
    var begin = function () { openStep(p, next); };
    if (next) keys = { enter: begin, focus: function () {} };
    show(h('section', { class: 'plain oneproject' }, backLink('projects', 'Projects'), name, h('p', { class: 'lede' }, pipe.blurb),
      h('div', { class: 'under' }, next ? h('button', { class: 'begin', onclick: begin }, (stepState(p, next) === 'going' ? 'Carry on: ' : 'Next: ') + next.name, h('span', { class: 'ret' }, 'Return')) : h('p', null, 'Every step is done.')),
      h('ol', { class: 'stepslist' }, rows),
      pipe.skip ? h('p', { class: 'hint' }, pipe.skip) : null,
      handoff(p),
      h('div', { class: 'foot' }, quietLink('Delete this project', function () {
        confirmBox('Delete this project?', 'The project goes. Its freewrites stay, under Saved.', 'Delete the project', function () {
          db.sessions.forEach(function (s) { if (s.projectId === p.id) { delete s.projectId; delete s.stepKey; } });
          db.projects = db.projects.filter(function (x) { return x !== p; }); forget(p); persist(); go('projects');
        }, true);
      }))));
  }

  function blankAnchor() { return { id: uid(), text: '', source: '', checked: false }; }
  function anchorsScreen(id) {
    var p = projectById(id);
    if (!p || !PIPES[p.pipeline]) return projectsScreen();
    var st = PIPES[p.pipeline].steps.filter(function (x) { return x.kind === 'anchors'; })[0];
    if (!p.anchors.length) p.anchors.push(blankAnchor(), blankAnchor());
    var list = h('div'), countEl = h('p', { class: 'markcount' });
    function count() {
      var c = p.anchors.filter(function (a) { return a.checked && (a.text || '').trim(); }).length;
      countEl.textContent = c >= 2 ? plural(c, 'anchor') + ' checked. Enough to build on.' : plural(c, 'anchor') + ' checked so far. You want two or three.';
    }
    function touch() { p.updated = Date.now(); save(); count(); }
    function draw() {
      list.textContent = '';
      p.anchors.forEach(function (a, k) {
        var text = h('textarea', { class: 'small', value: a.text, placeholder: 'The fact, date, announcement or quote', 'aria-label': 'Anchor ' + (k + 1) });
        text.addEventListener('input', function () { a.text = text.value; grow(text); touch(); });
        var src = h('input', { type: 'text', value: a.source || '', placeholder: 'Where you checked it: a link or a source', 'aria-label': 'Source for anchor ' + (k + 1) });
        src.addEventListener('input', function () { a.source = src.value; touch(); });
        var c = h('input', { type: 'checkbox', checked: a.checked });
        c.addEventListener('change', function () { a.checked = c.checked; touch(); });
        list.appendChild(h('div', { class: 'anchor' }, h('p', { class: 'seed-label' }, 'Anchor ' + (k + 1)), text, src,
          h('div', { class: 'anchor-foot' }, h('label', { class: 'tick' }, c, h('span', null, 'Checked against the source')),
            h('button', { class: 'link danger', onclick: function () { p.anchors.splice(k, 1); touch(); draw(); } }, 'Remove'))));
      });
      if (list.isConnected) growAll(list);
    }
    draw(); count();
    var status = h('p', { class: 'status' }, 'Saves by itself');
    show(h('section', { class: 'plain' }, backLink('p/' + p.id, p.name), h('h1', null, st.name), h('p', { class: 'lede' }, st.hint), list,
      h('div', { class: 'under' }, h('a', { class: 'begin', href: '#p/' + p.id }, 'Back to the project'), quietLink('Add an anchor', function () { p.anchors.push(blankAnchor()); touch(); draw(); }), countEl), status));
    statusEl = status;
  }

  // Column Studio lives at another address, so it can't read this app's storage.
  // The draft travels as a file in Column Studio's own backup format, which its Import merges in.
  function handoff(p) {
    var draft = stepOutput(p, 'draft');
    if (!draft.trim()) return null;
    if (p.pipeline !== 'column') {
      return h('div', null, h('h2', null, 'The scene'), h('button', { class: 'btn', onclick: function () { copyText(draft); } }, 'Copy the draft'));
    }
    var ds = stepSession(p, 'draft');
    return h('div', null, h('h2', null, 'Send to Column Studio'),
      ds && !finished(ds) ? h('p', { class: 'hint' }, 'The draft step isn\'t finished yet. This sends what\'s there now.') : null,
      h('button', { class: 'btn primary', onclick: function () { columnFile(p, draft); } }, 'Make a Column Studio import file'),
      h('button', { class: 'btn', onclick: function () { copyText(draft); } }, 'Copy the draft'),
      h('div', { class: 'note' },
        h('p', null, 'Then open ', h('a', { href: COLUMN_STUDIO, target: '_blank', rel: 'noopener' }, 'Column Studio'),
          '. At the bottom of its home page, under Backup, tap Import, choose the file and pick "Add to what is here". The draft arrives as a column called "' + p.name + '", marked Drafting.'),
        h('p', { style: 'margin:0' }, 'Send it again after more work and Column Studio keeps whichever version was edited last. Nothing else there is touched.')));
  }
  function columnFile(p, draft) {
    var col = { id: 'fw' + p.id, title: p.name, status: 'Drafting', created: p.created, updated: Date.now(), answers: {}, draft: draft.trim() };
    var payload = JSON.stringify({ app: 'column-studio', version: 1, columns: [col], ideas: [], stuck: {}, firstUse: Date.now(), lastExport: 0, exported: Date.now() }, null, 1);
    shareFile('column-studio-backup-from-freewriting-' + stamp() + '.json', payload, 'application/json', function () { toast('File made. Import it in Column Studio.'); });
  }

  /* ---------- Stuck and Stats ---------- */

  function stuckScreen() {
    show(h('section', { class: 'plain' }, backLink('settings', 'Settings'), h('h1', null, 'Seven ways back in.'),
      h('p', { class: 'lede' }, 'For when the pen stops. From Webber\'s Bag of Tricks and Navigate by Association. While you write, Stuck? opens the same list and the clock keeps running.'),
      h('ol', { class: 'steps stucklist' }, STUCK.map(function (m) { return h('li', null, h('b', null, m[0]), ' ', m[1]); })),
      h('p', null, quietLink('Bag of Tricks, in Techniques', 't/tricks'))));
  }

  // Count only freewritten words: editing and polishing phases rework words already counted.
  function writtenWords(s) {
    if (s.phases) return s.phases.reduce(function (a, p) { return a + (p.kind === 'write' ? countWords(p.text) : 0); }, 0);
    if (s.questions) return s.questions.reduce(function (a, q) { return a + countWords(q.a); }, 0);
    if (s.passes) return s.passes.reduce(function (a, p) { return a + countWords(p.text); }, 0);
    return countWords(s.text);
  }
  function writtenSeconds(s) {
    if (s.phases) return s.phases.reduce(function (a, p) { return a + (p.kind === 'write' ? p.secondsTaken || 0 : 0); }, 0);
    return totalSeconds(s);
  }
  function sittings() {
    var out = [];
    db.sessions.forEach(function (s) {
      if (isEmpty(s)) return;
      out.push({ day: dayKey(new Date(s.created)), words: writtenWords(s), secs: writtenSeconds(s), tech: s.technique });
    });
    db.morning.forEach(function (m) {
      if (!(m.text || '').trim()) return;
      out.push({ day: m.date, words: countWords(m.text), secs: m.secondsTaken || 0, tech: 'morning' });
    });
    return out;
  }
  function bestStreak() {
    var daysDone = db.morning.filter(function (m) { return (m.text || '').trim(); }).map(function (m) { return m.date; }).sort();
    var best = 0, run = 0, prev = null;
    daysDone.forEach(function (k) {
      var d = keyDate(k);
      if (prev) { var p = new Date(prev); p.setDate(p.getDate() + 1); run = dayKey(p) === k ? run + 1 : 1; } else run = 1;
      prev = d; if (run > best) best = run;
    });
    return best;
  }
  function statsLine() {
    var all = sittings();
    if (!all.length) return 'Nothing written yet';
    return all.reduce(function (a, x) { return a + x.words; }, 0).toLocaleString('en-IN') + ' words in ' + plural(all.length, 'sitting');
  }
  function statsScreen() {
    var all = sittings();
    if (!all.length) {
      return show(h('section', { class: 'plain' }, backLink('settings', 'Settings'), h('h1', null, 'Nothing written yet.'), h('p', { class: 'lede' }, 'Your words, pace and mornings show up here once you begin.')));
    }
    var words = 0, secs = 0, timedWords = 0, timedSecs = 0;
    all.forEach(function (x) { words += x.words; secs += x.secs; if (x.secs >= 60) { timedWords += x.words; timedSecs += x.secs; } });
    var pace = timedSecs ? Math.round(timedWords / timedSecs * 3600) : 0;
    var byDay = {}, daysList = [];
    all.forEach(function (x) { byDay[x.day] = (byDay[x.day] || 0) + x.words; });
    for (var i = 13; i >= 0; i--) { var d = new Date(); d.setDate(d.getDate() - i); daysList.push(dayKey(d)); }
    var max = Math.max.apply(null, daysList.map(function (k) { return byDay[k] || 0; }).concat([1]));
    // Ink drops: the area of each one is the day's words
    var drops = h('div', { class: 'drops', role: 'img', 'aria-label': 'Words written each day for the last fourteen days' }, daysList.map(function (k) {
      var n = byDay[k] || 0, dd = keyDate(k), size = n ? Math.max(7, Math.round(Math.sqrt(n / max) * 62)) : 3;
      return h('div', { title: dd.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ': ' + plural(n, 'word') },
        h('span', { class: 'n' }, n ? n.toLocaleString('en-IN') : ''), h('i', { class: n ? null : 'none', style: 'width:' + size + 'px;height:' + size + 'px' }), h('span', { class: 'dd' }, dd.getDate()));
    }));
    var counts = {};
    all.forEach(function (x) { counts[x.tech] = (counts[x.tech] || 0) + 1; });
    var top = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 5);
    var n = morningCount(db);
    show(h('section', { class: 'plain stats' }, backLink('settings', 'Settings'),
      h('h1', null, words.toLocaleString('en-IN') + (words === 1 ? ' word' : ' words') + ' in ' + (all.length === 1 ? 'one sitting.' : inWords(all.length) + ' sittings.')),
      h('p', { class: 'lede' }, capital(minsText(secs)) + ' with the clock running.' + (pace ? ' About ' + pace.toLocaleString('en-IN') + ' words an hour, ' +
        (pace < 1000 ? 'below' : pace <= 2000 ? 'inside' : 'above') + ' Webber\'s yardstick of 1,000 to 2,000.' : '')),
      h('h2', null, 'The last fourteen days'), drops,
      h('h2', null, 'Mornings'),
      h('p', { class: 'lede' }, n ? capital(inWords(n)) + (n === 1 ? ' morning' : ' mornings') + ' written. ' + capital(inWords(chain())) + ' in a row now, ' + inWords(bestStreak()) + ' at best.' : 'None yet.'),
      h('h2', null, 'Most used'),
      h('p', { class: 'lede' }, top.map(function (id, i) { return (i ? ', ' : '') + (id === 'morning' ? 'Morning Freewrite' : (TECH[id] || TECH.free).name) + ' ' + counts[id]; }).join('') + '.')));
  }

  function savedScreen() {
    var list = sorted(db.sessions.filter(function (s) { return !isEmpty(s); })), results = h('div');
    var search = h('input', { type: 'search', class: 'search', value: searchText, placeholder: 'Search everything', 'aria-label': 'Search everything',
      oninput: function () { searchText = search.value; look(); } });
    var all = list.length ? wall(list) : null;
    function look() {
      var on = !!searchText.trim();
      if (all) all.hidden = on;
      results.hidden = !on;
      if (on) searchResults(searchText, results);
    }
    show(h('section', { class: 'plain' }, h('h1', null, !list.length ? 'Nothing here yet. Your first circle is waiting.' : list.length === 1 ? 'One freewrite.' : capital(inWords(list.length)) + ' freewrites, no two alike.'),
      search, results, all));
    look();
  }

  /* ---------- Morning Freewrite ---------- */

  function dayKey(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function keyDate(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function morningFor(k) { return db.morning.filter(function (m) { return m.date === k; })[0]; }
  function written(k) { var m = morningFor(k); return !!(m && (m.text || '').trim()); }
  function chain() {
    var d = new Date(), n = 0;
    if (!written(dayKey(d))) d.setDate(d.getDate() - 1);
    while (written(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function days(n) { return plural(n, 'day'); }

  function morningScreen(key, view) {
    var today = dayKey(new Date()), valid = /^\d{4}-\d{2}-\d{2}$/.test(key || '') && key <= today;
    if (!valid || (key !== today && !morningFor(key))) return morningPage(today);
    var entry = morningFor(key), isToday = key === today;
    if (view === 'end' && entry) return morningEnd(entry);
    if (!entry && goNow !== 'morning') return morningPage(today);
    if (!entry) entry = freshMorning(key);
    if (!entry.goal) entry.goal = defaultGoal('morning');
    if (!entry.restates) entry.restates = [];
    var w = writer(entry, {
      id: entry.id, circle: circleOf(entry), auto: goNow === 'morning',
      techId: 'morning', readOnly: !isToday, prompt: db.prompts[key], where: 'Morning Freewrite',
      placeholder: 'Anything at all.', setupLinks: quietLink('Back', 'morning'),
      next: { label: 'Finish', run: function () { if (!written(key)) return toast('Nothing written yet'); go('morning/' + key + '/end'); } },
      touch: function () {
        entry.updated = Date.now();
        if (db.morning.indexOf(entry) < 0 && (entry.text || '').trim()) db.morning.push(entry);
        save();
      },
      leave: function () { persist(); }
    });
    goNow = null;
    var status = h('p', { class: 'status' }, isToday ? 'Saves by itself' : 'Saved on this device');
    show(h('div', { class: 'chrome crumb' }, backLink('morning', 'Morning'), h('p', null, keyDate(key).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))),
      w.el, status, h('div', { class: 'chrome foot' }, quietLink('Copy the text', function () { copyText(entry.text); })));
    statusEl = status;
  }
  function freshMorning(key) { return { id: 'm' + key, date: key, text: '', goal: defaultGoal('morning'), secondsTaken: 0, reached: false, restates: [], created: Date.now(), updated: Date.now() }; }
  function inARow(n) { return n === 1 ? 'One morning written' : capital(inWords(n)) + ' mornings in a row'; }
  function morningEnd(m) {
    var words = countWords(m.text);
    show(scene({ cls: 'end', circle: circleOf(m), label: dateText(keyDate(m.date)), say: words.toLocaleString('en-IN') + (words === 1 ? ' word. ' : ' words. ') + inARow(chain()) + '.',
      begin: function () { go('morning'); }, beginLabel: 'Done', links: [quietLink('Read it', 'morning/' + m.date), m.reached ? null : quietLink('Keep writing', function () { goNow = 'morning'; go('morning/' + m.date); })] }));
  }
  // The month as a page of circles, today's goal, and a note to tomorrow.
  function morningPage(today) {
    var entry = morningFor(today), n = chain(), done = written(today), goal = entry && entry.goal || defaultGoal('morning');
    var title = done ? (n > 1 ? inARow(n) + '.' : 'Written, for today.') : n ? inARow(n) + '. Not yet today.' : 'No mornings yet. Today can be the first.';
    function begin() {
      if (done) return go('morning/' + today);
      db.settings.lastGoal.morning = copyGoal(goal); goNow = 'morning'; go('morning/' + today);
    }
    var tmr = new Date(); tmr.setDate(tmr.getDate() + 1);
    var tKey = dayKey(tmr);
    var promptBox = h('textarea', { class: 'small', rows: '1', value: db.prompts[tKey] || '', placeholder: 'A question, an image, a line to wake up to', 'aria-label': 'Tomorrow\'s prompt' });
    promptBox.addEventListener('input', function () {
      var v = promptBox.value;
      if (v.trim()) db.prompts[tKey] = v; else delete db.prompts[tKey];
      db.promptTimes[tKey] = Date.now();
      grow(promptBox); save();
    });
    var now = new Date(), shown = new Date(now.getFullYear(), now.getMonth(), 1), first = new Date(shown), cal = h('div', { class: 'month' });
    function drawCal() {
      cal.textContent = '';
      var next = h('button', { class: 'quiet', 'aria-label': 'Next month', onclick: function () { shown.setMonth(shown.getMonth() + 1); drawCal(); } }, 'Later');
      next.disabled = shown >= first;
      cal.appendChild(h('div', { class: 'month-head' }, h('span', null, shown.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })),
        h('span', null, h('button', { class: 'quiet', 'aria-label': 'Previous month', onclick: function () { shown.setMonth(shown.getMonth() - 1); drawCal(); } }, 'Earlier'), next)));
      var grid = h('div', { class: 'month-grid' }), lead = (shown.getDay() + 6) % 7, size = ROOMY.matches ? 58 : 42;
      for (var i = 0; i < lead; i++) grid.appendChild(h('span'));
      var count = new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate();
      for (var d = 1; d <= count; d++) {
        var k = dayKey(new Date(shown.getFullYear(), shown.getMonth(), d)), m = morningFor(k), label = keyDate(k).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });
        if (written(k)) grid.appendChild(h('a', { class: 'day', href: '#morning/' + k, 'aria-label': label + ', written' }, circle(circleOf(m), size), h('span', null, d)));
        else if (k === today) grid.appendChild(h('button', { class: 'day today', 'aria-label': label + ', today. Begin', onclick: begin }, h('i'), h('span', null, d)));
        else grid.appendChild(h('span', { class: 'day none' }, h('i'), h('span', null, d)));
      }
      cal.appendChild(grid);
    }
    drawCal();
    keys = { enter: begin, focus: function () {} };
    show(h('section', { class: 'plain morning' }, h('div', { class: 'two' },
      h('div', null, h('h1', null, title),
        db.prompts[today] ? h('div', { class: 'left-you' }, h('p', { class: 'soft' }, 'Last night you left yourself this:'), h('p', null, db.prompts[today])) : null,
        done ? null : h('p', { class: 'say small' }, entry && entry.startedAt ? 'Carry on, to ' : 'Write for ', goalPick(goal, function () { if (entry) save(); }), '.'),
        h('div', { class: 'under' }, h('button', { class: 'begin', onclick: begin }, done ? 'Read today\'s page' : entry && entry.startedAt ? 'Carry on' : 'Begin', h('span', { class: 'ret' }, 'Return'))),
        h('div', { class: 'tomorrow' }, h('p', { class: 'soft' }, 'For tomorrow'), promptBox)),
      cal)));
  }

  /* ---------- Settings ---------- */

  function settingsScreen() {
    function toggle(key, title, text) {
      var c = h('input', { type: 'checkbox', checked: db.settings[key] });
      c.addEventListener('change', function () { db.settings[key] = c.checked; persist(); toast('Saved'); });
      return h('label', { class: 'tick' }, c, h('span', null, h('b', null, title), h('span', { class: 'soft' }, text)));
    }
    function radios(name, value, list, set) {
      return h('div', { class: 'radios' }, list.map(function (o) {
        var r = h('input', { type: 'radio', name: name, checked: value === o[0] });
        r.addEventListener('change', function () { set(o[0]); toast('Saved'); });
        return h('label', { class: 'tick' }, r, h('span', { style: o[2] || null }, o[1]));
      }));
    }
    show(h('section', { class: 'plain settings' }, h('h1', null, 'Settings.'),
      h('div', { class: 'links' },
        h('a', { href: '#backup' }, h('b', null, 'Saving and backups'), h('span', { class: 'soft' }, disk.ready ? 'Saving to your folder' : db.meta.lastExport ? 'Last export ' + dateText(db.meta.lastExport) : 'Not exported yet')),
        h('a', { href: '#stats' }, h('b', null, 'Your writing'), h('span', { class: 'soft' }, statsLine())),
        h('a', { href: '#stuck' }, h('b', null, 'Stuck?'), h('span', { class: 'soft' }, 'Seven ways back in'))),
      h('div', { class: 'set' }, h('h2', null, 'While you write'), h('div', null,
        toggle('agreement', 'No deleting', 'Backspace, Delete, Cut and Undo do nothing until the goal is reached. After that you can edit freely.'),
        toggle('chime', 'Chime at the end', 'Two soft notes. On iPhone the silent switch can mute them.'))),
      h('div', { class: 'set' }, h('h2', null, 'If you stop typing'), h('div', null, h('p', { class: 'soft' }, 'A line appears with one way back in: your last word, your question, or a move from the Bag of Tricks.'),
        radios('stall', db.settings.stall, [[8, 'After 8 seconds'], [15, 'After 15'], [30, 'After 30'], [0, 'Never']], function (v) { db.settings.stall = v; persist(); }))),
      h('div', { class: 'set' }, h('h2', null, 'Size of the text'),
        radios('textsize', db.settings.textSize, [[18, 'Small'], [20, 'Normal'], [23, 'Large'], [26, 'Larger']].map(function (o) { return [o[0], o[1], 'font-family:var(--serif);font-size:' + (o[0] + 2) + 'px']; }), function (v) { db.settings.textSize = v; applyTextSize(); persist(); })),
      h('div', { class: 'set' }, h('h2', null, 'Paper and ink'),
        radios('theme', db.settings.theme || 'auto', [['auto', 'Follow this device'], ['day', 'Day, black on white'], ['night', 'Night, white on black']], setTheme)),
      FINE.matches ? h('div', { class: 'set' }, h('h2', null, 'Keys'), h('ul', { class: 'keylist' },
        [['Return', 'Begin'], ['Esc', 'Pause. Type to carry on'], [MOD + '/', 'Show or hide the sketch or notes'], [MOD + 'J', 'Stuck?'], [MOD + '\u21A9', 'Finish, or the next phase or question']].map(function (k) { return h('li', null, kbd(k[0]), k[1]); }))) : null));
  }

  /* ---------- Search ---------- */

  var searchText = '';
  function snippet(text, q) {
    var flat = String(text || '').replace(/\s+/g, ' ');
    var at = flat.toLowerCase().indexOf(q);
    if (at < 0) return null;
    var from = Math.max(0, at - 40), to = Math.min(flat.length, at + q.length + 60);
    return (from ? '...' : '') + flat.slice(from, to) + (to < flat.length ? '...' : '');
  }
  function firstHit(list, q) {
    for (var i = 0; i < list.length; i++) { var sn = snippet(list[i], q); if (sn) return sn; }
    return null;
  }
  function searchResults(text, results) {
    var q = text.trim().toLowerCase();
    results.textContent = '';
    var total = 0;
    function block(title, rows) {
      if (!rows.length) return;
      total += rows.length;
      add(results, [h('h2', null, title + ' (' + rows.length + ')'), h('ul', { class: 'list' }, rows)]);
    }
    function hits(items, words, link, label) {
      var rows = [];
      items.forEach(function (it) { var sn = firstHit(words(it), q); if (sn) rows.push(rowLink(link(it), label(it), sn)); });
      return rows;
    }
    block('Freewrites', hits(sorted(db.sessions.filter(function (s) { return !isEmpty(s); })),
      function (s) { return [s.seed, contentText(s)].concat((s.restates || []).map(function (r) { return r.text; })); },
      function (s) { return 's/' + s.id; }, function (s) { return sessionName(s) + ' · ' + dateText(s.created); }));
    block('Morning Freewrite', hits(db.morning.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }),
      function (m) { return [m.text, db.prompts[m.date]]; }, function (m) { return 'morning/' + m.date; }, function (m) { return dateText(keyDate(m.date)); }));
    block('Projects', hits(db.projects, function (p) { return [p.name, anchorsText(p)]; },
      function (p) { return 'p/' + p.id; }, function (p) { return p.name; }));
    block('Techniques', hits(TECHS.filter(function (t) { return !t.hidden; }),function (t) { return [t.name, t.summary].concat(t.how || []); },
      function (t) { return 't/' + t.id; }, function (t) { return t.name; }));
    if (!total) results.appendChild(h('p', { class: 'empty' }, 'Nothing found for "' + text.trim() + '".'));
  }

  /* ---------- Export and Import ---------- */

  function stamp() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function shareFile(fname, payload, type, done) {
    function download() {
      var url = URL.createObjectURL(new Blob([payload], { type: type }));
      var a = h('a', { href: url, download: fname });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      done();
    }
    var touch = navigator.maxTouchPoints > 1;
    try {
      var file = new File([payload], fname, { type: type });
      if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file] }).then(done, function (err) {
          if (err && err.name === 'AbortError') return;
          download();
        });
        return;
      }
    } catch (e) { /* fall through to a plain download */ }
    download();
  }
  function exportAll() {
    if (saveTimer) persist();
    var fname = 'freewriting-studio-' + stamp() + '.json';
    var payload = JSON.stringify({ app: 'freewriting-studio', version: 1, exported: new Date().toISOString(), data: db }, null, 1);
    shareFile(fname, payload, 'application/json', function () { db.meta.lastExport = Date.now(); persist(); toast('Export made: ' + fname); route(); });
  }
  function exportOne(s) {
    var t = techOf(s);
    var lines = ['# ' + sessionName(s), '',
      t.name + ' · ' + dateText(s.created), '',
      (s.goal ? 'Goal: ' + goalText(s.goal) + (s.reached ? ' (reached)' : ' (not reached)') + '. ' : '') +
        plural(countWords(mainText(s)), 'word') + ' in ' + minsText(totalSeconds(s)) + '.', ''];
    if ((s.seed || '').trim()) lines.push('**' + (t.seedLabel || 'Seed') + ':** ' + s.seed.trim());
    (s.restates || []).forEach(function (r, i) { lines.push('**Restated ' + (i + 1) + ':** ' + r.text); });
    lines.push('', '---', '', bodyMarkdown(s, t), '');
    var slug = sessionName(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'freewrite';
    shareFile(slug + '-' + stamp() + '.md', lines.join('\n'), 'text/markdown', function () { toast('Exported'); });
  }
  function bodyMarkdown(s, t) {
    if (s.phases) {
      var out = [];
      if (s.done) out.push('## ' + (t.result ? 'Summary' : 'Finished piece'), '', (mainText(s) || '').trim(), '');
      s.phases.forEach(function (p, k) {
        if (s.done && k === s.phases.length - 1) return;
        out.push('## ' + (k + 1) + '. ' + p.name, '');
        if (p.kind === 'mark') {
          (p.chunks || []).forEach(function (c, j) { if (p.flags[j]) out.push('- **' + (p.flags[j] === 'strong' ? 'Strong' : 'Dead weight') + ':** ' + c); });
        } else out.push((p.text || '').trim());
        out.push('');
      });
      return out.join('\n').trim();
    }
    if (s.questions) return s.questions.map(function (q) { return '**' + q.q.trim() + '**\n\n' + (q.a || '').trim(); }).join('\n\n');
    if (s.passes) return s.passes.map(function (p, k) { return '## Pass ' + (k + 1) + ' · ' + dateText(p.created) + '\n\n' + (p.text || '').trim(); }).join('\n\n');
    return (s.text || '').trim();
  }
  function copyText(text) {
    if (!(text || '').trim()) { toast('Nothing to copy yet'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, function () { toast('Could not copy'); });
    } else toast('Could not copy');
  }

  function morningCount(d) { return d.morning.filter(function (m) { return (m.text || '').trim(); }).length; }
  function totalItems(d) { return d.sessions.filter(function (s) { return !isEmpty(s); }).length + morningCount(d) + d.projects.length; }
  function countsText(d) {
    return plural(d.sessions.filter(function (s) { return !isEmpty(s); }).length, 'freewrite') + ', ' +
      plural(morningCount(d), 'morning freewrite') + ' and ' + plural(d.projects.length, 'project');
  }
  function importFile(file) {
    var reader = new FileReader();
    reader.onerror = function () { toast('Could not read that file'); };
    reader.onload = function () {
      var incoming;
      try {
        var parsed = JSON.parse(reader.result);
        if (!parsed || parsed.app !== 'freewriting-studio' || !parsed.data || !Array.isArray(parsed.data.sessions)) throw new Error('not ours');
        incoming = tidy(parsed.data);
      } catch (e) {
        modal('That is not a Freewriting Studio export', h('p', null, 'Nothing has been changed. Choose a file whose name starts with "freewriting-studio-" and ends in ".json".'), [{ label: 'OK', primary: true }]);
        return;
      }
      var here = totalItems(db);
      var when = h('p', { class: 'soft' }, 'The file holds ' + countsText(incoming) + '.');
      // You are asking for what is in the file, so something deleted here since comes back.
      function wanted(x) { if (isGone(x)) x.updated = db.gone[x.id] + 1; }
      function mergeIn() {
        each(incoming, wanted); incoming.gone = {};
        merge(incoming, null);
        persist(); toast('Import added'); go('');
      }
      function replaceAll() {
        var meta = db.meta, settings = db.settings, now = {}, inFile = stamps(incoming), prompts = db.prompts, times = db.promptTimes;
        each(db, function (x) { now[x.id] = x; if (!(x.id in inFile)) forget(x); });
        each(incoming, function (x) {
          var m = now[x.id]; wanted(x);
          if (m && content(m) !== content(x)) x.updated = Math.max(stampOf(x), stampOf(m) + 1);
        });
        Object.keys(prompts).concat(Object.keys(incoming.prompts)).forEach(function (k) { times[k] = Date.now(); });
        incoming.gone = db.gone; incoming.promptTimes = times;
        db = incoming; db.meta = meta; db.settings = settings;
        persist(); toast('Import complete'); go('');
      }
      if (!here) {
        modal('Import this file?', when, [{ label: 'Import', primary: true, run: replaceAll }, { label: 'Cancel' }]);
        return;
      }
      modal('Import this file?', h('div', null, when,
        h('p', null, 'This device already has ' + countsText(db) + '.'),
        h('p', null, '"Add" keeps everything here and brings in what is in the file. Where the same item is in both, the more recently edited one is kept. If you wrote on the same morning in both, both pieces are kept.')), [
        { label: 'Add to what is here', primary: true, run: mergeIn },
        { label: 'Replace everything here', danger: true, run: function () {
          setTimeout(function () {
            confirmBox('Replace everything on this device?', 'All ' + countsText(db) + ' on this device will be wiped and replaced by the file. This cannot be undone.', 'Yes, replace everything', replaceAll, true);
          }, 0);
        } },
        { label: 'Cancel' }
      ]);
    };
    reader.readAsText(file);
  }

  function backupScreen() {
    var picker = h('input', { type: 'file', accept: '.json,application/json', hidden: 'hidden' });
    picker.addEventListener('change', function () { if (picker.files[0]) importFile(picker.files[0]); picker.value = ''; });
    show(h('section', { class: 'plain' }, backLink('settings', 'Settings'), h('h1', { id: 'diskTitle' }, 'Your writing lives only on this device.'),
      h('p', { class: 'lede', id: 'diskInfo' }), h('div', { class: 'under' }, h('button', { class: 'begin', id: 'diskPick', onclick: chooseFolder })),
      h('h2', null, 'Export and import'),
      h('p', { class: 'lede' }, 'An export is one file holding all of it. ' + (db.meta.lastExport ? 'Your last one was on ' + dateText(db.meta.lastExport) + '.' : 'You have not made one yet.')),
      h('div', { class: 'under' }, h('button', { class: 'begin', onclick: exportAll }, 'Export my work'), quietLink('Import a file', function () { picker.click(); })), picker,
      h('div', { class: 'reading' },
        h('p', null, 'To move work between phone and Mac, export on one, send the file to the other by AirDrop, email or Files, then import it there. Importing never wipes anything without asking you first.'),
        h('p', null, 'On iPhone, Safari can clear a website\'s saved work after about a week of not opening it. Add the app to your home screen, and export every week.'))));
    showDisk(disk.status);
  }

  /* ---------- routing ---------- */

  function elsewhere() {
    show(scene({ circle: { seed: 5, ink: null, p: 0.5 }, slow: false, say: 'Open in another tab.',
      hint: 'Freewriting Studio works in one tab at a time, so that two copies can\'t overwrite each other. What you wrote here is saved.',
      begin: function () { location.reload(); }, beginLabel: 'Use it in this tab' }));
  }
  function route() {
    if (stopWriter) stopWriter();
    pauseNow = null; keys = null; drawLater = false;
    if (waiting) disk.changed(50);
    document.body.classList.remove('writing', 'noside', 'moving');
    closeChoices();
    document.querySelectorAll('.overlay').forEach(function (o) { o.remove(); });
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    var a = parts[0], b = parts[1], c = parts[2];
    var at = a === 's' ? 'saved' : a === 't' || a === 'm' ? 'techniques' : a === 'p' ? 'projects' : /^(backup|stats|stuck)$/.test(a) ? 'settings' : a;
    document.querySelectorAll('.top nav a').forEach(function (x) { if (x.getAttribute('href') === '#' + at) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
    window.scrollTo(0, 0);
    later(function () { showDisk(disk.status); });
    if (released) return elsewhere();
    if (a === 'techniques' || a === 'm') return techniquesScreen();
    if (a === 't') return techScreen(b);
    if (a === 's') return sessionScreen(b, c);
    if (a === 'morning') return morningScreen(b, c);
    if (a === 'stuck') return stuckScreen();
    if (a === 'stats') return statsScreen();
    if (a === 'projects') return projectsScreen();
    if (a === 'p') return c === 'anchors' ? anchorsScreen(b) : projectScreen(b);
    if (a === 'saved') return savedScreen();
    if (a === 'settings') return settingsScreen();
    if (a === 'backup') return backupScreen();
    home();
  }
  window.addEventListener('hashchange', function () { if (saveTimer) persist(); route(); });
  applyTextSize(); applyTheme();
  document.getElementById('night').addEventListener('click', function () { setTheme(isNight() ? 'day' : 'night'); route(); });
  route();
  disk.start();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
