
(function(){
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const tick = () => new Promise(r => setTimeout(r, 0));

const state = { files:{a:null,b:null}, docs:{}, result:null, filters:new Set(), view:'uni', cur:-1, cancel:false, running:false };

/* ---------------- Interfaz de carga ---------------- */
function fmtSize(n){ return n > 1048576 ? (n/1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n/1024)) + ' KB'; }
const TYPE_NAME = { pdf:'PDF', docx:'Word (.docx)', doc:'Word 97-2003 (.doc)', rtf:'RTF' };

async function detectType(file){
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  if (head[0]===0x50 && head[1]===0x4B) return 'docx';
  if (head[0]===0xD0 && head[1]===0xCF && head[2]===0x11 && head[3]===0xE0) return 'doc';
  if (head[0]===0x7B && head[1]===0x5C && head[2]===0x72 && head[3]===0x74) return 'rtf';
  for (let i = 0; i < head.length - 4; i++) if (head[i]===0x25 && head[i+1]===0x50 && head[i+2]===0x44 && head[i+3]===0x46) return 'pdf';
  return null;
}
async function setFile(side, file){
  if (!file) return;
  const type = await detectType(file);
  const drop = $('#drop' + side.toUpperCase());
  if (!type){
    drop.classList.remove('has'); state.files[side] = null;
    alertNote('“' + file.name + '” no es un PDF, Word ni RTF válido.');
    refresh(); return;
  }
  state.files[side] = { file, type };
  $('#name' + side.toUpperCase()).textContent = file.name;
  $('#meta' + side.toUpperCase()).textContent = TYPE_NAME[type] + ' · ' + fmtSize(file.size);
  drop.classList.add('has');
  refresh();
}
function alertNote(t){ const n = $('#runNote'); n.textContent = t; n.style.color = 'var(--rojo)'; }
function refresh(){
  const ok = state.files.a && state.files.b;
  $('#run').disabled = !ok || state.running;
  const n = $('#runNote'); n.style.color = '';
  n.textContent = ok ? 'Listo. El proceso puede tardar varios minutos si hay muchas páginas escaneadas.' : 'Elija los dos documentos para empezar.';
}
['a','b'].forEach(side => {
  const S = side.toUpperCase(), inp = $('#file' + S), drop = $('#drop' + S);
  inp.addEventListener('change', () => setFile(side, inp.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) setFile(side, e.dataTransfer.files[0]); });
});
$('#swap').addEventListener('click', () => {
  const a = state.files.a, b = state.files.b;
  state.files.a = null; state.files.b = null;
  ['A','B'].forEach(S => $('#drop' + S).classList.remove('has'));
  if (b) setFile('a', b.file); if (a) setFile('b', a.file);
});
$('#oConf').addEventListener('input', e => $('#confVal').textContent = e.target.value);

/* ---------------- Progreso ---------------- */
let progTotal = 1, progDone = 0;
function status(t){ $('#pstatus').textContent = t; }
function step(t, cls){ const li = document.createElement('li'); li.textContent = t; if (cls) li.className = cls; const ul = $('#steps'); ul.appendChild(li); ul.scrollTop = ul.scrollHeight; }
function setProg(f){ $('#pbar').style.width = Math.max(0, Math.min(100, f*100)).toFixed(1) + '%'; }

