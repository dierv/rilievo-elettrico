'use strict';

// Integrazione con IndexedDB transazionale simulato: nessun servizio remoto,
// credenziale o dato di sopralluogo reale viene usato da queste prove.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');

const sourceRoot = path.join(__dirname, '..', 'sorgenti', 'src');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function localStorageFor(values = new Map()) {
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    clear: () => values.clear(),
    key: index => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
}

function element() {
  const classes = new Set();
  return {
    innerHTML: '', textContent: '', value: '', disabled: false, style: {}, dataset: {},
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle: (name, force) => {
        const active = force === undefined ? !classes.has(name) : force;
        if (active) classes.add(name); else classes.delete(name);
        return active;
      },
    },
    setAttribute() {}, removeAttribute() {}, addEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    appendChild() {}, remove() {}, focus() {}, click() {},
  };
}

function runtime(options = {}) {
  const factory = options.factory || new IDBFactory();
  const storage = options.storage || new Map();
  const elements = new Map();
  const listeners = new Map();
  const timers = new Set();
  const events = { reloads: 0, toasts: [], urls: new Map(), revoked: [] };
  const lookup = selector => {
    if (!elements.has(selector)) {
      const value = element();
      if (selector === '#modal') value.classList.add('hide');
      elements.set(selector, value);
    }
    return elements.get(selector);
  };
  const timer = (fn, ms, ...args) => {
    const handle = setTimeout(() => { timers.delete(handle); fn(...args); }, ms);
    timers.add(handle); handle.unref(); return handle;
  };
  const context = vm.createContext({
    indexedDB: factory, IDBKeyRange, structuredClone, Blob, File: globalThis.File, DOMException,
    crypto: webcrypto, TextEncoder, TextDecoder, URL: class TestURL extends URL {
      static createObjectURL(blob) { const key = 'blob:test-' + (events.urls.size + 1); events.urls.set(key, blob); return key; }
      static revokeObjectURL(url) { events.revoked.push(url); events.urls.delete(url); }
    },
    localStorage: localStorageFor(storage),
    navigator: { onLine: options.online !== false, userAgent: 'Sopralux integration test', maxTouchPoints: 0 },
    location: { hostname: 'dierv.github.io', protocol: 'https:', reload: () => { events.reloads++; } },
    document: {
      hidden: false, activeElement: null,
      body: element(),
      querySelector: lookup,
      querySelectorAll: () => [],
      getElementById: id => lookup('#' + id),
      createElement: () => element(),
      addEventListener() {},
    },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: timer,
    clearTimeout: handle => { timers.delete(handle); clearTimeout(handle); },
    setInterval: () => 0, clearInterval() {}, queueMicrotask,
    matchMedia: () => ({ matches: false }),
    addEventListener: (name, listener) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(listener);
    },
    PLATFORM: 'pwa', APP_VERSION: 'test',
    LEGENDA: { sym: [], pal: [], v: 1 },
    fetch: async () => { throw new Error('Le prove non devono eseguire chiamate di rete'); },
  });
  context.window = context;
  return {
    factory, storage, context, events, elements,
    load(...filenames) {
      for (const name of filenames) {
        const source = fs.readFileSync(path.join(sourceRoot, name), 'utf8')
          .replace(/\nboot\(\);\s*$/, '\n')
          .replace(/\nPwaCloud\.install\(\);\s*$/, '\n');
        vm.runInContext(source, context, { filename: name });
      }
      return this;
    },
    evaluate(code) { return vm.runInContext(code, context); },
    emit(name) { for (const listener of listeners.get(name) || []) listener(); },
    close() {
      for (const handle of timers) clearTimeout(handle);
      timers.clear();
      try { this.evaluate('if (IDB.db) IDB.db.close();'); } catch (_) {}
    },
  };
}

function openRaw(factory, name, version = 2) {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [store, keyPath] of [['docs', 'path'], ['blobs', 'id'], ['cloud', 'id']]) {
        if (store === 'cloud' && version < 2) continue;
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function rawTransaction(db, storeNames, callback) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeNames, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('Transazione annullata'));
    transaction.onerror = () => reject(transaction.error);
    callback(transaction);
  });
}

function rawGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function configured(options = {}) {
  const h = runtime(options);
  const authListeners = [];
  const account = {
    user: options.user === undefined ? { uid: 'account-a' } : options.user,
    auth: {}, app: {}, init() {}, refresh() {},
    async signIn() {}, async signOut() {},
    sdk: {
      onAuthStateChanged(auth, next) {
        authListeners.push(next);
        queueMicrotask(() => next(account.user));
        return () => {};
      },
    },
  };
  h.context.FirebaseAccount = account;
  h.context.AI_ERR = {};
  h.context.Rec = { active: false, async start() {} };
  h.context.AIQ = { stop() {} };
  h.load('01_core.js', '01b_lic.js', 'pwa.js', 'pwa_cloud_engine.js'); // 01b_lic.js: piani e sblocchi (nella PWA tutto aperto)
  if (options.backend) h.context.CloudBackend = options.backend;
  else h.load('pwa_cloud_backend.js');
  h.load('pwa_cloud.js');
  h.evaluate(`
    IDB.tx = (store, mode, fn) => PwaCloud.transaction(IDB.db, store, mode, fn);
    Sync.drain = async () => true;
    PwaCloud.refresh = () => {};
  `);
  if (!options.realEditor) h.evaluate('PwaCloud.refreshApplied = async () => {};');
  h.cloud = h.evaluate('PwaCloud');
  h.idb = h.evaluate('IDB');
  h.sync = h.evaluate('Sync');
  h.account = account;
  h.emitAuth = user => { account.user = user; for (const next of authListeners) next(user); };
  h.select = async (name = 'rilievoEL-google-account-a') => {
    h.cloud.uid = account.user?.uid || null;
    h.cloud.dbName = name;
    h.idb.db = await h.cloud.openDatabase(name);
    return h.idb.db;
  };
  if (options.install) {
    if (options.realEditor) h.load('04_view.js');
    h.load('08_home.js');
    for (const name of ['importPlanFile', 'addPhotos', 'runAI', 'readQuadroDet', 'withClosureData', 'photoPlanFlow', 'vnAudioBlob']) h.context[name] = async () => {};
    h.context.vnoteById = id => h.evaluate('S').vnotes.find(note => note.id === id);
    h.context.AudURL = new Map();
    h.evaluate('renderHome = () => {};');
    if (options.realEditor) {
      // Exercise the real openSurvey/showSurvey/switchPlan/fitView chain. Only
      // image decoding and visual output are replaced with controlled surfaces.
      h.imageWaiters = new Map();
      h.events.imageStarts = [];
      h.events.panels = [];
      h.events.rotationUpdates = 0;
      h.context.loadPlanImage = async id => {
        const state = h.evaluate('S');
        if (state.planImg[id]) return state.planImg[id];
        h.events.imageStarts.push(id);
        const waiting = h.imageWaiters.get(id);
        if (waiting) {
          h.imageWaiters.delete(id);
          waiting.entered.resolve();
          await waiting.release.promise;
        }
        const plan = state.sv.plans.find(value => value.id === id);
        if (!plan) throw new Error('Tavola non più presente');
        return (state.planImg[id] = { w: plan.w, h: plan.h, cb: [0, 0, plan.w, plan.h] });
      };
      h.holdImage = id => {
        const waiting = { entered: deferred(), release: deferred() };
        h.imageWaiters.set(id, waiting);
        return waiting;
      };
      for (const name of ['renderTools', 'renderPalette', 'redraw', 'aiBadge', 'updateHint']) h.context[name] = () => {};
      h.context.renderPanel = () => {
        const state = h.evaluate('S');
        h.events.panels.push(structuredClone({ planId: state.planId, selection: state.sel,
          roomName: state.rooms.find(room => room.id === state.sel?.id)?.name }));
      };
      h.context.rotBtnUpdate = h.context.rotPanelSync = () => { h.events.rotationUpdates++; };
      const canvas = h.context.document.querySelector('#cv');
      canvas.clientWidth = 800; canvas.clientHeight = 600;
    } else h.evaluate('showSurvey = () => {};');
    h.evaluate('PwaCloud.install();');
  }
  return h;
}

