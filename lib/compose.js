// Composición: foto (recortada a la ventana) + marco PNG + mensaje de la familia.
// Hay dos marcos: assets/marcos/vertical (4:5) y assets/marcos/horizontal (5:4).
// Se elige solo según la orientación de la foto que exporta Lightroom.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const opentype = require('opentype.js');

const ASSETS = path.join(__dirname, '..', 'assets');
const fuentes = {};
let marcos = {};
// El servidor gratuito es lento: se trabaja a 2/3 del tamaño del diseño (1600x2000 / 2000x1600).
const ESCALA = parseFloat(process.env.ESCALA_SALIDA || '0.6667');

function cargarFuente(nombre) {
  if (!fuentes[nombre]) {
    const ttf = fs.readFileSync(path.join(ASSETS, nombre));
    fuentes[nombre] = opentype.parse(ttf.buffer.slice(ttf.byteOffset, ttf.byteOffset + ttf.byteLength));
  }
  return fuentes[nombre];
}

function escalar(cfg, k) {
  const r = (v) => Math.round(v * k);
  const out = JSON.parse(JSON.stringify(cfg));
  out.ancho = r(cfg.ancho); out.alto = r(cfg.alto);
  if (cfg.foto) for (const c of ['x', 'y', 'w', 'h']) out.foto[c] = r(cfg.foto[c]);
  if (cfg.texto) for (const c of ['x', 'y', 'w', 'h', 'tamano_max', 'tamano_min']) out.texto[c] = r(cfg.texto[c]);
  return out;
}

function cargarMarco(dir) {
  const original = JSON.parse(fs.readFileSync(path.join(dir, 'marco.json'), 'utf8'));
  const jpg = path.join(dir, 'marco.jpg');
  const png = path.join(dir, 'marco.png');
  const esJpg = !fs.existsSync(png) && fs.existsSync(jpg); // marco opaco: la foto va en la ventana, encima del marco
  const k = original.ancho > 1800 ? ESCALA : 1;
  return {
    cfg: escalar(original, k),
    archivo: esJpg ? jpg : png,
    imagen: null, // se prepara al primer uso (ya escalada)
    opaco: esJpg,
    fuente: cargarFuente((original.texto && original.texto.fuente) || 'mensaje.ttf'),
  };
}

async function imagenMarco(m) {
  if (!m.imagen) {
    let s = sharp(m.archivo).resize(m.cfg.ancho, m.cfg.alto);
    m.imagen = await (m.opaco ? s.jpeg({ quality: 92 }) : s.png()).toBuffer();
  }
  return m.imagen;
}

function cargar() {
  marcos = {};
  for (const o of ['vertical', 'horizontal']) {
    const dir = path.join(ASSETS, 'marcos', o);
    if (fs.existsSync(path.join(dir, 'marco.json'))) marcos[o] = cargarMarco(dir);
  }
  // compatibilidad: marco único en assets/
  if (!marcos.vertical && fs.existsSync(path.join(ASSETS, 'marco.json'))) marcos.vertical = cargarMarco(ASSETS);
  if (!marcos.horizontal) marcos.horizontal = marcos.vertical;
  if (!marcos.vertical) marcos.vertical = marcos.horizontal;
}
cargar();

// ---------- Texto con emojis ----------
// Las letras salen de la tipografía; los emojis se dibujan con las imágenes de Twemoji.
const DIR_EMOJI = path.dirname(require.resolve('@twemoji/svg/1f384.svg'));
const segmentador = new Intl.Segmenter('es', { granularity: 'grapheme' });
const cacheEmoji = new Map();
const ES_EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function archivoEmoji(g) {
  if (cacheEmoji.has(g)) return cacheEmoji.get(g);
  const cps = Array.from(g).map((c) => c.codePointAt(0).toString(16));
  const intentos = [cps.join('-'), cps.filter((c) => c !== 'fe0f').join('-')];
  let datos = null;
  for (const n of intentos) {
    const f = path.join(DIR_EMOJI, n + '.svg');
    if (fs.existsSync(f)) { datos = 'data:image/svg+xml;base64,' + fs.readFileSync(f).toString('base64'); break; }
  }
  cacheEmoji.set(g, datos);
  return datos;
}

// Convierte el texto en palabras; cada palabra es una lista de piezas de texto o emoji.
function piezas(texto, fuente) {
  const palabras = [];
  let actual = [];
  const cerrar = () => { if (actual.length) palabras.push(actual); actual = []; };
  for (const { segment: g } of segmentador.segment(String(texto || ''))) {
    if (/^\s+$/.test(g)) { cerrar(); continue; }
    if (ES_EMOJI.test(g)) {
      const datos = archivoEmoji(g);
      if (datos) actual.push({ emoji: datos, g });
      continue;
    }
    if (Array.from(g).every((c) => fuente.charToGlyphIndex(c) > 0)) {
      const ult = actual[actual.length - 1];
      if (ult && ult.t !== undefined) ult.t += g; else actual.push({ t: g });
    }
  }
  cerrar();
  return palabras;
}

const textoPalabra = (w) => w.map((p) => (p.t !== undefined ? p.t : p.g)).join('');
const anchoPieza = (p, size, fuente) => (p.t !== undefined ? fuente.getAdvanceWidth(p.t, size) : size * 1.05);
const anchoPalabra = (w, size, fuente) => w.reduce((a, p) => a + anchoPieza(p, size, fuente), 0);
function anchoLinea(linea, size, fuente, espacio) {
  const sp = fuente.getAdvanceWidth(' ', size) * espacio;
  return linea.reduce((a, w) => a + anchoPalabra(w, size, fuente), 0) + sp * (linea.length - 1);
}