/* ---------------- Utilidades de texto ---------------- */
function cleanText(s){
  return s.normalize('NFKC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
}
const BULLET_RE = /^\s*(?:[•●▪■◦○◆◇►▶✓✔\-–—*·]|\(?\d{1,3}(?:\.\d{1,3})*[.)]|\(?[a-zA-Z][.)]|\(?[IVXLCDMivxlcdm]{1,6}[.)]|\d{1,3}(?:\.\d{1,3})+)\s+/;

/* ---------------- OCR (Tesseract local) ---------------- */
let ocrP = null;
function b64ToU8(b64){ const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function withTimeout(p, ms, msg){ return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]); }
const abs = p => new URL(p, document.baseURI).href;
function getOcr(){
  if (!ocrP) ocrP = (async () => {
    if (typeof Worker === 'undefined') throw new Error('este navegador no permite procesos en segundo plano');
    if (location.protocol === 'file:') throw new Error('el navegador no permite el OCR al abrir la página como archivo; publíquela en GitHub Pages o use un servidor local');
    status('Cargando el motor de OCR (solo la primera vez)…');
    const w = await withTimeout(Tesseract.createWorker('spa', 1, {
      workerPath: abs('vendor/tesseract/worker.min.js'),
      corePath: abs('vendor/tesseract/'),
      langPath: abs('vendor/tessdata'),
      workerBlobURL: false, cacheMethod: 'none', gzip: true, errorHandler: () => {}
    }), 180000, 'el motor de OCR no respondió');
    await w.setParameters({ preserve_interword_spaces:'1' });
    return w;
  })().catch(e => { console.error(e); ocrP = Promise.resolve(null); state.ocrError = e; return null; });
  return ocrP;
}
async function ocrCanvas(canvas, minConf){
  const w = await getOcr();
  if (!w) return null;
  const { data } = await w.recognize(canvas, {}, { text:true, blocks:true, hocr:false, tsv:false });
  const paras = [];
  if (data.blocks){
    for (const b of data.blocks) for (const p of (b.paragraphs || [])){
      const lines = [];
      for (const l of (p.lines || [])){
        const words = (l.words || []).filter(x => x.confidence >= minConf).map(x => x.text);
        if (words.length) lines.push(words.join(' '));
      }
      if (lines.length) paras.push({ lines, y: p.bbox ? p.bbox.y0 : 0 });
    }
  } else if (data.text){
    data.text.split(/\n\s*\n/).forEach(t => { const lines = t.split('\n').filter(s => s.trim()); if (lines.length) paras.push({ lines, y:0 }); });
  }
  return paras;
}
function prepCanvas(src, w, h){
  // Amplía imágenes pequeñas para mejorar la lectura
  const k = w < 1200 ? Math.min(3, 1600 / w) : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function bytesToCanvas(u8, type){
  try {
    const bmp = await createImageBitmap(new Blob([u8], { type }));
    if (bmp.width < 60 || bmp.height < 20){ bmp.close && bmp.close(); return null; }
    const c = prepCanvas(bmp, bmp.width, bmp.height); bmp.close && bmp.close(); return c;
  } catch (e){ return undefined; }
}
function joinLines(lines, dehyph){
  let out = '';
  for (const raw of lines){
    const l = raw.trim(); if (!l) continue;
    if (!out){ out = l; continue; }
    if (dehyph && /[\p{L}]-$/u.test(out) && /^\p{Ll}/u.test(l)) out = out.slice(0, -1) + l;
    else out += ' ' + l;
  }
  return out;
}

/* ---------------- Lectura de imágenes embebidas (.doc) ---------------- */
function jpegEnd(u, i){
  let p = i + 2;
  while (p < u.length - 3){
    if (u[p] !== 0xFF) return -1;
    const m = u[p+1];
    if (m === 0xD9) return p + 2;
    if (m === 0xFF){ p++; continue; }
    if ((m >= 0xD0 && m <= 0xD7) || m === 0x01){ p += 2; continue; }
    const len = (u[p+2] << 8) | u[p+3];
    if (len < 2) return -1;
    p += 2 + len;
    if (m === 0xDA){
      while (p < u.length - 1){
        if (u[p] === 0xFF && u[p+1] !== 0x00 && !(u[p+1] >= 0xD0 && u[p+1] <= 0xD7)) break;
        p++;
      }
    }
  }
  return -1;
}
function scanImages(u){
  const out = []; let i = 0;
  while (i < u.length - 12){
    if (u[i]===0x89 && u[i+1]===0x50 && u[i+2]===0x4E && u[i+3]===0x47 && u[i+4]===0x0D && u[i+5]===0x0A){
      let j = i + 8, end = -1;
      while (j < u.length - 8){
        const len = (u[j]<<24 | u[j+1]<<16 | u[j+2]<<8 | u[j+3]) >>> 0;
        const t = String.fromCharCode(u[j+4], u[j+5], u[j+6], u[j+7]);
        j += 12 + len;
        if (t === 'IEND'){ end = j; break; }
        if (len > u.length) break;
      }
      if (end > 0){ out.push({ type:'image/png', data:u.subarray(i, end) }); i = end; continue; }
    }
    if (u[i]===0xFF && u[i+1]===0xD8 && u[i+2]===0xFF){
      const e = jpegEnd(u, i);
      if (e > 0){ out.push({ type:'image/jpeg', data:u.subarray(i, e) }); i = e; continue; }
    }
    i++;
  }
  return out;
}

/* ---------------- Extractores ---------------- */
// Cada extractor devuelve { blocks:[{text, page, ocr, src}], warnings:[], info }
async function ocrImageList(images, opts, label, warnings, onEach){
  const res = [];
  let unreadable = 0;
  for (let k = 0; k < images.length; k++){
    if (state.cancel) throw new Error('cancel');
    const im = images[k];
    if (/emf|wmf|svg|tif/i.test(im.type)){ unreadable++; res.push(null); continue; }
    const c = await bytesToCanvas(im.data, im.type);
    if (c === undefined){ unreadable++; res.push(null); continue; }
    if (c === null){ res.push(null); continue; }
    onEach && onEach(k, images.length);
    const paras = await ocrCanvas(c, opts.minConf);
    c.width = c.height = 0;
    res.push(paras);
  }
  if (unreadable) warnings.push(label + ': ' + unreadable + ' imagen(es) en formato que no se puede leer en el navegador (EMF/WMF/TIFF); su texto no se comparó.');
  return res;
}
function stripOcrBullets(lines, opts){
  if (!opts.ignoreNum) return lines;
  return lines.map((l, i) => (i === 0 || /[.:;]$/.test(lines[i-1].trim())) ? l.replace(BULLET_RE, '') : l);
}
function parasToBlocks(paras, opts, extra){
  return (paras || []).map(p => Object.assign({ text: joinLines(stripOcrBullets(p.lines, opts), opts.dehyph), ocr:true }, extra)).filter(b => b.text);
}

async function extractDocx(buf, opts, label){
  const warnings = [], images = [];
  const res = await mammoth.convertToHtml({ arrayBuffer:buf }, {
    convertImage: mammoth.images.imgElement(img => img.read('base64').then(b64 => {
      images.push({ type: img.contentType || 'image/png', data: b64ToU8(b64) });
      return { src: 'img:' + (images.length - 1) };
    })),
    includeDefaultStyleMap:true
  });
  const doc = new DOMParser().parseFromString(res.value, 'text/html');
  const seq = []; let buf2 = '';
  const BLOCK = /^(P|H[1-6]|LI|TD|TH|TR|TABLE|UL|OL|DIV|BLOCKQUOTE|SECTION)$/;
  const flush = () => { const t = buf2.replace(/\s+/g, ' ').trim(); if (t) seq.push({ text:t }); buf2 = ''; };
  (function visit(n){
    for (const ch of n.childNodes){
      if (ch.nodeType === 3){ buf2 += ch.nodeValue; continue; }
      if (ch.nodeType !== 1) continue;
      const tg = ch.tagName;
      if (tg === 'IMG'){ flush(); const m = /^img:(\d+)$/.exec(ch.getAttribute('src') || ''); if (m) seq.push({ img:+m[1] }); continue; }
      if (tg === 'BR'){ buf2 += ' '; continue; }
      if (tg === 'SUP' && ch.querySelector('a[href^="#footnote"],a[href^="#endnote"]')) continue;
      if (BLOCK.test(tg)){ flush(); visit(ch); flush(); } else visit(ch);
    }
  })(doc.body);
  flush();
  let ocrRes = [];
  if (opts.ocr && images.length){
    step(label + ': ' + images.length + ' imagen(es) encontradas, leyendo su texto…');
    ocrRes = await ocrImageList(images, opts, label, warnings, (k, n) => status(label + ': leyendo imagen ' + (k+1) + ' de ' + n + '…'));
  } else if (images.length) warnings.push(label + ': contiene ' + images.length + ' imagen(es) y el OCR está desactivado.');
  const blocks = [];
  let imgN = 0;
  for (const s of seq){
    if (s.text !== undefined) blocks.push({ text: cleanText(s.text), page:null, ocr:false });
    else { imgN++; parasToBlocks(ocrRes[s.img], opts, { page:null, src:'Imagen ' + imgN }).forEach(b => blocks.push(b)); }
  }
  return { blocks, warnings, info:{ images:images.length } };
}

async function extractDoc(buf, opts, label){
  const warnings = [];
  const u = new Uint8Array(buf);
  const cfb = CFB.read(u, { type:'array' });
  const getS = name => { const e = CFB.find(cfb, name); return e && e.content ? (e.content instanceof Uint8Array ? e.content : new Uint8Array(e.content)) : null; };
  const wd = getS('WordDocument');
  if (!wd) throw new Error('El archivo .doc no tiene la estructura esperada de Word.');
  const dv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
  if (dv.getUint16(0, true) !== 0xA5EC) throw new Error('El archivo .doc no es un documento de Word 97-2003 reconocible.');
  const flags = dv.getUint16(0x0A, true);
  if (flags & 0x0100) throw new Error('El archivo .doc está protegido con contraseña. Quite la protección y vuelva a intentarlo.');
  const table = getS((flags & 0x0200) ? '1Table' : '0Table');
  if (!table) throw new Error('No se encontró la tabla de texto del .doc.');
  let p = 32; const csw = dv.getUint16(p, true); p += 2 + csw * 2;
  const cslw = dv.getUint16(p, true); const lwBase = p + 2; p += 2 + cslw * 4;
  p += 2; // cbRgFcLcb
  const ccpText = dv.getInt32(lwBase + 12, true), ccpFtn = dv.getInt32(lwBase + 16, true), ccpHdd = dv.getInt32(lwBase + 20, true);
  const ccpAtn = dv.getInt32(lwBase + 28, true), ccpEdn = dv.getInt32(lwBase + 32, true);
  const fcClx = dv.getUint32(p + 33 * 8, true), lcbClx = dv.getUint32(p + 33 * 8 + 4, true);
  const tv = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let q = fcClx; const endClx = fcClx + lcbClx;
  while (q < endClx && table[q] === 1){ q += 3 + tv.getInt16(q + 1, true); }
  if (table[q] !== 2) throw new Error('No se pudo leer la tabla de piezas del .doc.');
  const lcb = tv.getUint32(q + 1, true); const plc = q + 5;
  const n = (lcb - 4) / 12;
  const cps = []; for (let i = 0; i <= n; i++) cps.push(tv.getUint32(plc + i * 4, true));
  const dec1252 = new TextDecoder('windows-1252'), dec16 = new TextDecoder('utf-16le');
  let full = '';
  for (let i = 0; i < n; i++){
    const pcd = plc + (n + 1) * 4 + i * 8;
    let fc = tv.getUint32(pcd + 2, true); const cnt = cps[i+1] - cps[i];
    if (fc & 0x40000000){ fc = (fc & ~0x40000000) >>> 1; full += dec1252.decode(wd.subarray(fc, fc + cnt)); }
    else full += dec16.decode(wd.subarray(fc, fc + cnt * 2));
  }
  const main = full.slice(0, ccpText);
  const ftnStart = ccpText, ednStart = ccpText + ccpFtn + ccpHdd + ccpAtn;
  const notes = full.slice(ftnStart, ftnStart + ccpFtn) + '\r' + full.slice(ednStart, ednStart + ccpEdn);
  // Quitar códigos de campo (\x13 código \x14 resultado \x15)
  function stripFields(s){
    let out = '', depth = 0; const mode = [];
    for (const ch of s){
      if (ch === '\x13'){ mode.push('code'); continue; }
      if (ch === '\x14'){ if (mode.length) mode[mode.length-1] = 'res'; continue; }
      if (ch === '\x15'){ mode.pop(); continue; }
      if (mode.length && mode[mode.length-1] === 'code') continue;
      out += ch;
    }
    return out;
  }
  const text = stripFields(main) + '\r' + stripFields(notes);
  // Imágenes: incrustadas (stream Data) y flotantes (stream WordDocument)
  const dataS = getS('Data');
  const inl = dataS ? scanImages(dataS) : [];
  const flo = scanImages(wd);
  const nInline = (text.match(/\x01/g) || []).length;
  let ocrIn = [], ocrFl = [];
  if (opts.ocr && (inl.length || flo.length)){
    step(label + ': ' + (inl.length + flo.length) + ' imagen(es) encontradas, leyendo su texto…');
    ocrIn = await ocrImageList(inl, opts, label, warnings, (k, m) => status(label + ': leyendo imagen ' + (k+1) + ' de ' + (inl.length + flo.length) + '…'));
    ocrFl = await ocrImageList(flo, opts, label, warnings, (k, m) => status(label + ': leyendo imagen ' + (inl.length + k + 1) + ' de ' + (inl.length + flo.length) + '…'));
    if (flo.length || inl.length > nInline) warnings.push(label + ': en archivos .doc la ubicación de algunas imágenes es aproximada; su texto se agregó al final.');
  } else if (inl.length || flo.length) warnings.push(label + ': contiene imágenes y el OCR está desactivado.');
  const blocks = []; let imgIdx = 0, imgN = 0;
  for (const para of text.split(/[\r\x07\x0c]/)){
    const parts = para.split('\x01');
    parts.forEach((part, k) => {
      if (k > 0){
        const r = ocrIn[imgIdx++]; imgN++;
        parasToBlocks(r, opts, { page:null, src:'Imagen ' + imgN }).forEach(b => blocks.push(b));
      }
      const t = cleanText(part.replace(/[\x00-\x08\x0b\x0e-\x1f]/g, ' ')).replace(/\s+/g, ' ').trim();
      if (t) blocks.push({ text:t, page:null, ocr:false });
    });
  }
  for (; imgIdx < ocrIn.length; imgIdx++){ imgN++; parasToBlocks(ocrIn[imgIdx], opts, { page:null, src:'Imagen ' + imgN }).forEach(b => blocks.push(b)); }
  ocrFl.forEach(r => { imgN++; parasToBlocks(r, opts, { page:null, src:'Imagen flotante ' + imgN }).forEach(b => blocks.push(b)); });
  return { blocks, warnings, info:{ images:inl.length + flo.length } };
}

async function extractRtf(buf){
  const s = new TextDecoder('latin1').decode(new Uint8Array(buf));
  let out = '', i = 0, depth = 0; const skip = []; let uc = 1, pendingSkip = 0;
  const dest = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|headerl|headerr|footerl|footerr|listtable|listoverridetable|rsidtbl|generator|xmlnstbl|themedata|colorschememapping|datastore|latentstyles|fldinst|bkmkstart|bkmkend|shppict|nonshppict)$/;
  const isSkip = () => skip.length && skip[skip.length-1];
  while (i < s.length){
    const c = s[i];
    if (c === '{'){ skip.push(isSkip()); i++; continue; }
    if (c === '}'){ skip.pop(); i++; continue; }
    if (c === '\\'){
      const n = s[i+1];
      if (n === '\\' || n === '{' || n === '}'){ if (!isSkip()) out += n; i += 2; continue; }
      if (n === '\''){ if (!isSkip()){ if (pendingSkip > 0) pendingSkip--; else out += String.fromCharCode(parseInt(s.substr(i+2, 2), 16)); } i += 4; continue; }
      if (n === '*'){ skip[skip.length-1] = true; i += 2; continue; }
      const m = /^\\([a-z]+)(-?\d+)? ?/.exec(s.substr(i, 40));
      if (m){
        const w = m[1], arg = m[2];
        i += m[0].length;
        if (dest.test(w)){ skip[skip.length-1] = true; continue; }
        if (isSkip()) continue;
        if (w === 'par' || w === 'line' || w === 'cell' || w === 'row' || w === 'page' || w === 'sect') out += '\n';
        else if (w === 'tab') out += ' ';
        else if (w === 'uc') uc = +arg;
        else if (w === 'u'){ let cp = +arg; if (cp < 0) cp += 65536; out += String.fromCharCode(cp); pendingSkip = uc; }
        continue;
      }
      i += 2; continue;
    }
    if (c === '\r' || c === '\n'){ i++; continue; }
    if (!isSkip()){ if (pendingSkip > 0) pendingSkip--; else out += c; }
    i++;
  }
  const blocks = out.split('\n').map(t => cleanText(t).replace(/\s+/g, ' ').trim()).filter(Boolean).map(text => ({ text, page:null, ocr:false }));
  return { blocks, warnings:['Archivo RTF: las imágenes no se leen con OCR.'], info:{} };
}

