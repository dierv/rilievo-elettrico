/* ============ LIBRERIE ESTERNE (caricate solo quando servono) ============ */
const LIBS = PLATFORM === 'pwa' ? { pdf: ['lib/pdf.min.js', 'lib/pdf.worker.min.js'], zip: ['lib/jszip.min.js'], dxf: ['lib/dxf-parser.js'] } : {
  pdf: ['https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'],
  zip: ['https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'],
  dxf: ['https://cdn.jsdelivr.net/npm/dxf-parser@1.1.2/dist/dxf-parser.js'],
};
const libP = {};
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Impossibile caricare una libreria (serve connessione)')); document.head.appendChild(s); }); }
function needLib(n) { if (!libP[n]) libP[n] = (async () => { for (const s of LIBS[n]) await loadScript(s); })().catch(e => { libP[n] = null; throw e; }); return libP[n]; }

/* ============ IMPORT PLANIMETRIA ============ */
const PT_MM = 25.4 / 72;
function canvasToBlob(c, type = 'image/png', q) { return new Promise(r => c.toBlob(r, type, q)); }
function newCanvas(w, h, white = true) { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); if (white) { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); } return c; }

async function importPlanFile(file, fromCamera = false) {
  if (!file) return;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'dwg') {
    openModal(`<h3>Il DWG va convertito</h3>
      <p>Il browser non legge i DWG. Hai due strade, entrambe da AutoCAD (o da un visualizzatore DWG gratuito):</p>
      <ol><li><b>DXF (consigliato)</b>: <i>Salva con nome → DXF</i>. Scala e coordinate restano reali, e l'export del rilievo si sovrappone al disegno originale senza spostamenti.</li>
      <li><b>PDF</b>: <i>Stampa → DWG To PDF</i>. Poi in app imposti la scala (es. 1:100) o la calibri con una quota.</li></ol>
      <div class="acts"><button class="pri" onclick="closeModal()">Ho capito</button></div>`);
    return;
  }
  try {
    if (ext === 'pdf' || file.type === 'application/pdf') return await importPdf(file);
    if (ext === 'dxf') return await importDxf(file);
    if ((file.type || '').startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'bmp', 'gif'].includes(ext)) return await importImage(file, fromCamera);
    toast('Formato non supportato: usa PDF, DXF o immagine', true);
  } catch (e) { console.error(e); toast('Errore import: ' + (e.message || e), true, 6000); }
}
function baseName(f) { return f.name.replace(/\.[^.]+$/, ''); }

async function importPdf(file) {
  const b = openModal(`<h3>Importa PDF</h3><div class="mut">Lettura del file…</div>`);
  await needLib('pdf');
  const pdfjs = window.pdfjsLib; pdfjs.GlobalWorkerOptions.workerSrc = LIBS.pdf[1];
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const n = doc.numPages;
  b.innerHTML = `<h3>Importa PDF</h3>
    <label class="f">Nome tavola</label><input id="iNm" value="${esc(baseName(file))}">
    <div class="row"><div><label class="f">Pagina</label><select id="iPg">${Array.from({ length: n }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}</select></div>
    <div><label class="f">Scala disegno 1:</label><input id="iSc" type="number" inputmode="decimal" placeholder="es. 100 (vuoto = calibro dopo)"></div></div>
    <label class="f">Qualità</label><select id="iQ"><option value="4096">Normale (consigliata)</option><option value="6144">Alta (tavole grandi, più memoria)</option></select>
    <div class="mut small" style="margin-top:8px">La scala vale solo se il PDF è stampato in scala 1:1 dal CAD (es. DWG To PDF). In dubbio lasciala vuota e calibra su una quota nota.</div>
    <div class="acts"><button onclick="closeModal()">Annulla</button><button id="iGo" class="pri">Importa</button></div>`;
  b.querySelector('#iGo').onclick = async () => {
    const pg = +b.querySelector('#iPg').value, sc = num(b.querySelector('#iSc').value), Q = +b.querySelector('#iQ').value, nm = b.querySelector('#iNm').value.trim() || baseName(file);
    b.innerHTML = `<h3>Importa PDF</h3><div class="mut">Disegno la pagina ${pg}…</div>`;
    try {
      const page = await doc.getPage(pg); const v1 = page.getViewport({ scale: 1 });
      const scale = Math.min(10, Q / Math.max(v1.width, v1.height)); const vp = page.getViewport({ scale });
      const c = newCanvas(Math.round(vp.width), Math.round(vp.height));
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp, background: 'rgb(255,255,255)' }).promise;
      const ppmV = sc ? (1000 / sc) / PT_MM * scale : null;
      closeModal(); await addPlan({ name: nm, src: 'pdf', canvas: c, ppm: ppmV, srcName: file.name + ' p.' + pg, vec: { kind: 'pdf', page: pg, scale }, vecBlob: new Blob([file], { type: 'application/pdf' }) });
    } catch (e) { closeModal(); toast('Errore PDF: ' + (e.message || e), true, 6000); }
  };
}
async function importImage(file, fromCamera = false) { // foto del disegno cartaceo o immagine/scansione: raddrizzo, pulisco, scala dal formato del foglio
  const res = await photoPlanFlow(file, fromCamera); if (!res) return;
  const def = fromCamera ? 'Tavola ' + (S.sv.plans.length + 1) : baseName(file);
  const nm = await askText('Nuova tavola', 'Nome tavola', def); if (nm == null) return;
  await addPlan({ name: nm || def, src: 'img', canvas: res.canvas, ppm: res.ppm, srcName: fromCamera ? 'foto' : file.name, jpeg: true });
}

