/* folder-save.js: keeps a second copy of an app's work in a folder the person chooses (Chrome, Edge and similar).
   Shared by the writing apps. The app says how to combine its own data with the folder's; this file looks after the
   folder, Chrome's permission, safe writing and the status.

   Rules it never breaks:
   - The folder is always read before it is written. If the saved file is there but cannot be read, nothing is written.
   - Before the first change of each day, yesterday's file is copied to "Older copies".
   - A save counts as done only after the file has been read back and matches.

   const f = FolderSave({app, file, folderName, sync, isEmpty, onStatus});
     app         name written inside the file, so another app's folder is never mistaken for this one
     file        e.g. 'practice-studio.json'
     folderName  the folder made inside the one chosen, unless the chosen one is already it
     sync(saved, files)  gets the folder's data (or null) and returns {data, problem?}: the combined data to keep
     isEmpty(data)       true if there is nothing in it worth keeping
     onStatus({state, text, when})
     store       optional: a database name of its own, for apps that share one web address
   f.start()  f.choose()  f.allow()  f.changed()  f.files() */
window.FolderSave = function (opt) {
  const FORMAT = 1, OLDER = 'Older copies';
  let dir = null, status = {state: 'starting'}, timer = null, running = false, again = false, lastGood = 0;
  const supported = 'showDirectoryPicker' in window;

  /* The chosen folder is remembered in its own small database, apart from the app's data. */
  const store = (mode, fn) => new Promise((res, rej) => {
    const r = indexedDB.open(opt.store || 'folder-save', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const d = r.result, t = d.transaction('kv', mode), q = fn(t.objectStore('kv'));
      t.oncomplete = () => { d.close(); res(q.result); }; t.onerror = t.onabort = () => { d.close(); rej(t.error); }; };
  });
  const set = (state, text) => { status = {state, text: text || '', when: lastGood, folder: dir ? dir.name : ''}; opt.onStatus(status); };
  const stop = (state, text) => Object.assign(new Error(text), {state});

  async function readText(d, name) {
    let h; try { h = await d.getFileHandle(name); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
    return (await h.getFile()).text();
  }
  /* createWritable writes to a temporary file and swaps it in on close, so a crash midway leaves the old file whole. */
  async function write(d, name, body) {
    const h = await d.getFileHandle(name, {create: true}), w = await h.createWritable();
    try { await w.write(body); await w.close(); } catch (e) { try { await w.abort(); } catch {} throw e; }
    return h.getFile();
  }
  function parse(text) {
    let j; try { j = JSON.parse(text); } catch { throw stop('error', 'The saved file in your folder cannot be read. It has been left alone, and nothing is being saved over it.'); }
    if (!j || j.app !== opt.app || !j.data) throw stop('error', 'The file in your folder does not belong to ' + opt.app + '. It has been left alone.');
    if (j.format > FORMAT) throw stop('error', 'Your folder was saved by a newer version of ' + opt.app + '. Reload this page.');
    return j;
  }
  const has = async (d, name) => { try { await d.getFileHandle(name); return true; } catch { return false; } };
  const sub = async (d, name, create) => { try { return await d.getDirectoryHandle(name, {create: !!create}); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } };
  async function newestOlder(d) { let best = ''; if (d) for await (const k of d.keys()) if (k.endsWith('.json') && k > best) best = k; return best ? readText(d, best) : null; }

  /* Plain file access for bigger things such as videos: files('Recordings').write(name, blob) and so on. */
  const files = folder => ({
    async names() { const d = await sub(dir, folder), out = new Map(); if (d) for await (const [n, h] of d.entries()) if (h.kind === 'file') out.set(n, h); return out; },
    async read(name) { const d = await sub(dir, folder); if (!d) return null; try { return await (await d.getFileHandle(name)).getFile(); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } },
    async write(name, blob) { const f = await write(await sub(dir, folder, true), name, blob); if (f.size !== blob.size) throw new Error('The recording was not saved whole.'); },
    async remove(name) { const d = await sub(dir, folder); if (d) try { await d.removeEntry(name); } catch (e) { if (e.name !== 'NotFoundError') throw e; } }
  });

  async function once() {
    let text; try { text = await readText(dir, opt.file); for await (const _ of dir.keys()) break; }
    catch (e) { if (e.name === 'NotFoundError') throw stop('missing', 'Your folder cannot be found. It may have been moved, renamed or deleted.'); throw e; }
    /* If the main file has gone, go by the newest older copy, so nothing in it is quietly forgotten. */
    const lost = text === null; if (lost) text = await newestOlder(await sub(dir, OLDER));
    const saved = text === null ? null : parse(text);
    const {data, problem} = await opt.sync(saved && saved.data, files);
    const body = JSON.stringify(data);
    if (saved ? lost || body !== JSON.stringify(saved.data) : !opt.isEmpty(data)) {
      if (saved && !lost) {
        const d = new Date(), p = n => String(n).padStart(2, '0');
        const name = opt.file.replace(/\.json$/, '') + ` before ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`;
        const older = await sub(dir, OLDER, true);
        if (!(await has(older, name))) await write(older, name, text);
      }
      const out = JSON.stringify({app: opt.app, format: FORMAT, saved: new Date().toISOString(), data}, null, 1);
      const f = await write(dir, opt.file, out);
      if (await f.text() !== out) throw stop('error', 'The last save to your folder did not come out whole. Trying again shortly.');
    }
    if (problem) throw stop('error', problem);
  }

  async function run() {
    clearTimeout(timer);
    if (!dir) return;
    if (running) { again = true; return; }
    running = true;
    try {
      if (await dir.queryPermission({mode: 'readwrite'}) !== 'granted') { set('ask'); return; }
      set('saving');
      do { again = false; await (navigator.locks ? navigator.locks.request('folder-save ' + opt.app, once) : once()); } while (again);
      lastGood = Date.now(); set('ok');
    } catch (e) {
      if (e.name === 'NotAllowedError') set('ask');
      else set(e.state || 'error', e.state ? e.message : e.name === 'NotReadableError' ? 'The saved file in your folder could not be opened, so nothing has been written over it. If your folder keeps files online only, check that you are online.' : e.name === 'QuotaExceededError' ? 'Your disk is full, so nothing more can be saved to your folder.' : 'Saving to your folder failed (' + (e.message || e.name) + ').');
    } finally { running = false; if (status.state !== 'ok') { clearTimeout(timer); if (status.state !== 'ask') timer = setTimeout(run, 60000); } }
  }

  const api = {
    supported, get status() { return status; }, get ready() { return status.state === 'ok' || status.state === 'saving'; }, files,
    async start() {
      if (!supported) { set('unsupported'); return; }
      try { dir = (await store('readonly', o => o.get('dir'))) || null; } catch {}
      if (!dir) { set('none'); return; }
      const look = () => { if (!document.hidden && dir) run(); };
      document.addEventListener('visibilitychange', look); window.addEventListener('focus', look);
      await run();
    },
    /* Both of these must be called straight from a click, or Chrome will not show its question. */
    async choose() {
      let d; try { d = await window.showDirectoryPicker({id: opt.file.replace(/\W/g, '').slice(0, 32), mode: 'readwrite', startIn: 'documents'}); }
      catch (e) { if (e.name === 'AbortError') return false; set(status.state, 'Chrome could not open that folder (' + e.name + ').'); return false; }
      if (!(await has(d, opt.file)) && d.name !== opt.folderName) d = await sub(d, opt.folderName, true);
      const first = !dir; dir = d; lastGood = 0;
      await store('readwrite', o => o.put(d, 'dir'));
      while (running) await new Promise(r => setTimeout(r, 50));
      if (first) await api.start(); else await run();
      return true;
    },
    async allow() { if (!dir) return false; const p = await dir.requestPermission({mode: 'readwrite'}); await run(); return p === 'granted'; },
    changed(wait) { if (!dir) return; clearTimeout(timer); timer = setTimeout(run, wait || 700); }
  };
  return api;
};
