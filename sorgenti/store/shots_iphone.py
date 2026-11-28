# Screenshot per l'App Store su iPhone 6,9" (1320 x 2868, verticale): build per lo store, Pro attivo, pianta d'esempio inventata.
# Uso: python3 sorgenti/store/shots_iphone.py   (servono playwright e npm ci in app/). Escono in sorgenti/store/screenshot/iphone69_*.png
import os, sys, json, asyncio
QUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(QUI, '..', '..', 'test')); sys.path.insert(0, QUI)
import t45_acquisti as T
from hand import text, arrow, ring, line
from playwright.async_api import async_playwright

OUT = os.path.join(QUI, 'screenshot')
ROOMS = json.load(open(os.path.join(QUI, 'rooms.json')))
DONE = {'Soggiorno': True, 'Cucina': True, 'Bagno': True}
ITEMS = [
 ('0047_LUCE_SOFFITTO', 2.2, 6.6), ('0047_LUCE_SOFFITTO', 4.7, 6.6), ('0075a_BIPRESA', 0.45, 5.0), ('0075a_BIPRESA', 0.45, 7.9), ('0075a_BIPRESA', 3.0, 8.55),
 ('0075a_BIPRESA', 6.25, 7.6), ('0081_TV', 6.25, 6.9), ('0080_DATI', 6.25, 6.3), ('0039_DEVIATORE', 6.25, 5.1), ('0039_DEVIATORE', 0.45, 4.35),
 ('0047_LUCE_SOFFITTO', 2.3, 2.3), ('0076_SCHUKO', 1.0, 1.05), ('0076_SCHUKO', 2.0, 1.05), ('0076_SCHUKO', 3.1, 1.05), ('0074_16A_FM', 3.95, 1.05), ('0035_INTERRUTTORE', 4.25, 3.55),
 ('0047_LUCE_SOFFITTO', 9.1, 6.4), ('0039_DEVIATORE', 7.95, 5.05), ('0039_DEVIATORE', 11.55, 6.1), ('0075a_BIPRESA', 8.2, 8.55), ('0075a_BIPRESA', 10.6, 8.55), ('0081_TV', 11.55, 7.4),
 ('0047_LUCE_SOFFITTO', 10.0, 2.7), ('0075a_BIPRESA', 8.35, 1.6), ('0035_INTERRUTTORE', 8.35, 4.0), ('0080_DATI', 11.55, 3.9),
 ('0047_LUCE_SOFFITTO', 6.3, 1.5), ('0048_LUCE_PARETE', 5.4, 2.35), ('0073_10A_FM', 7.95, 1.8), ('0035_INTERRUTTORE', 7.6, 2.35),
 ('0047_LUCE_SOFFITTO', 7.3, 3.7), ('0003_QE2', 4.65, 3.35), ('0043a_PULSANTE', 6.2, 3.75),
]
RED, BLUE, GREEN = '#dc2626', '#2563eb', '#16a34a'
INK = [
 (RED, text('QE 12 mod.', 2.35, 3.25, 0.2, 3)), (RED, ring(4.68, 3.36, 0.3, 0.3, 4)), (RED, arrow(3.95, 3.4, 4.35, 3.36, 14)),
 (RED, text('DA SPOSTARE', 1.0, 5.15, 0.24, 5)), (RED, arrow(0.95, 5.2, 0.6, 5.05, 6)),
 (BLUE, text('h 110', 6.55, 5.45, 0.2, 7, rot=0)),
 (RED, ring(10.6, 8.5, 0.32, 0.28, 8)), (RED, text('VERIFICARE ?', 8.7, 7.75, 0.22, 9)),
 (BLUE, text('3x2,5', 9.0, 3.3, 0.24, 10)), (GREEN, text('OK', 7.2, 0.95, 0.24, 11)),
 (BLUE, text('16A', 3.75, 1.45, 0.18, 12)), (BLUE, [line([(1.0, 1.4), (3.2, 1.4)], 13)]),
]
HIDE = "document.querySelector('#toast').classList.add('hide'); const h=document.querySelector('#hint'); if(h) h.style.display='none'; document.querySelectorAll('#panel .banner.warn').forEach(e=>e.remove()); 0"