const surveyRow = (id, name = 'Impianto di prova', plans = []) => ({
  path: 'data/users/local/' + id, sid: id, ts: 200, dirty: true,
  data: { type: 'survey', id, name, plans, created: 100, updated: 200 },
});

async function seed(factory, name, rows, blobs = [], version = 2) {
  const db = await openRaw(factory, name, version);
  await rawTransaction(db, ['docs', 'blobs'], tx => {
    for (const row of rows) tx.objectStore('docs').put(row);
    for (const blob of blobs) tx.objectStore('blobs').put(blob);
  });
  db.close();
}

test('L’upgrade da IndexedDB v1 conserva sopralluoghi e allegati locali', async t => {
  const h = await configured(); t.after(() => h.close());
  const blob = new Blob(['allegato sintetico'], { type: 'image/png' });
  await seed(h.factory, 'rilievoEL', [surveyRow('s1')], [{ id: 'plan_p1', sid: 's1', ref: 'p1', kind: 'plan', blob }], 1);
  const db = await h.cloud.openDatabase('rilievoEL');
  t.after(() => db.close());
  assert.equal(db.version, 2);
  assert.equal(db.objectStoreNames.contains('cloud'), true);
  assert.equal((await rawGet(db, 'docs', 'data/users/local/s1')).data.name, 'Impianto di prova');
  assert.equal(await (await rawGet(db, 'blobs', 'plan_p1')).blob.text(), 'allegato sintetico');
});

test('Il primo account riceve i dati guest una sola volta; guest e altri account rimangono separati', async t => {
  const factory = new IDBFactory(); const storage = new Map();
  await seed(factory, 'rilievoEL', [surveyRow('s1')]);
  const first = await configured({ factory, storage }); t.after(() => first.close());
  await first.cloud.prepare();
  assert.equal(first.cloud.dbName, 'rilievoEL-google-account-a');
  assert.ok(await first.idb.get('docs', 'data/users/local/s1'));
  first.close();

  const again = await configured({ factory, storage }); t.after(() => again.close());
  await again.cloud.prepare();
  const surveys = (await again.idb.all('docs')).filter(row => row.data?.type === 'survey');
  assert.equal(surveys.length, 1);
  again.close();

  const guest = await configured({ factory, storage, user: null }); t.after(() => guest.close());
  await guest.cloud.prepare();
  assert.notEqual(guest.cloud.dbName, 'rilievoEL');
  assert.equal((await guest.idb.all('docs')).filter(row => row.data?.type === 'survey').length, 0);
  guest.close();

  const other = await configured({ factory, storage, user: { uid: 'account-b' } }); t.after(() => other.close());
  await other.cloud.prepare();
  assert.equal(other.cloud.dbName, 'rilievoEL-google-account-b');
  assert.equal((await other.idb.all('docs')).filter(row => row.data?.type === 'survey').length, 0);
  const source = await openRaw(factory, 'rilievoEL'); t.after(() => source.close());
  assert.ok(await rawGet(source, 'docs', 'data/users/local/s1'), 'La fonte originale resta conservata');
  assert.equal((await rawGet(source, 'docs', '__cloudMigration')).uid, 'account-a');
});

test('Un riavvio riprende la migrazione dal journal anche se il guest corrente è già cambiato', async t => {
  const factory = new IDBFactory();
  const storage = new Map([['ril_cloudGuestDb', JSON.stringify('rilievoEL-guest-fresh')]]);
  await seed(factory, 'rilievoEL', [surveyRow('old'), { path: '__cloudMigration', uid: 'account-a', done: false }]);
  await seed(factory, 'rilievoEL-guest-fresh', [surveyRow('new', 'Nuovo lavoro guest')]);
  await seed(factory, 'rilievoEL-google-account-a', [{ path: '__cloudMigrationPending', sourceName: 'rilievoEL', uid: 'account-a' }]);
  const h = await configured({ factory, storage }); t.after(() => h.close());
  await h.cloud.prepare();
  assert.ok(await h.idb.get('docs', 'data/users/local/old'));
  assert.ok(await h.idb.get('docs', 'data/users/local/new'));
  assert.equal(await h.idb.get('docs', '__cloudMigrationPending'), undefined);
});

test('Una collisione di ID durante la migrazione conserva entrambe le copie con riferimenti coerenti', async t => {
  const h = await configured(); t.after(() => h.close());
  await seed(h.factory, 'rilievoEL', [
    surveyRow('same', 'Dal guest', [{ id: 'p1', name: 'Pianta' }]),
    { path: 'data/users/local/same/plans/p1', sid: 'same', data: { type: 'plan', id: 'p1', rooms: [], items: [], draws: [], vnotes: [{ id: 'n1', planId: 'p1', text: 'Nota sintetica' }] } },
    { path: 'data/users/local/same/photos/ph1', sid: 'same', data: { type: 'photo', id: 'ph1', planId: 'p1', items: [] } },
  ], [{ id: 'photo_ph1', sid: 'same', ref: 'ph1', kind: 'photo', blob: new Blob(['foto sintetica']) }]);
  await seed(h.factory, 'rilievoEL-google-account-a', [surveyRow('same', 'Già nell’account')]);
  await h.cloud.prepare();
  const rows = await h.idb.all('docs');
  const imported = rows.find(row => row.data?.type === 'survey' && row.data.id !== 'same');
  assert.ok(imported);
  assert.equal((await h.idb.get('docs', 'data/users/local/same')).data.name, 'Già nell’account');
  const root = 'data/users/local/' + imported.data.id;
  const plan = rows.find(row => row.path.startsWith(root + '/plans/'));
  const photo = rows.find(row => row.path.startsWith(root + '/photos/'));
  assert.equal(plan.data.id, imported.data.plans[0].id);
  assert.equal(photo.data.planId, plan.data.id);
  assert.equal(plan.data.vnotes[0].planId, plan.data.id);
  const copied = await h.idb.get('blobs', 'photo_' + photo.data.id);
  assert.equal(copied.sid, imported.data.id);
  assert.equal(await copied.blob.text(), 'foto sintetica');
});

test('L’acquisizione concorrente dello stesso guest consente la migrazione a un solo account', async t => {
  const factory = new IDBFactory(); const storage = new Map();
  await seed(factory, 'rilievoEL', [surveyRow('s1')]);
  const a = await configured({ factory, storage, user: { uid: 'account-a' } });
  const b = await configured({ factory, storage, user: { uid: 'account-b' } });
  t.after(() => { a.close(); b.close(); });
  await a.select('rilievoEL-google-account-a'); await b.select('rilievoEL-google-account-b');
  const bothRead = deferred(); let readers = 0;
  for (const h of [a, b]) {
    const original = h.cloud.transaction.bind(h.cloud); let held = false;
    h.cloud.transaction = async (db, store, mode, fn) => {
      const result = await original(db, store, mode, fn);
      if (!held && db.name === 'rilievoEL' && store === 'docs' && mode === 'readonly' && result === undefined) {
        held = true; readers++; if (readers === 2) bothRead.resolve(); await bothRead.promise;
      }
      return result;
    };
  }
  await Promise.all([a.cloud.migrateGuest('rilievoEL'), b.cloud.migrateGuest('rilievoEL')]);
  const copies = (await a.idb.all('docs')).filter(row => row.data?.type === 'survey').length
    + (await b.idb.all('docs')).filter(row => row.data?.type === 'survey').length;
  assert.equal(copies, 1, 'La stessa fonte locale non deve finire in due account diversi');
});

