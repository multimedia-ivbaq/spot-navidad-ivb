// Importa un marco desde una URL (p. ej. una exportación PNG de Canva):
// 1) lo lleva a 2400x3000, 2) convierte el recuadro de cuadritos gris/blanco (o la zona ya transparente)
// en transparencia real, 3) encuentra la caja clara del mensaje, 4) devuelve PNG + configuración.
const sharp = require('sharp');

const ANCHO = 2400;
const ALTO = 3000;
const PREDETERMINADO = 'Jesús es la razón de la Navidad';

function rangoMayor(cuentas, umbral) {
  // devuelve el tramo continuo más largo donde cuentas[i] >= umbral
  let mejor = null, ini = -1;
  for (let i = 0; i <= cuentas.length; i++) {
    const ok = i < cuentas.length && cuentas[i] >= umbral;
    if (ok && ini < 0) ini = i;
    if (!ok && ini >= 0) {
      if (!mejor || i - ini > mejor[1] - mejor[0]) mejor = [ini, i];
      ini = -1;
    }
  }
  return mejor;
}

async function importarMarco(buffer) {
  const { data, info } = await sharp(buffer)
    .resize(ANCHO, ALTO, { fit: 'cover', position: 'centre' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, px = data;

  // --- ventana de la foto: cuadritos (blanco / gris claro) o zona ya transparente
  const esVentana = new Uint8Array(W * H);
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2], a = px[p + 3];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    const cuadrito = mn >= 175 && mx - mn <= 30; // blanco o gris claro, sin color
    if (a < 128 || cuadrito) esVentana[i] = 1;
  }
  const filas = new Array(H).fill(0), cols = new Array(W).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (esVentana[y * W + x]) { filas[y]++; cols[x]++; }
  const rf = rangoMayor(filas, W * 0.35);
  if (!rf) throw new Error('No encontré el recuadro de la foto (cuadritos o zona transparente).');
  const cols2 = new Array(W).fill(0);
  for (let y = rf[0]; y < rf[1]; y++) for (let x = 0; x < W; x++) if (esVentana[y * W + x]) cols2[x]++;
  const rc = rangoMayor(cols2, (rf[1] - rf[0]) * 0.6);
  if (!rc) throw new Error('No encontré el recuadro de la foto.');
  // amplía cada borde mientras la fila/columna siga siendo de cuadritos (o su borde suavizado)
  let x0 = rc[0], x1 = rc[1] - 1, y0r = rf[0], y1 = rf[1] - 1;
  // para ampliar se usa un criterio más suave: claro y sin color (el filete dorado sí tiene color)
  const suave = (i) => {
    const p = i * 4, r = px[p], g = px[p + 1], b = px[p + 2];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    return px[p + 3] < 128 || (mn >= 140 && mx - mn <= 70) ? 1 : 0;
  };
  const fraccionCol = (x) => { let n = 0; for (let y = y0r; y <= y1; y++) n += suave(y * W + x); return n / (y1 - y0r + 1); };
  const fraccionFila = (y) => { let n = 0; for (let x = x0; x <= x1; x++) n += suave(y * W + x); return n / (x1 - x0 + 1); };
  while (x0 > 0 && fraccionCol(x0 - 1) > 0.5) x0--;
  while (x1 < W - 1 && fraccionCol(x1 + 1) > 0.5) x1++;
  while (y0r > 0 && fraccionFila(y0r - 1) > 0.5) y0r--;
  while (y1 < H - 1 && fraccionFila(y1 + 1) > 0.5) y1++;
  const pad = 2; // se come el último píxel suavizado
  const foto = { x: x0 - pad, y: y0r - pad, w: x1 - x0 + 1 + 2 * pad, h: y1 - y0r + 1 + 2 * pad };
  for (let y = foto.y; y < foto.y + foto.h; y++)
    for (let x = foto.x; x < foto.x + foto.w; x++) px[(y * W + x) * 4 + 3] = 0;

  // --- caja del mensaje: zona clara poco saturada debajo de la foto
  const y0 = foto.y + foto.h + 10;
  const filasT = new Array(H).fill(0);
  const claro = (p) => {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    return px[p + 3] > 200 && mn > 185 && mx - mn < 40;
  };
  for (let y = y0; y < H; y++) for (let x = 0; x < W; x++) if (claro((y * W + x) * 4)) filasT[y]++;
  let texto;
  const rt = rangoMayor(filasT, W * 0.2);
  if (rt) {
    const colsT = new Array(W).fill(0);
    for (let y = rt[0]; y < rt[1]; y++) for (let x = 0; x < W; x++) if (claro((y * W + x) * 4)) colsT[x]++;
    const ct = rangoMayor(colsT, (rt[1] - rt[0]) * 0.5);
    const bx = ct ? ct[0] : Math.round(W * 0.2), bw = ct ? ct[1] - ct[0] : Math.round(W * 0.6);
    const bh = rt[1] - rt[0];
    const mx = Math.round(bw * 0.07), my = Math.round(bh * 0.10);
    texto = { x: bx + mx, y: rt[0] + my, w: bw - 2 * mx, h: bh - 2 * my };
  } else {
    texto = { x: Math.round(W * 0.15), y: y0 + Math.round((H - y0) * 0.15), w: Math.round(W * 0.7), h: Math.round((H - y0) * 0.7) };
  }

  const cfg = {
    nombre: 'importado',
    ancho: W,
    alto: H,
    foto,
    texto: {
      ...texto,
      tamano_max: Math.round(texto.h * 0.62),
      tamano_min: Math.round((texto.h / 2 / 1.15) * 0.55),
      color: '#0E4D2C',
      max_lineas: 2,
      fuente: 'mensaje-greatvibes.ttf',
      espacio: 1.9,
      predeterminado: PREDETERMINADO,
    },
    calidad_jpg: 88,
  };
  const png = await sharp(px, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 8 }).toBuffer();
  return { png, cfg };
}

module.exports = { importarMarco };
