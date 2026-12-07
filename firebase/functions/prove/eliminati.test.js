'use strict';
// Prove di eliminati.js (pulizia degli impianti eliminati da più di 3 giorni) e dello sconto dello spazio
// (spazio.js), con Firestore e Storage in memoria: nessun servizio reale.
// Uso: cd firebase/functions && node --test prove/eliminati.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../eliminati');
const SP = require('../spazio');

const GIORNO = 24 * 3600e3, ORA = Date.UTC(2026, 11, 10, 3, 40);
const ts = ms => ({ toMillis: () => ms });

/* ---- Firestore in memoria: documenti per percorso ---- */
function memoria() {
  const docs = new Map();
  const leggi = p => (docs.has(p) ? { ...docs.get(p) } : undefined);
  const snap = p => ({ id: p.split('/').pop(), exists: docs.has(p), data: () => leggi(p), ref: ref(p) });
  const scrivi = (p, d, o) => docs.set(p, Object.assign(o && o.merge && docs.has(p) ? { ...docs.get(p) } : {}, d));
  function ref(p) {
    return { id: p.split('/').pop(), path: p, async get() { return snap(p); }, async set(d, o) { scrivi(p, d, o); }, collection: c => coll(p + '/' + c) };
  }
  function coll(p) {
    const figli = () => [...new Set([...docs.keys()].filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1).split('/')[0]))];
    return {
      doc: id => ref(p + '/' + id),
      async listDocuments() { return figli().map(id => ref(p + '/' + id)); }, // anche documenti «mancanti» con sottoraccolte
      where: (k, op, v) => ({ async get() {
        const l = figli().map(id => p + '/' + id).filter(q => docs.has(q) && docs.get(q)[k] === v).map(snap);
        return { docs: l };
      } }),
    };
  }
  return {
    docs, collection: coll, doc: ref,
    async runTransaction(fn) {
      return fn({
        get: r => r.get(),
        set: (r, d, o) => scrivi(r.path, d, o),
        update: (r, d) => { if (!docs.has(r.path)) throw new Error('documento mancante'); scrivi(r.path, d, { merge: true }); },
        delete: r => docs.delete(r.path),
      });
    },
  };
}

/* ---- Storage in memoria ---- */
function secchio(nomi) {
  const file = new Set(nomi), cancellati = [];
  return {
    file, cancellati,
    async getFiles({ prefix }) { return [[...file].filter(n => n.startsWith(prefix)).map(name => ({ name }))]; },
    async deleteFiles({ prefix }) { for (const n of [...file]) if (n.startsWith(prefix)) { file.delete(n); cancellati.push(n); } },
  };
}

const testa = (o = {}) => ({ schema: 1, rev: 2, hash: '', snapshotHash: '', snapshotPath: '', name: 'Impianto', del: true, dev: 'device_a', kind: 'survey', upd: ts(ORA - 4 * GIORNO), ...o });

function scenario() {
  const db = memoria();
  db.doc('users/anna/surveys/vecchio').set(testa({ name: 'Eliminato 4 giorni fa' }));
  db.doc('users/anna/surveys/recente').set(testa({ name: 'Eliminato ieri', upd: ts(ORA - GIORNO) }));
  db.doc('users/anna/surveys/vivo').set(testa({ del: false, hash: 'a'.repeat(64), name: 'In uso', upd: ts(ORA - 30 * GIORNO) }));
  db.doc('users/bruno/surveys/fatto').set(testa({ pulito: true, rev: 5 }));
  const bucket = secchio([
    'users/anna/surveys/vecchio/files/' + '1'.repeat(64), 'users/anna/surveys/vecchio/snapshots/' + '2'.repeat(64) + '.json',
    'users/anna/surveys/recente/files/' + '3'.repeat(64),
    'users/anna/surveys/vivo/files/' + '4'.repeat(64),
    'users/anna/surveys/vecchio2/files/' + '5'.repeat(64), // altro impianto con nome simile: non si tocca
  ]);
  return { db, bucket };
}

test('pulizia: dopo 3 giorni i file di un impianto ancora eliminato vanno via; gli altri restano', async () => {
  const { db, bucket } = scenario();
  const esito = await E.pulisci(db, bucket, { ora: ORA });
  assert.deepEqual(esito, { eliminati: 2, inAttesa: 1, puliti: 1, file: 2, ripristinati: 0 });
  assert.deepEqual(bucket.cancellati.sort(), ['users/anna/surveys/vecchio/files/' + '1'.repeat(64), 'users/anna/surveys/vecchio/snapshots/' + '2'.repeat(64) + '.json']);
  assert.ok(bucket.file.has('users/anna/surveys/recente/files/' + '3'.repeat(64)), 'Eliminato da un giorno: resta');
  assert.ok(bucket.file.has('users/anna/surveys/vivo/files/' + '4'.repeat(64)));
  assert.ok(bucket.file.has('users/anna/surveys/vecchio2/files/' + '5'.repeat(64)));
  const h = db.docs.get('users/anna/surveys/vecchio');
  assert.equal(h.del, true, 'La cancellazione resta per i dispositivi offline');
  assert.equal(h.rev, 3, 'Nuova revisione: chi pubblicava un ripristino sulla 2 viene respinto e ricontrolla i file');
  assert.equal(h.dev, 'server');
  assert.equal(h.pulito, true);
  assert.equal(h.upd.toMillis(), ORA - 4 * GIORNO, 'La data della cancellazione non cambia');
  // Il giro dopo non rifà niente.
  assert.deepEqual(await E.pulisci(db, bucket, { ora: ORA + GIORNO }), { eliminati: 1, inAttesa: 1, puliti: 0, file: 0, ripristinati: 0 }, 'Il giorno dopo: niente da rifare, il secondo aspetta ancora');
  assert.deepEqual(await E.pulisci(db, bucket, { ora: ORA + 2 * GIORNO + 1000 }), { eliminati: 1, inAttesa: 0, puliti: 1, file: 1, ripristinati: 0 });
  assert.ok(!bucket.file.has('users/anna/surveys/recente/files/' + '3'.repeat(64)), 'Dopo 3 giorni anche il secondo va via');
});

