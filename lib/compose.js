// Composición: foto (recortada a la ventana) + marco PNG + mensaje de la familia.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const opentype = require('opentype.js');

const ASSETS = path.join(__dirname, '..', 'assets');
let cfg, marcoBuf, fuente;

function cargar() {
  cfg = JSON.parse(fs.readFileSync(path.join(ASSETS, 'marco.json'), 'utf8'));
  marcoBuf = fs.readFileSync(path.join(ASSETS, 'marco.png'));
  const ttf = fs.readFileSync(path.join(ASSETS, 'mensaje.ttf'));
  fuente = opentype.parse(ttf.buffer.slice(ttf.byteOffset, ttf.byteOffset + ttf.byteLength));
}
cargar();

// Quita caracteres que la tipografía no tiene (emojis, símbolos raros).
function limpiarParaFuente(texto) {
  return Array.from(texto || '')
    .filter((ch) => ch === ' ' || fuente.charToGlyphIndex(ch) > 0)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function anchoTexto(t, size) {
  return fuente.getAdvanceWidth(t, size);
}

// Reparte el texto en máximo N líneas que quepan en el ancho; reduce el tamaño si hace falta.
function acomodar(texto, caja) {
  const palabras = texto.split(' ');
  for (let size = caja.tamano_max; size >= caja.tamano_min; size -= 2) {
    const lineas = [];
    let actual = '';
    let ok = true;
    for (const p of palabras) {
      const prueba = actual ? actual + ' ' + p : p;
      if (anchoTexto(prueba, size) <= caja.w) actual = prueba;
      else {
        if (!actual) { ok = false; break; }
        lineas.push(actual);
        actual = p;
        if (anchoTexto(actual, size) > caja.w) { ok = false; break; }
      }
    }
    if (!ok) continue;
    if (actual) lineas.push(actual);
    const alto = lineas.length * size * 1.15;
    if (lineas.length <= caja.max_lineas && alto <= caja.h) return { size, lineas };
  }
  return null;
}

function svgMensaje(texto) {
  const caja = cfg.texto;
  const limpio = limpiarParaFuente(texto);
  if (!caja || !limpio) return null;
  const res = acomodar(limpio, caja);
  if (!res) return null;
  const { size, lineas } = res;
  const interlineado = size * 1.15;
  const altoTotal = lineas.length * interlineado;
  let y0 = caja.y + (caja.h - altoTotal) / 2 + size * 0.85;
  const paths = lineas.map((l, i) => {
    const w = anchoTexto(l, size);
    const x = caja.x + (caja.w - w) / 2;
    return fuente.getPath(l, x, y0 + i * interlineado, size).toPathData(2);
  });
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cfg.ancho}" height="${cfg.alto}">` +
      paths.map((d) => `<path d="${d}" fill="${caja.color}"/>`).join('') +
      `</svg>`
  );
}

async function componer(fotoBuf, mensaje) {
  const f = cfg.foto || { x: 0, y: 0, w: cfg.ancho, h: cfg.alto };
  const foto = await sharp(fotoBuf)
    .rotate() // respeta la orientación EXIF
    .resize(f.w, f.h, { fit: 'cover', position: 'centre' })
    .toBuffer();
  const capas = [
    { input: foto, left: f.x, top: f.y },
    { input: marcoBuf, left: 0, top: 0 },
  ];
  const svg = svgMensaje(mensaje);
  if (svg) capas.push({ input: svg, left: 0, top: 0 });
  const imagen = await sharp({
    create: { width: cfg.ancho, height: cfg.alto, channels: 3, background: '#ffffff' },
  })
    .composite(capas)
    .jpeg({ quality: cfg.calidad_jpg || 90, mozjpeg: true })
    .toBuffer();
  const miniatura = await sharp(imagen).resize(480).jpeg({ quality: 78 }).toBuffer();
  return { imagen, miniatura };
}

module.exports = { componer, limpiarParaFuente, recargar: cargar };
