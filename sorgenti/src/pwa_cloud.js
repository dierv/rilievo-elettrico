/* ============ SINCRONIZZAZIONE: archivio privato per account ============ */
// Questo modulo è incluso nella PWA e nell'app degli store (dove il server si usa solo con il Pro:
// allowed(), licChanged()). Le capacità e i salvataggi Claude rimangono quelli originali. Anche offline il database resta legato all'account
// scelto all'avvio; cambiare account richiede un riavvio dopo il salvataggio locale.
const PwaCloud = {
  uid: null, dbName: null, prepared: false, started: false, switching: false,
  remote: null, engine: null, generation: 0, documentEpoch: 0, activities: 0,
  captureWanted: new Set(), captureTail: Promise.resolve(), statusValue: {}, planLoads: new Set(),
  error: '', localError: '', locked: false, applying: false, migrationNotice: '',
  json: value => JSON.parse(JSON.stringify(value)),
  current() { return !this.switching && !!this.uid && FirebaseAccount.user?.uid === this.uid; },
  setting(key, value) {
    localStorage.setItem('ril_' + key, JSON.stringify(value));
    if (JSON.stringify(KV.get(key)) !== JSON.stringify(value)) throw new Error('Impossibile memorizzare la configurazione locale.');
  },
  openDatabase(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const [store, keyPath] of [['docs', 'path'], ['blobs', 'id'], ['cloud', 'id']]) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
        }
      };
      request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
      request.onerror = () => reject(request.error || new Error('Archivio locale non disponibile.'));
      request.onblocked = () => reject(new Error('Chiudi le altre schede di Sopralux e riapri l’app.'));
    });
  },
  transaction(db, store, mode, fn) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        if (!db) throw new Error('Archivio locale non aperto.');
        tx = db.transaction(store, mode);
        const request = fn(tx.objectStore(store));
        tx.oncomplete = () => {
          if (db === IDB.db && store === 'docs' && mode === 'readwrite') this.documentEpoch++;
          resolve(request ? request.result : true);
        };
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Salvataggio locale non riuscito.'));
      } catch (error) { try { tx?.abort(); } catch (_) {} reject(error); }
    });
  },
  atomic(db, changes, guard = () => true) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        if (!guard()) return resolve(false);
        const stores = [...new Set(changes.map(change => change.store))];
        if (!stores.length) return resolve(true);
        tx = db.transaction(stores, 'readwrite');
        for (const change of changes) {
          const st = tx.objectStore(change.store);
          if (change.remove !== undefined) st.delete(change.remove); else st.put(change.value);
        }
        tx.oncomplete = () => { if (db === IDB.db && stores.includes('docs')) this.documentEpoch++; resolve(true); };
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Salvataggio locale non riuscito.'));
      } catch (error) { try { tx?.abort(); } catch (_) {} reject(error); }
    });
  },
  async prepare() {
    if (this.prepared) return;
    FirebaseAccount.init();
    let first = true;
    const initial = await new Promise(resolve => {
      const finish = user => { if (!first) return; first = false; clearTimeout(timer); resolve(user); };
      const timer = setTimeout(() => finish(null), 8000);
      if (!FirebaseAccount.auth || !FirebaseAccount.sdk) return finish(null);
      this.authUnsubscribe = FirebaseAccount.sdk.onAuthStateChanged(FirebaseAccount.auth, user => {
        if (first) finish(user);
        else if (this.prepared && (user?.uid || null) !== this.uid) this.accountChanged();
      }, () => finish(null));
    });
    this.uid = initial?.uid || null;
    let guestName = KV.get('cloudGuestDb', 'rilievoEL');
    if (!/^rilievoEL(?:-guest-[a-zA-Z0-9_-]+)?$/.test(guestName)) guestName = 'rilievoEL';
    if (this.uid) {
      this.dbName = 'rilievoEL-google-' + this.uid;
      IDB.db = await this.openDatabase(this.dbName);
      const pending = await IDB.get('docs', '__cloudMigrationPending');
      if (pending?.sourceName && pending.sourceName !== guestName) await this.migrateGuest(pending.sourceName);
      await this.migrateGuest(guestName);
    } else {
      let guest = await this.openDatabase(guestName);
      const claim = await this.transaction(guest, 'docs', 'readonly', st => st.get('__cloudMigration'));
      if (claim?.uid) {
        guest.close(); guestName = 'rilievoEL-guest-' + uid('g');
        this.setting('cloudGuestDb', guestName); guest = await this.openDatabase(guestName);
      }
      this.dbName = guestName; IDB.db = guest;
    }
    this.prepared = true;
  },
  async migrateGuest(sourceName) {
    if (sourceName === this.dbName) return;
    const source = await this.openDatabase(sourceName);
    try {
      const read = store => this.transaction(source, store, 'readonly', st => st.getAll());
      const claim = await this.transaction(source, 'docs', 'readonly', st => st.get('__cloudMigration'));
      if (claim?.uid && claim.uid !== this.uid) return;
      if (claim?.done) {
        if (KV.get('cloudGuestDb', 'rilievoEL') === sourceName) this.setting('cloudGuestDb', 'rilievoEL-guest-' + uid('g'));
        await IDB.del('docs', '__cloudMigrationPending'); return;
      }
      const docs = await read('docs');
      const projects = docs.filter(d => d.data?.type === 'survey' && d.path.startsWith('data/users/local/'));
      const library = docs.find(d => d.data?.type === 'lib');
      const defaultLibrary = library && CloudSyncProtocol.stringify(library.data.symbols) === CloudSyncProtocol.stringify(DEFAULT_SYMBOLS);
      if (!projects.length && (!library || defaultLibrary)) return;
      // The target journal survives a crash even when the signed-out guest pointer changes.
      await IDB.put('docs', { path: '__cloudMigrationPending', sourceName, uid: this.uid });
      const claimed = await new Promise((resolve, reject) => {
        const tx = source.transaction('docs', 'readwrite'); const st = tx.objectStore('docs');
        let accepted = false; const r = st.get('__cloudMigration');
        r.onsuccess = () => { if (!r.result?.uid || r.result.uid === this.uid) { accepted = true; st.put({ path: '__cloudMigration', uid: this.uid, done: !!r.result?.done }); } };
        tx.oncomplete = () => resolve(accepted); tx.onerror = tx.onabort = () => reject(tx.error || new Error('Associazione dei dati locali non riuscita.'));
      });
      if (!claimed) { await IDB.del('docs', '__cloudMigrationPending'); return; }
      const existing = await IDB.all('docs'); const blobs = await read('blobs'); const changes = [];
      for (const meta of projects) {
        const marker = '__imported:' + sourceName + ':' + meta.data.id;
        if (existing.some(d => d.path === marker)) continue;
        const root = 'data/users/local/' + meta.data.id;
        const rows = docs.filter(d => d.path === root || d.path.startsWith(root + '/'));
        const collision = existing.some(d => d.path === root);
        const ids = new Map();
        if (collision) {
          ids.set(meta.data.id, uid('s'));
          for (const p of meta.data.plans || []) ids.set(p.id, uid('pl'));
          for (const d of rows) {
            if (d.data?.type === 'photo') ids.set(d.data.id, uid('ph'));
            for (const p of d.data?.photos || []) if (!ids.has(p.id)) ids.set(p.id, uid('ph'));
            for (const n of d.data?.vnotes || []) ids.set(n.id, uid('n'));
          }
        }
        const remap = value => {
          if (typeof value === 'string') return ids.get(value) || value;
          if (Array.isArray(value)) return value.map(remap);
          if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [ids.get(key) || key, remap(v)]));
          return value;
        };
        for (const row of rows) {
          const copy = { ...row, data: remap(row.data), path: row.path.split('/').map(p => ids.get(p) || p).join('/'), sid: ids.get(row.sid) || row.sid, dirty: true };
          if (collision && copy.data.type === 'survey') copy.data.name += ' (dal dispositivo)';
          changes.push({ store: 'docs', value: copy });
        }
        for (const blob of blobs.filter(b => b.sid === meta.data.id)) {
          const ref = ids.get(blob.ref) || blob.ref;
          const id = blob.id.startsWith('__file_') ? blob.id : blob.id.replace(blob.ref, ref);
          const logicalId = blob.logicalId ? blob.logicalId.replace(blob.ref, ref) : undefined;
          changes.push({ store: 'blobs', value: { ...blob, id, ...(logicalId ? { logicalId } : {}), ref, sid: ids.get(blob.sid) || blob.sid } });
        }
        changes.push({ store: 'docs', value: { path: marker, imported: Date.now() } });
      }
      if (library) {
        const old = existing.find(d => d.path === library.path);
        changes.push({ store: 'docs', value: old ? { path: '__importedLibrary:' + sourceName, data: library.data } : { ...library, dirty: true } });
      }
      const handle = docs.find(d => d.path === '__archivio');
      if (handle && !existing.some(d => d.path === '__archivio')) changes.push({ store: 'docs', value: handle });
      await this.atomic(IDB.db, changes);
      // Verify the commit before declaring the source migrated. The source is retained.
      for (const project of projects) {
        if (!await IDB.get('docs', '__imported:' + sourceName + ':' + project.data.id)) throw new Error('Importazione locale incompleta.');
      }
      await this.transaction(source, 'docs', 'readwrite', st => st.put({ path: '__cloudMigration', uid: this.uid, done: true }));
      if (KV.get('cloudGuestDb', 'rilievoEL') === sourceName) this.setting('cloudGuestDb', 'rilievoEL-guest-' + uid('g'));
      await IDB.del('docs', '__cloudMigrationPending');
      this.migrationNotice = projects.length ? `${projects.length} impianti locali associati a questo account.` : '';
    } finally { source.close(); }
  },
  normalized(value) {
    const excluded = new Set(['asset', 'local', '_url', '_force', 'apiKey', 'api_key', 'password', 'token', 'handle']);
    const visit = input => {
      if (Array.isArray(input)) return input.map(visit);
      if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).filter(([key, v]) => !excluded.has(key) && v !== undefined).map(([key, v]) => [key, visit(v)]));
      return input;
    };
    return visit(value);
  },
  async blobDescriptor(logicalId, object, kind, sid, before) {
    let record = await IDB.get('blobs', logicalId);
    const expected = object.cloudFile || (/\/files\/([a-f0-9]{64})$/.exec(object.asset || '') || [])[1];
    if (expected && (!record?.sha256 || record.sha256 !== expected)) record = await IDB.get('blobs', '__file_' + expected);
    if (!expected && before && record?.ts > before) record = null;
    if ((!record || !record.blob) && !expected) {
      const versions = (await IDB.all('blobs')).filter(b => b.logicalId === logicalId && b.sid === sid && (!before || b.ts <= before)).sort((a, b) => b.ts - a.ts);
      record = versions[0];
    }
    if (!record?.blob) throw Object.assign(new Error(`Allegato non disponibile su questo dispositivo: ${logicalId}. Apri l’impianto sul dispositivo che lo contiene e sincronizza.`), { code: 'sync/file-missing' });
    const sha256 = record.sha256 || await CloudBackend.digestBlob(record.blob);
    if (expected && sha256 !== expected) throw new Error('La versione locale di un allegato non corrisponde al progetto.');
    if (!record.sha256) { record.sha256 = sha256; await IDB.put('blobs', record); }
    if (!await IDB.get('blobs', '__file_' + sha256)) await IDB.put('blobs', { ...record, id: '__file_' + sha256, logicalId });
    object.cloudFile = sha256;
    return { id: logicalId + '.' + sha256, localId: logicalId, sha256, size: record.blob.size, type: record.blob.type || 'application/octet-stream', kind, ref: object.id };
  },
  // Originale della tavola nitida con lo zoom ('vec_<id tavola>', in plan.vec): viaggia come gli altri allegati, così la tavola
  // importata su un dispositivo è nitida anche sugli altri. È facoltativo: se su questo dispositivo manca, o supera il limite
  // dei file, non blocca la sincronizzazione (la tavola resta comunque con la sua immagine).
  async addVecFile(plan, sid, fileMap) {
    plan.vec.id = plan.id;
    try {
      const file = await this.blobDescriptor('vec_' + plan.id, plan.vec, 'vec', sid);
      if (file.size > CloudBackend.MAX_FILE_BYTES) { delete plan.vec.cloudFile; return; }
      fileMap.set(file.id, file);
    } catch (error) { if (error?.code !== 'sync/file-missing') throw error; }
  },
  liveObjects(snapshot, kind) { // oggetti a cui punta l'allegato corrente di ogni tipo
    if (kind === 'plan') return snapshot.survey?.plans || [];
    if (kind === 'photo') return snapshot.photos || [];
    if (kind === 'vec') return (snapshot.survey?.plans || []).map(plan => plan.vec).filter(Boolean);
    return snapshot.vnotes || [];
  },
  async makeSnapshot(id) {
    if (id === '_sopralux_library') {
      const row = await IDB.get('docs', base() + '/lib');
      if (!row?.data) return null;
      return { app: 'sopralux-sync', schema: 1, id, kind: 'library', lib: this.normalized(row.data), files: [] };
    }
    const snap = await snapshotFromIDB(id); if (!snap) return null;
    const fileMap = new Map();
    const add = async (object, kind, before) => {
      const file = await this.blobDescriptor(kind + '_' + object.id, object, kind, id, before);
      fileMap.set(file.id, file);
    };
    for (const plan of snap.survey.plans || []) await add(plan, 'plan');
    for (const plan of snap.survey.plans || []) if (plan.vec) await this.addVecFile(plan, id, fileMap); // originale della tavola nitida (PDF o DXF)
    for (const photo of snap.photos || []) await add(photo, 'photo');
    for (const note of snap.vnotes || []) if (note.mime) await add(note, 'audio');
    for (const closure of Object.values(snap.closure || {})) {
      for (const photo of closure.photos || []) await add(photo, 'photo', closure.at);
      for (const note of closure.vnotes || []) if (note.mime) await add(note, 'audio', closure.at);
    }
    const clean = this.normalized(snap); delete clean.v;
    for (const key of ['updated', 'dir', 'arch', 'archGen', 'lastBackup']) delete clean.survey[key];
    const byId = (a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    for (const name of ['rooms', 'items', 'photos', 'draws', 'vnotes']) clean[name] = (clean[name] || []).sort(byId);
    return { ...clean, app: 'sopralux-sync', schema: 1, id, kind: 'survey', files: [...fileMap.values()].sort(byId) };
  },
  capture(ids) {
    for (const id of ids || []) if (id) this.captureWanted.add(id);
    const work = async () => {
      for (const id of [...this.captureWanted]) {
        try {
          if (this.uploadingSids?.get(id) || [...(this.failedAssets?.values() || [])].some(file => file.sid === id)) continue;
          const epoch = this.documentEpoch;
          const snapshot = await this.makeSnapshot(id);
          if (!snapshot) { this.captureWanted.delete(id); continue; }
          const hash = await CloudSyncProtocol.hash(snapshot);
          if (epoch !== this.documentEpoch) continue;
          const previous = await IDB.get('cloud', id);
          if (previous?.hash !== hash || previous?.deleted) {
            const row = await IDB.get('docs', id === '_sopralux_library' ? base() + '/lib' : base() + '/' + id);
            const state = { ...previous, id, version: (previous?.version || 0) + 1, snapshot, hash, deleted: false, modifiedAt: row?.data?.updated || row?.ts || Date.now(), name: id === '_sopralux_library' ? 'Libreria simboli' : snapshot.survey.name, base: previous?.base || null, conflict: previous?.conflict || null };
            delete state.trash; // di nuovo in elenco: non è più tra gli eliminati
            if (epoch !== this.documentEpoch) continue;
            const saved = await this.updateState(id, current => ({ ...state, base: current?.base || null, conflict: current?.conflict || null }), () => epoch === this.documentEpoch);
            if (!saved) continue;
          }
          this.captureWanted.delete(id);
          if (this.engine && this.current()) this.engine.notifyLocal(id);
        } catch (error) { this.error = this.message(error); }
      }
      this.refresh();
    };
    this.captureTail = this.captureTail.catch(() => {}).then(work);
    return this.captureTail;
  },
  async captureAll() {
    const rows = await IDB.all('docs');
    return this.capture(rows.filter(d => d.data?.type === 'survey' || d.data?.type === 'lib').map(d => d.data.type === 'lib' ? '_sopralux_library' : d.data.id));
  },
  async readLocalBlob(file) {
    const primary = await IDB.get('blobs', file.localId || file.kind + '_' + file.ref);
    if (primary?.blob && (primary.sha256 || await CloudBackend.digestBlob(primary.blob)) === file.sha256) return primary.blob;
    return (await IDB.get('blobs', '__file_' + file.sha256))?.blob || null;
  },
  updateState(id, transform, guard = () => true) {
    return new Promise((resolve, reject) => {
      let tx; let next = null;
      try {
        tx = IDB.db.transaction(['cloud', 'docs'], 'readwrite');
        const store = tx.objectStore('cloud'), request = store.get(id);
        request.onsuccess = () => {
          try {
            if (!guard()) return;
            const current = request.result || null; const patch = transform(current);
            if (!patch) return;
            next = { ...patch, id, version: (current?.version || 0) + 1 };
            store.put(next);
          } catch (error) { tx.abort(); reject(error); }
        };
        tx.oncomplete = () => resolve(next);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Salvataggio locale non riuscito.'));
      } catch (error) { try { tx?.abort(); } catch (_) {} reject(error); }
    });
  },
  remoteApplyBusy() {
    const modal = $('#modal'), active = document.activeElement;
    const temporary = S.tmp || {};
    return !!(this.activities || this.planLoads.size || this.failedAssets?.size || Sync.paused || Rec.active || Archive.busy
      || (typeof ptrs !== 'undefined' && ptrs.size) || (typeof gest !== 'undefined' && gest) || (typeof penBusy === 'function' && penBusy()) // si sta scrivendo con la penna: la versione online aspetta una pausa
      || (typeof pendingPose !== 'undefined' && pendingPose) || (typeof pendingVn !== 'undefined' && pendingVn)
      || ['poly', 'line', 'cal', 'stroke'].some(key => temporary[key]?.length) || temporary.cam || temporary.vn
      || (modal && !modal.classList.contains('hide'))
      || (active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)));
  },
  async localCommit(id, expectedVersion, patch, guard = () => true) {
    const applies = Object.prototype.hasOwnProperty.call(patch, 'snapshot');
    if (!guard() || this.switching) return null;
    if (applies) {
      if (this.remoteApplyBusy()) return null;
      if (!await Sync.drain()) return null;
      await this.captureTail;
      if (this.captureWanted.has(id)) await this.capture([id]);
      if (this.captureWanted.has(id)) return null;
    }
    const files = [];
    if (applies && patch.snapshot) {
      for (const file of patch.snapshot.files || []) {
        let blob = await this.readLocalBlob(file);
        if (!blob) blob = await this.remote.getFile(id, file, guard);
        if (!guard()) return null;
        files.push({ ...file, blob });
      }
    }
    if (!guard() || (applies && (this.remoteApplyBusy() || Sync.pending() || this.captureWanted.has(id)))) return null;
    if (applies) { this.applying = true; this.lock(true); }
    try {
      const result = await new Promise((resolve, reject) => {
        const tx = IDB.db.transaction(['cloud', 'docs', 'blobs'], 'readwrite'); let next = null;
        const request = tx.objectStore('cloud').get(id);
        request.onsuccess = () => {
          const previous = request.result || null;
          if (!guard() || (previous?.version ?? null) !== expectedVersion || (applies && (Sync.pending() || this.remoteApplyBusy() || this.captureWanted.has(id)))) return;
          next = { ...(previous || { id }), ...patch, id, version: (previous?.version || 0) + 1 };
          // Eliminato su un altro dispositivo: anche qui resta 3 giorni tra gli «Eliminati di recente».
          if (applies && next.deleted && previous && !previous.deleted && !previous.trash && id !== '_sopralux_library') next.trash = this.trashEntry(previous);
          if (!next.deleted) delete next.trash;
          if (applies) {
            const docs = tx.objectStore('docs'); const blobs = tx.objectStore('blobs');
            if (id === '_sopralux_library') {
              if (patch.snapshot) docs.put({ path: base() + '/lib', data: patch.snapshot.lib, dirty: false, ts: Date.now() });
            } else {
              const root = base() + '/' + id;
              let localMeta = {};
              const cursor = docs.openCursor();
              cursor.onsuccess = () => {
                const c = cursor.result;
                if (!c) { this.writeSnapshotTransaction(docs, blobs, id, patch, files, localMeta); return; }
                if (c.key === root) for (const key of ['dir', 'arch', 'archGen', 'lastBackup']) if (c.value.data?.[key] !== undefined) localMeta[key] = c.value.data[key];
                if (c.key === root || String(c.key).startsWith(root + '/')) c.delete();
                c.continue();
              };
            }
          }
          tx.objectStore('cloud').put(next);
        };
        tx.oncomplete = () => { if (applies && next) this.documentEpoch++; resolve(next); };
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Copia locale non salvata.'));
      });
      if (result && applies && guard()) await this.refreshApplied(id, result);
      return result;
    } finally { if (applies) { this.applying = false; this.lock(false); } }
  },
  writeSnapshotTransaction(docs, blobs, id, patch, files, localMeta = {}) {
    if (patch.deleted || !patch.snapshot) return;
    const s = this.json(patch.snapshot); const root = base() + '/' + id;
    const fileByHash = new Map(files.map(file => [file.sha256, file]));
    const attach = object => {
      const file = fileByHash.get(object.cloudFile); if (!file || !this.uid) return; // senza account (ripristino dagli eliminati) il file resta solo locale
      object.asset = `users/${this.uid}/surveys/${id}/files/${file.sha256}`; object.local = false;
    };
    for (const plan of s.survey.plans || []) attach(plan);
    for (const photo of s.photos || []) attach(photo);
    for (const note of s.vnotes || []) if (note.mime) attach(note);
    for (const closure of Object.values(s.closure || {})) {
      for (const photo of closure.photos || []) attach(photo);
      for (const note of closure.vnotes || []) if (note.mime) attach(note);
    }
    const put = (path, data) => docs.put({ path, sid: id, data, dirty: false, ts: Date.now() });
    put(root, { type: 'survey', ...s.survey, ...localMeta, updated: patch.modifiedAt || Date.now(), stats: { plans: s.survey.plans.length, rooms: s.rooms.length, done: s.rooms.filter(r => r.done).length, items: s.items.filter(i => !i.hint).length, photos: s.photos.length } });
    for (const plan of s.survey.plans) put(root + '/plans/' + plan.id, { type: 'plan', id: plan.id, rooms: s.rooms.filter(r => r.planId === plan.id), items: s.items.filter(i => i.planId === plan.id && !i.photoId), draws: s.draws.filter(d => d.planId === plan.id), vnotes: s.vnotes.filter(n => n.planId === plan.id) });
    for (const photo of s.photos) put(root + '/photos/' + photo.id, { type: 'photo', ...photo, items: s.items.filter(i => i.photoId === photo.id) });
    for (const [key, closure] of Object.entries(s.closure || {})) put(root + '/closure/' + key, closure);
    for (const file of files) {
      const row = { id: '__file_' + file.sha256, logicalId: file.localId, blob: file.blob, sha256: file.sha256, sid: id, kind: file.kind, ref: file.ref, ts: patch.modifiedAt || Date.now() };
      blobs.put(row);
      // Only the live attachment receives the mutable local alias. Closure-only
      // versions remain accessible by their immutable digest.
      if (this.liveObjects(s, file.kind).some(object => object.id === file.ref && object.cloudFile === file.sha256)) blobs.put({ ...row, id: file.localId });
    }
  },
  async refreshApplied(id, state) {
    if (id === '_sopralux_library') { await loadLib(); if (S.sv) { renderPalette(); renderPanel(); redraw(); } }
    else {
      const wasOpen = S.sv?.id === id; const plan = S.planId;
      const view = { ...S.view }, selection = S.sel ? { ...S.sel } : null;
      const image = S.planImg[plan] || S.sv?.plans.find(p => p.id === plan);
      const dimensions = image ? { w: image.w, h: image.h } : null;
      for (const [key, url] of Uploads.localUrls) { URL.revokeObjectURL(url); Uploads.localUrls.delete(key); }
      for (const value of AudURL.values()) URL.revokeObjectURL(value.url);
      AudURL.clear(); await restoreLocalUrls();
      if (wasOpen) {
        if (state.deleted) { S.sv = null; S.planImg = {}; await loadSurveyList(); renderHome(); toast('Impianto eliminato sull’altro dispositivo: per 3 giorni lo ritrovi in «Eliminati di recente».', false, 6000); }
        else {
          await this.originalOpenSurvey(id);
          // showSurvey avvia il caricamento della prima tavola senza attenderlo.
          // Anche il suo fitView deve finire prima di ripristinare l'inquadratura.
          await Promise.all([...this.planLoads]);
          if (S.sv?.id === id && plan && S.sv.plans.some(p => p.id === plan)) {
            if (S.planId !== plan) await switchPlan(plan);
            const currentImage = S.planImg[plan] || S.sv.plans.find(p => p.id === plan);
            const sameDimensions = dimensions && currentImage && dimensions.w === currentImage.w && dimensions.h === currentImage.h;
            if (sameDimensions && view.s > 0 && ['s', 'tx', 'ty', 'r'].every(key => Number.isFinite(view[key]))) S.view = view;
            const objects = { room: S.rooms, item: S.items, photo: S.photos, draw: S.draws, vnote: S.vnotes };
            const exists = selection && (selection.t === 'ext' ? selection.id === plan
              : objects[selection.t]?.some(object => object.id === selection.id && object.planId === plan));
            S.sel = exists ? selection : null;
            renderPanel(); rotBtnUpdate(); rotPanelSync(); redraw();
          }
          toast('Impianto aggiornato dalla versione online.');
        }
      } else { await loadSurveyList(); if (!S.sv) renderHome(); }
    }
    this.refresh();
  },
  // App degli store (Lic.on): l'archivio sul server c'è solo con il Pro (o Studio). Senza, i dati restano
  // nell'archivio locale dell'account e nella cartella del dispositivo. Nella PWA e in Claude vale sempre.
  // Versione web: vale finché il server non dice che l'account non ha spazio (limite 0: non è nello Studio a vita).
  allowed() { return typeof Lic === 'undefined' || !Lic.on ? !this.space || this.space.limite > 0 : Lic.can('sync'); },
  async start() {
    if (this.started || !this.prepared) return;
    this.started = true;
    await this.captureAll();
    this.purgeTrash().catch(error => console.warn('pulizia degli eliminati', error)); // scaduti i 3 giorni: foto e tavole via dal dispositivo
    if (!this.trashListening) {
      this.trashListening = true;
      document.addEventListener('visibilitychange', () => { if (!document.hidden && !this.switching && Date.now() - (this.purgedAt || 0) > 3600e3) this.purgeTrash().catch(error => console.warn('pulizia degli eliminati', error)); });
    }
    if ((FirebaseAccount.user?.uid || null) !== this.uid) { this.accountChanged(); return; }
    if (!this.uid) { this.refresh(); return; }
    this.loadSpace(true);
    await this.startRemote();
  },
  async startRemote() { // collegamento al server: all'avvio, o quando arriva il Pro
    if (this.engine || this.remoteStarting || !this.started || !this.uid || this.switching || !this.allowed() || !this.current()) { this.refresh(); return; }
    this.remoteStarting = true;
    try {
      let deviceId = KV.get('cloudDeviceId');
      if (!deviceId) { deviceId = uid('device_'); this.setting('cloudDeviceId', deviceId); }
      const backend = CloudBackend.open({ app: FirebaseAccount.app, uid: this.uid, deviceId, isCurrent: () => this.current(), readLocalBlob: file => this.readForUpload(file) });
      this.remote = { ...backend, watchHeads: (next, onError) => backend.watchHeads((heads, metadata) => {
          if (!metadata?.fromCache) this.serverSeen = true;
          next(heads, metadata); this.refresh();
        }, onError) };
      this.local = { listIds: async () => (await IDB.all('cloud')).map(row => row.id), read: id => IDB.get('cloud', id).then(value => value || null), commit: (id, version, patch, guard) => this.localCommit(id, version, patch, guard) };
      this.engine = new CloudSyncEngine({ local: this.local, remote: this.remote, isCurrent: () => this.current(), isOnline: () => navigator.onLine, onState: state => { this.statusValue = state; if (!state.error && state.phase === 'idle' && !this.captureWanted.size) this.error = ''; this.refresh(); }, onError: error => { this.error = this.message(error); this.refresh(); } });
      await this.engine.start();
      if (!this.listening) {
        this.listening = true;
        window.addEventListener('online', () => this.syncNow());
        window.addEventListener('offline', () => this.refresh());
        document.addEventListener('visibilitychange', () => { if (!document.hidden && this.current()) { this.syncNow(); this.loadSpace(); } });
      }
    } finally { this.remoteStarting = false; this.refresh(); }
  },
  // Spazio sul server (app degli store): limite del piano (Lic.memGb) e byte già usati secondo il server
  // (risposta di verificaAcquisti), più quelli caricati da qui dopo quella risposta. null = nessun limite.
  upBytes: 0, space: null, spaceAt: 0,
  quota() {
    if (typeof Lic === 'undefined' || !Lic.on) { // versione web: spazio e limite letti dal server (loadSpace)
      const sp = this.space; return sp && sp.limite ? { usati: sp.usati + this.upBytes, limite: sp.limite } : null;
    }
    const limite = Lic.memGb() * 1024 ** 3; if (!limite) return null;
    return { usati: ((Lic.acc && Lic.acc.spazio && Lic.acc.spazio.usati) || 0) + this.upBytes, limite };
  },
  // Versione web: chiede al server lo spazio usato e il limite dell'account (funzione verificaAcquisti, senza acquisti).
  // Nell'app degli store lo fa già Lic.syncAccount. Al massimo ogni 10 minuti, salvo force.
  async loadSpace(force = false) {
    if ((typeof Lic !== 'undefined' && Lic.on) || !this.uid || !this.current() || !navigator.onLine || typeof LIC_FN === 'undefined') return;
    if (this.spaceBusy || (!force && Date.now() - this.spaceAt < 10 * 60000)) return;
    const user = FirebaseAccount.auth && FirebaseAccount.auth.currentUser; if (!user || user.uid !== this.uid) return;
    this.spaceBusy = true;
    try {
      const r = await fetch(LIC_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() }, body: JSON.stringify({ data: {} }) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.result) throw new Error((j && j.error && j.error.message) || 'risposta ' + r.status);
      const sp = j.result.spazio || {};
      if (this.current()) {
        this.space = { usati: Number(sp.usati) || 0, limite: Number(sp.limite) || 0 }; this.spaceAt = Date.now(); this.upBytes = 0;
        if (!this.allowed()) this.stopRemote(); else if (!this.engine) this.startRemote().catch(error => { this.error = this.message(error); this.refresh(); });
        this.refresh();
      }
    } catch (e) { console.warn('spazio sul server: lettura non riuscita', e); }
    finally { this.spaceBusy = false; }
  },
  fmtBytes(b) { return b < 1024 ** 3 ? Math.round(b / 1024 ** 2) + ' MB' : (b / 1024 ** 3).toFixed(1).replace('.', ',') + ' GB'; },
  async readForUpload(file) { // un file da mandare al server: oltre il limite resta sul dispositivo (il sopralluogo aspetta)
    const q = this.quota();
    if (q && q.usati + (Number(file.size) || 0) > q.limite) {
      const e = new Error(`Archivio sul server pieno (${this.fmtBytes(q.usati)} di ${this.fmtBytes(q.limite)}): le nuove foto restano su questo dispositivo. Con più memoria ripartono da sole.`);
      e.code = 'sync/quota'; throw e;
    }
    const blob = await this.readLocalBlob(file);
    if (blob) this.upBytes += Number(file.size) || 0;
    return blob;
  },
  stopRemote() { // il Pro è finito: niente più scambi con il server, i dati restano sul dispositivo
    if (!this.engine && !this.remote) return;
    this.engine?.stop(); this.remote?.close();
    this.engine = null; this.remote = null; this.serverSeen = false; this.statusValue = {}; this.error = '';
    this.refresh();
  },
  licChanged() { // chiamata da Lic quando cambiano piani e sblocchi
    if (!this.prepared || !this.started || this.switching) return;
    if (!this.allowed()) { this.stopRemote(); return; }
    if (this.engine) { this.error = ''; this.engine.sync().catch(() => { }); this.refresh(); return; } // per esempio più memoria: riparte quello che aspettava
    this.startRemote().catch(error => { this.error = this.message(error); this.refresh(); });
  },
  async syncNow() {
    if (this.switching && !this.localError) return;
    this.error = '';
    for (const record of [...(this.failedAssets?.values() || [])]) await this.addBlob(record.id, record.blob, record.kind, record.ref, record.sid);
    if (!await Sync.drain()) return;
    await this.captureAll();
    if (this.switching) { await this.accountChanged(); return; }
    if (this.engine && this.current()) await this.engine.sync();
    this.refresh();
  },
  lock(value) {
    this.locked = value;
    for (const name of ['#home', '#sv', '#modal']) { const element = $(name); if (element) element.inert = value; }
  },
  activity(fn) {
    return async (...args) => {
      if (this.switching || this.locked) throw new Error('Cambio account o aggiornamento in corso.');
      this.activities++;
      try { return await fn(...args); }
      finally { this.activities--; if (!this.activities && !this.switching) { await this.captureAll(); this.engine?.sync(); } }
    };
  },
  async accountChanged() {
    if (this.switchWaiting) return;
    this.switchWaiting = true;
    this.switching = true; this.generation++;
    this.engine?.stop(); this.remote?.close();
    this.lock(true); this.refresh();
    clearTimeout(Archive.timer); AIQ.stop();
    try {
      // The old database stays selected until reload. Late async callbacks can
      // never write into another user's database.
      // FirebaseAccount.busy: l'accesso può ancora collegare un secondo metodo (Apple/Google) allo stesso account.
      while (this.activities || Archive.busy || Rec.active || Sync.paused || FirebaseAccount.busy) {
        if (Rec.active && Rec.mr?.state !== 'inactive') Rec.stop();
        await sleep(100);
      }
      if (!await Sync.drain()) throw new Error('Salva i dati locali prima di completare il cambio account.');
      await this.captureTail;
      location.reload();
    } catch (error) { this.localError = this.message(error); this.lock(false); this.refresh(); toast(this.localError, true, 10000); }
    finally { this.switchWaiting = false; }
  },
  message(error) {
    const code = error?.code || '';
    if (/permission-denied|unauthorized/.test(code)) return 'Il server non ha autorizzato la sincronizzazione. I dati restano salvati su questo dispositivo.';
    if (/failed-precondition|not-found/.test(code)) return 'Archivio cloud non ancora disponibile. I dati restano sul dispositivo.';
    if (/offline|unavailable|network/.test(code) || !navigator.onLine) return 'Offline: le modifiche restano in coda e partiranno al ritorno della rete.';
    return error?.message || 'Sincronizzazione non riuscita. I dati locali sono conservati.';
  },
  refresh() { if (this.prepared) { FirebaseAccount.refresh(); syncBadge(); } },
};