/* ---- PDF ---- */
let pdfReady = null;
function loadScript(src){ return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('No se pudo cargar ' + src)); document.head.appendChild(sc); }); }
function initPdf(){
  if (!pdfReady) pdfReady = (async () => {
    if (location.protocol !== 'file:' && typeof Worker !== 'undefined'){
      pdfjsLib.GlobalWorkerOptions.workerSrc = abs('vendor/pdfjs/pdf.worker.min.js');
      return 'worker';
    }
    await loadScript('vendor/pdfjs/pdf.worker.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
    return 'main';
  })();
  return pdfReady;
}
const mul = (a, b) => pdfjsLib.Util.transform(a, b);
function imageRegions(ops, vp){
  const O = pdfjsLib.OPS; let ctm = [1,0,0,1,0,0]; const st = [], regs = [];
  for (let i = 0; i < ops.fnArray.length; i++){
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (fn === O.save) st.push(ctm.slice());
    else if (fn === O.restore){ if (st.length) ctm = st.pop(); }
    else if (fn === O.transform) ctm = mul(ctm, a);
    else if (fn === O.paintFormXObjectBegin){ st.push(ctm.slice()); if (a && Array.isArray(a[0]) && a[0].length === 6) ctm = mul(ctm, a[0]); }
    else if (fn === O.paintFormXObjectEnd){ if (st.length) ctm = st.pop(); }
    else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintJpegXObject){
      const m = mul(vp.transform, ctm);
      const pts = [[0,0],[1,0],[0,1],[1,1]].map(([x,y]) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]]);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      const r = { x:Math.max(0, Math.min(...xs)), y:Math.max(0, Math.min(...ys)), x2:Math.min(vp.width, Math.max(...xs)), y2:Math.min(vp.height, Math.max(...ys)) };
      r.w = r.x2 - r.x; r.h = r.y2 - r.y;
      if (r.w > 0 && r.h > 0) regs.push(r);
    }
  }
  // quitar duplicados
  return regs.filter((r, i) => !regs.slice(0, i).some(o => Math.abs(o.x-r.x) < 3 && Math.abs(o.y-r.y) < 3 && Math.abs(o.w-r.w) < 3 && Math.abs(o.h-r.h) < 3));
}
function buildLines(items, vp1){
  const lines = []; let cur = null, last = null;
  for (const it of items){
    if (typeof it.str !== 'string') continue;
    const x = it.transform[4], yb = it.transform[5], fh = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
    const top = vp1.height - yb - fh;
    const newLine = !cur || (last && Math.abs(yb - last.yb) > fh * 0.6 && it.str.trim());
    if (newLine){ cur = { text:'', top, h:fh, x1:x, x2:x }; lines.push(cur); last = null; }
    if (it.str){
      if (last && cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str) && x - last.xe > fh * 0.18) cur.text += ' ';
      cur.text += it.str;
      cur.x2 = Math.max(cur.x2, x + (it.width || 0)); cur.x1 = Math.min(cur.x1, x);
      last = { yb, xe: x + (it.width || 0) };
    }
    if (it.hasEOL){ cur = null; last = null; }
  }
  return lines.map(l => (l.text = cleanText(l.text).replace(/\s+/g, ' ').trim(), l)).filter(l => l.text);
}
const PAGENUM_RE = /^(?:p[áa]g(?:ina)?\.?\s*)?-?\s*\d{1,4}\s*(?:(?:de|of|\/)\s*\d{1,4})?\s*-?$/i;
function linesToParas(lines, opts){
  if (!lines.length) return [];
  const gaps = []; for (let i = 1; i < lines.length; i++){ const g = lines[i].top - lines[i-1].top; if (g > 0) gaps.push(g); }
  gaps.sort((a, b) => a - b);
  const med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 14;
  const maxW = Math.max(...lines.map(l => l.x2 - l.x1));
  const paras = []; let cur = null;
  lines.forEach((l, i) => {
    const prev = lines[i-1];
    let brk = !cur;
    if (prev && !brk){
      const g = l.top - prev.top;
      if (g > med * 1.45 || g < -2) brk = true;
      else if (/[.:;]$/.test(prev.text) && (prev.x2 - prev.x1) < maxW * 0.85) brk = true;
      else if (opts.ignoreNum && BULLET_RE.test(l.text) && /[.:;]$/.test(prev.text)) brk = true;
    }
    let t = l.text;
    if (brk && opts.ignoreNum) t = t.replace(BULLET_RE, '');
    if (brk){ cur = { lines:[t], top:l.top }; paras.push(cur); } else cur.lines.push(t);
  });
  return paras.map(p => ({ text: joinLines(p.lines, opts.dehyph), top:p.top })).filter(p => p.text);
}
async function extractPdf(buf, opts, label, onFrac){
  const warnings = [];
  await initPdf();
  let pdf;
  try { pdf = await pdfjsLib.getDocument({ data:new Uint8Array(buf), isEvalSupported:false, disableFontFace:true, useSystemFonts:false, verbosity:0 }).promise; }
  catch (e){
    if (e && e.name === 'PasswordException') throw new Error('El PDF está protegido con contraseña. Quite la protección y vuelva a intentarlo.');
    throw new Error('No se pudo abrir el PDF (' + (e && e.message || e) + ').');
  }
  const N = pdf.numPages, pages = [];
  let ocrPages = 0, ocrImgs = 0;
  for (let pn = 1; pn <= N; pn++){
    if (state.cancel) throw new Error('cancel');
    status(label + ': página ' + pn + ' de ' + N + '…');
    const page = await pdf.getPage(pn);
    const vp1 = page.getViewport({ scale:1 });
    const tc = await page.getTextContent();
    let lines = buildLines(tc.items, vp1);
    const nativeChars = lines.reduce((s, l) => s + l.text.replace(/\s/g, '').length, 0);
    const ocrBlocks = [];
    if (opts.ocr){
      const scanned = nativeChars < 25;
      if (scanned || opts.forceOcr){
        const S = 2.6, vp = page.getViewport({ scale:S });
        const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext:g, viewport:vp }).promise;
        status(label + ': leyendo página ' + pn + ' de ' + N + ' con OCR…');
        const paras = await ocrCanvas(c, opts.minConf);
        c.width = c.height = 0;
        if (paras){
          ocrPages++;
          if (scanned || paras.length){ lines = []; paras.forEach(p => ocrBlocks.push({ text: joinLines(stripOcrBullets(p.lines, opts), opts.dehyph), top: p.y / S, src:'Página ' + pn + ' (OCR)' })); }
        }
      } else {
        const ops = await page.getOperatorList();
        const S = 2.6, vp = page.getViewport({ scale:S });
        const regs = imageRegions(ops, vp).filter(r => r.w >= 60 && r.h >= 24 && !(r.w * r.h > vp.width * vp.height * 0.7));
        if (regs.length){
          const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext:g, viewport:vp }).promise;
          for (const r of regs){
            if (state.cancel) throw new Error('cancel');
            status(label + ': leyendo imagen en página ' + pn + '…');
            const pad = 4, x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
            const w = Math.min(c.width - x, r.w + pad * 2), h = Math.min(c.height - y, r.h + pad * 2);
            const crop = document.createElement('canvas'); crop.width = Math.round(w); crop.height = Math.round(h);
            crop.getContext('2d').drawImage(c, x, y, w, h, 0, 0, crop.width, crop.height);
            const cc = prepCanvas(crop, crop.width, crop.height);
            const paras = await ocrCanvas(cc, opts.minConf);
            cc.width = cc.height = 0;
            if (!paras || !paras.length) continue;
            // descartar si repite texto que ya existe en esa zona (texto sobre una imagen de fondo)
            const topPt = r.y / S, botPt = r.y2 / S;
            const near = lines.filter(l => l.top >= topPt - 4 && l.top <= botPt + 4).map(l => l.text).join(' ').toLowerCase();
            const words = paras.flatMap(p => p.lines.join(' ').toLowerCase().split(/\s+/)).filter(w => w.length > 2);
            const dup = words.length ? words.filter(w => near.includes(w)).length / words.length : 0;
            if (dup > 0.6) continue;
            ocrImgs++;
            paras.forEach(p => ocrBlocks.push({ text: joinLines(stripOcrBullets(p.lines, opts), opts.dehyph), top: topPt + 0.01, src:'Imagen en página ' + pn }));
          }
          c.width = c.height = 0;
        }
      }
    }
    pages.push({ lines, ocrBlocks, h:vp1.height });
    page.cleanup();
    onFrac && onFrac(pn / N);
    if (pn % 3 === 0) await tick();
  }
  // Encabezados, pies y números de página
  if (opts.ignoreHdr){
    const keyOf = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
    const counts = new Map();
    pages.forEach(pg => {
      const cand = new Set([...pg.lines.slice(0, 2), ...pg.lines.slice(-2)].map(l => keyOf(l.text)));
      cand.forEach(k => counts.set(k, (counts.get(k) || 0) + 1));
    });
    const thr = Math.max(3, Math.ceil(N * 0.5));
    let removed = 0;
    pages.forEach(pg => {
      const L = pg.lines.length;
      pg.lines = pg.lines.filter((l, i) => {
        const edge = (i < 2 && l.top < pg.h * 0.075) || (i >= L - 2 && l.top > pg.h * 0.915);
        if (!edge || l.text.length > 160) return true;
        if (PAGENUM_RE.test(l.text)){ removed++; return false; }
        if (N >= 3 && counts.get(keyOf(l.text)) >= thr){ removed++; return false; }
        return true;
      });
    });
    if (removed) warnings.push(label + ': se omitieron ' + removed + ' líneas de encabezado, pie o número de página.');
  }
  const blocks = [];
  pages.forEach((pg, i) => {
    const items = linesToParas(pg.lines, opts).map(p => ({ text:p.text, top:p.top, ocr:false }));
    pg.ocrBlocks.forEach(b => items.push({ text:b.text, top:b.top, ocr:true, src:b.src }));
    items.sort((a, b) => a.top - b.top);
    items.forEach(it => blocks.push({ text:it.text, page:i + 1, ocr:it.ocr, src:it.src }));
  });
  if (ocrPages) warnings.push(label + ': ' + ocrPages + ' página(s) leídas con OCR (escaneadas o sin texto). Revise los cambios marcados como OCR: pueden ser errores de lectura.');
  if (ocrImgs) warnings.push(label + ': ' + ocrImgs + ' imagen(es) con texto leídas con OCR.');
  await pdf.destroy();
  return { blocks, warnings, info:{ pages:N } };
}

