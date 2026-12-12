#!/usr/bin/env python3
"""t49 – Esportazione DXF di una tavola DXF: la pianta originale nel layer RIL_PIANTA, le stanze nel loro layer.

- La pianta è nelle coordinate del DXF originale (si sovrappone al file di partenza), con i colori originali.
- Linee e testi ci sono tutti; le stanze restano in RIL_LOCALI; il file passa l'audit di ezdxf.
- Anche le geometrie salvate prima dei colori originali (versione 1) finiscono nel layer, con i colori ricavati.
- Senza le geometrie sul dispositivo: solo il rilievo e un avviso che spiega come aggiungere la pianta.

Uso: python3 test/t49_export_dxf_pianta.py   (dopo npm ci in app/; servono reportlab ed ezdxf)
"""
import io, os, sys, zipfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import t45_acquisti as T
from t47_tavola_nitida import fixtures
from playwright.sync_api import sync_playwright
import ezdxf
from ezdxf import recover

fails, done = [], 0
def check(ok, msg):
    global done; done += 1
    print(('   ✓ ' if ok else '   ✗ ') + msg)
    if not ok: fails.append(msg)

EXPORT = """async () => { window.__zip = null; saveFile = async (name, blob) => { window.__zip = blob; };
  await exportZip(false, () => {}); const z = await JSZip.loadAsync(window.__zip);
  const f = Object.keys(z.files).find(n => n.startsWith('dxf/') && n.endsWith('_rilievo.dxf'));
  return [f, await z.file(f).async('string'), await z.file('LEGGIMI.txt').async('string')]; }"""


def read(text):
    doc, auditor = recover.read(io.BytesIO(text.encode('utf-8')))
    return doc, auditor