/* ---- DXF ---- */
const M_ID = [1, 0, 0, 1, 0, 0];
const mMul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
const mPt = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
const mScale = M => Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
const mRot = M => Math.atan2(M[1], M[0]);
function arcPts(cx, cy, r, a0, a1, n) { if (a1 < a0) a1 += Math.PI * 2; const k = Math.max(4, Math.ceil(n * (a1 - a0) / (2 * Math.PI))); const o = []; for (let i = 0; i <= k; i++) { const a = a0 + (a1 - a0) * i / k; o.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return o; }
function bulgePts(p0, p1, b) {
  if (!b) return [p1];
  const th = 4 * Math.atan(b), dx = p1[0] - p0[0], dy = p1[1] - p0[1], c = Math.hypot(dx, dy); if (c < 1e-12) return [p1];
  const r = c / (2 * Math.sin(th / 2)), mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2, h = r * Math.cos(th / 2);
  const cx = mx - h * dy / c, cy = my + h * dx / c; const a0 = Math.atan2(p0[1] - cy, p0[0] - cx); const out = []; const k = Math.max(3, Math.ceil(Math.abs(th) / 0.2));
  for (let i = 1; i <= k; i++) { const a = a0 + th * i / k; out.push([cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)]); }
  return out;
}
function dxfCollect(dx) {
  const layers = (dx.tables && dx.tables.layer && dx.tables.layer.layers) || {};
  const hid = n => { const L = layers[n]; return L && (L.visible === false || L.frozen); };
  const blocks = dx.blocks || {}; const out = [];
  const W7 = 16777215; // ACI 7: bianco su AutoCAD (nero sul nostro fondo bianco)
  const layOf = (e, ctx) => (e.layer === '0' || !e.layer) && ctx.lay ? ctx.lay : e.layer; // nei blocchi il layer 0 prende quello dell'inserimento
  const colOf = (e, ctx) => { // colore come in AutoCAD: proprio, DaBlocco o DaLayer
    if (e.colorIndex === 0) return ctx.col != null ? ctx.col : W7;
    if (e.color != null) return e.color; // ACI proprio o colore vero (420); con DaLayer (256) il parser lo lascia vuoto
    const L = layers[layOf(e, ctx)]; return L && L.color != null ? L.color : W7;
  };
  const ocs = (e, M) => (e.extrusionDirectionZ < 0 || (e.extrusionDirection && e.extrusionDirection.z < 0)) ? mMul(M, [-1, 0, 0, 1, 0, 0]) : M;
  let K = W7; // colore dell'entità in lavorazione
  const poly = (M, pts, closed) => { if (pts.length > 1) out.push({ t: 'l', p: pts.map(q => mPt(M, q[0], q[1])), c: !!closed, k: K }); };
  function walk(ents, M, depth, ctx) {
    for (const e of ents || []) {
      if (e.inPaperSpace || hid(layOf(e, ctx))) continue;
      try {
        K = colOf(e, ctx);
        switch (e.type) {
          case 'LINE': poly(M, e.vertices.map(v => [v.x, v.y])); break;
          case 'LWPOLYLINE': case 'POLYLINE': {
            const Mo = ocs(e, M); const vs = (e.vertices || []).filter(v => v && isFinite(v.x)); if (vs.length < 2) break;
            const pts = [[vs[0].x, vs[0].y]];
            for (let i = 1; i < vs.length; i++) pts.push(...bulgePts([vs[i - 1].x, vs[i - 1].y], [vs[i].x, vs[i].y], vs[i - 1].bulge));
            if (e.shape) pts.push(...bulgePts([vs[vs.length - 1].x, vs[vs.length - 1].y], [vs[0].x, vs[0].y], vs[vs.length - 1].bulge));
            poly(Mo, pts, false); break;
          }
          case 'CIRCLE': { const Mo = ocs(e, M); poly(Mo, arcPts(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, 36)); break; }
          case 'ARC': { const Mo = ocs(e, M); poly(Mo, arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, 36)); break; }
          case 'ELLIPSE': {
            const c = e.center, mj = e.majorAxisEndPoint, ra = e.axisRatio || 1; const R = Math.hypot(mj.x, mj.y), rot = Math.atan2(mj.y, mj.x);
            let a0 = e.startAngle || 0, a1 = e.endAngle == null ? Math.PI * 2 : e.endAngle; if (a1 <= a0) a1 += Math.PI * 2;
            const pts = []; for (let i = 0; i <= 40; i++) { const a = a0 + (a1 - a0) * i / 40; const x = R * Math.cos(a), y = R * ra * Math.sin(a); pts.push([c.x + x * Math.cos(rot) - y * Math.sin(rot), c.y + x * Math.sin(rot) + y * Math.cos(rot)]); }
            poly(M, pts); break;
          }
          case 'SPLINE': { const p = (e.fitPoints && e.fitPoints.length > 1 ? e.fitPoints : e.controlPoints) || []; poly(M, p.map(v => [v.x, v.y])); break; }
          case 'SOLID': case '3DFACE': { const p = (e.points || e.vertices || []).map(v => [v.x, v.y]); if (p.length > 2) poly(M, p.concat([p[0]])); break; }
          case 'TEXT': case 'MTEXT': {
            const P = e.startPoint || e.position; if (!P) break; let s = String(e.text || '');
            if (e.type === 'MTEXT') s = s.replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '').replace(/\\~/g, ' ');
            const h = (e.textHeight || e.height || 1); const p = mPt(M, P.x, P.y);
            out.push({ t: 't', p, h: h * mScale(M), r: (e.rotation || 0) * Math.PI / 180 + mRot(M), s: s.slice(0, 60), k: K }); break;
          }
          case 'DIMENSION': { const b = e.block && blocks[e.block]; if (b && depth <= 6) walk(b.entities, M, depth + 1, { lay: layOf(e, ctx), col: K }); break; } // quote: il disegno è nel blocco *D
          case 'INSERT': {
            const b = blocks[e.name]; if (!b || depth > 6) break;
            const bp = b.position || { x: 0, y: 0 }; const sx = e.xScale || 1, sy = e.yScale || 1, a = (e.rotation || 0) * Math.PI / 180; const P = e.position || { x: 0, y: 0 };
            let T = [Math.cos(a) * sx, Math.sin(a) * sx, -Math.sin(a) * sy, Math.cos(a) * sy, P.x, P.y];
            T = mMul(T, [1, 0, 0, 1, -bp.x, -bp.y]);
            walk(b.entities, mMul(ocs(e, M), T), depth + 1, { lay: layOf(e, ctx), col: K }); break;
          }
        }
      } catch (err) { /* entità malformata: ignora */ }
    }
  }
  walk(dx.entities, M_ID, 0, {});
  return out;
}
function dxfInk(n) { // colore AutoCAD (pensato per il fondo nero) → leggibile sul fondo bianco
  if (n == null) return '#000000';
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx - mn < 40) { const v = 255 - Math.round((r + g + b) / 3); r = g = b = v; } // bianco e grigi: chiaro ↔ scuro come su AutoCAD
  else { const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; if (L > 0.55) { const k = 0.55 / L; r = Math.round(r * k); g = Math.round(g * k); b = Math.round(b * k); } } // giallo, celeste, verde chiaro: più scuri
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}
function dxfOnDark(c, bg) { // DXF su fondo grigio o nero: la carta diventa il fondo e i tratti tornano chiari come in AutoCAD
  const x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height), a = d.data;
  const B = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16));
  for (let i = 0; i < a.length; i += 4) {
    const r = a[i], g = a[i + 1], b = a[i + 2], mn = Math.min(r, g, b);
    if (mn >= 250) { a[i] = B[0]; a[i + 1] = B[1]; a[i + 2] = B[2]; continue; } // carta
    const al = (255 - mn) / 255; // quanto tratto c'è nel pixel (sulla carta bianca)
    let ir = (r - 255 * (1 - al)) / al, ig = (g - 255 * (1 - al)) / al, ib = (b - 255 * (1 - al)) / al;
    const mx = Math.max(ir, ig, ib), mi = Math.min(ir, ig, ib);
    if (mx - mi < 40) { const v = 255 - (ir + ig + ib) / 3; ir = ig = ib = v; } // nero e grigi: chiaro ↔ scuro (l'inverso di dxfInk)
    else { const k = 255 / Math.max(1, mx); ir *= k; ig *= k; ib *= k; } // colori schiariti per la carta bianca: di nuovo pieni
    a[i] = al * ir + (1 - al) * B[0]; a[i + 1] = al * ig + (1 - al) * B[1]; a[i + 2] = al * ib + (1 - al) * B[2];
  }
  x.putImageData(d, 0, 0); return c;
}
const planIsDxf = P => !!(P && (P.dxf || P.src === 'dxf'));
function toMono(c) { // tavola DXF «tutto nero»: ogni tratto colorato diventa nero (i grigi restano grigi)
  const x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height), a = d.data;
  for (let i = 0; i < a.length; i += 4) { const v = Math.min(a[i], a[i + 1], a[i + 2]); a[i] = a[i + 1] = a[i + 2] = v; }
  x.putImageData(d, 0, 0); return c;
}
function dxfBounds(prims) { // estensione del disegno come «zoom estensioni» di AutoCAD: tutto, tranne i gruppi isolati lontanissimi + 3% di margine
  const xs = [], ys = [];
  for (const q of prims) { const pts = q.t === 'l' ? q.p : [q.p]; for (const p of pts) if (isFinite(p[0]) && isFinite(p[1])) { xs.push(p[0]); ys.push(p[1]); } }
  const ext = arr => { // si scarta un gruppo in fondo solo se il vuoto che lo separa è più grande di 3 volte tutto il resto del disegno
    const a = Float64Array.from(arr).sort(); const n = a.length; if (!n) return [0, 1];
    let lo = 0, hi = n - 1; const qlo = a[Math.floor(n * 0.02)], qhi = a[Math.ceil(n * 0.98) - 1];
    for (let i = n - 1; i > n / 2; i--) if (a[i] - a[i - 1] > 3 * Math.max(a[i - 1] - qlo, 1e-9)) hi = i - 1;
    for (let i = 0; i < n / 2 - 1; i++) if (a[i + 1] - a[i] > 3 * Math.max(qhi - a[i + 1], 1e-9)) lo = i + 1;
    return [a[lo], a[Math.max(hi, lo)]];
  };
  let [minX, maxX] = ext(xs), [minY, maxY] = ext(ys);
  const pw = (maxX - minX) * 0.03 || 1, ph = (maxY - minY) * 0.03 || 1; minX -= pw; maxX += pw; minY -= ph; maxY += ph;
  return { minX, maxX, minY, maxY };
}
function dxfBoundsPct(prims) { // calcolo usato fino al 13/11/2026 (percentili: poteva tagliare i bordi); serve solo a riconoscere lo stesso DXF delle tavole importate prima
  const xs = [], ys = []; const step = Math.max(1, Math.floor(prims.length / 4000));
  for (let i = 0; i < prims.length; i += step) { const q = prims[i]; const pts = q.t === 'l' ? q.p : [q.p]; for (const p of pts) { if (isFinite(p[0]) && isFinite(p[1])) { xs.push(p[0]); ys.push(p[1]); } } }
  let minX = pct(xs, 0.003), maxX = pct(xs, 0.997), minY = pct(ys, 0.003), maxY = pct(ys, 0.997);
  const pw = (maxX - minX) * 0.03 || 1, ph = (maxY - minY) * 0.03 || 1; minX -= pw; maxX += pw; minY -= ph; maxY += ph;
  return { minX, maxX, minY, maxY };
}
function renderDxf(prims, minX, maxY, s, w, h) { // tavola a colori; «tutto nero» si ricava al volo (toMono)
  const c = newCanvas(w, h); const x = c.getContext('2d'); x.lineWidth = 1.5; x.lineJoin = 'round';
  const X = p => (p[0] - minX) * s, Y = p => (maxY - p[1]) * s;
  const byCol = new Map(); for (const q of prims) if (q.t === 'l') { const k = dxfInk(q.k); if (!byCol.has(k)) byCol.set(k, []); byCol.get(k).push(q); }
  for (const [k, arr] of byCol) {
    x.beginPath(); for (const q of arr) { x.moveTo(X(q.p[0]), Y(q.p[0])); for (let i = 1; i < q.p.length; i++) x.lineTo(X(q.p[i]), Y(q.p[i])); }
    x.strokeStyle = k; x.stroke();
  }
  for (const q of prims) if (q.t === 't') { const fs = q.h * s; if (fs < 5 || fs > 400) continue; x.save(); x.translate(X(q.p), Y(q.p)); x.rotate(-q.r); x.font = fs + 'px sans-serif'; x.fillStyle = dxfInk(q.k); x.fillText(q.s, 0, 0); x.restore(); }
  return c;
}
function pickFile(accept) { // finestra di scelta del file (dal tocco su un pulsante)
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.style.display = 'none'; document.body.appendChild(i); i.onchange = () => { res(i.files && i.files[0] || null); i.remove(); }; i.click(); });
}
async function addDxfColors(P) { // tavola DXF importata prima dei colori: si rilegge lo stesso DXF, stessa scala e stessa posizione
  const a = await askChoice('Colori del DXF', [['pick', 'Scegli il file DXF'], ['no', 'Annulla']], 'Questa tavola è stata importata prima che l\'app salvasse i colori. Scegli lo stesso file DXF: la pianta prende i colori e locali, simboli e foto restano dove sono.');
  if (a !== 'pick') return;
  const file = await pickFile('.dxf'); if (!file) return;
  toast('Lettura del DXF…', false, 8000); await needLib('dxf');
  let dx; try { dx = new window.DxfParser().parseSync(await file.text()); } catch (e) { toast('DXF non leggibile: ' + (e.message || e), true, 6000); return; }
  const prims = dxfCollect(dx); if (!prims.length) { toast('Il DXF non contiene geometrie nello spazio modello', true); return; }
  const d = P.dxf;
  if (!dxfSameAs(P, prims))
    if (!await askConfirm('Questo DXF non coincide con la tavola (è un altro disegno o è stato modificato). Usarlo lo stesso?', 'Usa', true)) return;
  const c = renderDxf(prims, d.minX, d.maxY, d.s, P.w, P.h); const blob = await canvasToBlob(c, 'image/png');
  P.vec = { kind: 'dxf', at: Date.now() }; await vecSave(P, vecPackDxf(prims, d.minX, d.maxY)); // già che c'è: anche la tavola nitida con lo zoom
  P.dxfCol = true; P.asset = null; P.local = true; // finché il nuovo file non è caricato si usa la copia sul dispositivo
  await Uploads.add('plan_' + P.id, blob, 'plan', P.id); Sync.mark('meta');
  ST().dxfCol = true; Sync.mark('lib');
  if (curPlan() === P) setPlanImage(P.id, c);
  colBtnUpdate(); redraw(); toast('Colori del DXF aggiunti alla tavola');
}
function dxfSameAs(P, prims) { // lo stesso DXF da cui è nata la tavola: stessa estensione (calcolo di adesso o quello di prima del 13/11)
  const d = P.dxf; const same = b => { const tx = (b.maxX - b.minX) * 0.02, ty = (b.maxY - b.minY) * 0.02; return Math.abs(b.minX - d.minX) <= tx && Math.abs(b.maxY - d.maxY) <= ty && Math.abs(b.maxX - b.minX - P.w / d.s) <= tx * 2; };
  return same(dxfBounds(prims)) || same(dxfBoundsPct(prims));
}
function pct(arr, q) { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; }
async function importDxf(file) {
  const b = openModal(`<h3>Importa DXF</h3><div class="mut">Lettura del disegno… (file grandi: qualche secondo)</div>`);
  await needLib('dxf');
  const text = await file.text(); await sleep(30);
  let dx; try { dx = new window.DxfParser().parseSync(text); } catch (e) { closeModal(); toast('DXF non leggibile: ' + (e.message || e), true, 6000); return; }
  const prims = dxfCollect(dx);
  if (!prims.length) { closeModal(); toast('Il DXF non contiene geometrie nello spazio modello', true); return; }
  const { minX, maxX, minY, maxY } = dxfBounds(prims);
  const W = maxX - minX, H = maxY - minY;
  const iu = dx.header && dx.header.$INSUNITS; const um = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 }[iu];
  const guess = um || (Math.max(W, H) > 3000 ? 0.001 : Math.max(W, H) > 300 ? 0.01 : 1);
  b.innerHTML = `<h3>Importa DXF</h3>
    <div class="mut small">${prims.length.toLocaleString('it-IT')} elementi • estensione ${itNum(W, 0)} × ${itNum(H, 0)} unità</div>
    <label class="f">Nome tavola</label><input id="iNm" value="${esc(baseName(file))}">
    <div class="row"><div><label class="f">Unità del disegno</label><select id="iU"><option value="0.001">millimetri</option><option value="0.01">centimetri</option><option value="1">metri</option></select></div>
    <div><label class="f">Qualità</label><select id="iQ"><option value="4096">Normale</option><option value="6144">Alta</option></select></div></div>
    <div class="mut small" style="margin-top:8px">Controlla l'unità: con l'unità giusta scala e coordinate sono già reali e l'export DXF del rilievo si sovrappone al disegno originale.</div>
    <div class="acts"><button onclick="closeModal()">Annulla</button><button id="iGo" class="pri">Importa</button></div>`;
  b.querySelector('#iU').value = String(guess);
  b.querySelector('#iGo').onclick = async () => {
    const u = +b.querySelector('#iU').value, Q = +b.querySelector('#iQ').value, nm = b.querySelector('#iNm').value.trim() || baseName(file);
    const s = Q / Math.max(W, H); const c = renderDxf(prims, minX, maxY, s, Math.ceil(W * s), Math.ceil(H * s));
    closeModal();
    await addPlan({ name: nm, src: 'dxf', canvas: c, ppm: s / u, dxf: { minX, maxY, s, u }, srcName: file.name, dxfCol: true, vec: { kind: 'dxf' }, vecBlob: vecPackDxf(prims, minX, maxY) });
  };
}