async def build(page):
    await page.click('#hNew'); await page.fill('#nN', 'Appartamento Via Garibaldi 12'); await page.click('#nOk'); await page.wait_for_timeout(300)
    await page.set_input_files('#fPlan', os.path.join(QUI, 'appartamento_demo.dxf')); await page.wait_for_selector('#iGo', timeout=15000)
    await page.fill('#iNm', 'Piano primo – stato di fatto'); await page.click('#iGo')
    await page.wait_for_function("S.sv && curPlan() && S.planImg[curPlan().id]", timeout=20000); await page.wait_for_timeout(500)
    await page.evaluate("""(D)=>{ const P=curPlan(), d=P.dxf, T=([x,y])=>[(x-d.minX)*d.s,(d.maxY-y)*d.s];
      for (const [n,[x0,y0,x1,y1]] of Object.entries(D.rooms)) S.rooms.push({id:uid('r'),planId:P.id,name:n,kind:'',h:2.7,done:!!D.done[n],note:'',poly:[T([x0,y0]),T([x1,y0]),T([x1,y1]),T([x0,y1])]});
      for (const [c,x,y] of D.items) { const [px,py]=T([x,y]); S.items.push({id:uid('i'),planId:P.id,photoId:null,roomId:null,s:c,x:px,y:py,pts:null,d:null,src:'man',ok:true,lk:true,n:1,h:null,note:'',conf:1}); }
      const st=[]; for (const [col,strokes] of D.ink) for (const s of strokes) st.push({col, w:9, pts:s.map(([x,y,p])=>{const q=T([x,y]); return [q[0],q[1],p];})});
      S.draws.push({id:uid('d'),planId:P.id,strokes:st});
      roomGeometryChanged(P.id); Sync.mark('meta','plan:'+P.id); fitView(); renderPanel(); redraw(); }""", {'rooms': ROOMS, 'done': DONE, 'items': ITEMS, 'ink': INK})


async def shot(page, name):
    await page.wait_for_timeout(600); await page.evaluate(HIDE); await page.wait_for_timeout(100)
    await page.screenshot(path=f'{OUT}/{name}.png')


async def scenes(page, tag):
    await build(page)
    await page.evaluate("UIP.set('pnMin',false); 0")
    await page.evaluate("document.querySelector('#pwrap').classList.contains('min') || document.querySelector('#pnTog').click(); setTool('pen'); fitView(); redraw(); 0")
    await shot(page, f'{tag}_1_penna')
    await page.evaluate("document.querySelector('#pwrap').classList.contains('min') && document.querySelector('#pnTog').click(); setTool('sel'); 0"); await page.wait_for_timeout(200)
    await page.evaluate("fitView(); select('room', S.rooms.find(r=>r.name==='Camera').id); 0")
    await shot(page, f'{tag}_2_stanze')
    await page.evaluate("S.sel=null; setTool('sym'); fitView(); redraw(); 0")
    await shot(page, f'{tag}_3_simboli')
    await page.evaluate("setTool('sel'); openComputo(); 0"); await page.wait_for_timeout(800)
    await shot(page, f'{tag}_4_computo')
    await page.evaluate("closeModal(); 0")
    await page.evaluate("UIP.set('theme','dark'); UIP.set('dxfBg','k'); applyTheme(); (async()=>{ await loadPlanImage(curPlan().id,true); setTool('pen'); fitView(); redraw(); })(); 0"); await page.wait_for_timeout(900)
    await shot(page, f'{tag}_5_scuro')


async def main():
    store = T.build('app', 'store'); sv = T.Server()
    cap = {'platform': 'ios', 'store': {'products': T.products('ios'), 'owned': T.owned('ios', 'pro_mese'), 'env': 'Production'}}
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=T.CHROME, args=['--no-sandbox']) if T.CHROME else p.chromium.launch())
        ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
        ctx = await b.new_context(viewport={'width': 440, 'height': 956}, device_scale_factor=3, has_touch=True, is_mobile=True, user_agent=ua)
        page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.add_init_script('window.__CAP = ' + json.dumps(cap) + ';')
        await page.route('**/lib/capacitor.js', lambda r: r.fulfill(body=T.MOCK, content_type='application/javascript'))
        await page.goto(sv.url(store)); await page.wait_for_function("document.querySelector('#hList') && !/Avvio/.test(document.querySelector('#hList').textContent)", timeout=20000)
        await page.wait_for_function("Lic.plan() === 'pro'", timeout=10000)
        await scenes(page, 'iphone69')
        print('errori:', errs[:3])
        await b.close()

asyncio.run(main())