/* ---------------- Tokens y comparación ---------------- */
const TOK_RE = /[\p{L}\p{N}]+(?:[.,'’´\-\/:][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;
const HAS_ALNUM = /[\p{L}\p{N}]/u;
function keyOf(t, opts){
  let k = t.replace(/[“”«»„‟″"]/g, '"').replace(/[‘’‚‛′´`]/g, "'").replace(/[‐‑‒–—―−]/g, '-');
  if (opts.ignoreCase) k = k.toLocaleLowerCase('es');
  return k;
}
function tokenize(blocks, opts){
  const toks = [];
  blocks.forEach((b, bi) => {
    let text = b.text;
    if (opts.ignoreNum && !b.ocr) text = text.replace(BULLET_RE, '');
    let lastEnd = 0, pendHead = '', first = true, m;
    TOK_RE.lastIndex = 0;
    while ((m = TOK_RE.exec(text))){
      const t = m[0], sp = m.index > lastEnd || first;
      lastEnd = m.index + t.length;
      const punct = !HAS_ALNUM.test(t);
      if (opts.ignorePunct && punct){
        const prev = toks[toks.length - 1];
        if (prev && prev.b === bi) prev.tail = (prev.tail || '') + (sp && !first ? ' ' : '') + t;
        else pendHead += t;
        first = false; continue;
      }
      toks.push({ t, k:keyOf(t, opts), b:bi, pg:b.page, ocr:!!b.ocr, sp:first ? toks.length > 0 : sp, punct, head:pendHead || undefined });
      pendHead = ''; first = false;
    }
  });
  return toks;
}
function diffTokens(A, B){
  const map = new Map(); let next = 0x100;
  const enc = arr => {
    const out = new Array(arr.length);
    for (let i = 0; i < arr.length; i++){
      let c = map.get(arr[i].k);
      if (c === undefined){
        if (next === 0xD800) next = 0xE000;
        if (next > 0xFFFD) throw new Error('Los documentos tienen demasiadas palabras distintas para compararlos de una sola vez.');
        c = String.fromCharCode(next++); map.set(arr[i].k, c);
      }
      out[i] = c;
    }
    return out.join('');
  };
  const sa = enc(A), sb = enc(B);
  const dmp = new diff_match_patch(); dmp.Diff_Timeout = 60;
  const d = dmp.diff_main(sa, sb, false);
  dmp.diff_cleanupSemantic(d);
  const ops = []; let ia = 0, ib = 0;
  for (const [op, txt] of d){
    const n = txt.length;
    if (op === 0){ ops.push({ op:0, a0:ia, a1:ia+n, b0:ib, b1:ib+n }); ia += n; ib += n; }
    else if (op === -1){ ops.push({ op:-1, a0:ia, a1:ia+n, b0:ib, b1:ib }); ia += n; }
    else { ops.push({ op:1, a0:ia, a1:ia, b0:ib, b1:ib+n }); ib += n; }
  }
  return ops;
}
const NUMWORD_RE = /^(?:cero|uno?|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|diecis[eé]is|diecisiete|dieciocho|diecinueve|veinte|veinti\p{L}+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|\p{L}*cientos?|\p{L}*cientas?|mil|millones|mill[oó]n|billones?|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|quint[oa]|sext[oa]|d[ií]as?|mes(?:es)?|años?|semanas?|horas?|porcentaje|%|\$)$/iu;
function buildChanges(ops, A, B){
  const changes = []; let i = 0;
  while (i < ops.length){
    if (ops[i].op === 0){ i++; continue; }
    const c = { a0:ops[i].a0, a1:ops[i].a1, b0:ops[i].b0, b1:ops[i].b1 };
    let j = i + 1;
    while (j < ops.length && ops[j].op !== 0){ c.a1 = Math.max(c.a1, ops[j].a1); c.b1 = Math.max(c.b1, ops[j].b1); j++; }
    const ta = A.slice(c.a0, c.a1), tb = B.slice(c.b0, c.b1);
    c.type = ta.length && tb.length ? 'mod' : ta.length ? 'del' : 'add';
    const all = ta.concat(tb);
    c.num = all.some(t => /\d/.test(t.t) || NUMWORD_RE.test(t.t));
    c.ocr = all.some(t => t.ocr);
    c.punct = all.every(t => t.punct);
    c.words = all.filter(t => !t.punct).length;
    c.pgA = ta.length ? ta[0].pg : (A[c.a0] || A[c.a0 - 1] || {}).pg;
    c.pgB = tb.length ? tb[0].pg : (B[c.b0] || B[c.b0 - 1] || {}).pg;
    c.id = changes.length;
    changes.push(c);
    i = j;
  }
  return changes;
}

/* ---------------- Render ---------------- */
function tokHtml(t, wrap){
  let s = esc((t.head || '') + t.t + (t.tail || ''));
  if (t.ocr) s = '<span class="ocr" title="Texto leído con OCR">' + s + '</span>';
  if (wrap) s = '<' + wrap + '>' + s + '</' + wrap + '>';
  return (t.sp ? ' ' : '') + s;
}
function plain(arr){ return arr.map((t, i) => (i && t.sp ? ' ' : '') + (t.head || '') + t.t + (t.tail || '')).join(''); }
function renderUnified(R){
  const { A, B, ops, changes } = R;
  const chAt = new Map(); changes.forEach(c => { chAt.set('a' + c.a0 + 'b' + c.b0, c); });
  let h = '<p>', curB = B.length ? B[0].b : 0, curPg = null, open = null;
  const pgMark = pg => { if (pg && pg !== curPg){ if (curPg !== null) h += '</p><div class="pg">Página ' + pg + ' del documento B</div><p>'; curPg = pg; } };
  const newPara = b => { if (b !== curB){ h += '</p><p>'; curB = b; } };
  for (const o of ops){
    if (o.op === 0){
      if (open){ h += '</span>'; open = null; }
      for (let i = o.b0; i < o.b1; i++){ const t = B[i]; pgMark(t.pg); newPara(t.b); h += tokHtml(t); }
      continue;
    }
    const c = chAt.get('a' + o.a0 + 'b' + o.b0);
    if (c && !open){ h += '<span class="chg" id="u' + c.id + '" data-c="' + c.id + '">'; open = c; }
    if (o.op === -1){
      let lastB = null;
      for (let i = o.a0; i < o.a1; i++){ const t = A[i]; if (lastB !== null && t.b !== lastB) h += '<br>'; lastB = t.b; h += tokHtml(t, 'del'); }
      h += ' ';
    } else {
      for (let i = o.b0; i < o.b1; i++){ const t = B[i]; pgMark(t.pg); newPara(t.b); h += tokHtml(t, 'ins'); }
    }
  }
  if (open) h += '</span>';
  return '<div class="legend"><span><del>texto eliminado</del> está en A y no en B</span><span><ins>texto agregado</ins> está en B y no en A</span><span><span class="ocr">texto leído con OCR</span></span></div><div class="doc" id="docU">' + h + '</p></div>';
}
function renderSide(R, side){
  const { ops, changes } = R; const T = side === 'a' ? R.A : R.B;
  const k0 = side === 'a' ? 'a0' : 'b0', k1 = side === 'a' ? 'a1' : 'b1', mark = side === 'a' ? 'del' : 'ins', skipOp = side === 'a' ? 1 : -1;
  const chAt = new Map(); changes.forEach(c => chAt.set(c[k0] + ':' + (side === 'a' ? c.b0 : c.a0), c));
  let h = '<p>', curB = T.length ? T[0].b : 0, curPg = null, open = null;
  for (const o of ops){
    if (o.op === 0){
      if (open){ h += '</span>'; open = null; }
    } else if (!open){
      const c = chAt.get(o[k0] + ':' + (side === 'a' ? o.b0 : o.a0));
      if (c){ h += '<span class="chg" id="' + side + c.id + '" data-c="' + c.id + '">'; open = c; if ((side === 'a' ? c.a1 - c.a0 : c.b1 - c.b0) === 0) h += ' <span class="gap" title="Aquí hay contenido en el otro documento"></span>'; }
    }
    if (o.op === skipOp) continue;
    for (let i = o[k0]; i < o[k1]; i++){
      const t = T[i];
      if (t.pg && t.pg !== curPg){ if (curPg !== null) h += '</p><div class="pg">Página ' + t.pg + '</div><p>'; curPg = t.pg; }
      if (t.b !== curB){ h += '</p><p>'; curB = t.b; }
      h += tokHtml(t, o.op === 0 ? null : mark);
    }
  }
  if (open) h += '</span>';
  return '<div class="doc" id="doc' + side.toUpperCase() + '">' + h + '</p></div>';
}
function renderExtract(){
  const col = (d) => '<div class="doc">' + (d.blocks.length ? d.blocks.map(b => b.ocr
    ? '<div class="blk o"><small>' + esc(b.src || 'OCR') + (b.page ? ' · pág. ' + b.page : '') + '</small>' + esc(b.text) + '</div>'
    : '<p class="blk">' + esc(b.text) + '</p>').join('') : '<p>No se extrajo texto.</p>') + '</div>';
  return '<div class="legend"><span>Así quedó el texto que se comparó. Use esta vista para confirmar que la lectura fue correcta.</span></div><div class="extract">' + col(state.docs.a) + col(state.docs.b) + '</div>';
}
function viewHead(){
  return '<div class="view-head"><div>A · referencia<b>' + esc(state.files.a.file.name) + '</b></div><div>B · a revisar<b>' + esc(state.files.b.file.name) + '</b></div></div>';
}
function renderView(){
  const R = state.result, v = $('#view');
  if (state.view === 'uni') v.innerHTML = viewHead() + renderUnified(R);
  else if (state.view === 'sbs') v.innerHTML = viewHead() + '<div class="legend"><span><del>eliminado</del> en A</span><span><ins>agregado</ins> en B</span><span><span class="gap"></span> contenido que solo está en el otro lado</span></div><div class="sbs">' + renderSide(R, 'a') + renderSide(R, 'b') + '</div>';
  else v.innerHTML = viewHead() + renderExtract();
  v.querySelectorAll('.chg').forEach(el => el.addEventListener('click', () => select(+el.dataset.c, false)));
  if (state.cur >= 0) highlight(state.cur, false);
}
function visibleChanges(){
  const f = state.filters;
  return state.result.changes.filter(c => (!f.has('num') || c.num) && (!f.has('noocr') || !c.ocr) && (!f.has('nopunct') || !c.punct));
}
function ctx(T, from, to){
  return esc(plain(T.slice(Math.max(0, from), Math.max(0, to))));
}
function cardHtml(c){
  const R = state.result;
  const ta = R.A.slice(c.a0, c.a1), tb = R.B.slice(c.b0, c.b1);
  const name = { add:'Agregado', del:'Eliminado', mod:'Modificado' }[c.type];
  const pg = [c.pgA ? 'A p. ' + c.pgA : '', c.pgB ? 'B p. ' + c.pgB : ''].filter(Boolean).join(' · ');
  const before = c.a0 > 0 ? ctx(R.A, c.a0 - 7, c.a0) : '', after = ctx(R.B, c.b1, c.b1 + 7);
  let body = '<span class="ctx">' + (before ? '…' + before + ' ' : '') + '</span>';
  if (ta.length) body += '<del>' + esc(plain(ta)) + '</del> ';
  if (tb.length) body += '<ins>' + esc(plain(tb)) + '</ins>';
  body += '<span class="ctx"> ' + after + (after ? '…' : '') + '</span>';
  return '<div class="card t-' + c.type + '" data-c="' + c.id + '" tabindex="0" role="button">' +
    '<div class="ch"><span><b>' + (c.id + 1) + '. ' + name + '</b>' + (c.num ? '<span class="tag num">Cifras o fechas</span>' : '') + (c.ocr ? '<span class="tag">OCR</span>' : '') + (c.punct ? '<span class="tag">Puntuación</span>' : '') + '</span><span>' + pg + '</span></div>' +
    '<div class="tx">' + body + '</div></div>';
}
function renderList(){
  const vis = visibleChanges(), el = $('#cards');
  $('#listTitle').textContent = 'Cambios (' + vis.length + (vis.length !== state.result.changes.length ? ' de ' + state.result.changes.length : '') + ')';
  if (!vis.length){ el.innerHTML = '<div class="empty-list">' + (state.result.changes.length ? 'Ningún cambio coincide con los filtros.' : 'No hay diferencias de contenido.') + '</div>'; return; }
  const LIM = 1500;
  el.innerHTML = vis.slice(0, LIM).map(cardHtml).join('') + (vis.length > LIM ? '<div class="empty-list">Se muestran los primeros ' + LIM + ' cambios. Use los filtros para acotar.</div>' : '');
  el.querySelectorAll('.card').forEach(cd => {
    cd.addEventListener('click', () => select(+cd.dataset.c, true));
    cd.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); select(+cd.dataset.c, true); } });
  });
}
function highlight(id, scroll){
  $$('.chg.cur').forEach(e => e.classList.remove('cur'));
  $$('.card.active').forEach(e => e.classList.remove('active'));
  const targets = ['u' + id, 'a' + id, 'b' + id].map(x => document.getElementById(x)).filter(Boolean);
  targets.forEach(t => t.classList.add('cur'));
  const card = document.querySelector('.card[data-c="' + id + '"]');
  if (card){ card.classList.add('active'); card.scrollIntoView({ block:'nearest' }); }
  if (scroll) targets.forEach(t => t.scrollIntoView({ block:'center', behavior:'smooth' }));
}
function select(id, scroll){ state.cur = id; highlight(id, scroll); }
function move(d){
  const vis = visibleChanges(); if (!vis.length) return;
  let i = vis.findIndex(c => c.id === state.cur);
  i = i < 0 ? (d > 0 ? 0 : vis.length - 1) : Math.max(0, Math.min(vis.length - 1, i + d));
  select(vis[i].id, true);
}
function renderResults(){
  const R = state.result, ch = R.changes;
  const nAdd = ch.filter(c => c.type === 'add').length, nDel = ch.filter(c => c.type === 'del').length, nMod = ch.filter(c => c.type === 'mod').length;
  const nNum = ch.filter(c => c.num).length, nOcr = ch.filter(c => c.ocr).length;
  const sim = R.A.length + R.B.length ? (200 * R.eq / (R.A.length + R.B.length)) : 100;
  const v = $('#verdict');
  v.className = 'verdict' + (ch.length ? '' : ' ok');
  const simTxt = sim.toFixed(2).replace('.', ',');
  v.innerHTML = '<div class="big" aria-hidden="true">' + (ch.length ? ch.length.toLocaleString('es-CO') : '✓') + '</div><div>' +
    (ch.length
      ? '<h2>' + (ch.length === 1 ? 'Se encontró 1 diferencia de contenido' : 'Se encontraron ' + ch.length.toLocaleString('es-CO') + ' diferencias de contenido') + '</h2><p>El documento B no coincide con el de referencia. Revise cada cambio antes de aprobarlo.</p>'
      : '<h2>El contenido de los dos documentos es idéntico</h2><p>No hay palabras agregadas, eliminadas ni modificadas con las opciones elegidas.</p>') +
    '<div class="stats"><span>Coincidencia <b>' + simTxt + ' %</b></span><span>Modificados <b>' + nMod + '</b></span><span>Agregados <b>' + nAdd + '</b></span><span>Eliminados <b>' + nDel + '</b></span><span>Con cifras o fechas <b>' + nNum + '</b></span>' + (nOcr ? '<span>Con texto OCR <b>' + nOcr + '</b></span>' : '') +
    '<span>Palabras A <b>' + R.A.filter(t => !t.punct).length.toLocaleString('es-CO') + '</b></span><span>Palabras B <b>' + R.B.filter(t => !t.punct).length.toLocaleString('es-CO') + '</b></span></div></div>';
  const warns = [].concat(state.docs.a.warnings, state.docs.b.warnings, R.warnings || []);
  $('#warnings').innerHTML = warns.length ? '<div class="warnbox"><b>Tenga en cuenta</b><ul>' + warns.map(w => '<li>' + esc(w) + '</li>').join('') + '</ul></div>' : '';
  state.cur = -1;
  renderList(); renderView();
  $('#results').classList.add('show');
}