// Fuente del marco vertical, para mostrar en la estación lo que saldrá en la foto
function limpiarParaFuente(texto, fuente = marcos.vertical.fuente) {
  return piezas(texto, fuente).map(textoPalabra).join(' ');
}

function acomodar(palabras, caja, fuente) {
  const esp = caja.espacio || 1;
  for (let size = caja.tamano_max; size >= caja.tamano_min; size -= 2) {
    const lineas = [];
    let actual = [];
    let ok = true;
    for (const w of palabras) {
      const prueba = [...actual, w];
      if (anchoLinea(prueba, size, fuente, esp) <= caja.w) actual = prueba;
      else {
        if (!actual.length) { ok = false; break; }
        lineas.push(actual);
        actual = [w];
        if (anchoLinea(actual, size, fuente, esp) > caja.w) { ok = false; break; }
      }
    }
    if (!ok) continue;
    if (actual.length) lineas.push(actual);
    if (lineas.length <= caja.max_lineas && lineas.length * size * 1.15 <= caja.h) return { size, lineas };
  }
  return null;
}

function svgMensaje(texto, marco) {
  const { cfg, fuente } = marco;
  const caja = cfg.texto;
  if (!caja) return null;
  let palabras = piezas(texto, fuente);
  if (!palabras.length && caja.predeterminado) palabras = piezas(caja.predeterminado, fuente);
  if (!palabras.length) return null;
  const res = acomodar(palabras, caja, fuente);
  if (!res) return null;
  const { size, lineas } = res;
  const esp = caja.espacio || 1;
  const sp = fuente.getAdvanceWidth(' ', size) * esp;
  const interlineado = size * 1.15;
  const y0 = caja.y + (caja.h - lineas.length * interlineado) / 2 + size * 0.85;
  const partes = [];
  lineas.forEach((linea, i) => {
    const base = y0 + i * interlineado;
    let x = caja.x + (caja.w - anchoLinea(linea, size, fuente, esp)) / 2;
    linea.forEach((w) => {
      for (const p of w) {
        if (p.t !== undefined) {
          partes.push(`<path d="${fuente.getPath(p.t, x, base, size).toPathData(2)}" fill="${caja.color}"/>`);
        } else {
          const e = size * 0.92;
          partes.push(`<image href="${p.emoji}" x="${(x + size * 0.06).toFixed(1)}" y="${(base - e * 0.86).toFixed(1)}" width="${e.toFixed(1)}" height="${e.toFixed(1)}"/>`);
        }
        x += anchoPieza(p, size, fuente);
      }
      x += sp;
    });
  });
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${cfg.ancho}" height="${cfg.alto}">` +
      partes.join('') +
      `</svg>`
  );
}

async function componer(fotoBuf, mensaje) {
  const meta = await sharp(fotoBuf).metadata();
  const girada = (meta.orientation || 1) >= 5;
  const horizontal = girada ? meta.height > meta.width : meta.width > meta.height;
  const marco = horizontal ? marcos.horizontal : marcos.vertical;
  const { cfg } = marco;
  const f = cfg.foto || { x: 0, y: 0, w: cfg.ancho, h: cfg.alto };
  const foto = await sharp(fotoBuf).rotate().resize(f.w, f.h, { fit: 'cover', position: 'centre' }).toBuffer();
  const capas = marco.opaco
    ? [{ input: await imagenMarco(marco), left: 0, top: 0 }, { input: foto, left: f.x, top: f.y }]
    : [{ input: foto, left: f.x, top: f.y }, { input: await imagenMarco(marco), left: 0, top: 0 }];
  const svg = svgMensaje(mensaje, marco);
  if (svg) capas.push({ input: svg, left: 0, top: 0 });
  const imagen = await sharp({ create: { width: cfg.ancho, height: cfg.alto, channels: 3, background: '#000000' } })
    .composite(capas)
    .jpeg({ quality: cfg.calidad_jpg || 88 })
    .toBuffer();
  const miniatura = await sharp(imagen).resize(horizontal ? 600 : 480).jpeg({ quality: 78 }).toBuffer();
  return { imagen, miniatura };
}

// Marco importado (guardado en la base de datos): reemplaza al de los archivos
function usarMarco(orientaciones, png, original) {
  const k = original.ancho > 1800 ? ESCALA : 1;
  const m = {
    cfg: escalar(original, k),
    archivo: png,
    imagen: null,
    opaco: false,
    fuente: cargarFuente((original.texto && original.texto.fuente) || 'mensaje.ttf'),
  };
  for (const o of orientaciones) marcos[o] = m;
}

// Texto que realmente saldrá en la foto (para la vista previa de la estación)
function textoEnFoto(mensaje) {
  const m = marcos.vertical;
  const limpio = limpiarParaFuente(mensaje, m.fuente);
  return limpio || (m.cfg.texto && m.cfg.texto.predeterminado ? limpiarParaFuente(m.cfg.texto.predeterminado, m.fuente) : '');
}

module.exports = { componer, limpiarParaFuente: (t) => limpiarParaFuente(t), textoEnFoto, usarMarco, recargar: cargar };
