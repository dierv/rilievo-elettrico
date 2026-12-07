'use strict';
// Pulizia degli impianti eliminati da più di 3 giorni (la stessa della funzione notturna pulisciEliminati), da Cloud Shell.
// Uso: cd firebase/functions && npm install
//   node prove/pulisci_eliminati.js           → solo elenco: che cosa verrebbe cancellato (non cambia niente)
//   node prove/pulisci_eliminati.js --esegui  → cancella adesso i file di quegli impianti
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const eliminati = require('../eliminati');
initializeApp({ projectId: 'sopralux-64b29', storageBucket: 'sopralux-64b29.firebasestorage.app' });
const esegui = process.argv.includes('--esegui');
(async () => {
  const esito = await eliminati.pulisci(getFirestore(), getStorage().bucket(), {
    prova: !esegui,
    log: (m, x) => console.log(m, JSON.stringify(x)),
  });
  console.log(esegui ? 'PULIZIA FATTA' : 'SOLO ELENCO (per cancellare: --esegui)', JSON.stringify(esito));
})().catch(e => { console.log('ERRORE', e.message); process.exitCode = 1; });