def main():
    fx = fixtures(); app = T.build('app', 'store'); sv = T.Server()
    src = ezdxf.readfile(fx['dxf']); orig_pts = sorted({(round(v[0]), round(v[1])) for e in src.modelspace().query('LWPOLYLINE') for v in e.get_points('xy')})
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=T.CHROME, headless=True, args=['--no-sandbox']) if T.CHROME else p.chromium.launch(headless=True)
        a = T.App(br, sv, app, 'android', {'products': T.products('android'), 'owned': T.owned('android', 'tutti')})
        js, wait = a.js, a.pg.wait_for_timeout
        a.new_survey(fx['dxf'], 'Export DXF'); wait(400)
        # una stanza sul primo vano (coordinate della tavola dal DXF: x = (X - minX)·s, y = (maxY - Y)·s)
        js("""(() => { const P = curPlan(), d = P.dxf, t = (X, Y) => [(X - d.minX) * d.s, (d.maxY - Y) * d.s];
          S.rooms.push({ id: 'r1', planId: P.id, name: 'Vano prova', kind: 'altro', h: 2.7, poly: [t(0, 0), t(3500, 0), t(3500, 3000), t(0, 3000)] }); Sync.mark('plan:' + P.id); redraw(); })()""")

        print('1. Pianta nel layer RIL_PIANTA')
        name, dxf, leggimi = js(EXPORT)
        doc, aud = read(dxf); msp = doc.modelspace()
        check(not aud.has_errors, f'il DXF esportato passa l\'audit di ezdxf ({len(aud.errors)} errori)')
        check('RIL_PIANTA' in [l.dxf.name for l in doc.layers] and 'RIL_LOCALI' in [l.dxf.name for l in doc.layers], 'ci sono i layer RIL_PIANTA e RIL_LOCALI')
        pl = msp.query('LWPOLYLINE[layer=="RIL_PIANTA"]'); tx = msp.query('TEXT[layer=="RIL_PIANTA"]')
        check(len(pl) == 6 and len(tx) == 10, f'tutte le linee e tutti i testi del DXF ({len(pl)} polilinee, {len(tx)} testi)')
        got = sorted({(round(v[0]), round(v[1])) for e in pl for v in e.get_points('xy')})
        check(all(q in got for q in orig_pts), 'vertici nelle coordinate del DXF originale (si sovrappone al file di partenza)')
        small = [t for t in tx if t.dxf.text.startswith('quota piccola')]
        check(len(small) == 5 and all(t.dxf.color == 1 for t in small) and abs(small[0].dxf.height - 18) < 1e-3, 'testi piccoli con altezza e colore originali (rosso)')
        blue = [e for e in pl if e.dxf.color == 5]
        check(len(blue) == 1, 'la linea blu resta blu')
        check(all(e.dxf.color == 7 for e in pl if e not in blue), 'le altre linee col colore 7 (bianco/nero) come nell\'originale')
        rooms = msp.query('LWPOLYLINE[layer=="RIL_LOCALI"]')
        rv = sorted((round(v[0]), round(v[1])) for v in rooms[0].get_points('xy')) if len(rooms) else []
        check(len(rooms) == 1 and rv == [(0, 0), (0, 3000), (3500, 0), (3500, 3000)], f'la stanza nel suo layer, sopra il vano giusto ({rv})')
        first = [e.dxf.layer for e in msp][:3]
        check(first[0] == 'RIL_PIANTA', 'la pianta viene prima del rilievo (resta sotto)')
        check('RIL_PIANTA' in leggimi, 'il LEGGIMI spiega il layer RIL_PIANTA')

        print('2. Geometrie salvate prima dei colori originali (versione 1)')
        js("""(async () => { const P = curPlan(), ab = await (await vecBlob(P.id)).arrayBuffer(); const len = new Uint32Array(ab, 0, 1)[0];
          const H = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, len))); delete H.ko; H.v = 1;
          let o = 4 + len; o += (4 - o % 4) % 4; const head = new TextEncoder().encode(JSON.stringify(H));
          await vecSave(P, new Blob([new Uint32Array([head.length]), head, new Uint8Array((4 - (4 + head.length) % 4) % 4), new Uint8Array(ab, o)], { type: 'application/octet-stream' })); })()"""); wait(300)
        name, dxf, _ = js(EXPORT); doc, aud = read(dxf); msp = doc.modelspace()
        pl = msp.query('LWPOLYLINE[layer=="RIL_PIANTA"]'); tx = msp.query('TEXT[layer=="RIL_PIANTA"]')
        check(not aud.has_errors and len(pl) == 6 and len(tx) == 10, 'anche dalla versione 1 la pianta c\'è tutta')
        cols = sorted({e.dxf.color for e in pl} | {t.dxf.color for t in tx})
        check(cols == [1, 5, 7], f'colori ricavati dall\'inchiostro: rosso, blu e bianco/nero ({cols})')

        print('3. Senza le geometrie sul dispositivo')
        js("(async () => { const P = curPlan(); await IDB.del('blobs', 'vec_' + P.id); delete P.vec; VEC.has = {}; vecForget(); })()"); wait(200)
        name, dxf, _ = js(EXPORT); doc, aud = read(dxf); msp = doc.modelspace()
        check(len(msp.query('*[layer=="RIL_PIANTA"]')) == 0 and len(msp.query('LWPOLYLINE[layer=="RIL_LOCALI"]')) == 1, 'solo il rilievo, come prima')
        msg = a.pg.locator('#toast').text_content() if a.pg.locator('#toast').count() else ''
        check('Tavola nitida con lo zoom' in (msg or ''), f'avviso con la strada per aggiungere la pianta («{(msg or "")[:90]}…»)')

        errs = [e for e in a.errs if 'errore pagina' in e]
        check(not errs, 'nessun errore ' + ('; '.join(errs[:3]) if errs else ''))
        a.close(); br.close()
    print(f"\n{done - len(fails)}/{done} verifiche superate" + (f"\nFALLITE: {fails}" if fails else ''))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