test('Una scrittura atomica non lascia dati parziali se un record non è valido', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await assert.rejects(h.cloud.atomic(h.idb.db, [
    { store: 'docs', value: surveyRow('s1') },
    { store: 'cloud', value: { invalid: 'record senza chiave id' } },
  ]));
  assert.equal(await h.idb.get('docs', 'data/users/local/s1'), undefined);
});

test('Una transazione con callback fallita annulla anche le richieste già accodate', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await assert.rejects(h.cloud.transaction(h.idb.db, 'docs', 'readwrite', store => {
    store.put(surveyRow('s1'));
    throw new Error('Errore simulato dopo la prima richiesta');
  }));
  assert.equal(await h.idb.get('docs', 'data/users/local/s1'), undefined);
});

test('Il commit cloud applica la CAS nella transazione e rifiuta una versione locale superata', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await h.idb.put('cloud', { id: 's1', version: 3, hash: 'local', base: null });
  const stale = await h.cloud.localCommit('s1', 2, { base: { rev: 1, hash: 'remote' } });
  assert.equal(stale, null);
  assert.equal((await h.idb.get('cloud', 's1')).version, 3);
  const accepted = await h.cloud.localCommit('s1', 3, { base: { rev: 1, hash: 'local' } });
  assert.equal(accepted.version, 4);
  assert.equal((await h.idb.get('cloud', 's1')).base.rev, 1);
});

test('Un risultato remoto con sessione scaduta non aggiorna dati o revisione', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'local', base: null });
  assert.equal(await h.cloud.localCommit('s1', 1, { base: { rev: 2, hash: 'remote' } }, () => false), null);
  assert.equal((await h.idb.get('cloud', 's1')).version, 1);
});

test('Una cancellazione applicata resta durevole senza cancellare dati di altri impianti', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await h.idb.put('docs', surveyRow('s1'));
  await h.idb.put('docs', { path: 'data/users/local/s1/plans/p1', sid: 's1', data: { type: 'plan', id: 'p1' } });
  await h.idb.put('docs', surveyRow('s2'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: { rev: 1, hash: 'old' } });
  const applied = await h.cloud.localCommit('s1', 1, { snapshot: null, deleted: true, hash: '', base: { rev: 2, deleted: true, hash: '' } });
  assert.ok(applied);
  assert.equal(await h.idb.get('docs', 'data/users/local/s1'), undefined);
  assert.equal(await h.idb.get('docs', 'data/users/local/s1/plans/p1'), undefined);
  assert.ok(await h.idb.get('docs', 'data/users/local/s2'));
  const name = h.cloud.dbName; h.idb.db.close(); h.idb.db = await h.cloud.openDatabase(name);
  const stored = await h.idb.get('cloud', 's1');
  assert.equal(stored.deleted, true);
  assert.equal(stored.base.rev, 2);
});

test('La nota audio dello stato di fatto usa la versione antecedente alla chiusura', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const old = new Blob(['audio originale'], { type: 'audio/webm' });
  const recent = new Blob(['audio sostituito'], { type: 'audio/webm' });
  const digest = h.evaluate('CloudBackend.digestBlob');
  const oldHash = await digest(old); const newHash = await digest(recent);
  await h.idb.put('blobs', { id: '__file_' + oldHash, logicalId: 'audio_n1', sid: 's1', kind: 'audio', ref: 'n1', blob: old, sha256: oldHash, ts: 100 });
  await h.idb.put('blobs', { id: 'audio_n1', sid: 's1', kind: 'audio', ref: 'n1', blob: recent, sha256: newHash, ts: 300 });
  const descriptor = await h.cloud.blobDescriptor('audio_n1', { id: 'n1', mime: 'audio/webm' }, 'audio', 's1', 200);
  assert.equal(descriptor.sha256, oldHash);
});

test('La cattura locale non perde una conferma remota arrivata durante la lettura della revisione', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await h.idb.put('docs', surveyRow('s1', 'Versione locale nuova'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: null, snapshot: { old: true } });
  const original = h.idb.get.bind(h.idb); let injected = false;
  h.idb.get = async (store, key) => {
    const value = await original(store, key);
    if (!injected && store === 'cloud' && key === 's1') {
      injected = true;
      await h.cloud.localCommit('s1', 1, { base: { rev: 1, hash: 'old', deleted: false } });
    }
    return value;
  };
  await h.cloud.capture(['s1']);
  await h.cloud.capture([]); // Eventuale ritentativo CAS senza nuovi eventi utente.
  const state = await original('cloud', 's1');
  assert.equal(state.base?.rev, 1, 'La nuova base confermata deve sopravvivere alla cattura');
  assert.equal(state.base?.hash, 'old');
  assert.equal(state.snapshot.survey.name, 'Versione locale nuova');
  assert.ok(state.version >= 3);
});

async function remoteFixture(h) {
  const digest = h.evaluate('CloudBackend.digestBlob');
  const blobs = new Map();
  const file = async (localId, kind, ref, text, type) => {
    const blob = new Blob([text], { type }); const sha256 = await digest(blob);
    blobs.set(sha256, blob);
    return { id: localId + '.' + sha256, localId, kind, ref, sha256, size: blob.size, type };
  };
  const plan = await file('plan_p1', 'plan', 'p1', 'pianta sintetica', 'image/png');
  const liveAudio = await file('audio_n1', 'audio', 'n1', 'nuova registrazione', 'audio/webm');
  const oldAudio = await file('audio_n1', 'audio', 'n1', 'registrazione chiusa', 'audio/webm');
  const snapshot = {
    app: 'sopralux-sync', schema: 1, kind: 'survey', id: 's1',
    survey: { id: 's1', name: 'Versione online', created: 100, closed: 150, plans: [{ id: 'p1', name: 'Piano', cloudFile: plan.sha256 }] },
    rooms: [], items: [], draws: [], photos: [],
    vnotes: [{ id: 'n1', planId: 'p1', mime: 'audio/webm', cloudFile: liveAudio.sha256, t: 100, tu: 200 }],
    closure: { p1: { type: 'closure', id: 'p1', at: 150, rooms: [], items: [], draws: [], photos: [], vnotes: [{ id: 'n1', planId: 'p1', mime: 'audio/webm', cloudFile: oldAudio.sha256, t: 100 }] } },
    files: [plan, liveAudio, oldAudio],
  };
  return { snapshot, blobs, plan, liveAudio, oldAudio };
}

test('Il pull salva progetto e tutte le versioni degli allegati in una sola applicazione locale', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const fixture = await remoteFixture(h);
  h.cloud.remote = { getFile: async (id, file) => fixture.blobs.get(file.sha256) };
  await h.idb.put('docs', surveyRow('s1', 'Vecchia versione'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: { rev: 1, hash: 'old' } });
  const result = await h.cloud.localCommit('s1', 1, { snapshot: fixture.snapshot, hash: 'new', deleted: false, modifiedAt: 200, base: { rev: 2, hash: 'new', deleted: false } });
  assert.ok(result);
  const meta = await h.idb.get('docs', 'data/users/local/s1');
  assert.equal(meta.data.name, 'Versione online');
  assert.equal(meta.data.plans[0].asset, 'users/account-a/surveys/s1/files/' + fixture.plan.sha256);
  const alias = await h.idb.get('blobs', 'audio_n1');
  assert.equal(alias.sha256, fixture.liveAudio.sha256);
  assert.equal(await alias.blob.text(), 'nuova registrazione');
  const archived = await h.idb.get('blobs', '__file_' + fixture.oldAudio.sha256);
  assert.equal(await archived.blob.text(), 'registrazione chiusa');
  assert.equal((await h.idb.get('cloud', 's1')).base.rev, 2);
  h.idb.db.close(); h.idb.db = await h.cloud.openDatabase(h.cloud.dbName);
  assert.equal(await (await h.cloud.readLocalBlob(fixture.oldAudio)).text(), 'registrazione chiusa');
});