Object.assign(PwaCloud, {
  describe() {
    const state = this.statusValue || {};
    const pending = (state.pending || 0) + this.captureWanted.size + Sync.pending();
    if (this.switching) return { text: this.localError || 'Salvo i dati prima del cambio account…', style: this.localError ? 'bad' : 'grey' };
    if (this.localError || Sync.err) return { text: this.localError || Sync.err, style: 'bad' };
    if (!this.uid) return { text: typeof Lic !== 'undefined' && Lic.on ? 'Salvato su questo dispositivo.' : 'Salvato su questo dispositivo. Accedi per ritrovare gli impianti sugli altri dispositivi.', style: 'grey' };
    if (!this.allowed()) return { text: typeof Lic !== 'undefined' && Lic.on ? 'Salvato su questo dispositivo. L’archivio sul server e gli altri dispositivi sono compresi nel Pro.' : 'Salvato su questo dispositivo. L’archivio sul server non è attivo per questo account.', style: 'grey' };
    if (state.conflicts) return { text: `${state.conflicts} impianti da decidere`, style: 'warn' };
    if (!navigator.onLine) return { text: `Offline: modifiche in coda (${pending})`, style: 'warn' };
    if (this.error || state.error) return { text: this.error || this.message(state.error), style: 'bad' };
    if (!this.engine || !this.serverSeen || state.phase === 'syncing' || pending || Sync.busy || this.activities) return { text: 'Sincronizzazione in corso…', style: 'grey' };
    return { text: 'Sincronizzato ✓', style: 'ok' };
  },
  accountHtml() {
    const account = FirebaseAccount, signed = !!account.user;
    const label = account.label();
    const status = this.describe(); const disabled = account.busy || this.switching;
    // Accesso con Apple o Google e scheda Account: pwa_firebase.js
    const button = account.buttonsHtml(!!disabled);
    return `<div class="row wrap" style="gap:10px"><b style="flex:1;min-width:160px;overflow-wrap:anywhere">${esc(label)}</b><div class="row wrap authbs">${button}</div></div>
      <div class="small" role="status" style="margin-top:8px"><span class="chip ${status.style}">${esc(status.text)}</span></div>
      ${signed && this.allowed() && this.quota() ? `<div class="small mut" id="fbSpace" style="margin-top:6px">Archivio sul server: ${esc(this.fmtBytes(this.quota().usati))} di ${esc(this.fmtBytes(this.quota().limite))}</div>` : ''}
      ${signed && !this.allowed() && !this.localError ? (typeof Lic !== 'undefined' && Lic.on ? `<div class="row wrap" style="gap:8px;margin-top:9px"><button class="sm" id="fbPro">Piani e sblocchi</button></div>` : '') : signed || this.localError ? `<div class="row wrap" style="gap:8px;margin-top:9px"><button class="sm" id="fbSyncNow"${this.switching && !this.localError ? ' disabled' : ''}>${this.localError ? 'Riprova salvataggio' : 'Sincronizza ora'}</button>${this.statusValue.conflicts ? `<button class="sm pri" id="fbConflicts">Da decidere (${this.statusValue.conflicts})</button>` : ''}</div>` : ''}
      ${this.migrationNotice ? `<div class="small mut" style="margin-top:6px">${esc(this.migrationNotice)}</div>` : ''}
      ${account.error ? `<div class="small" style="color:var(--bad);margin-top:6px">${esc(account.error)}</div>` : ''}`;
  },
  wireAccount() {
    const bind = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    FirebaseAccount.wireButtons();
    bind('fbSyncNow', () => this.syncNow().catch(error => { this.error = this.message(error); this.refresh(); }));
    bind('fbConflicts', () => this.showConflicts());
    bind('fbPro', () => Lic.open('sync'));
  },
  async showConflicts() {
    if (!this.engine) return;
    if (!await Sync.drain()) return;
    await this.captureAll();
    const conflicts = await this.engine.listConflicts();
    const summary = (value, remote) => {
      const snap = value?.snapshot, head = value?.head;
      const deleted = value?.deleted || head?.deleted || !snap;
      const at = value?.modifiedAt || head?.modifiedAt;
      const when = at ? new Date(at).toLocaleString('it-IT') : 'Data non disponibile';
      return `<div style="flex:1;min-width:220px;border:1px solid var(--line,#d1d5db);border-radius:10px;padding:14px"><b>${remote ? 'Versione online' : 'Questo dispositivo'}</b>
        <div class="mut small" style="margin:7px 0">${esc(when)}</div>
        ${deleted ? '<div>Impianto eliminato</div>' : snap.kind === 'library' ? `<div>${snap.lib?.symbols?.length || 0} simboli e impostazioni</div>` : `<div>${esc(snap.survey?.name || '')}</div><div class="mut small">${esc(snap.survey?.client || '')}</div><div class="small" style="margin-top:8px">${snap.survey?.plans?.length || 0} tavole · ${snap.rooms?.length || 0} locali · ${snap.items?.length || 0} elementi · ${snap.photos?.length || 0} foto · ${snap.vnotes?.length || 0} note</div>`}
        <button class="${remote ? '' : 'pri'}" data-side="${remote ? 'remote' : 'local'}" style="margin-top:12px">${deleted ? 'Conferma eliminazione' : remote ? 'Tieni versione online' : 'Tieni versione del dispositivo'}</button></div>`;
    };
    const body = openModal(`<h3>Versioni da decidere</h3><div class="mut small">Questi impianti sono stati modificati indipendentemente. Scegli quale progetto completo conservare; fino alla scelta entrambe le versioni restano disponibili.</div>
      ${conflicts.length ? conflicts.map((c, i) => `<section data-conflict="${i}" style="margin-top:20px"><h4>${esc(c.local?.name || c.local?.snapshot?.survey?.name || c.remote?.head?.name || 'Libreria simboli')}</h4><div class="row wrap" style="align-items:stretch;gap:10px">${summary(c.local, false)}${summary(c.remote, true)}</div></section>`).join('') : '<p>Nessun conflitto da risolvere.</p>'}
      <div class="acts"><button id="cloudConflictClose">Chiudi</button></div>`, true);
    body.querySelector('#cloudConflictClose').onclick = closeModal;
    body.querySelectorAll('[data-side]').forEach(button => button.onclick = async () => {
      const conflict = conflicts[Number(button.closest('[data-conflict]').dataset.conflict)];
      for (const b of body.querySelectorAll('[data-side]')) b.disabled = true;
      try {
        closeModal();
        const result = await this.engine.resolve(conflict.id, button.dataset.side, conflict.token);
        if (result.status === 'stale') toast('È arrivata un’altra modifica: confronta le versioni aggiornate.', true, 6000);
        else if (result.status === 'resolved') toast('Versione scelta salvata.');
        await this.showConflicts();
      } catch (error) { this.error = this.message(error); toast(this.error, true, 8000); for (const b of body.querySelectorAll('[data-side]')) b.disabled = false; }
    });
  },
  async savePwa() {
    if (Sync.paused) { Sync.again = true; return false; }
    if ([...(this.failedAssets?.values() || [])].some(file => file.sid === S.sv?.id)) return false;
    if (Sync._flight) { Sync.again = true; return Sync._flight; }
    clearTimeout(Sync.timer);
    Sync._flight = (async () => {
      Sync.busy = true; Sync.again = false;
      const keys = [...Sync.dirty], deletions = [...Sync.dels]; Sync.dirty.clear(); Sync.dels.clear();
      const sid = S.sv?.id || null, changes = [], saved = [], projects = new Set();
      try {
        // Clone before the first await: navigation and later edits cannot change
        // the data belonging to this save operation.
        for (const key of keys) {
          const path = pathFor(key), raw = buildDoc(key); if (!path || !raw) continue;
          const data = this.json(raw), js = JSON.stringify(data);
          if (Sync.last.get(path) === js) continue;
          changes.push({ store: 'docs', value: { path, sid: key === 'lib' ? null : sid, data, dirty: true, ts: Date.now() } });
          saved.push([path, js]); projects.add(key === 'lib' ? '_sopralux_library' : sid);
        }
        for (const path of deletions) { changes.push({ store: 'docs', remove: path }); const rest = path.slice((base() + '/').length).split('/')[0]; if (rest) projects.add(rest === 'lib' ? '_sopralux_library' : rest); }
        await this.atomic(IDB.db, changes);
        for (const [path, js] of saved) Sync.last.set(path, js);
        for (const path of deletions) Sync.last.delete(path);
        Sync.err = null; if (!this.failedAssets?.size) this.localError = '';
        await this.capture(projects);
        return true;
      } catch (error) {
        keys.forEach(key => Sync.dirty.add(key)); deletions.forEach(path => Sync.dels.add(path));
        Sync.err = 'Salvataggio locale non riuscito'; this.localError = this.message(error);
        toast('Il dispositivo non ha salvato le modifiche. Lascia aperta l’app e libera spazio prima di continuare.', true, 10000);
        return false;
      } finally {
        Sync.busy = false;
        if (Sync.again || Sync.pending()) Sync.schedule(Sync.err ? 15000 : 300);
        syncBadge();
      }
    })();
    try { return await Sync._flight; } finally { Sync._flight = null; }
  },
  async deleteProject(id) {
    const project = S.surveys.find(s => s.id === id); if (!project) return;
    if (!await askConfirm(`Eliminare «${project.name}»${this.uid ? ' anche dagli altri dispositivi di questo account' : ''}? Per 3 giorni lo ritrovi in «Eliminati di recente», poi viene cancellato con tavole e foto.`, 'Elimina', true)) return;
    if (!await Sync.drain()) return;
    if (this.activities) { toast('Attendi il completamento dell’operazione in corso.', true); return; }
    // La copia del cestino è l'ultima revisione locale completa: prima finisce la cattura in corso.
    await this.captureTail; if (this.captureWanted.has(id)) await this.capture([id]);
    const root = base() + '/' + id;
    await new Promise((resolve, reject) => {
      const tx = IDB.db.transaction(['docs', 'cloud'], 'readwrite');
      const cloud = tx.objectStore('cloud'), docs = tx.objectStore('docs'); const get = cloud.get(id);
      get.onsuccess = () => {
        const state = get.result;
        const trash = state?.trash || this.trashEntry({ ...state, name: project.name, snapshot: state?.deleted ? null : state?.snapshot });
        cloud.put({ ...state, id, version: (state?.version || 0) + 1, name: project.name, snapshot: null, hash: '', deleted: true, modifiedAt: Date.now(), base: state?.base || null, conflict: state?.conflict || null, trash });
        const cursor = docs.openCursor(); cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (row.key === root || String(row.key).startsWith(root + '/')) row.delete(); row.continue(); };
      };
      tx.oncomplete = () => { this.documentEpoch++; resolve(); };
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Eliminazione locale non salvata.'));
    });
    this.captureWanted.delete(id);
    for (const key of Sync.last.keys()) if (key === root || key.startsWith(root + '/')) Sync.last.delete(key);
    if (S.sv?.id === id) S.sv = null;
    await loadSurveyList(); renderHome(); this.engine?.notifyLocal(id);
  },
  async addBlob(id, blob, kind, ref, projectId = S.sv?.id || null) {
    const sid = projectId, startedAt = Date.now();
    this.uploadingSids ||= new Map(); this.uploadingSids.set(sid, (this.uploadingSids.get(sid) || 0) + 1);
    this.activities++;
    try {
      const previous = await IDB.get('blobs', id);
      const sha256 = await CloudBackend.digestBlob(blob);
      const record = { id, logicalId: id, blob, kind, ref, sid, ts: startedAt, sha256 };
      const changes = [{ store: 'blobs', value: record }, { store: 'blobs', value: { ...record, id: '__file_' + sha256 } }];
      if (previous?.blob) {
        const oldHash = previous.sha256 || await CloudBackend.digestBlob(previous.blob);
        changes.push({ store: 'blobs', value: { ...previous, id: '__file_' + oldHash, sha256: oldHash, logicalId: id } });
      }
      await this.atomic(IDB.db, changes);
      this.failedAssets?.delete(id); if (!this.failedAssets?.size) this.localError = '';
      const oldUrl = Uploads.localUrls.get(id); if (oldUrl) URL.revokeObjectURL(oldUrl);
      Uploads.localUrls.set(id, URL.createObjectURL(blob));
      Uploads.localUrls.set('__file_' + sha256, URL.createObjectURL(blob));
      if (S.sv?.id === sid) {
        const object = kind === 'plan' ? planOf(ref) : kind === 'photo' ? photoById(ref) : vnoteById(ref);
        if (object) { object.cloudFile = sha256; object.asset = null; object.local = true; Sync.mark(kind === 'plan' ? 'meta' : kind === 'photo' ? 'photo:' + ref : 'plan:' + object.planId); }
      } else {
        const rows = await IDB.all('docs');
        for (const row of rows.filter(d => d.sid === sid && d.data)) {
          const objects = kind === 'plan' && row.data.type === 'survey' ? row.data.plans || [] : kind === 'photo' && row.data.type === 'photo' ? [row.data] : kind === 'audio' && row.data.type === 'plan' ? row.data.vnotes || [] : [];
          const object = objects.find(o => o.id === ref);
          if (object) { object.cloudFile = sha256; object.asset = null; object.local = true; row.dirty = true; await IDB.put('docs', row); }
        }
      }
    } catch (error) {
      this.failedAssets ||= new Map(); this.failedAssets.set(id, { id, blob, kind, ref, sid });
      this.localError = 'Allegato non salvato sul dispositivo: libera spazio e premi «Riprova salvataggio». Lascia aperta l’app.';
      this.captureWanted.add(sid); this.refresh(); toast(this.localError, true, 10000);
      return false;
    } finally {
      this.activities--; this.uploadingSids.set(sid, Math.max(0, (this.uploadingSids.get(sid) || 1) - 1));
      if (sid) await this.capture([sid]);
    }
  },
  async getFileBlob(localId, asset, expectedHash) {
    const match = /^users\/([^/]+)\/surveys\/([^/]+)\/files\/([a-f0-9]{64})$/.exec(asset || '');
    if (asset && (!match || match[1] !== this.uid)) throw new Error('Allegato di un altro archivio: importa il backup completo con i file.');
    const expected = expectedHash || match?.[3];
    let row = await IDB.get('blobs', localId);
    if (expected && row?.sha256 !== expected) row = await IDB.get('blobs', '__file_' + expected);
    if (row?.blob) return row.blob;
    if (match && this.remote && this.current()) {
      const state = await IDB.get('cloud', match[2]);
      const file = state?.snapshot?.files.find(f => f.sha256 === expected);
      if (file) {
        const blob = await this.remote.getFile(match[2], file, () => this.current());
        await IDB.put('blobs', { id: '__file_' + expected, blob, sha256: expected, logicalId: localId, sid: match[2], kind: file.kind, ref: file.ref, ts: Date.now() });
        return blob;
      }
    }
    throw new Error('Allegato non disponibile offline. Sincronizza l’impianto con una connessione attiva.');
  },
  install() {
    if (this.installed) return; this.installed = true;
    IDB.open = async () => {
      try { await this.prepare(); return true; }
      catch (error) { this.localError = this.message(error); const list = $('#hList'); if (list) list.innerHTML = `<div class="banner warn">${esc(this.localError)}<br>Chiudi e riapri l’app per riprovare. Le copie originali sono conservate.</div>`; throw error; }
    };
    IDB.tx = (store, mode, fn) => this.transaction(IDB.db, store, mode, fn);
    const originalDel = IDB.del.bind(IDB);
    IDB.del = async (store, key) => {
      if (store !== 'blobs') return originalDel(store, key);
      const row = await IDB.get('blobs', key); if (!row) return true;
      // Keep attachment versions referenced by a closure, a conflict or an
      // unacknowledged offline revision. Cleanup is deliberately separate.
      return IDB.put('blobs', { ...row, retired: true });
    };
    Sync.flush = () => this.savePwa();
    Sync.drain = async () => {
      if (Sync.paused || this.failedAssets?.size) return false;
      if (Sync._flight && !await Sync._flight) return false;
      for (let i = 0; i < 5 && Sync.pending(); i++) if (!await Sync.flush()) return false;
      return !Sync.pending() && !Sync.err;
    };
    Uploads.add = (...args) => this.addBlob(...args);
    Uploads.resume = () => this.start().catch(error => { this.error = this.message(error); this.refresh(); });
    Uploads.pump = () => this.engine?.sync();
    Uploads.count = () => this.activities;
    getBlob = (id, asset) => this.getFileBlob(id, asset);
    blobUrl = (id, asset) => {
      const hash = /\/files\/([a-f0-9]{64})$/.exec(asset || '')?.[1];
      return Uploads.localUrls.get(hash ? '__file_' + hash : id) || null;
    };
    vnAudioBlob = n => this.getFileBlob('audio_' + n.id, n.asset, n.cloudFile);
    const originalRestore = restoreLocalUrls;
    restoreLocalUrls = async () => { await originalRestore(); };
    const originalSwitchPlan = switchPlan;
    switchPlan = (...args) => {
      const loading = originalSwitchPlan(...args);
      this.planLoads.add(loading);
      const finished = () => this.planLoads.delete(loading);
      loading.then(finished, finished);
      return loading;
    };
    this.originalOpenSurvey = openSurvey;
    openSurvey = async id => {
      if (this.activities || this.failedAssets?.size) { toast('Attendi il salvataggio dei file prima di cambiare impianto.', true); return; }
      if (this.switching || this.locked || !await Sync.drain()) return;
      this.activities++;
      try { return await this.originalOpenSurvey(id); }
      finally { this.activities--; }
    };
    goHome = async () => {
      if (this.activities || this.failedAssets?.size) { toast('Attendi il salvataggio dei file prima di cambiare impianto.', true); return; }
      if (this.switching || this.locked || !await Sync.drain()) return;
      S.sv = null; S.planImg = {}; AIQ.stop(); await loadSurveyList(); renderHome();
    };
    deleteSurvey = id => this.deleteProject(id).catch(error => { this.localError = this.message(error); toast(this.localError, true); });
    const originalRenderHome = renderHome;
    renderHome = (...args) => { const result = originalRenderHome(...args); this.renderTrashLink(); return result; }; // «Eliminati di recente» in fondo all'elenco
    for (const [name, fn] of Object.entries({ importSnapshot, importPlanFile, addPhotos, runAI, readQuadroDet, withClosureData, photoPlanFlow })) {
      const wrapped = this.activity(fn);
      if (name === 'importSnapshot') importSnapshot = wrapped;
      if (name === 'importPlanFile') importPlanFile = wrapped;
      if (name === 'addPhotos') addPhotos = wrapped;
      if (name === 'runAI') runAI = wrapped;
      if (name === 'readQuadroDet') readQuadroDet = wrapped;
      if (name === 'withClosureData') withClosureData = wrapped;
      if (name === 'photoPlanFlow') photoPlanFlow = wrapped;
    }
    const originalRecorderStart = Rec.start.bind(Rec);
    Rec.start = this.activity(originalRecorderStart);
    const originalArchiveSync = Archive.sync.bind(Archive), originalArchiveAll = Archive.syncAll.bind(Archive);
    Archive.sync = async () => { if (!this.switching) return originalArchiveSync(); };
    Archive.syncAll = async () => {
      if (this.switching) return;
      this.activities++;
      try { return await originalArchiveAll(); } finally { this.activities--; }
    };
    const signIn = FirebaseAccount.signIn, signOut = FirebaseAccount.signOut, deleteAccount = FirebaseAccount.deleteAccount;
    const mayChange = () => {
      if (this.switching || this.activities || Rec.active || Sync.paused || Archive.busy) { toast('Attendi la fine dell’operazione in corso prima di cambiare account.', true, 6000); return false; }
      if (this.localError || Sync.err) { toast('Prima di cambiare account, completa il salvataggio sul dispositivo.', true, 6000); return false; }
      return true;
    };
    FirebaseAccount.signIn = function (...args) { if (mayChange()) return signIn.apply(this, args); };
    FirebaseAccount.signOut = function (...args) { if (mayChange()) return signOut.apply(this, args); };
    if (deleteAccount) FirebaseAccount.deleteAccount = function (...args) { if (mayChange()) return deleteAccount.apply(this, args); };
    FirebaseAccount.contentHtml = () => this.accountHtml();
    FirebaseAccount.wire = () => this.wireAccount();
    pwaBadge = button => {
      const status = this.describe(); button.className = 'chip ' + status.style;
      button.textContent = status.text; button.onclick = this.localError ? () => this.syncNow() : this.statusValue.conflicts ? () => this.showConflicts() : null;
    };
    window.addEventListener('online', () => { if (this.prepared && !this.switching) this.syncNow().catch(error => { this.error = this.message(error); this.refresh(); }); });
  },
});