async function addPlan({ name, src, canvas, ppm: ppmV, dxf, srcName, jpeg = false, dxfCol = false, vec = null, vecBlob = null }) {
  const id = uid('pl');
  let blob = jpeg ? null : await canvasToBlob(canvas, 'image/png'); // le foto in JPEG: in PNG peserebbero decine di MB
  if (!blob || blob.size > 19 * 1024 * 1024) blob = await canvasToBlob(canvas, 'image/jpeg', 0.88);
  const plan = { id, name, src, w: canvas.width, h: canvas.height, ppm: ppmV || null, dxf: dxf || null, srcName, local: true, asset: null, created: Date.now(), projV: 2 };
  if (dxfCol) plan.dxfCol = true; // immagine salvata con i colori del DXF
  if (vec && vecBlob) { plan.vec = { ...vec, at: Date.now() }; await vecSave(plan, vecBlob); } // originale per la tavola nitida con lo zoom (solo su questo dispositivo)
  S.sv.plans.push(plan);
  await Uploads.add('plan_' + id, blob, 'plan', id);
  setPlanImage(id, canvas);
  Sync.mark('meta', 'plan:' + id);
  switchPlan(id);
  if (!plan.ppm && Lic.can('misura')) { setTool('cal'); toast('Calibra la scala: tocca due punti di cui conosci la distanza (es. una quota).', false, 6000); }
  else { setTool('sel'); toast(Lic.can('stanze') ? 'Tavola importata. Ora disegna la prima stanza con "Stanza".' : 'Tavola importata. Scrivi sulla tavola con la Penna.', false, 5000); }
}

