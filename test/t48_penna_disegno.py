#!/usr/bin/env python3
"""t48 – Le scritte a penna sono puro disegno sulla tavola.

- Non si selezionano: un tocco (dito, mouse o penna) su una scritta non apre nessun pannello.
- Non si spostano: trascinando da sopra una scritta si sposta la pianta e la scritta resta dov'è.
- Nessun gruppo: ogni tratto finisce nello stesso inchiostro della tavola, anche dopo «Fine» o un cambio di strumento.
- Si cancellano solo con la gomma; «↶ Indietro» annulla l'ultima scritta o cancellatura; «Fine» torna alla freccia senza selezionare nulla.
- Disegni separati salvati con le versioni di prima: si vedono, non si selezionano, i tratti nuovi vanno nell'ultimo.

Uso: python3 test/t48_penna_disegno.py   (dopo npm ci in app/)
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import t45_acquisti as T
from t46_penna import PTR, pen_stroke
from playwright.sync_api import sync_playwright

fails, done = [], 0
def check(ok, msg):
    global done; done += 1
    print(('   ✓ ' if ok else '   ✗ ') + msg)
    if not ok: fails.append(msg)

STROKES = "S.draws.filter(d => d.planId === S.planId).flatMap(d => d.strokes)"
LINE = lambda x0, y0, x1: [(x0 + (x1 - x0) * i / 40, y0 + 3 * (i % 2)) for i in range(41)]


def main():
    app = T.build('app', 'store'); png = T.plan_png(); sv = T.Server()
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=T.CHROME, headless=True, args=['--no-sandbox']) if T.CHROME else p.chromium.launch(headless=True)
        a = T.App(br, sv, app, 'android', {'products': T.products('android'), 'owned': T.owned('android', 'tutti')})
        js, wait = a.js, a.pg.wait_for_timeout
        a.new_survey(png); js("S.view.s = 1; S.view.tx = 0; S.view.ty = 0; redraw()"); wait(200)
        box = a.pg.locator('#cv').bounding_box(); X, Y = box['x'], box['y']

        print('1. Un solo inchiostro per tavola, nessun gruppo')
        a.tool('pen'); pen_stroke(a, LINE(150, 300, 400))
        a.pg.click('#palette [data-pf]'); wait(150)
        check(js("S.tool") == 'sel' and js("S.sel") is None, '«Fine» torna alla freccia senza selezionare il disegno')
        a.tool('pen'); pen_stroke(a, LINE(150, 380, 400)); a.tool('sel')
        a.tool('pen'); pen_stroke(a, LINE(150, 460, 400))
        check(js("S.draws.filter(d => d.planId === S.planId).length") == 1 and js(STROKES + ".length") == 3, f'tre scritte in tre momenti diversi: un solo inchiostro con 3 tratti ({js("S.draws.length")} contenitori)')
        a.pg.click('#palette [data-pf]'); wait(150)

        print('2. Non si selezionano e non si spostano')
        before = js(STROKES + ".map(s => s.pts.slice(0, 3))")
        a.pg.mouse.click(X + 275, Y + 300); wait(200)
        check(js("S.sel") is None, 'un tocco sulla scritta non la seleziona')
        check('Disegno a mano' not in (a.pg.locator('#panel').text_content() or ''), 'nessun pannello «Disegno a mano»')
        js(PTR, [('pointerdown', 275, 380, 0.5), ('pointerup', 275, 380, 0)]); wait(200)
        check(js("S.sel") is None, 'anche con la penna un tocco sulla scritta non seleziona nulla')
        tx0 = js("S.view.tx")
        a.pg.mouse.move(X + 275, Y + 460); a.pg.mouse.down(); a.pg.mouse.move(X + 375, Y + 470, steps=8); a.pg.mouse.up(); wait(200)
        check(js(STROKES + ".map(s => s.pts.slice(0, 3))") == before, 'trascinando da sopra la scritta, la scritta non si muove')
        check(abs(js("S.view.tx") - tx0 - 100) < 2 and js("S.sel") is None, f'si sposta la pianta ({js("S.view.tx") - tx0:.0f} px)')

        print('3. Gomma e «Indietro»')
        js("S.view.tx = 0; S.view.ty = 0; redraw()"); wait(150)
        a.tool('pen'); a.pg.click('#palette [data-pe]'); wait(100)
        js(PTR, [('pointerdown', 275, 280, 0.5)] + [('pointermove', 275, 280 + i * 5, 0.5) for i in range(1, 41)] + [('pointerup', 275, 480, 0)]); wait(250)
        n = js(STROKES + ".length")
        check(n == 6, f'la gomma taglia le tre scritte in due ({n} pezzi)')
        a.pg.click('#palette [data-pu]'); wait(200)
        check(js(STROKES + ".length") == 3 and js(STROKES + ".map(s => s.pts.slice(0, 3))") == before, '«↶ Indietro» rimette le scritte com\'erano')
        a.pg.click('#palette [data-pu]'); wait(200)
        check(js(STROKES + ".length") == 2, '«↶ Indietro» di nuovo: toglie l\'ultima scritta')
        a.pg.click('#palette [data-pf]'); wait(150)

        print('4. Disegni separati delle versioni di prima')
        js("(() => { S.draws.push({ id: 'dVecchio', planId: S.planId, strokes: [{ pts: [[150, 600, .5], [400, 600, .5]], col: '#2563eb', w: 3 }] }); redraw(); })()"); wait(150)
        a.pg.mouse.click(X + 275, Y + 600); wait(200)
        check(js("S.sel") is None, 'un disegno separato di prima non si seleziona')
        a.tool('pen'); a.pg.locator('#palette [data-pc]').first.click(); wait(100)  # dalla gomma di prima si torna a scrivere
        pen_stroke(a, LINE(150, 650, 400)); a.pg.click('#palette [data-pf]'); wait(150)
        ds = js("S.draws.filter(d => d.planId === S.planId).map(d => [d.id, d.strokes.length])")
        check(ds[-1] == ['dVecchio', 2] and len(ds) == 2, f'il tratto nuovo va nell\'ultimo inchiostro della tavola ({ds})')

        errs = [e for e in a.errs if 'errore pagina' in e]
        check(not errs, 'nessun errore ' + ('; '.join(errs[:3]) if errs else ''))
        a.close(); br.close()
    print(f"\n{done - len(fails)}/{done} verifiche superate" + (f"\nFALLITE: {fails}" if fails else ''))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