test('Un allegato remoto mancante impedisce di applicare una copia parziale del progetto', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const fixture = await remoteFixture(h); let downloads = 0;
  h.cloud.remote = { getFile: async (id, file) => {
    if (++downloads === 2) throw new Error('Interruzione rete simulata');
    return fixture.blobs.get(file.sha256);
  } };
  await h.idb.put('docs', surveyRow('s1', 'Vecchia versione completa'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: { rev: 1, hash: 'old' } });
  await assert.rejects(h.cloud.localCommit('s1', 1, { snapshot: fixture.snapshot, hash: 'new', deleted: false, base: { rev: 2, hash: 'new' } }));
  assert.equal((await h.idb.get('docs', 'data/users/local/s1')).data.name, 'Vecchia versione completa');
  assert.equal((await h.idb.get('cloud', 's1')).version, 1);
  assert.equal((await h.idb.all('blobs')).length, 0);
});

test('La lettura di un digest storico non restituisce il contenuto dell’alias audio più recente', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const fixture = await remoteFixture(h);
  await h.idb.put('blobs', { id: 'audio_n1', blob: fixture.blobs.get(fixture.liveAudio.sha256), sha256: fixture.liveAudio.sha256 });
  await h.idb.put('blobs', { id: '__file_' + fixture.oldAudio.sha256, blob: fixture.blobs.get(fixture.oldAudio.sha256), sha256: fixture.oldAudio.sha256 });
  assert.equal(await (await h.cloud.readLocalBlob(fixture.oldAudio)).text(), 'registrazione chiusa');
});

test('Il drain aspetta il salvataggio in corso e salva anche le modifiche intervenute nel frattempo', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  const state = h.evaluate('S'); state.sv = surveyRow('s1', 'Prima versione').data;
  const entered = deferred(), release = deferred(); let held = false;
  const atomic = h.cloud.atomic.bind(h.cloud);
  h.cloud.atomic = async (...args) => {
    if (!held) { held = true; entered.resolve(); await release.promise; }
    return atomic(...args);
  };
  h.sync.mark('meta'); const firstSave = h.sync.flush(); await entered.promise;
  state.sv.name = 'Seconda versione'; h.sync.mark('meta');
  let finished = false; const drain = h.sync.drain().then(ok => { finished = true; return ok; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  release.resolve(); await firstSave;
  assert.equal(await drain, true);
  assert.equal((await h.idb.get('docs', 'data/users/local/s1')).data.name, 'Seconda versione');
  assert.equal(h.sync.pending(), 0);
});

test('Un errore locale mantiene la coda e impedisce il riavvio per cambio account', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  h.evaluate('S').sv = surveyRow('s1').data;
  h.cloud.atomic = async () => { throw new DOMException('Spazio locale esaurito simulato', 'QuotaExceededError'); };
  h.sync.mark('meta');
  assert.equal(await h.sync.flush(), false);
  assert.ok(h.sync.pending());
  assert.ok(h.cloud.localError);
  h.account.user = { uid: 'account-b' };
  await h.cloud.accountChanged();
  assert.equal(h.events.reloads, 0);
  assert.equal(h.idb.db.name, 'rilievoEL-google-account-a');
  assert.equal(h.cloud.uid, 'account-a');
  assert.ok(h.sync.pending());
});

test('Il cambio account ferma il motore e attende le attività sul vecchio database prima del reload', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  h.evaluate('S').sv = surveyRow('s1', 'Ultima modifica su A').data;
  let stopped = 0; h.cloud.engine = { stop() { stopped++; }, notifyLocal() {} };
  h.cloud.activities = 1; h.sync.mark('meta'); h.account.user = { uid: 'account-b' };
  const changing = h.cloud.accountChanged();
  assert.equal(stopped, 1);
  assert.equal(h.cloud.current(), false);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.events.reloads, 0);
  // I timer del runtime non tengono vivo il processo: un intervallo tiene aperta la prova finché il cambio account finisce.
  h.cloud.activities = 0; const alive = setInterval(() => {}, 50); try { await changing; } finally { clearInterval(alive); }
  assert.equal(h.events.reloads, 1);
  assert.equal(h.idb.db.name, 'rilievoEL-google-account-a');
  assert.equal(h.cloud.uid, 'account-a');
  assert.equal((await h.idb.get('docs', 'data/users/local/s1')).data.name, 'Ultima modifica su A');
});

test('Una nuova registrazione sostituisce cloudFile ma conserva il vecchio audio per la chiusura', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  const state = h.evaluate('S'); state.sv = surveyRow('s1', 'Audio', [{ id: 'p1' }]).data;
  const old = new Blob(['audio vecchio'], { type: 'audio/webm' });
  const recent = new Blob(['audio nuovo'], { type: 'audio/webm' });
  const digest = h.evaluate('CloudBackend.digestBlob'); const oldHash = await digest(old), newHash = await digest(recent);
  const oldAsset = 'users/account-a/surveys/s1/files/' + oldHash;
  state.vnotes = [{ id: 'n1', planId: 'p1', mime: 'audio/webm', cloudFile: oldHash, asset: oldAsset }];
  await h.idb.put('blobs', { id: 'audio_n1', sid: 's1', ref: 'n1', kind: 'audio', blob: old, sha256: oldHash, ts: 100 });
  await h.evaluate('Uploads').add('audio_n1', recent, 'audio', 'n1');
  assert.equal(state.vnotes[0].cloudFile, newHash);
  assert.equal(state.vnotes[0].asset, null);
  const historical = await h.evaluate('vnAudioBlob')({ id: 'n1', asset: oldAsset, cloudFile: oldHash });
  assert.equal(await historical.text(), 'audio vecchio');
  await h.idb.del('blobs', 'audio_n1');
  assert.equal((await h.idb.get('blobs', 'audio_n1')).retired, true);
  assert.equal(await (await h.cloud.getFileBlob('audio_n1', null, newHash)).text(), 'audio nuovo');
});

test('Un asset di un altro account non viene letto tramite il fallback della cache locale', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  const blob = new Blob(['contenuto sintetico']); const hash = await h.evaluate('CloudBackend.digestBlob')(blob);
  await h.idb.put('blobs', { id: 'photo_ph1', blob, sha256: hash });
  await assert.rejects(h.cloud.getFileBlob('photo_ph1', 'users/account-b/surveys/s1/files/' + hash), /altro archivio/);
});

test('L’importazione del vecchio backup con allegati crea revisioni locali senza riusare asset Claude o chiavi API', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  h.context.localStorage.setItem('ril_apiKey', JSON.stringify('PRIVATE-TEST-KEY-ONLY'));
  const backup = {
    app: 'rilievo-elettrico', v: 1,
    survey: { id: 'old-survey', name: 'Backup vecchio sintetico', created: 100, plans: [{ id: 'old-plan', name: 'Pianta', asset: 'claude-plan-id' }] },
    rooms: [], items: [], draws: [], vnotes: [],
    photos: [{ id: 'old-photo', planId: 'old-plan', asset: 'claude-photo-id', aiSt: 'queued' }],
    lib: { symbols: [], settings: { apiKey: 'PRIVATE-TEST-KEY-ONLY' } },
  };
  const imported = await h.evaluate('importSnapshot')(backup, async key => new Blob(['fixture ' + key], { type: 'image/png' }));
  assert.equal(imported, true);
  assert.equal(h.cloud.activities, 0);
  const project = await h.idb.get('cloud', 'old-survey');
  assert.ok(project?.snapshot);
  assert.equal(project.snapshot.photos[0].aiSt, 'none');
  assert.equal(project.snapshot.files.length, 2);
  assert.doesNotMatch(JSON.stringify(project), /claude-plan-id|claude-photo-id|PRIVATE-TEST-KEY-ONLY/);
  assert.equal(await (await h.cloud.getFileBlob('photo_old-photo')).text(), 'fixture photo_old-photo');
});