/* ---- immagine della tavola ---- */
const dxfColWanted = () => !!ST().dxfCol && Lic.can('dxf'); // colori del DXF: scelta dell'utente, se lo sblocco c'è
const dxfColOn = P => !!(P && P.dxfCol && dxfColWanted()); // tavola DXF mostrata con i colori originali
function setPlanImage(pid, canvas, clean = false) {
  const w = canvas.width, h = canvas.height; const P = planOf(pid);
  if (P && P.dxfCol && !dxfColWanted()) toMono(canvas); // il file resta a colori: in bianco e nero solo la copia mostrata
  const dark = !clean && planIsDxf(P) && dxfBg() !== 'w'; // fondo scuro solo sullo schermo: esportazioni sempre su bianco
  // riquadro della parte disegnata (per inquadrare solo il disegno, non i bordi bianchi del foglio)
  const k = Math.max(1, Math.ceil(Math.max(w, h) / 900)); const sw = Math.floor(w / k), sh = Math.floor(h / k);
  const t = newCanvas(sw, sh); t.getContext('2d').drawImage(canvas, 0, 0, sw, sh);
  const d = t.getContext('2d').getImageData(0, 0, sw, sh).data; let x0 = sw, y0 = sh, x1 = 0, y1 = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const i = (y * sw + x) * 4; if (d[i + 3] > 128 && d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 225) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  const m = 8; const cb = x1 > x0 ? [Math.max(0, (x0 - m) * k), Math.max(0, (y0 - m) * k), Math.min(w, (x1 + m) * k), Math.min(h, (y1 + m) * k)] : null;
  if (dark) dxfOnDark(canvas, DXF_BG[dxfBg()][1]);
  const out = { canvas, w, h, cb, dark }; if (!clean) S.planImg[pid] = out; return out;
}
async function loadPlanImage(pid, force = false, clean = false) {
  if (S.planImg[pid] && !force && !(clean && S.planImg[pid].dark)) return S.planImg[pid];
  const p = planOf(pid); const url = blobUrl('plan_' + pid, p.asset);
  if (!url) throw new Error('Planimetria non disponibile su questo dispositivo');
  const img = new Image(); img.src = url; await img.decode();
  const c = newCanvas(img.naturalWidth, img.naturalHeight); c.getContext('2d').drawImage(img, 0, 0);
  return setPlanImage(pid, c, clean);
}
async function toggleDxfCol() { // interruttore «colori del DXF»: si ricarica l'immagine della tavola, la vista resta
  const P = curPlan(); if (!P || !(P.dxfCol || P.dxf)) return;
  if (!Lic.need('dxf')) return; // colori del DXF da sbloccare
  if (!P.dxfCol) return addDxfColors(P); // tavola DXF importata prima: si aggiungono i colori rileggendo il file
  ST().dxfCol = !ST().dxfCol; Sync.mark('lib'); colBtnUpdate();
  try { await loadPlanImage(P.id, true); } catch (e) { toast('Planimetria non disponibile: ' + (e.message || e), true); }
  redraw();
}
function colBtnUpdate() {
  const b = $('#zCol'); if (!b) return; const P = curPlan();
  b.classList.toggle('hide', !(P && (P.dxfCol || P.dxf))); b.classList.toggle('on', dxfColOn(P));
  const lk = !Lic.can('dxf'), li = b.querySelector('svg.lki'); b.classList.toggle('lk', lk); // lucchetto come sugli altri strumenti da sbloccare
  if (lk && !li) b.insertAdjacentHTML('beforeend', LIC_LOCK); else if (!lk && li) li.remove();
  b.title = !P || !P.dxfCol ? 'Colori del DXF: tocca per aggiungerli (scegli lo stesso file DXF)' : dxfColOn(P) ? 'Colori del DXF: accesi (tocca per tutto nero)' : 'Colori del DXF: spenti (tocca per vederli)';
}

