#!/usr/bin/env python3
"""t47 – Tavola nitida con lo zoom: la zona inquadrata si ridisegna dal PDF o dal DXF originale.

- All'import l'originale resta sul dispositivo ('vec_<id tavola>'); la tavola ricorda pagina e scala.
- Ingrandendo, a vista ferma la zona inquadrata è identica al PDF disegnato da pdf.js a quello zoom (prima: quadretti).
- Spostando la vista si ridisegna la zona nuova; rimpicciolendo il ridisegno si libera; vale anche con la pianta ruotata.
- Una vista cambiata durante il ridisegno lo annulla: resta quello dell'ultima vista.
- La penna scrive come prima sopra il ridisegno.
- Backup ZIP con l'originale; importandolo come copia, la copia ha il suo originale.
- Tavole senza originale (importate prima o su un altro dispositivo): voce del Menu, stesso PDF → pagina e scala giuste;
  un PDF diverso → avviso «non coincide».
- DXF: geometrie compatte, testi troppo piccoli per l'immagine di base leggibili nel ridisegno, «tutto nero» rispettato;
  originale aggiunto anche alle tavole DXF importate prima.

Uso: python3 test/t47_tavola_nitida.py   (dopo npm ci in app/; servono reportlab ed ezdxf per i file di prova)
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import t45_acquisti as T
from playwright.sync_api import sync_playwright

fails, done = [], 0
def check(ok, msg):
    global done; done += 1
    print(('   ✓ ' if ok else '   ✗ ') + msg)
    if not ok: fails.append(msg)

MM = 4096 / 841  # px della tavola per mm del foglio A1 (qualità normale)


def fixtures():
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    import ezdxf
    W, H = 841 * mm, 594 * mm  # A1 orizzontale, testi da 1,8 mm come nelle piante vere

    def room(c, x, y, w, h, name, area):
        c.setLineWidth(0.5); c.rect(x * mm, y * mm, w * mm, h * mm); c.rect((x - 3) * mm, (y - 3) * mm, (w + 6) * mm, (h + 6) * mm)
        c.setFont('Helvetica', 1.8 * mm); cx, cy = (x + w / 2) * mm, (y + h / 2) * mm
        for i, t in enumerate([name, f'mq. {area}', 'r.a.i. 0,255', 'H=2.91']): c.drawCentredString(cx, cy + (4 - 4 * i) * mm, t)

    def sheet(path, variant):
        c = canvas.Canvas(path, pagesize=(W, H))
        if variant == 'a':
            for i, (nm, ar) in enumerate([('Camera', '9,41'), ('Bagno', '3,75'), ('Cucina', '12,10'), ('Soggiorno', '21,30')]): room(c, 60 + i * 42, 380, 28, 34, nm, ar)
            for i in range(3): room(c, 60 + i * 60, 120, 45, 60, f'Locale {i + 1}', f'{20 + i},00')
            c.setFont('Helvetica', 5 * mm); c.drawString(650 * mm, 90 * mm, 'PIANTA PIANO PRIMO 1:100')
        else:
            c.setLineWidth(2)
            for i in range(12): c.line(40 * mm, (40 + i * 45) * mm, 800 * mm, (60 + i * 40) * mm)
            c.setFont('Helvetica', 20 * mm); c.drawString(200 * mm, 300 * mm, 'ALTRO DISEGNO')
        c.showPage(); c.save()

    out = {'pdf': os.path.join(T.TMP, 'pianta_a1.pdf'), 'altro': os.path.join(T.TMP, 'altro_a1.pdf'), 'dxf': os.path.join(T.TMP, 'pianta.dxf')}
    sheet(out['pdf'], 'a'); sheet(out['altro'], 'b')
    d = ezdxf.new('R2000'); d.header['$INSUNITS'] = 4; m = d.modelspace()
    for i in range(5):
        x = i * 4000
        m.add_lwpolyline([(x, 0), (x + 3500, 0), (x + 3500, 3000), (x, 3000)], close=True)
        m.add_text(f'Vano {i + 1}', dxfattribs={'height': 120}).set_placement((x + 300, 1600))
        m.add_text(f'quota piccola {i + 1}', dxfattribs={'height': 18, 'color': 1}).set_placement((x + 300, 1200))  # 18 mm: sparisce nell'immagine di base
    m.add_line((0, 5000), (19500, 5000), dxfattribs={'color': 5})
    d.saveas(out['dxf'])
    return out


VIEW = """([cx, cy, s, r]) => { const c = document.querySelector('#cv'); S.view.s = s; S.view.r = r || 0; centerOn(cx, cy); redraw(); }"""
OFF = "window.__vt = window.__vt || vecTick; vecTick = () => {}; vecDropTile(); VEC.want = null; VEC.wantKey = ''; redraw()"
ON = "vecTick = window.__vt; redraw()"
# differenza media (0–255) fra la zona centrale della vista e lo stesso PDF disegnato da pdf.js esattamente a quella vista
DIFF = """async () => {
  const cv = document.querySelector('#cv'), P = curPlan(), v = S.view, W = cv.width, H = cv.height;
  const page = await (await vecPdf(new Uint8Array(await (await vecBlob(P.id)).arrayBuffer()))).getPage(P.vec.page);
  const ref = newCanvas(W, H);
  await page.render({ canvasContext: ref.getContext('2d'), viewport: page.getViewport({ scale: P.vec.scale * v.s }), transform: [1, 0, 0, 1, v.tx, v.ty] }).promise;
  const x0 = Math.round(W * 0.2), y0 = Math.round(H * 0.2), w = Math.round(W * 0.6), h = Math.round(H * 0.6);
  const a = cv.getContext('2d').getImageData(x0, y0, w, h).data, b = ref.getContext('2d').getImageData(x0, y0, w, h).data;
  let s = 0, ink = 0; for (let i = 0; i < a.length; i += 4) { s += Math.abs(a[i] - b[i]); if (b[i] < 128) ink++; }
  return [s / (a.length / 4), ink]; }"""
COVERS = """() => { const t = VEC.tile, cv = document.querySelector('#cv'); if (!t) return false; const W = cv.clientWidth, H = cv.clientHeight, P = curPlan();
  const cs = [toB(0, 0), toB(W, 0), toB(0, H), toB(W, H)], xs = cs.map(p => p[0]), ys = cs.map(p => p[1]);
  return t.x0 <= Math.max(0, Math.min(...xs)) + 0.5 && t.y0 <= Math.max(0, Math.min(...ys)) + 0.5 && t.x0 + t.w >= Math.min(P.w, Math.max(...xs)) - 0.5 && t.y0 + t.h >= Math.min(P.h, Math.max(...ys)) - 0.5; }"""


def pick(a, file, choice='pick'):
    with a.pg.expect_file_chooser() as fc: a.pg.click(f'#modal [data-v="{choice}"]')
    fc.value.set_files(file)


def main():
    fx = fixtures(); app = T.build('app', 'store'); sv = T.Server()
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=T.CHROME, headless=True, args=['--no-sandbox']) if T.CHROME else p.chromium.launch(headless=True)
        a = T.App(br, sv, app, 'android', {'products': [], 'owned': []})
        js, wait = a.js, a.pg.wait_for_timeout

        print('1. Import del PDF')
        a.new_survey(fx['pdf']); wait(400)
        vec = js("curPlan().vec")
        check(vec and vec['kind'] == 'pdf' and vec['page'] == 1 and abs(vec['scale'] - 4096 / (841 / 25.4 * 72)) < 1e-6, f'la tavola ricorda pagina e scala del PDF ({vec})')
        size = js("vecBlob(S.planId).then(b => b && b.size)")
        check(size == os.path.getsize(fx['pdf']), f'il PDF originale resta sul dispositivo ({size} byte)')
        check(js("VEC.has[S.planId] === true && !!VEC.src"), 'originale aperto per la tavola corrente')

        print('2. Zoom forte: nitida come il PDF')
        cam = [74 * MM, (594 - 397) * MM]
        js(OFF); js(VIEW, [*cam, 5, 0]); wait(300)
        before, ink = js(DIFF)
        js(ON); wait(1200)
        after, ink2 = js(DIFF)
        check(ink > 500, f'nella zona controllata ci sono testi e muri ({ink} px di inchiostro)')
        check(js("VEC.tile && Math.abs(VEC.tile.k - 5) < 1e-6"), 'ridisegno alla risoluzione dello schermo (k = 5)')
        check(after < 1.0, f'con il ridisegno la vista coincide con il PDF (differenza media {after:.2f})')
        check(before > 4 * max(after, 0.5), f'senza il ridisegno si vedevano i quadretti (differenza media {before:.2f})')
        a.pg.locator('#cv').screenshot(path=os.path.join(T.TMP, 't47_dopo.png'))

        print('3. Spostamenti, rimpicciolimento, rotazione, vista che cambia durante il ridisegno')
        x0 = js("VEC.tile.x0"); js(VIEW, [cam[0] + 300, cam[1], 5, 0]); wait(900)
        check(js("VEC.tile.x0") > x0 + 100 and js(COVERS), 'spostando la vista si ridisegna la zona nuova')
        js(VIEW, [*cam, 0.15, 0]); wait(600)
        check(js("VEC.tile === null && !VEC.want"), 'rimpicciolendo il ridisegno si libera (basta l\'immagine di base)')
        js(VIEW, [*cam, 4, 0.6]); wait(1000)
        check(js(COVERS) and abs(js("VEC.tile.k") - 4) < 1e-6, 'pianta ruotata: il ridisegno copre tutta la vista')
        js(VIEW, [*cam, 3, 0]); wait(60); js(VIEW, [cam[0] - 200, cam[1], 7, 0]); wait(1200)
        check(abs(js("VEC.tile.k") - 7) < 1e-6 and js(COVERS), 'vista cambiata durante il ridisegno: resta quello dell\'ultima vista')
        check(js("VEC.wantKey === '' || !VEC.want"), 'nessun ridisegno rimasto in sospeso')

        print('4. Penna sopra il ridisegno')
        a.tool('pen'); a.stroke([(200, 200), (260, 230), (320, 210)])
        check(js("S.draws.flatMap(d => d.strokes).length") == 1 and js("!!VEC.tile"), 'il tratto si salva e il ridisegno resta')
        a.tool('sel')

        print('5. Backup ZIP e copia')
        r = js("""async () => { const { blob } = await fullBackupZip(); const zip = await JSZip.loadAsync(blob); const d = JSON.parse(await zip.file('rilievo.json').async('string'));
          const f = d.files['vec_' + S.planId]; const n = f && (await zip.file(f).async('uint8array')).length;
          if (!S.surveys.some(s => s.id === S.sv.id)) S.surveys.push({ id: S.sv.id, name: S.sv.name }); // c'è già: si importa come copia
          await importSnapshot(d, async key => { const zf = d.files[key] && zip.file(d.files[key]); return zf ? await zf.async('blob') : null; }, { mode: 'copy' });
          const P = S.sv.plans[0]; const b = await vecBlob(P.id); return [f, n, S.sv.name, P.vec && P.vec.kind, b && b.size]; }""")
        check(r[0] and r[0].endswith('.pdf') and r[1] == os.path.getsize(fx['pdf']), f'il backup contiene il PDF originale ({r[0]}, {r[1]} byte)')
        check(r[2].endswith('(copia)') and r[3] == 'pdf' and r[4] == os.path.getsize(fx['pdf']), f'la copia importata ha il suo originale ({r[2:]})')
        wait(500)

        print('6. Tavola senza originale: si sceglie lo stesso PDF')
        js("(async () => { const P = curPlan(); window.__old = P.vec; delete P.vec; await IDB.del('blobs', 'vec_' + P.id); VEC.has = {}; vecForget(); redraw(); })()"); wait(300)
        check(js("!curPlan().vec && VEC.has[S.planId] === false"), 'la tavola risulta senza originale')
        js("openMenu()"); wait(150)
        check(a.pg.locator('#modal [data-m="vec"]').count() == 1, 'nel Menu compare «Tavola nitida con lo zoom»')
        a.pg.click('#modal [data-m="vec"]'); wait(150); pick(a, fx['pdf']); wait(2500)
        nv, old = js("curPlan().vec"), js("window.__old")
        check(nv and nv['page'] == 1 and abs(nv['scale'] / old['scale'] - 1) < 2e-3 and a.pg.locator('#modal').is_hidden(), f'stesso PDF: pagina e scala ritrovate senza domande ({nv and nv["scale"]:.5f} / {old["scale"]:.5f})')
        js("openMenu()"); wait(150)
        check(a.pg.locator('#modal [data-m="vec"]').count() == 0, 'con l\'originale la voce del Menu sparisce')
        js("closeModal()")
        js(VIEW, [*cam, 5, 0]); wait(1200)
        check(js(DIFF)[0] < 1.0, 'e la tavola torna nitida')
        js("(async () => { const P = curPlan(); delete P.vec; await IDB.del('blobs', 'vec_' + P.id); VEC.has = {}; vecForget(); redraw(); })()"); wait(300)
        js("openMenu()"); wait(150); a.pg.click('#modal [data-m="vec"]'); wait(150); pick(a, fx['altro']); wait(2500)
        warn = a.pg.locator('#modal h3').text_content() if a.pg.locator('#modal').is_visible() else ''
        check('non coincide' in warn, f'un PDF diverso con le stesse misure fa chiedere conferma («{warn}»)')
        if a.pg.locator('#modal [data-a="0"]').count(): a.pg.click('#modal [data-a="0"]')
        wait(200)
        check(js("!curPlan().vec"), 'annullando, la tavola resta senza originale')

        print('6b. Originale arrivato dalla sincronizzazione')
        js("openMenu()"); wait(150); a.pg.click('#modal [data-m="vec"]'); wait(150); pick(a, fx['pdf']); wait(2500)
        js("""(async () => { const P = curPlan(), b = await vecBlob(P.id);
          const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('');
          await IDB.put('blobs', { id: '__file_' + sha, blob: b, sha256: sha, logicalId: 'vec_' + P.id, sid: S.sv.id, kind: 'vec', ref: P.id, ts: Date.now() });
          await IDB.del('blobs', 'vec_' + P.id); P.vec.cloudFile = sha; Sync.mark('meta'); await Sync.flush(); await openSurvey(S.sv.id); })()"""); wait(1500)
        check(js("VEC.has[S.planId] === true && !!VEC.src"), 'con solo la copia della sincronizzazione l\'originale si apre')
        js(VIEW, [*cam, 5, 0]); wait(1200)
        check(js(DIFF)[0] < 1.0, 'e la tavola è nitida senza scegliere niente')
        js("openMenu()"); wait(150)
        check(a.pg.locator('#modal [data-m="vec"]').count() == 0, 'nel Menu non serve la voce «Tavola nitida con lo zoom»')
        js("closeModal()")

        print('7. DXF')
        js("goHome()"); wait(400)
        a.new_survey(fx['dxf'], 'DXF'); wait(500)
        P = js("(() => { const P = curPlan(); return { vec: P.vec, s: P.dxf.s }; })()")
        check(P['vec'] and P['vec']['kind'] == 'dxf', 'la tavola DXF ha le geometrie compatte')
        hd = js("(async () => { const D = vecUnpackDxf(await (await vecBlob(S.planId)).arrayBuffer()); return [D.st.length - 1, D.tx.length, D.cols.length]; })()")
        check(hd[0] >= 6 and hd[1] == 10, f'linee e testi conservati ({hd[0]} linee, {hd[1]} testi, {hd[2]} colori)')
        dx = js("(() => { const d = curPlan().dxf; return [d.minX, d.maxY, d.s]; })()")
        tx, ty = (300 + 80 - dx[0]) * dx[2], (dx[1] - 1209) * dx[2]  # centro di «quota piccola 1»
        js(OFF); js(VIEW, [tx, ty, 12, 0]); wait(300)
        ZONE = "() => { const cv = document.querySelector('#cv'), W = cv.width, H = cv.height; const d = cv.getContext('2d').getImageData(W * 0.25, H * 0.4, W * 0.5, H * 0.2).data; let ink = 0, col = 0; for (let i = 0; i < d.length; i += 4) { const mn = Math.min(d[i], d[i + 1], d[i + 2]), mx = Math.max(d[i], d[i + 1], d[i + 2]); if (mn < 120) ink++; if (mx - mn > 60) col++; } return [ink, col]; }"
        base = js(ZONE)
        js(ON); wait(1200)
        sharp = js(ZONE)
        check(base[0] < 20 and sharp[0] > 300, f'il testo da 18 mm, invisibile nell\'immagine di base, ora si legge ({base[0]} → {sharp[0]} px di inchiostro)')
        check(sharp[1] < 20, f'senza lo sblocco dei colori il ridisegno è «tutto nero» come la tavola ({sharp[1]} px colorati)')
        a.pg.locator('#cv').screenshot(path=os.path.join(T.TMP, 't47_dxf.png'))
        js("(async () => { const P = curPlan(); delete P.vec; await IDB.del('blobs', 'vec_' + P.id); VEC.has = {}; vecForget(); redraw(); })()"); wait(300)
        js("openMenu()"); wait(150); a.pg.click('#modal [data-m="vec"]'); wait(150); pick(a, fx['dxf']); wait(2000)
        check(js("curPlan().vec && curPlan().vec.kind === 'dxf'") and js("VEC.has[S.planId]") is True, 'tavola DXF importata prima: originale aggiunto scegliendo lo stesso DXF')
        wait(1200)
        check(js(ZONE)[0] > 300, 'e il ridisegno torna')

        errs = [e for e in a.errs if 'tavola nitida' in e or 'errore pagina' in e]
        a.close()

        print('8. DXF con i colori, su fondo nero (sblocco «Colori del DXF»)')
        a = T.App(br, sv, app, 'android', {'products': T.products('android'), 'owned': T.owned('android', 'dxf')}); js, wait = a.js, a.pg.wait_for_timeout
        a.new_survey(fx['dxf'], 'DXF nero'); wait(400)
        js("(async () => { UIP.set('dxfBg', 'k'); ST().dxfCol = true; await loadPlanImage(S.planId, true); redraw(); })()"); wait(500)
        check(js("dxfColOn(curPlan()) && S.planImg[S.planId].dark === true"), 'tavola a colori su fondo nero')
        dx = js("(() => { const d = curPlan().dxf; return [d.minX, d.maxY, d.s]; })()")
        js(VIEW, [(300 + 80 - dx[0]) * dx[2], (dx[1] - 1209) * dx[2], 12, 0]); wait(1200)
        mode = js("VEC.tile && VEC.tile.mode")
        px = js("() => { const cv = document.querySelector('#cv'), W = cv.width, H = cv.height; const d = cv.getContext('2d').getImageData(W * 0.25, H * 0.4, W * 0.5, H * 0.2).data; let red = 0, black = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 150 && d[i + 1] < 80 && d[i + 2] < 80) red++; if (d[i] < 10 && d[i + 1] < 10 && d[i + 2] < 10) black++; } return [red, black, d.length / 4]; }")
        check(mode == 'kc' and px[0] > 300 and px[1] > px[2] * 0.8, f'il ridisegno segue colori e fondo della tavola (modo {mode}, {px[0]} px rossi, fondo nero {px[1]}/{px[2]})')
        errs += [e for e in a.errs if 'tavola nitida' in e or 'errore pagina' in e]
        check(not errs, 'nessun errore ' + ('; '.join(errs[:3]) if errs else ''))
        a.close(); br.close()
    print(f"\n{done - len(fails)}/{done} verifiche superate" + (f"\nFALLITE: {fails}" if fails else ''))
    print('Schermate:', os.path.join(T.TMP, 't47_dopo.png'), os.path.join(T.TMP, 't47_dxf.png'))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