test('pulizia: in prova elenca soltanto', async () => {
  const { db, bucket } = scenario(); const visti = [];
  const esito = await E.pulisci(db, bucket, { ora: ORA, prova: true, log: (m, x) => visti.push(x) });
  assert.equal(esito.puliti, 1); assert.equal(esito.file, 2);
  assert.equal(bucket.cancellati.length, 0);
  assert.equal(db.docs.get('users/anna/surveys/vecchio').rev, 2);
  assert.deepEqual(visti.map(v => v.sid), ['vecchio']);
});

test('pulizia: un ripristino arrivato prima della nuova revisione ferma tutto', async () => {
  const { db, bucket } = scenario();
  const tx = db.runTransaction.bind(db); let primo = true;
  db.runTransaction = async fn => { // proprio adesso un dispositivo pubblica il ripristino (rev 3, del false)
    if (primo) { primo = false; db.docs.set('users/anna/surveys/vecchio', testa({ rev: 3, del: false, hash: 'b'.repeat(64), upd: ts(ORA) })); }
    return tx(fn);
  };
  const esito = await E.pulisci(db, bucket, { ora: ORA });
  assert.equal(esito.ripristinati, 1); assert.equal(esito.puliti, 0);
  assert.equal(bucket.cancellati.length, 0);
});

test('pulizia: senza data della cancellazione non si cancella', async () => {
  const db = memoria(), bucket = secchio(['users/anna/surveys/x/files/' + '1'.repeat(64)]);
  db.doc('users/anna/surveys/x').set(testa({ upd: null }));
  assert.equal((await E.pulisci(db, bucket, { ora: ORA })).puliti, 0);
  assert.equal(bucket.file.size, 1);
});

test('spazio: un file cancellato scende dal totale una volta sola', async () => {
  const db = memoria(), adesso = () => 1;
  const nome = 'users/anna/surveys/s1/files/' + '1'.repeat(64);
  assert.equal(await SP.contaFile(db, nome, 1000, adesso, '1'), true);
  assert.equal(await SP.contaFile(db, 'users/anna/surveys/s1/files/' + '2'.repeat(64), 500, adesso, '1'), true);
  assert.deepEqual(await SP.leggi(db, 'anna'), { usati: 1500, file: 2, limite: 0 });
  assert.equal(await SP.scontaFile(db, nome, adesso, '1'), true);
  assert.equal(await SP.scontaFile(db, nome, adesso, '1'), false, 'Notifica ripetuta');
  assert.deepEqual(await SP.leggi(db, 'anna'), { usati: 500, file: 1, limite: 0 });
  assert.equal(await SP.scontaFile(db, 'users/anna/surveys/s1/files/' + '9'.repeat(64), adesso), false, 'Mai contato');
  assert.equal(await SP.scontaFile(db, 'altro/percorso', adesso), false);
});

test('spazio: ricaricato dopo la pulizia, anche se le notifiche arrivano al contrario resta contato una volta', async () => {
  const db = memoria(), adesso = () => 1;
  const nome = 'users/anna/surveys/s1/files/' + '1'.repeat(64);
  await SP.contaFile(db, nome, 1000, adesso, '100');
  await SP.contaFile(db, nome, 1000, adesso, '200'); // prima arriva il nuovo caricamento…
  assert.equal(await SP.scontaFile(db, nome, adesso, '100'), false); // …poi la cancellazione del vecchio
  assert.deepEqual(await SP.leggi(db, 'anna'), { usati: 1000, file: 1, limite: 0 });
  assert.equal(await SP.scontaFile(db, nome, adesso, '200'), true);
  assert.deepEqual(await SP.leggi(db, 'anna'), { usati: 0, file: 0, limite: 0 });
});

test('spazio: i file contati prima delle generazioni si scontano comunque', async () => {
  const db = memoria(), adesso = () => 1;
  const nome = 'users/anna/surveys/s1/files/' + '1'.repeat(64);
  await SP.contaFile(db, nome, 700, adesso); // conteggio vecchio, senza generazione
  assert.equal(await SP.scontaFile(db, nome, adesso, '123'), true);
  assert.deepEqual(await SP.leggi(db, 'anna'), { usati: 0, file: 0, limite: 0 });
});