/* ============ TAVOLA NITIDA CON LO ZOOM ============ */
// L'immagine della tavola (4096 o 6144 px sul lato lungo) resta la base: si apre subito e serve a esportazioni e AI.
// Quando lo zoom la ingrandisce, a vista ferma si ridisegna la zona inquadrata dall'originale (il PDF, o le geometrie del DXF)
// alla risoluzione dello schermo, come fa un lettore PDF. L'originale è il file 'vec_<id tavola>' sul dispositivo (anche nel backup
// e nella cartella dell'archivio, non sul server): sugli altri dispositivi si aggiunge dal Menu scegliendo lo stesso file.
const VEC = { pid: null, src: null, loading: null, has: {}, tile: null, task: null, timer: 0, want: null, wantKey: '' };
const VEC_K = 1.25;     // da quanto ingrandimento dell'immagine di base (px dello schermo per px della tavola) si ridisegna
const VEC_MAXPX = 9e6;  // pixel massimi di un ridisegno (memoria di tablet e iPhone)
const VEC_WAIT = 200;   // ms di vista ferma prima di ridisegnare

const VEC_SYNC_MAX = 20 * 1024 * 1024; // limite dei file della sincronizzazione: oltre, l'originale resta su questo dispositivo
async function vecSave(P, blob) { // con l'account, l'originale va sul server con il sopralluogo e arriva sugli altri dispositivi
  await IDB.put('blobs', { id: 'vec_' + P.id, blob, kind: 'vec', ref: P.id, sid: S.sv && S.sv.id, ts: Date.now() });
  VEC.has[P.id] = true; if (VEC.pid === P.id) vecForget();
  if (PLATFORM === 'pwa' && blob.size > VEC_SYNC_MAX) toast(`Il ${P.vec && P.vec.kind === 'dxf' ? 'disegno' : 'PDF'} supera i 20 MB: la tavola è nitida solo su questo dispositivo.`, true, 7000);
}
async function vecBlob(pid) { // copia sul dispositivo, oppure quella arrivata dalla sincronizzazione
  const r = await IDB.get('blobs', 'vec_' + pid); if (r && !r.retired && r.blob) return r.blob;
  const P = planOf(pid), h = P && P.vec && P.vec.cloudFile; if (!h) return null;
  const f = await IDB.get('blobs', '__file_' + h); return f && f.blob ? f.blob : null;
}
function vecCancel() { if (VEC.task) { try { VEC.task.cancel(); } catch (e) { } VEC.task = null; } }
const vecFree = c => { if (c) c.width = c.height = 0; }; // su iPhone e iPad la memoria dei canvas si libera solo così
function vecDropTile() { if (VEC.tile) { vecFree(VEC.tile.c); VEC.tile = null; } }
function vecForget() { // libera l'originale e il ridisegno (cambio di tavola, nuovo originale)
  clearTimeout(VEC.timer); vecCancel();
  const src = VEC.src; vecDropTile(); VEC.pid = null; VEC.src = null; VEC.loading = null; VEC.want = null; VEC.wantKey = '';
  if (src && src.doc) { try { src.doc.destroy(); } catch (e) { } }
}
async function vecPdf(data) { // apre un PDF con pdf.js
  await needLib('pdf'); const pdfjs = window.pdfjsLib; pdfjs.GlobalWorkerOptions.workerSrc = LIBS.pdf[1];
  return await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
}
function vecLoad(P) { // originale della tavola aperta: uno solo alla volta in memoria
  if (VEC.pid === P.id) return VEC.loading;
  vecForget(); const pid = P.id; VEC.pid = pid;
  VEC.loading = (async () => {
    const blob = await vecBlob(pid); if (VEC.pid !== pid) return null;
    VEC.has[pid] = !!blob; if (!blob) return null;
    let src;
    if (P.vec.kind === 'pdf') { const doc = await vecPdf(new Uint8Array(await blob.arrayBuffer())); src = { kind: 'pdf', doc, page: await doc.getPage(P.vec.page || 1) }; }
    else src = vecUnpackDxf(await blob.arrayBuffer());
    if (VEC.pid !== pid) { if (src.doc) src.doc.destroy(); return null; }
    VEC.src = src; redraw(); return src;
  })().catch(e => { console.warn('tavola nitida', e); if (VEC.pid === pid) VEC.has[pid] = false; return null; });
  return VEC.loading;
}
const vecMode = (P, im) => P.vec.kind === 'pdf' ? 'pdf' : (im.dark ? dxfBg() : 'w') + (dxfColOn(P) ? 'c' : 'm'); // il ridisegno vale per questo aspetto della tavola
function vecTileFor(P, im) { const t = VEC.tile; return t && t.pid === P.id && P.vec && t.mode === vecMode(P, im) ? t : null; }
function vecTick(P, im, W, H, dpr) { // dopo ogni disegno della vista: serve un ridisegno nitido della zona inquadrata?
  if (!P.vec) { VEC.has[P.id] = false; return; }
  if (!im) return;
  if (VEC.pid !== P.id) { vecLoad(P); return; }
  if (!VEC.src) return;
  const drop = () => { clearTimeout(VEC.timer); vecCancel(); vecDropTile(); VEC.want = null; VEC.wantKey = ''; };
  const k0 = S.view.s * dpr; if (k0 < VEC_K) { if (VEC.tile || VEC.want) drop(); return; } // l'immagine di base basta
  const cs = [toB(0, 0), toB(W, 0), toB(0, H), toB(W, H)], xs = cs.map(p => p[0]), ys = cs.map(p => p[1]);
  const vx0 = Math.max(0, Math.min(...xs)), vy0 = Math.max(0, Math.min(...ys)), vx1 = Math.min(im.w, Math.max(...xs)), vy1 = Math.min(im.h, Math.max(...ys));
  if (vx1 - vx0 < 1 || vy1 - vy0 < 1) return; // fuori dalla tavola
  const mx = (vx1 - vx0) * 0.08, my = (vy1 - vy0) * 0.08; // un po' di margine per i piccoli spostamenti
  let x0 = Math.max(0, vx0 - mx), y0 = Math.max(0, vy0 - my); const x1 = Math.min(im.w, vx1 + mx), y1 = Math.min(im.h, vy1 + my);
  let k = k0; const area = (x1 - x0) * (y1 - y0); if (area * k * k > VEC_MAXPX) k = Math.sqrt(VEC_MAXPX / area);
  if (!S.view.r && k === k0) { // pianta dritta: l'angolo del ridisegno cade su un pixel dello schermo, così non viene ricampionato (niente sfocatura)
    x0 = Math.max(0, (Math.floor((S.view.tx + x0 * S.view.s) * dpr) / dpr - S.view.tx) / S.view.s);
    y0 = Math.max(0, (Math.floor((S.view.ty + y0 * S.view.s) * dpr) / dpr - S.view.ty) / S.view.s);
  }
  if (k < VEC_K) { if (VEC.tile || VEC.want) drop(); return; }
  const mode = vecMode(P, im), t = vecTileFor(P, im);
  if (t && t.x0 <= vx0 + 0.5 && t.y0 <= vy0 + 0.5 && t.x0 + t.w >= vx1 - 0.5 && t.y0 + t.h >= vy1 - 0.5 && t.k >= k * 0.9) { // il ridisegno che c'è basta ancora
    if (VEC.want) { clearTimeout(VEC.timer); vecCancel(); VEC.want = null; VEC.wantKey = ''; }
    return;
  }
  const key = [P.id, mode, x0, y0, x1, y1, k].map(v => typeof v === 'number' ? v.toFixed(2) : v).join('|');
  if (key === VEC.wantKey) return;
  clearTimeout(VEC.timer); vecCancel();
  VEC.wantKey = key; VEC.want = { pid: P.id, mode, x0, y0, x1, y1, k, mono: P.vec.kind !== 'pdf' && !dxfColOn(P), dark: P.vec.kind !== 'pdf' && im.dark ? dxfBg() : null };
  VEC.timer = setTimeout(vecRender, VEC_WAIT);
}
async function vecRender() {
  const w = VEC.want, src = VEC.src, key = VEC.wantKey; if (!w || !src || VEC.pid !== w.pid) return;
  const P = planOf(w.pid); if (!P || !P.vec) return;
  const cw = Math.max(1, Math.ceil((w.x1 - w.x0) * w.k)), ch = Math.max(1, Math.ceil((w.y1 - w.y0) * w.k));
  const c = newCanvas(cw, ch); const x = c.getContext('2d');
  const live = () => VEC.wantKey === key && VEC.pid === w.pid;
  try {
    if (src.kind === 'pdf') {
      const vp = src.page.getViewport({ scale: P.vec.scale * w.k });
      const task = src.page.render({ canvasContext: x, viewport: vp, transform: [1, 0, 0, 1, -w.x0 * w.k, -w.y0 * w.k], background: 'rgb(255,255,255)' });
      task.onContinue = cont => setTimeout(cont, 0); // a pezzi da 15 ms: penna e dita restano pronte
      VEC.task = task; await task.promise; if (VEC.task === task) VEC.task = null;
    } else {
      if (!await vecDrawDxf(x, src, P.dxf.s, w.x0, w.y0, w.k, cw, ch, live)) { vecFree(c); return; }
      if (w.mono) toMono(c);
      if (w.dark) dxfOnDark(c, DXF_BG[w.dark][1]);
    }
  } catch (e) { vecFree(c); if (!e || e.name !== 'RenderingCancelledException') console.warn('tavola nitida', e); return; }
  if (!live()) { vecFree(c); return; } // nel frattempo la vista è cambiata
  vecDropTile(); VEC.tile = { pid: w.pid, mode: w.mode, x0: w.x0, y0: w.y0, w: cw / w.k, h: ch / w.k, k: w.k, c }; VEC.want = null; redraw();
}

