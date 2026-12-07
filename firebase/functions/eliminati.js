'use strict';
// Impianti eliminati: come sul dispositivo («Eliminati di recente»), restano 3 giorni.
// Se dopo 3 giorni nessun dispositivo li ha ripristinati, il server cancella tutti i loro file in Storage
// (users/<uid>/surveys/<sid>/: foto, tavole, note audio e copie dei dati). Lo spazio usato scende
// con la funzione scontaSpazio (spazio.js), un file alla volta.
// Il riferimento in Firestore resta (del: true): i dispositivi rimasti offline ricevono comunque la cancellazione.
// Ordine, perché un ripristino arrivato proprio adesso non perda file:
//   1. nuova revisione, sempre eliminata (rev + 1, dev «server»): chi stava pubblicando un ripristino sulla
//      revisione precedente riceve un rifiuto, rilegge e ricontrolla i file (pwa_cloud_backend.js, forget);
//   2. cancellazione dei file;
//   3. pulito: true, se la revisione è ancora quella del punto 1. Un nuovo ciclo riparte solo con una nuova
//      cancellazione (i dispositivi riscrivono tutto il documento, senza «pulito»).
// Se il punto 2 non riesce, la prossima esecuzione riprova (la data della cancellazione, upd, non cambia).
const GIORNI = 3;
const GIORNO = 24 * 3600 * 1000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

async function pulisci(db, bucket, { ora = Date.now(), giorni = GIORNI, prova = false, log = () => {} } = {}) {
  const limite = ora - giorni * GIORNO;
  const esito = { eliminati: 0, inAttesa: 0, puliti: 0, file: 0, ripristinati: 0 };
  const utenti = await db.collection('users').listDocuments(); // anche quelli senza documento proprio (solo sottoraccolte)
  for (const utente of utenti) {
    const uid = utente.id; if (!ID.test(uid)) continue;
    const elenco = await utente.collection('surveys').where('del', '==', true).get();
    for (const doc of elenco.docs) {
      const sid = doc.id, h = doc.data() || {};
      if (!ID.test(sid) || h.pulito === true) continue;
      esito.eliminati++;
      const quando = h.upd && typeof h.upd.toMillis === 'function' ? h.upd.toMillis() : null;
      if (quando === null || quando > limite) { esito.inAttesa++; continue; }
      const prefisso = `users/${uid}/surveys/${sid}/`;
      const [file] = await bucket.getFiles({ prefix: prefisso });
      if (prova) { log('da pulire', { uid, sid, nome: h.name, file: file.length }); esito.puliti++; esito.file += file.length; continue; }
      const rev = await db.runTransaction(async tx => {
        const s = await tx.get(doc.ref), c = s.exists ? s.data() : null;
        if (!c || c.del !== true || c.rev !== h.rev || c.pulito === true) return null;
        tx.update(doc.ref, { rev: c.rev + 1, dev: 'server' });
        return c.rev + 1;
      });
      if (rev === null) { esito.ripristinati++; continue; } // cambiato nel frattempo: si guarda al prossimo giro
      if (file.length) await bucket.deleteFiles({ prefix: prefisso });
      const fatto = await db.runTransaction(async tx => {
        const s = await tx.get(doc.ref), c = s.exists ? s.data() : null;
        if (!c || c.del !== true || c.rev !== rev) return false;
        tx.update(doc.ref, { pulito: true });
        return true;
      });
      // Ripristinato proprio mentre si cancellavano i file (finestra di pochi secondi): il dispositivo che l'ha
      // ripristinato ha ancora i file e li ricarica alla prossima modifica dopo un riavvio dell'app.
      if (!fatto) { esito.ripristinati++; log('impianto ripristinato durante la pulizia dei file', { uid, sid }); }
      esito.puliti++; esito.file += file.length;
    }
  }
  return esito;
}

module.exports = { GIORNI, pulisci };