/* ---------------- Informe descargable ---------------- */
function buildReport(){
  const R = state.result, ch = R.changes, now = new Date();
  const css = document.querySelector('style').textContent;
  const list = ch.map(cardHtml).join('') || '<p>No hay diferencias de contenido.</p>';
  return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Informe de comparación</title><style>' + css +
    ' body{padding:24px} .rep{max-width:1000px;margin:0 auto} .card{cursor:default}</style></head><body><div class="rep">' +
    '<h1 style="font-family:var(--display);color:var(--azul-formal);margin:0 0 4px">Informe de comparación de documentos</h1>' +
    '<p class="note">Generado el ' + now.toLocaleString('es-CO') + ' en el equipo del usuario, sin envío a servidores.</p>' +
    '<p><b>A · referencia:</b> ' + esc(state.files.a.file.name) + '<br><b>B · a revisar:</b> ' + esc(state.files.b.file.name) + '</p>' +
    '<div class="verdict' + (ch.length ? '' : ' ok') + '">' + $('#verdict').innerHTML + '</div>' + $('#warnings').innerHTML +
    '<h2 style="font-family:var(--display);color:var(--azul-formal);margin-top:28px">Detalle de cambios</h2>' + list +
    '<h2 style="font-family:var(--display);color:var(--azul-formal);margin-top:28px">Documento con marcas</h2><div class="view">' + renderUnified(R) + '</div>' +
    '</div></body></html>';
}
$('#dlReport').addEventListener('click', () => {
  const blob = new Blob([buildReport()], { type:'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'comparacion_' + state.files.b.file.name.replace(/\.[^.]+$/, '') + '.html';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
});
$('#print').addEventListener('click', () => window.print());

/* ---------------- Flujo principal ---------------- */
function readOpts(){
  return { ocr:$('#oOcr').checked, forceOcr:$('#oForce').checked, ignoreNum:$('#oNum').checked, ignoreHdr:$('#oHdr').checked,
    dehyph:$('#oHyph').checked, ignoreCase:$('#oCase').checked, ignorePunct:$('#oPunct').checked, minConf:+$('#oConf').value };
}
async function extract(side, opts, base, span){
  const { file, type } = state.files[side];
  const label = side === 'a' ? 'Documento A' : 'Documento B';
  step(label + ': leyendo “' + file.name + '” (' + TYPE_NAME[type] + ')');
  const buf = await file.arrayBuffer();
  let r;
  if (type === 'pdf') r = await extractPdf(buf, opts, label, f => setProg(base + span * f));
  else if (type === 'docx') r = await extractDocx(buf, opts, label);
  else if (type === 'doc') r = await extractDoc(buf, opts, label);
  else r = await extractRtf(buf);
  setProg(base + span);
  const words = r.blocks.reduce((s, b) => s + (b.text.match(/[\p{L}\p{N}]+/gu) || []).length, 0);
  step(label + ': ' + words.toLocaleString('es-CO') + ' palabras extraídas' + (r.info.pages ? ' de ' + r.info.pages + ' páginas' : '') + '.');
  if (!words) r.warnings.push(label + ': no se extrajo texto. Si es un documento escaneado, active la opción de OCR.');
  return r;
}
$('#run').addEventListener('click', async () => {
  if (state.running) return;
  state.running = true; state.cancel = false;
  $('#run').disabled = true; $('#cancel').hidden = false;
  $('#results').classList.remove('show');
  $('#steps').innerHTML = ''; setProg(0); $('#progress').classList.add('show');
  const opts = readOpts();
  try {
    state.docs.a = await extract('a', opts, 0, 0.45);
    state.docs.b = await extract('b', opts, 0.45, 0.45);
    status('Comparando palabra por palabra…'); await tick();
    const A = tokenize(state.docs.a.blocks, opts), B = tokenize(state.docs.b.blocks, opts);
    const t0 = performance.now();
    const ops = diffTokens(A, B);
    const changes = buildChanges(ops, A, B);
    const eq = ops.filter(o => o.op === 0).reduce((s, o) => s + (o.a1 - o.a0), 0);
    const warnings = [];
    if (state.ocrError) warnings.push('El OCR no pudo iniciarse en este entorno (' + (state.ocrError.message || state.ocrError) + '). El texto dentro de imágenes no se comparó. Abra la herramienta desde su dirección de GitHub Pages (https://…github.io/…) para usar el OCR.');
    if (performance.now() - t0 > 55000) warnings.push('Los documentos son muy distintos y la comparación se simplificó por tiempo; algunos cambios pueden agruparse en bloques grandes.');
    state.result = { A, B, ops, changes, eq, warnings, opts };
    setProg(1); status('Comparación terminada.');
    step('Comparación terminada: ' + changes.length + ' diferencia(s).');
    renderResults();
    setTimeout(() => $('#results').scrollIntoView({ behavior:'smooth', block:'start' }), 50);
  } catch (e){
    if (e && e.message === 'cancel'){ status('Proceso detenido.'); step('Se detuvo la comparación.', 'warn'); }
    else { console.error(e); status('No se pudo completar la comparación.'); step((e && e.message) || String(e), 'err'); }
  } finally {
    state.running = false; $('#cancel').hidden = true; refresh();
  }
});
$('#cancel').addEventListener('click', () => { state.cancel = true; status('Deteniendo…'); });
$$('.seg button').forEach(b => b.addEventListener('click', () => {
  $$('.seg button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
  state.view = b.dataset.view; renderView();
}));
$$('.chip').forEach(b => b.addEventListener('click', () => {
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  on ? state.filters.add(b.dataset.f) : state.filters.delete(b.dataset.f);
  renderList();
}));
$('#prevC').addEventListener('click', () => move(-1));
$('#nextC').addEventListener('click', () => move(1));
document.addEventListener('keydown', e => {
  if (!state.result || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'j') move(1); else if (e.key === 'k') move(-1);
});
// Logo oficial: si existe img/LogoLaOfrenda_Blanco.png se muestra en el encabezado
(function(){ const im = new Image(); im.alt = 'La Ofrenda®'; im.onload = () => $('#logoSlot').appendChild(im); im.src = 'img/LogoLaOfrenda_Blanco.png'; })();
refresh();
})();