/* ---- geometrie del DXF in forma compatta (si rileggono in pochi ms, senza rianalizzare il DXF) ---- */
// [lunghezza intestazione (Uint32)] [intestazione JSON: colori, gruppi per colore, testi] [inizio di ogni linea (Uint32)] [punti x,y (Float32)]
// coordinate nelle unità del disegno, dall'angolo in alto a sinistra della tavola (minX, maxY) con la y verso il basso
function vecPackDxf(prims, minX, maxY) { // v2: gruppi per colore originale di AutoCAD (ko), così l'esportazione DXF li rimette uguali
  const colIx = new Map(), cols = [], ko = [], lines = [], tx = [];
  const ci = k => { const key = k == null ? -1 : k; if (!colIx.has(key)) { colIx.set(key, cols.length); cols.push(dxfInk(k)); ko.push(k == null ? null : k); } return colIx.get(key); };
  for (const q of prims) {
    if (q.t === 'l' && q.p.length >= 2) lines.push([ci(q.k), q.p]);
    else if (q.t === 't' && q.s) tx.push({ x: q.p[0] - minX, y: maxY - q.p[1], h: q.h, r: q.r || 0, s: String(q.s), c: ci(q.k) });
  }
  lines.sort((a, b) => a[0] - b[0]); // per colore: un solo tratto per colore
  let np = 0; for (const l of lines) np += l[1].length;
  const st = new Uint32Array(lines.length + 1), pt = new Float32Array(np * 2), cr = new Array(cols.length + 1).fill(0);
  let n = 0;
  lines.forEach(([c, p], i) => { st[i] = n; cr[c + 1]++; for (const q of p) { pt[2 * n] = q[0] - minX; pt[2 * n + 1] = maxY - q[1]; n++; } });
  st[lines.length] = n; for (let c = 0; c < cols.length; c++) cr[c + 1] += cr[c];
  const head = new TextEncoder().encode(JSON.stringify({ v: 2, cols, ko, cr, tx, nl: lines.length, np }));
  return new Blob([new Uint32Array([head.length]), head, new Uint8Array((4 - (4 + head.length) % 4) % 4), st, pt], { type: 'application/octet-stream' });
}
function vecUnpackDxf(ab) {
  const len = new Uint32Array(ab, 0, 1)[0]; const H = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 4, len)));
  let o = 4 + len; o += (4 - o % 4) % 4;
  const st = new Uint32Array(ab, o, H.nl + 1); o += (H.nl + 1) * 4;
  const pt = new Float32Array(ab, o, H.np * 2), bb = new Float32Array(H.nl * 4); // riquadro di ogni linea: si disegnano solo quelle inquadrate
  for (let i = 0; i < H.nl; i++) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let j = st[i] * 2, e = st[i + 1] * 2; j < e; j += 2) { const X = pt[j], Y = pt[j + 1]; if (X < a) a = X; if (X > c) c = X; if (Y < b) b = Y; if (Y > d) d = Y; }
    bb[4 * i] = a; bb[4 * i + 1] = b; bb[4 * i + 2] = c; bb[4 * i + 3] = d;
  }
  return { kind: 'dxf', cols: H.cols, ko: H.ko || null, cr: H.cr, tx: H.tx, st, pt, bb }; // ko: colori originali (solo dal v2)
}
async function vecDrawDxf(x, D, s, x0, y0, k, cw, ch, live) { // a pezzi da ~12 ms; false se nel frattempo non serve più
  const A = s * k, bx = -x0 * k, by = -y0 * k; // px del ridisegno = unità del disegno · s · k − origine
  const ux0 = x0 / s, uy0 = y0 / s, ux1 = (x0 + cw / k) / s, uy1 = (y0 + ch / k) / s;
  x.lineWidth = Math.min(1.5 * k, 2.5); x.lineJoin = 'round';
  const { st, pt, bb, cols, cr, tx } = D; let t0 = performance.now();
  const pause = async () => { if (performance.now() - t0 < 12) return true; await sleep(0); t0 = performance.now(); return live(); };
  for (let c = 0; c < cols.length; c++) {
    x.strokeStyle = cols[c]; x.beginPath(); let n = 0;
    for (let i = cr[c]; i < cr[c + 1]; i++) {
      const b = 4 * i; if (bb[b] > ux1 || bb[b + 2] < ux0 || bb[b + 1] > uy1 || bb[b + 3] < uy0) continue;
      let j = st[i] * 2; const e = st[i + 1] * 2;
      x.moveTo(pt[j] * A + bx, pt[j + 1] * A + by); for (j += 2; j < e; j += 2) x.lineTo(pt[j] * A + bx, pt[j + 1] * A + by);
      if (++n % 2000 === 0) { x.stroke(); x.beginPath(); if (!await pause()) return false; }
    }
    x.stroke();
  }
  for (const q of tx) { // testi: anche quelli troppo piccoli per l'immagine di base
    const fs = q.h * A; if (!(fs >= 3 && fs <= 3000)) continue;
    const px = q.x * A + bx, py = q.y * A + by, m = fs * (q.s.length + 1); if (px < -m || py < -m || px > cw + m || py > ch + m) continue;
    x.save(); x.translate(px, py); x.rotate(-q.r); x.font = fs + 'px sans-serif'; x.fillStyle = cols[q.c]; x.fillText(q.s, 0, 0); x.restore();
  }
  return live();
}