test('Se il blob non viene salvato, la memoria conserva il file e blocca il cambio account fino al ritentativo', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  const state = h.evaluate('S'); state.sv = surveyRow('s1', 'Audio', [{ id: 'p1' }]).data;
  state.vnotes = [{ id: 'n1', planId: 'p1', mime: 'audio/webm' }];
  const blob = new Blob(['registrazione da conservare'], { type: 'audio/webm' });
  const original = h.cloud.atomic.bind(h.cloud);
  h.cloud.atomic = async (db, changes, guard) => {
    if (changes.some(change => change.store === 'blobs')) throw new DOMException('Quota simulata', 'QuotaExceededError');
    return original(db, changes, guard);
  };
  assert.equal(await h.evaluate('Uploads').add('audio_n1', blob, 'audio', 'n1'), false);
  h.sync.mark('plan:p1');
  assert.equal(await h.sync.drain(), false);
  assert.equal(await h.cloud.failedAssets.get('audio_n1').blob.text(), 'registrazione da conservare');
  assert.ok(h.cloud.localError);
  assert.equal(await h.idb.get('blobs', 'audio_n1'), undefined);
  h.cloud.atomic = original;
  await h.cloud.syncNow();
  assert.equal(h.cloud.failedAssets.size, 0);
  assert.equal(h.cloud.localError, '');
  assert.equal(await (await h.idb.get('blobs', 'audio_n1')).blob.text(), 'registrazione da conservare');
});

test('La navigazione non cambia sopralluogo mentre una foto o un import sono ancora in lavorazione', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  h.evaluate('S').sv = surveyRow('s1', 'Operazione in corso').data;
  h.cloud.activities = 1;
  await h.evaluate('goHome')();
  assert.equal(h.evaluate('S').sv?.id, 's1');
});

test('L’avvio PWA senza SDK o account apre l’archivio locale senza richiedere il cloud', async t => {
  const h = await configured({ install: true, user: null, online: false }); t.after(() => h.close());
  h.account.auth = null; h.account.sdk = null;
  await seed(h.factory, 'rilievoEL', [surveyRow('offline-project', 'Lavoro locale')], [], 1);
  for (const name of ['initCanvas', 'initPanel', 'initPanelToggle', 'initViewer', 'initPhotoInputs', 'initVnInputs', 'openLibrary', 'openSettings', 'openComputo']) h.context[name] = () => {};
  await h.evaluate('boot')();
  await h.cloud.captureAll();
  assert.equal(h.cloud.uid, null);
  assert.equal(h.idb.db.name, 'rilievoEL');
  assert.equal(h.cloud.engine, null);
  assert.equal(h.evaluate('CAP').uid, null);
  assert.equal(h.evaluate('CAP').db, null);
  assert.equal(h.evaluate('S').surveys[0].id, 'offline-project');
});

test('Una versione remota attende la fine del gesto o della finestra di modifica prima di sostituire il progetto', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  await h.idb.put('docs', surveyRow('s1', 'Modifica in corso'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: { rev: 1, hash: 'old' } });
  const patch = { snapshot: null, deleted: true, hash: '', base: { rev: 2, deleted: true, hash: '' } };
  h.context.ptrs = new Map([[1, { x: 10, y: 20 }]]);
  assert.equal(await h.cloud.localCommit('s1', 1, patch), null);
  assert.ok(await h.idb.get('docs', 'data/users/local/s1'));
  h.context.ptrs.clear();
  const modal = h.context.document.querySelector('#modal'); modal.classList.remove('hide');
  assert.equal(await h.cloud.localCommit('s1', 1, patch), null);
  assert.equal((await h.idb.get('cloud', 's1')).version, 1);
  modal.classList.add('hide');
  assert.ok(await h.cloud.localCommit('s1', 1, patch));
  assert.equal(await h.idb.get('docs', 'data/users/local/s1'), undefined);
});

test('Un cambio di account durante il boot non apre il backend con l’identità precedente', async t => {
  const factory = new IDBFactory(), storage = new Map();
  await seed(factory, 'rilievoEL', [surveyRow('s1', 'Dati inizialmente locali')]);
  const h = await configured({ factory, storage, install: true }); t.after(() => h.close());
  const entered = deferred(), release = deferred();
  const migrate = h.cloud.migrateGuest.bind(h.cloud); let held = false;
  h.cloud.migrateGuest = async name => {
    if (!held) { held = true; entered.resolve(); await release.promise; }
    return migrate(name);
  };
  const opened = [];
  Object.defineProperty(h.account, 'app', { configurable: true, get() {
    opened.push(h.cloud.uid); return {};
  } });
  const preparing = h.cloud.prepare(); await entered.promise;
  h.emitAuth({ uid: 'account-b' }); release.resolve(); await preparing;
  await h.cloud.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, []);
  assert.equal(h.cloud.current(), false);
  assert.equal(h.events.reloads, 1);
  assert.equal(h.idb.db.name, 'rilievoEL-google-account-a');
  h.close();
  const next = await configured({ factory, storage, user: { uid: 'account-b' } }); t.after(() => next.close());
  await next.cloud.prepare();
  assert.equal(next.idb.db.name, 'rilievoEL-google-account-b');
  assert.equal((await next.idb.all('docs')).filter(row => row.data?.type === 'survey').length, 0);
});

test('Una cattura fallita protegge i documenti locali già salvati da una revisione remota', async t => {
  const h = await configured({ install: true }); t.after(() => h.close()); await h.select();
  await h.idb.put('docs', surveyRow('s1', 'Versione condivisa'));
  await h.cloud.capture(['s1']);
  const first = await h.idb.get('cloud', 's1');
  const clean = await h.cloud.localCommit('s1', first.version, { base: { rev: 1, hash: first.hash, deleted: false } });
  const remote = structuredClone(first.snapshot); remote.survey.name = 'Modifica di un altro dispositivo';
  const remoteHash = await h.evaluate('CloudSyncProtocol').hash(remote);
  const patch = { snapshot: remote, hash: remoteHash, deleted: false, base: { rev: 2, hash: remoteHash, deleted: false } };

  h.evaluate('S').sv = surveyRow('s1', 'Modifica locale da conservare').data;
  const makeSnapshot = h.cloud.makeSnapshot.bind(h.cloud);
  h.cloud.makeSnapshot = async () => { throw new Error('Lettura allegato interrotta simulata'); };
  h.sync.mark('meta');
  assert.equal(await h.sync.drain(), true, 'I documenti sono salvati anche se la cattura cloud deve essere ripetuta');
  assert.equal(h.sync.pending(), 0);
  assert.equal(h.cloud.captureWanted.has('s1'), true);
  assert.equal((await h.idb.get('cloud', 's1')).version, clean.version);
  assert.equal(await h.cloud.localCommit('s1', clean.version, patch), null);
  assert.equal((await h.idb.get('docs', 'data/users/local/s1')).data.name, 'Modifica locale da conservare');
  assert.equal((await h.idb.get('cloud', 's1')).base.rev, 1);

  h.cloud.makeSnapshot = makeSnapshot;
  assert.equal(await h.cloud.localCommit('s1', clean.version, patch), null, 'La cattura riuscita cambia la versione e invalida il vecchio CAS remoto');
  const saved = await h.idb.get('cloud', 's1');
  assert.equal(saved.snapshot.survey.name, 'Modifica locale da conservare');
  assert.equal(saved.base.rev, 1);
  assert.ok(saved.version > clean.version);
  assert.equal(h.cloud.captureWanted.has('s1'), false);
});

