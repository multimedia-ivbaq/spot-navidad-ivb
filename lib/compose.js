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

// Fuente del marco vertical, para limpiar el mensaje que se muestra en la estación
function limpiarParaFuente(texto, fuente = marcos.vertical.fuente) {
  return Array.from(texto || '')
    .filter((ch) => ch === ' ' || fuente.charToGlyphIndex(ch) > 0)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function anchoLinea(t, s, fuente, espacio) {
  const palabras = t.split(' ');
  const sp = fuente.getAdvanceWidth(' ', s) * espacio;
  return palabras.reduce((a, p) => a + fuente.getAdvanceWidth(p, s), 0) + sp * (palabras.length - 1);
}

function acomodar(texto, caja, fuente) {
  const ancho = (t, s) => anchoLinea(t, s, fuente, caja.espacio || 1);
  const palabras = texto.split(' ');
  for (let size = caja.tamano_max; size >= caja.tamano_min; size -= 2) {
    const lineas = [];
    let actual = '';
    let ok = true;
    for (const p of palabras) {
      const prueba = actual ? actual + ' ' + p : p;
      if (ancho(prueba, size) <= caja.w) actual = prueba;
      else {
        if (!actual) { ok = false; break; }
        lineas.push(actual);
        actual = p;
        if (ancho(actual, size) > caja.w) { ok = false; break; }
      }
    }
    if (!ok) continue;
    if (actual) lineas.push(actual);
    if (lineas.length <= caja.max_lineas && lineas.length * size * 1.15 <= caja.h) return { size, lineas };
  }
  return null;
}

function svgMensaje(texto, marco) {
  const { cfg, fuente } = marco;
  const caja = cfg.texto;
  let limpio = limpiarParaFuente(texto, fuente);
  if (!limpio && caja && caja.predeterminado) limpio = limpiarParaFuente(caja.predeterminado, fuente);
  if (!caja || !limpio) return null;
  const res = acomodar(limpio, caja, fuente);
  if (!res) return null;
  const { size, lineas } = res;
  const interlineado = size * 1.15;
  const y0 = caja.y + (caja.h - lineas.length * interlineado) / 2 + size * 0.85;
  const espacio = caja.espacio || 1;
  const sp = fuente.getAdvanceWidth(' ', size) * espacio;
  const paths = [];
  lineas.forEach((l, i) => {
    let x = caja.x + (caja.w - anchoLinea(l, size, fuente, espacio)) / 2;
    for (const palabra of l.split(' ')) {
      paths.push(fuente.getPath(palabra, x, y0 + i * interlineado, size).toPathData(2));
      x += fuente.getAdvanceWidth(palabra, size) + sp;
    }
  });
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cfg.ancho}" height="${cfg.alto}">` +
      paths.map((d) => `<path d="${d}" fill="${caja.color}"/>`).join('') +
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