/* ---- Eliminati di recente: come le Foto dell'iPhone ----
   Un impianto eliminato (qui o su un altro dispositivo dello stesso account) resta 3 giorni nella riga «cloud»
   con l'ultima copia completa (trash.snapshot); tavole, foto e audio restano sul dispositivo e si può ripristinare.
   Dopo 3 giorni (o con «Elimina ora») i file vengono cancellati davvero. Restano i file usati da un altro impianto,
   anche se è ancora tra gli eliminati: per esempio una copia dello stesso sopralluogo.
   Sul server la pulizia la fa la funzione pulisciEliminati (firebase/functions/eliminati.js), sempre dopo 3 giorni. */
Object.assign(PwaCloud, {
  TRASH_MS: 3 * 24 * 3600 * 1000,
  trashEntry(state) {
    const snapshot = state?.snapshot || null;
    return { at: Date.now(), name: state?.name || snapshot?.survey?.name || '', snapshot };
  },
  async trashList() {
    const rows = await IDB.all('cloud');
    return rows.filter(row => row.deleted && row.trash && row.id !== '_sopralux_library').sort((a, b) => (Number(b.trash.at) || 0) - (Number(a.trash.at) || 0));
  },
  trashLeft(row) {
    const ms = (Number(row.trash.at) || 0) + this.TRASH_MS - Date.now();
    if (ms <= 3600e3) return 'a breve';
    const hours = Math.ceil(ms / 3600e3);
    if (hours <= 24) return hours === 1 ? 'tra un’ora' : `tra ${hours} ore`;
    const days = Math.ceil(hours / 24);
    return days === 1 ? 'tra un giorno' : `tra ${days} giorni`;
  },
  async renderTrashLink() {
    const token = (this.trashToken = (this.trashToken || 0) + 1);
    let list; try { list = await this.trashList(); } catch (error) { return; }
    const L = $('#hList');
    if (token !== this.trashToken || !L || typeof L.insertAdjacentHTML !== 'function') return;
    const old = L.querySelector('#hTrash'); if (old) old.closest('.card')?.remove();
    if (!list.length) return;
    L.insertAdjacentHTML('beforeend', `<div class="card" style="display:flex;align-items:center;justify-content:center"><button id="hTrash">Eliminati di recente (${list.length})</button></div>`);
    L.querySelector('#hTrash').onclick = () => this.showTrash();
  },
  async showTrash() {
    const list = await this.trashList();
    const when = t => { try { return new Date(t).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (error) { return ''; } };
    const card = row => {
      const snap = row.trash.snapshot, sv = snap?.survey || {};
      const info = [sv.client, sv.address].filter(Boolean).join(' • ');
      const plans = (sv.plans || []).length, counts = snap ? `${plans} ${plans === 1 ? 'tavola' : 'tavole'} · ${(snap.photos || []).length} foto` : '';
      return `<div class="card" data-id="${esc(row.id)}" style="margin-top:10px"><b>${esc(row.trash.name || row.name || sv.name || 'Impianto')}</b>${info ? `<div class="mut small">${esc(info)}</div>` : ''}
        <div class="mut small">Eliminato il ${esc(when(row.trash.at))}${counts ? ' · ' + counts : ''} · cancellazione definitiva ${esc(this.trashLeft(row))}</div>
        <div class="row wrap" style="gap:8px;margin-top:8px">${snap ? '<button class="sm pri" data-act="restore">Ripristina</button>' : ''}<button class="sm danger" data-act="purge">Elimina ora</button></div></div>`;
    };
    const body = openModal(`<h3>Eliminati di recente</h3><div class="mut small">Gli impianti eliminati restano qui 3 giorni, poi vengono cancellati definitivamente con tavole, foto e note audio${this.uid ? ', anche dall’archivio sul server' : ''}.</div>
      ${list.length ? list.map(card).join('') : '<p>Nessun impianto eliminato.</p>'}
      <div class="acts"><button id="trashClose">Chiudi</button></div>`, true);
    body.querySelector('#trashClose').onclick = closeModal;
    body.querySelectorAll('[data-act]').forEach(button => button.onclick = async () => {
      const id = button.closest('[data-id]').dataset.id, row = list.find(r => r.id === id);
      body.querySelectorAll('[data-act]').forEach(b => { b.disabled = true; });
      closeModal();
      try {
        if (button.dataset.act === 'restore') { await this.restoreProject(id); return; }
        const name = row?.trash.name || row?.name || 'questo impianto';
        if (!await askConfirm(`Eliminare definitivamente «${name}» da questo dispositivo? Non si potrà più ripristinare da qui.`, 'Elimina ora', true)) return;
        if (await this.purgeTrash([id])) toast('Eliminato definitivamente da questo dispositivo.');
        else toast('Non è stato possibile eliminarlo adesso: riprova tra poco.', true);
        this.renderTrashLink();
      } catch (error) { toast(this.message(error), true, 8000); }
    });
  },
  // Ripristino: tavole, locali, foto e note tornano come erano; con l'account si sincronizza di nuovo
  // (se il server ha già cancellato i file, li ricarica da qui).
  async restoreProject(id) {
    if (this.switching || this.locked) return false;
    if (this.activities) { toast('Attendi il completamento dell’operazione in corso.', true); return false; }
    if (this.purging) await this.purging.catch(() => {});
    const row = await IDB.get('cloud', id);
    if (!row?.deleted || !row.trash) return false;
    const snapshot = row.trash.snapshot ? this.json(row.trash.snapshot) : null;
    if (!snapshot?.survey) { toast('Questo impianto non si può ripristinare: puoi solo eliminarlo definitivamente.', true, 6000); return false; }
    snapshot.closure ||= {};
    const live = file => this.liveObjects(snapshot, file.kind).some(object => object.id === file.ref && object.cloudFile === file.sha256);
    const files = [];
    for (const file of snapshot.files || []) {
      const stored = await IDB.get('blobs', '__file_' + file.sha256);
      const alias = live(file) ? await IDB.get('blobs', file.localId) : null;
      if (stored?.blob && (!live(file) || (alias?.blob && alias.sha256 === file.sha256))) continue;
      let blob = await this.readLocalBlob(file);
      if (!blob && this.remote && this.current()) { try { blob = await this.remote.getFile(id, file, () => this.current()); } catch (error) { blob = null; } }
      if (!blob) { toast('Su questo dispositivo mancano alcune foto o tavole di questo impianto: non si può ripristinare.', true, 7000); return false; }
      files.push({ ...file, blob });
    }
    const hash = await CloudSyncProtocol.hash(snapshot), at = Date.now();
    const restored = await new Promise((resolve, reject) => {
      const tx = IDB.db.transaction(['cloud', 'docs', 'blobs'], 'readwrite'); let written = false;
      const get = tx.objectStore('cloud').get(id);
      get.onsuccess = () => {
        const current = get.result;
        if (!current || !current.deleted || current.version !== row.version) { tx.abort(); return; }
        const next = { ...current, version: current.version + 1, snapshot, hash, deleted: false, modifiedAt: at, name: snapshot.survey.name || current.name };
        delete next.trash;
        tx.objectStore('cloud').put(next);
        this.writeSnapshotTransaction(tx.objectStore('docs'), tx.objectStore('blobs'), id, { snapshot, modifiedAt: at }, files);
        written = true;
      };
      tx.oncomplete = () => { this.documentEpoch++; resolve(true); };
      tx.onabort = () => written ? reject(tx.error || new Error('Ripristino non salvato sul dispositivo.')) : resolve(false);
    });
    if (!restored) { toast('L’impianto è cambiato nel frattempo: riapri «Eliminati di recente».', true, 6000); return false; }
    await this.capture([id]);
    this.engine?.notifyLocal(id);
    await restoreLocalUrls(); await loadSurveyList(); renderHome();
    toast(`«${snapshot.survey.name || 'Impianto'}» ripristinato.`);
    return true;
  },
  // Cancellazione definitiva dal dispositivo. Senza «only»: gli eliminati da più di 3 giorni e quelli eliminati
  // con la versione precedente dell'app (che non teneva la copia per il ripristino). Con «only»: subito quelli.
  // I file usati da altri impianti (documenti, revisioni locali, conflitti, altri eliminati) restano.
  purgeTrash(only = null) {
    const run = async () => {
      if (this.switching || !IDB.db) return 0;
      this.purgedAt = Date.now();
      const now = Date.now(), pre = base() + '/';
      const [rows, docs, blobs] = await Promise.all([IDB.all('cloud'), IDB.all('docs'), IDB.all('blobs')]);
      const busy = id => this.uploadingSids?.get(id) || [...(this.failedAssets?.values() || [])].some(file => file.sid === id);
      const due = rows.filter(row => row.deleted && row.id !== '_sopralux_library' && !row.conflict && !busy(row.id)
        && !docs.some(d => d.path === pre + row.id)
        && (only ? only.includes(row.id) : row.trash ? now - (Number(row.trash.at) || 0) >= this.TRASH_MS : blobs.some(b => b.sid === row.id)));
      if (!due.length) return 0;
      const dueIds = new Set(due.map(row => row.id));
      const keep = new Set();
      const walk = value => {
        if (typeof value === 'string') keep.add(value);
        else if (Array.isArray(value)) { for (const v of value) if (v && typeof v !== 'number') walk(v); }
        else if (value && typeof value === 'object' && !(value instanceof Blob)) for (const v of Object.values(value)) walk(v);
      };
      for (const d of docs) { const top = d.path.startsWith(pre) ? d.path.slice(pre.length).split('/')[0] : null; if (!dueIds.has(top)) walk(d.data); }
      for (const row of rows) if (!dueIds.has(row.id)) walk([row.snapshot, row.conflict, row.trash]);
      for (const b of blobs) if (!dueIds.has(b.sid) && !String(b.id).startsWith('__file_')) { if (b.sha256) keep.add(b.sha256); if (b.ref) keep.add(b.ref); }
      const owner = new Map(); // impronta → impianto eliminato che la usava
      for (const row of due) for (const file of row.trash?.snapshot?.files || []) if (file.sha256 && !owner.has(file.sha256)) owner.set(file.sha256, row.id);
      for (const b of blobs) if (dueIds.has(b.sid) && b.sha256 && !owner.has(b.sha256)) owner.set(b.sha256, b.sid);
      const plan = new Map(due.map(row => [row.id, []]));
      for (const b of blobs) {
        const key = String(b.id);
        if (key.startsWith('__file_')) {
          const sha = b.sha256 || key.slice(7), who = dueIds.has(b.sid) ? b.sid : owner.get(sha);
          if (who && !keep.has(sha)) plan.get(who).push(key);
        } else if (dueIds.has(b.sid) && !(b.ref && keep.has(b.ref))) plan.get(b.sid).push(key); // alias (photo_<id>…): resta solo se un altro impianto usa lo stesso oggetto
      }
      const removed = [];
      const ok = await new Promise((resolve, reject) => {
        const tx = IDB.db.transaction(['cloud', 'docs', 'blobs'], 'readwrite');
        const cloud = tx.objectStore('cloud'), docStore = tx.objectStore('docs'), blobStore = tx.objectStore('blobs');
        let waiting = due.length * 2, valid = true, aborted = false;
        const checked = () => {
          if (--waiting) return;
          if (!valid) { aborted = true; tx.abort(); return; } // cambiato nel frattempo (ripristino, nuova revisione): si riprova più avanti
          for (const row of due) {
            const next = { ...row, version: (row.version || 0) + 1, snapshot: null };
            delete next.trash;
            cloud.put(next);
            for (const key of plan.get(row.id)) { blobStore.delete(key); removed.push(key); }
          }
        };
        for (const row of due) {
          const c = cloud.get(row.id); c.onsuccess = () => { const v = c.result; if (!v || !v.deleted || v.version !== row.version || v.conflict) valid = false; checked(); };
          const d = docStore.get(pre + row.id); d.onsuccess = () => { if (d.result) valid = false; checked(); };
        }
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => aborted ? resolve(false) : reject(tx.error || new Error('Pulizia degli eliminati non salvata.'));
      });
      if (!ok) return 0;
      for (const key of removed) { const url = Uploads.localUrls.get(key); if (url) { URL.revokeObjectURL(url); Uploads.localUrls.delete(key); } }
      return due.length;
    };
    const previous = this.purging || Promise.resolve();
    const current = previous.catch(() => {}).then(run);
    this.purging = current;
    const clear = () => { if (this.purging === current) this.purging = null; };
    current.then(clear, clear);
    return current;
  },
});

PwaCloud.install();