test('L’avvio autenticato usa il backend congelato e attende il server prima di dichiararsi sincronizzato', async t => {
  let notifyHeads; const opened = [];
  const backend = Object.freeze({
    watchHeads(next) { notifyHeads = next; next([], { fromCache: true }); return () => {}; },
    async getHead() { assert.fail('Nessun progetto deve richiedere una lettura remota'); },
    async readSnapshot() { assert.fail('Nessun progetto deve richiedere uno snapshot'); },
    async publish() { assert.fail('Nessun progetto deve essere pubblicato'); },
    close() {},
  });
  const h = await configured({ install: true, backend: Object.freeze({ open(options) { opened.push(options); return backend; } }) });
  t.after(() => { h.cloud.engine?.stop(); h.close(); });
  await h.cloud.prepare();
  await h.cloud.start();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].uid, 'account-a');
  assert.equal(opened[0].isCurrent(), true);
  assert.equal(Object.isFrozen(backend), true);
  assert.equal(h.cloud.engine instanceof h.evaluate('CloudSyncEngine'), true);
  assert.equal(h.cloud.engine.started, true);
  assert.equal(h.cloud.engine.status().phase, 'idle');
  assert.equal(h.cloud.engine.status().pending, 0);
  assert.equal(Boolean(h.cloud.serverSeen), false);
  assert.equal(h.cloud.describe().style, 'grey');
  notifyHeads([], { fromCache: false });
  assert.equal(h.cloud.serverSeen, true);
  assert.equal(h.cloud.describe().style, 'ok');
  assert.equal(h.cloud.describe().text, 'Sincronizzato ✓');
  assert.equal(h.cloud.error, '');
  assert.equal(h.cloud.engine.status().error, null);
});

function editorProject() {
  return {
    plans: [
      { id: 'p1', name: 'Piano terra', w: 1000, h: 800, projV: 2 },
      { id: 'p2', name: 'Primo piano', w: 2000, h: 1000, projV: 2 },
    ],
    rooms: [{ id: 'r2', planId: 'p2', name: 'Stanza originale', poly: [[10, 10], [100, 10], [100, 100]] }],
  };
}

async function writeEditorProject(h, project) {
  const root = 'data/users/local/s1';
  for (const row of await h.idb.all('docs')) {
    if (row.path === root || row.path.startsWith(root + '/')) await h.idb.del('docs', row.path);
  }
  const row = surveyRow('s1', 'Impianto aperto', structuredClone(project.plans));
  row.data.legV = 1;
  row.dirty = false;
  await h.idb.put('docs', row);
  for (const plan of project.plans) {
    await h.idb.put('docs', { path: root + '/plans/' + plan.id, sid: 's1', dirty: false,
      data: { type: 'plan', id: plan.id, rooms: structuredClone(project.rooms.filter(room => room.planId === plan.id)), items: [], draws: [], vnotes: [] } });
  }
}

async function openEditor(t) {
  const h = await configured({ install: true, realEditor: true });
  t.after(() => h.close());
  await h.select();
  const project = editorProject();
  await writeEditorProject(h, project);
  await h.evaluate('openSurvey("s1")');
  await h.evaluate('switchPlan("p2")');
  h.sync.dirty.clear(); h.sync.dels.clear();
  h.evaluate('clearTimeout(Sync.timer);');
  const state = h.evaluate('S');
  state.sel = { t: 'room', id: 'r2' };
  state.view = { s: 2.75, tx: -331, ty: 174, r: 0.62 };
  state.undo = [{ previous: 'Versione precedente all’aggiornamento remoto' }];
  return { h, state, project };
}

test('L’aggiornamento remoto mantiene stanza e vista dopo tutti i caricamenti asincroni delle tavole', async t => {
  const { h, state, project } = await openEditor(t);
  const view = structuredClone(state.view);
  project.rooms[0].name = 'Stanza aggiornata dall’altro dispositivo';
  await writeEditorProject(h, project);
  const waiting = h.holdImage('p1');
  let completed = false;
  const refreshing = h.cloud.refreshApplied('s1', { deleted: false }).then(() => { completed = true; });
  await waiting.entered.promise;
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false, 'Il caricamento iniziato da showSurvey deve terminare prima del ripristino');
  } finally {
    waiting.release.resolve();
    await refreshing;
  }
  assert.equal(state.planId, 'p2');
  assert.deepEqual(structuredClone(state.sel), { t: 'room', id: 'r2' });
  assert.deepEqual(structuredClone(state.view), view);
  assert.equal(state.rooms[0].name, 'Stanza aggiornata dall’altro dispositivo');
  assert.equal(state.undo.length, 0, 'L’annullamento non deve reintrodurre dati della vecchia revisione');
  assert.equal(h.events.panels.at(-1).roomName, 'Stanza aggiornata dall’altro dispositivo');
  assert.deepEqual(h.events.panels.at(-1).selection, { t: 'room', id: 'r2' });
  assert.ok(h.events.rotationUpdates > 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(structuredClone(state.view), view, 'Nessun fit tardivo deve cambiare la vista ripristinata');
});

test('Una tavola ancora in caricamento rinvia l’applicazione remota senza sostituire i dati locali', async t => {
  const { h } = await openEditor(t);
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: { rev: 1, hash: 'old' } });
  const waiting = h.holdImage('p1');
  const navigation = h.evaluate('switchPlan("p1")');
  await waiting.entered.promise;
  try {
    assert.equal(h.cloud.remoteApplyBusy(), true);
    const result = await h.cloud.localCommit('s1', 1, {
      snapshot: null, deleted: true, hash: '', base: { rev: 2, deleted: true, hash: '' },
    });
    assert.equal(result, null);
    assert.ok(await h.idb.get('docs', 'data/users/local/s1'));
    assert.equal((await h.idb.get('cloud', 's1')).version, 1);
  } finally {
    waiting.release.resolve();
    await navigation;
  }
  assert.equal(h.cloud.remoteApplyBusy(), false);
});

for (const change of ['eliminata', 'spostata']) {
  test(`La stanza ${change} nella copia remota non lascia una selezione obsoleta`, async t => {
    const { h, state, project } = await openEditor(t);
    const view = structuredClone(state.view);
    if (change === 'eliminata') project.rooms = [];
    else project.rooms[0].planId = 'p1';
    await writeEditorProject(h, project);
    await h.cloud.refreshApplied('s1', { deleted: false });
    assert.equal(state.planId, 'p2');
    assert.equal(state.sel, null);
    assert.deepEqual(structuredClone(state.view), view);
    assert.equal(h.events.panels.at(-1).selection, null);
  });
}

test('Se la tavola aperta viene eliminata, l’aggiornamento remoto inquadra quella rimasta', async t => {
  const { h, state, project } = await openEditor(t);
  project.plans = project.plans.filter(plan => plan.id === 'p1');
  project.rooms = [];
  await writeEditorProject(h, project);
  await h.cloud.refreshApplied('s1', { deleted: false });
  assert.equal(state.planId, 'p1');
  assert.equal(state.sel, null);
  assert.deepEqual(structuredClone(state.view), { s: 0.7, tx: 50, ty: 20, r: 0 });
});

test('Una tavola ridimensionata riceve una nuova inquadratura invece della vecchia vista', async t => {
  const { h, state, project } = await openEditor(t);
  Object.assign(project.plans[1], { w: 4000, h: 2000 });
  await writeEditorProject(h, project);
  await h.cloud.refreshApplied('s1', { deleted: false });
  assert.equal(state.planId, 'p2');
  assert.deepEqual(structuredClone(state.sel), { t: 'room', id: 'r2' });
  assert.deepEqual(structuredClone(state.view), { s: 0.19, tx: 20, ty: 110, r: 0 });
});

test('Una vista precedente non valida non viene ripristinata dopo l’aggiornamento remoto', async t => {
  const { h, state, project } = await openEditor(t);
  state.view = { s: -1, tx: Infinity, ty: 174, r: NaN };
  await writeEditorProject(h, project);
  await h.cloud.refreshApplied('s1', { deleted: false });
  assert.equal(state.planId, 'p2');
  assert.deepEqual(structuredClone(state.view), { s: 0.38, tx: 20, ty: 110, r: 0 });
  assert.deepEqual(structuredClone(state.sel), { t: 'room', id: 'r2' });
});