/* ---- originale per le tavole importate prima (o su un altro dispositivo): si sceglie lo stesso file ---- */
function vecGray(src, w, h) { // «quanto è scuro» ogni punto, rimpicciolendo a metà per volta (le linee sottili non spariscono)
  let c = src;
  while (c.width > w * 2) { const n = newCanvas(Math.ceil(c.width / 2), Math.ceil(c.height / 2)); n.getContext('2d').drawImage(c, 0, 0, n.width, n.height); c = n; }
  const f = newCanvas(w, h); const fx = f.getContext('2d'); fx.drawImage(c, 0, 0, w, h);
  const d = fx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = 255 - (d[4 * i] * 0.3 + d[4 * i + 1] * 0.59 + d[4 * i + 2] * 0.11);
  const o = new Float32Array(w * h); // sfocatura 3×3: tollera spostamenti di un punto
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) { s += g[Y * w + X]; n++; } } o[y * w + x] = s / n; }
  return o;
}
function vecCorr(a, b) { // somiglianza fra due disegni (correlazione, da −1 a 1)
  let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; } ma /= a.length; mb /= b.length;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}
async function vecAttach(P) {
  const dxf = planIsDxf(P), ty = dxf ? 'DXF' : 'PDF';
  const a = await askChoice('Tavola nitida con lo zoom', [['pick', 'Scegli il file ' + ty], ['no', 'Annulla']], `Ingrandendo, l'app ridisegna la tavola nitida partendo dal ${ty} da cui è stata importata. Questa tavola non ce l'ha (importata prima di questa funzione): scegli lo stesso file una volta, poi arriva anche sugli altri dispositivi. Locali, simboli e foto restano dove sono.`);
  if (a !== 'pick') return;
  const file = await pickFile(dxf ? '.dxf' : '.pdf,application/pdf'); if (!file) return;
  try {
    if (dxf) {
      toast('Lettura del DXF…', false, 8000); await needLib('dxf');
      const prims = dxfCollect(new window.DxfParser().parseSync(await file.text()));
      if (!prims.length) { toast('Il DXF non contiene geometrie nello spazio modello', true); return; }
      if (!dxfSameAs(P, prims) && !await askConfirm('Questo DXF non coincide con la tavola (è un altro disegno o è stato modificato). Usarlo lo stesso?', 'Usa', true)) return;
      P.vec = { kind: 'dxf', at: Date.now() }; await vecSave(P, vecPackDxf(prims, P.dxf.minX, P.dxf.maxY));
    } else {
      toast('Lettura del PDF…', false, 8000);
      const doc = await vecPdf(new Uint8Array(await file.arrayBuffer()));
      try {
        const fits = []; // pagine con le proporzioni della tavola
        for (let i = 1; i <= Math.min(doc.numPages, 200); i++) {
          const v1 = (await doc.getPage(i)).getViewport({ scale: 1 }); const sc = Math.max(P.w, P.h) / Math.max(v1.width, v1.height);
          if (Math.abs(v1.width * sc - P.w) <= 2 && Math.abs(v1.height * sc - P.h) <= 2) fits.push({ pg: i, sc });
        }
        if (!fits.length) { toast('In questo PDF nessuna pagina ha le misure della tavola: è un altro disegno.', true, 6000); return; }
        const im = S.planImg[P.id] || await loadPlanImage(P.id); const tw = Math.min(400, P.w), th = Math.max(1, Math.round(P.h * tw / P.w));
        const ref = vecGray(im.canvas, tw, th); let best = null;
        for (const f of fits.slice(0, 30)) { // la pagina che somiglia di più alla tavola
          const pg = await doc.getPage(f.pg), c = newCanvas(tw * 2, th * 2);
          await pg.render({ canvasContext: c.getContext('2d'), viewport: pg.getViewport({ scale: f.sc * tw * 2 / P.w }), background: 'rgb(255,255,255)' }).promise;
          f.sim = vecCorr(ref, vecGray(c, tw, th)); if (!best || f.sim > best.sim) best = f;
        }
        if (best.sim < 0.5 && !await askConfirm('Questo PDF non coincide con la tavola (è un altro disegno o è stato modificato). Usarlo lo stesso?', 'Usa', true)) return;
        P.vec = { kind: 'pdf', page: best.pg, scale: best.sc, at: Date.now() }; await vecSave(P, new Blob([file], { type: 'application/pdf' }));
      } finally { doc.destroy(); }
    }
  } catch (e) { toast(ty + ' non leggibile: ' + (e.message || e), true, 6000); return; }
  Sync.mark('meta'); redraw(); toast(`Fatto: ingrandendo, la tavola si ridisegna nitida dal ${ty}.`, false, 5000);
}