test('Un progetto remoto senza tavole si apre senza conservare la selezione precedente', async t => {
  const { h, state } = await openEditor(t);
  await writeEditorProject(h, { plans: [], rooms: [] });
  await h.cloud.refreshApplied('s1', { deleted: false });
  assert.equal(state.planId, null);
  assert.equal(state.sel, null);
  assert.equal(state.sv.id, 's1');
  assert.equal(state.undo.length, 0);
});

test('La normale navigazione tra tavole continua a inquadrare la pianta e azzerare la selezione', async t => {
  const { h, state } = await openEditor(t);
  state.view.r = 0;
  await h.evaluate('switchPlan("p1")');
  assert.equal(state.planId, 'p1');
  assert.equal(state.sel, null);
  assert.deepEqual(structuredClone(state.view), { s: 0.7, tx: 50, ty: 20, r: 0 });
  assert.equal(h.cloud.remoteApplyBusy(), false);
});

/* ---- Eliminati di recente (3 giorni) e cancellazione definitiva dei file sul dispositivo ---- */
async function trashFixture(h, id, options = {}) {
  const digest = h.evaluate('CloudBackend.digestBlob');
  const photo = new Blob([options.photoText || 'foto di ' + id], { type: 'image/jpeg' });
  const plan = new Blob(['pianta di ' + id], { type: 'image/png' });
  const photoHash = await digest(photo), planHash = await digest(plan);
  const root = 'data/users/local/' + id, photoId = 'ph_' + id, planId = 'pl_' + id;
  await h.idb.put('docs', { path: root, sid: id, ts: 200, data: { type: 'survey', id, name: options.name || 'Impianto ' + id, client: 'Cliente di prova', plans: [{ id: planId, name: 'Piano terra', cloudFile: planHash }], created: 100, updated: 200 } });
  await h.idb.put('docs', { path: root + '/plans/' + planId, sid: id, data: { type: 'plan', id: planId, rooms: [{ id: 'r_' + id, planId, name: 'Cucina', pts: [[0, 0], [1, 0], [1, 1]] }], items: [], draws: [], vnotes: [] } });
  await h.idb.put('docs', { path: root + '/photos/' + photoId, sid: id, data: { type: 'photo', id: photoId, planId, cloudFile: photoHash, items: [] } });
  for (const [kind, ref, blob, sha256] of [['plan', planId, plan, planHash], ['photo', photoId, photo, photoHash]]) {
    await h.idb.put('blobs', { id: kind + '_' + ref, logicalId: kind + '_' + ref, blob, kind, ref, sid: id, sha256, ts: 100 });
    await h.idb.put('blobs', { id: '__file_' + sha256, logicalId: kind + '_' + ref, blob, kind, ref, sid: id, sha256, ts: 100 });
  }
  await h.cloud.capture([id]);
  return { id, root, photoHash, planHash, photoId, planId };
}

async function trashHarness(t) {
  const h = await configured({ install: true, user: null }); t.after(() => h.close());
  await h.select('rilievoEL-guest-prova');
  h.context.askConfirm = async () => true;
  return h;
}

const blobIds = async h => (await h.idb.all('blobs')).map(b => b.id).sort();

test('Eliminare un impianto lo tiene 3 giorni tra gli eliminati; poi tavole e foto si cancellano dal dispositivo', async t => {
  const h = await trashHarness(t);
  const f = await trashFixture(h, 's1');
  await h.evaluate('loadSurveyList')();
  await h.evaluate('deleteSurvey')('s1');
  await h.cloud.purging;
  assert.equal(await h.idb.get('docs', f.root), undefined);
  const row = await h.idb.get('cloud', 's1');
  assert.equal(row.deleted, true);
  assert.equal(row.trash.snapshot.survey.name, 'Impianto s1');
  assert.equal((await h.cloud.trashList()).length, 1);
  assert.equal(await h.cloud.purgeTrash(), 0, 'Prima dei 3 giorni non si cancella niente');
  assert.equal((await blobIds(h)).length, 4);

  await h.idb.put('cloud', { ...row, trash: { ...row.trash, at: Date.now() - 3 * 24 * 3600e3 - 1000 } });
  assert.equal(await h.cloud.purgeTrash(), 1);
  assert.deepEqual(await blobIds(h), []);
  const after = await h.idb.get('cloud', 's1');
  assert.equal(after.deleted, true, 'La cancellazione resta registrata per la sincronizzazione');
  assert.equal(after.trash, undefined);
  assert.equal((await h.cloud.trashList()).length, 0);
});

test('Il ripristino rimette tavole, locali e foto e l’impianto torna nell’elenco', async t => {
  const h = await trashHarness(t);
  const f = await trashFixture(h, 's1');
  await h.evaluate('loadSurveyList')();
  await h.evaluate('deleteSurvey')('s1');
  assert.equal(h.evaluate('S').surveys.length, 0);
  assert.equal(await h.cloud.restoreProject('s1'), true);
  assert.equal((await h.idb.get('docs', f.root)).data.name, 'Impianto s1');
  assert.equal((await h.idb.get('docs', f.root + '/plans/' + f.planId)).data.rooms[0].name, 'Cucina');
  assert.equal((await h.idb.get('docs', f.root + '/photos/' + f.photoId)).data.cloudFile, f.photoHash);
  const row = await h.idb.get('cloud', 's1');
  assert.equal(row.deleted, false);
  assert.equal(row.trash, undefined);
  assert.equal(h.evaluate('S').surveys[0].id, 's1');
  assert.equal(await (await h.idb.get('blobs', 'photo_' + f.photoId)).blob.text(), 'foto di s1');
  assert.equal(await h.cloud.purgeTrash(['s1']), 0, 'Un impianto ripristinato non si cancella');
  assert.equal((await blobIds(h)).length, 4);
});

test('«Elimina ora» cancella subito, ma tiene i file usati anche da un altro impianto', async t => {
  const h = await trashHarness(t);
  const a = await trashFixture(h, 's1', { photoText: 'stessa foto' });
  const b = await trashFixture(h, 's2', { photoText: 'stessa foto' }); // per esempio una copia dello stesso sopralluogo
  assert.equal(a.photoHash, b.photoHash);
  await h.evaluate('loadSurveyList')();
  await h.evaluate('deleteSurvey')('s1');
  assert.equal(await h.cloud.purgeTrash(['s1']), 1);
  const ids = await blobIds(h);
  assert.ok(!ids.includes('photo_' + a.photoId), 'L’alias della foto dell’impianto eliminato va via');
  assert.ok(!ids.includes('plan_' + a.planId));
  assert.ok(!ids.includes('__file_' + a.planHash), 'La pianta usata solo dall’impianto eliminato va via');
  assert.ok(ids.includes('__file_' + b.photoHash), 'La foto usata anche dall’altro impianto resta');
  assert.ok(ids.includes('photo_' + b.photoId));
  assert.ok(ids.includes('plan_' + b.planId));
  assert.ok(await h.idb.get('docs', b.root));
});

test('Un file di un impianto ancora tra gli eliminati resta quando se ne cancella un altro', async t => {
  const h = await trashHarness(t);
  const a = await trashFixture(h, 's1', { photoText: 'foto condivisa' });
  await trashFixture(h, 's2', { photoText: 'foto condivisa' });
  await h.evaluate('loadSurveyList')();
  await h.evaluate('deleteSurvey')('s1');
  await h.evaluate('deleteSurvey')('s2');
  assert.equal(await h.cloud.purgeTrash(['s1']), 1);
  assert.ok((await blobIds(h)).includes('__file_' + a.photoHash), 's2 si può ancora ripristinare');
  assert.equal(await h.cloud.restoreProject('s2'), true);
  assert.equal(await (await h.cloud.readLocalBlob({ localId: 'photo_ph_s2', sha256: a.photoHash })).text(), 'foto condivisa');
});

test('Un impianto eliminato su un altro dispositivo finisce tra gli eliminati anche qui', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const snapshot = { app: 'sopralux-sync', schema: 1, kind: 'survey', id: 's1', survey: { id: 's1', name: 'Dal tablet', plans: [] }, rooms: [], items: [], draws: [], photos: [], vnotes: [], closure: {}, files: [] };
  await h.idb.put('docs', surveyRow('s1', 'Dal tablet'));
  await h.idb.put('cloud', { id: 's1', version: 1, hash: 'h1', snapshot, deleted: false, name: 'Dal tablet', base: { rev: 1, hash: 'h1', deleted: false } });
  const applied = await h.cloud.localCommit('s1', 1, { snapshot: null, deleted: true, hash: '', base: { rev: 2, deleted: true, hash: '' } });
  assert.ok(applied);
  const row = await h.idb.get('cloud', 's1');
  assert.equal(row.trash.snapshot.survey.name, 'Dal tablet');
  assert.ok(Date.now() - row.trash.at < 60000);
  // Un ack successivo (per esempio la nuova revisione del server dopo la sua pulizia) non azzera i 3 giorni.
  const at = row.trash.at;
  await h.cloud.localCommit('s1', row.version, { base: { rev: 3, deleted: true, hash: '' }, conflict: null });
  assert.equal((await h.idb.get('cloud', 's1')).trash.at, at);
  // Ripristinato altrove: torna una versione completa e il cestino si svuota.
  h.cloud.remote = { getFile: async () => { throw new Error('nessun file in questa prova'); } };
  const back = await h.cloud.localCommit('s1', row.version + 1, { snapshot, deleted: false, hash: 'h4', base: { rev: 4, hash: 'h4', deleted: false } });
  assert.ok(back);
  assert.equal((await h.idb.get('cloud', 's1')).trash, undefined);
});

test('Gli eliminati con la versione precedente si puliscono subito; quelli in conflitto aspettano la scelta', async t => {
  const h = await trashHarness(t);
  const blob = new Blob(['vecchia foto']);
  await h.idb.put('cloud', { id: 'vecchio', version: 3, deleted: true, snapshot: null, hash: '', base: { rev: 2, deleted: true, hash: '' } });
  await h.idb.put('blobs', { id: 'photo_x', sid: 'vecchio', ref: 'x', kind: 'photo', blob, sha256: 'a'.repeat(64) });
  await h.idb.put('blobs', { id: '__file_' + 'a'.repeat(64), sid: 'vecchio', ref: 'x', kind: 'photo', blob, sha256: 'a'.repeat(64) });
  await h.idb.put('cloud', { id: 'deciso', version: 1, deleted: true, snapshot: null, hash: '', conflict: { token: 't' } });
  await h.idb.put('blobs', { id: 'photo_y', sid: 'deciso', ref: 'y', kind: 'photo', blob });
  await h.idb.put('blobs', { id: 'photo_z', sid: 'nessuno', ref: 'z', kind: 'photo', blob });
  assert.equal(await h.cloud.purgeTrash(), 1);
  assert.deepEqual(await blobIds(h), ['photo_y', 'photo_z']);
});

test('Se l’impianto cambia durante la pulizia non si cancella niente', async t => {
  const h = await trashHarness(t);
  await trashFixture(h, 's1');
  await h.evaluate('loadSurveyList')();
  await h.evaluate('deleteSurvey')('s1');
  const original = h.idb.all.bind(h.idb); let changed = false;
  h.idb.all = async store => {
    const value = await original(store);
    if (store === 'blobs' && !changed) { changed = true; const row = await h.idb.get('cloud', 's1'); await h.idb.put('cloud', { ...row, version: row.version + 1 }); }
    return value;
  };
  assert.equal(await h.cloud.purgeTrash(['s1']), 0);
  assert.equal((await blobIds(h)).length, 4);
});

test('L’originale della tavola nitida viaggia con il sopralluogo e arriva sull’altro dispositivo', async t => {
  const a = await configured(); t.after(() => a.close()); await a.select();
  const pdf = new Blob(['%PDF-1.4 tavola di prova'], { type: 'application/pdf' }), png = new Blob(['pianta'], { type: 'image/png' });
  await a.idb.put('docs', surveyRow('s1', 'Con PDF', [{ id: 'p1', name: 'Piano', vec: { kind: 'pdf', page: 1, scale: 2, at: 5 } }]));
  await a.idb.put('blobs', { id: 'plan_p1', blob: png, kind: 'plan', ref: 'p1', sid: 's1', ts: 1 });
  await a.idb.put('blobs', { id: 'vec_p1', blob: pdf, kind: 'vec', ref: 'p1', sid: 's1', ts: 1 });
  const snapshot = await a.cloud.makeSnapshot('s1');
  const file = snapshot.files.find(f => f.kind === 'vec');
  assert.ok(file, 'il PDF originale è tra i file del sopralluogo');
  assert.equal(file.localId, 'vec_p1'); assert.equal(file.ref, 'p1'); assert.equal(file.type, 'application/pdf');
  assert.equal(snapshot.survey.plans[0].vec.cloudFile, file.sha256);
  assert.equal(snapshot.survey.plans[0].vec.page, 1);

  const b = await configured(); t.after(() => b.close()); await b.select();
  b.cloud.remote = { getFile: async (id, f) => f.kind === 'vec' ? pdf : png };
  await b.idb.put('cloud', { id: 's1', version: 1, hash: 'old', base: null });
  const result = await b.cloud.localCommit('s1', 1, { snapshot, hash: 'nuovo', deleted: false, modifiedAt: 300, base: { rev: 1, hash: 'nuovo', deleted: false } });
  assert.ok(result);
  const alias = await b.idb.get('blobs', 'vec_p1');
  assert.equal(await alias.blob.text(), '%PDF-1.4 tavola di prova', 'sull’altro dispositivo c’è l’originale');
  const plan = (await b.idb.get('docs', 'data/users/local/s1')).data.plans[0];
  assert.equal(plan.vec.cloudFile, file.sha256); assert.equal(plan.vec.scale, 2);
  const again = await b.cloud.makeSnapshot('s1');
  assert.equal(again.files.find(f => f.kind === 'vec')?.sha256, file.sha256, 'e lo rimanda uguale quando salva');
});

test('Senza l’originale sul dispositivo, o oltre 20 MiB, la tavola si sincronizza lo stesso senza', async t => {
  const h = await configured(); t.after(() => h.close()); await h.select();
  const png = new Blob(['pianta'], { type: 'image/png' });
  await h.idb.put('docs', surveyRow('s1', 'Senza PDF', [{ id: 'p1', name: 'Piano', vec: { kind: 'pdf', page: 1, scale: 2, at: 5 } }, { id: 'p2', name: 'Grande', vec: { kind: 'pdf', page: 1, scale: 2, at: 6 } }]));
  await h.idb.put('blobs', { id: 'plan_p1', blob: png, kind: 'plan', ref: 'p1', sid: 's1', ts: 1 });
  await h.idb.put('blobs', { id: 'plan_p2', blob: png, kind: 'plan', ref: 'p2', sid: 's1', ts: 1 });
  await h.idb.put('blobs', { id: 'vec_p2', blob: new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], { type: 'application/pdf' }), kind: 'vec', ref: 'p2', sid: 's1', ts: 1 });
  const snapshot = await h.cloud.makeSnapshot('s1');
  assert.equal(snapshot.files.map(f => f.kind).sort().join(), 'plan,plan', 'nessun originale: uno manca, l’altro è troppo grande');
  assert.equal(snapshot.survey.plans[0].vec.cloudFile, undefined);
  assert.equal(snapshot.survey.plans[1].vec.cloudFile, undefined);
});
