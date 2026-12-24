const path = require('path');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { q, migrar } = require('./lib/db');
const { componer, textoEnFoto, usarMarco } = require('./lib/compose');
const { importarMarco } = require('./lib/importar');
const { revisarPendientes, pendientes, marcarEnviado, smtpListo, MODO } = require('./lib/mail');
const AUT = require('./lib/autorizacion');

const PORT = process.env.PORT || 3000;
const CLAVE = process.env.CLAVE_ESTACION || '';
const BASE_URL = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const EXPIRA_MIN = parseInt(process.env.FAMILIA_ACTIVA_MIN || '5', 10);
const MAX_MENSAJE = 50;

if (!CLAVE) console.warn('⚠️  Falta CLAVE_ESTACION: la estación queda sin protección (solo para pruebas locales).');

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');

// ---------- utilidades ----------
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para evitar confusiones
const tokenFamilia = () => Array.from({ length: 10 }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join('');
const tokenFoto = () => crypto.randomBytes(12).toString('base64url');
const correoValido = (c) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(c);
const PALABRAS = ['hp', 'hijueputa', 'malparido', 'gonorrea', 'marica', 'puta', 'puto', 'mierda', 'verga', 'culo', 'pendejo', 'coño', 'carajo', 'perra', 'idiota', 'estupido', 'estúpido'];
function sospechoso(texto) {
  const t = ' ' + texto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zñ0-9]+/g, ' ') + ' ';
  return PALABRAS.some((p) => t.includes(' ' + p.normalize('NFD').replace(/[\u0300-\u036f]/g, '') + ' '));
}
function extraerToken(leido) {
  const t = String(leido || '').toUpperCase().replace(/[^A-Z0-9]/g, ' ');
  const m = t.match(new RegExp(`[${ALFABETO}]{10}`, 'g'));
  return m ? m[m.length - 1] : null;
}

// límite suave de registros (la red de la iglesia comparte IP, por eso es alto)
const registrosPorIp = new Map();
function limitar(ip) {
  const ahora = Date.now();
  const lista = (registrosPorIp.get(ip) || []).filter((t) => ahora - t < 10 * 60 * 1000);
  lista.push(ahora);
  registrosPorIp.set(ip, lista);
  return lista.length > 400;
}

function requiereClave(req, res, next) {
  if (!CLAVE) return next();
  const c = req.get('x-clave') || String(req.query.clave || '');
  const ok = c.length === CLAVE.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(CLAVE));
  if (!ok) return res.status(401).json({ error: 'clave' });
  next();
}

async function getEstado(clave) {
  const { rows } = await q('SELECT valor FROM estado WHERE clave=$1', [clave]);
  return rows[0] ? rows[0].valor : null;
}
async function setEstado(clave, valor) {
  await q('INSERT INTO estado(clave, valor) VALUES($1,$2) ON CONFLICT(clave) DO UPDATE SET valor=EXCLUDED.valor', [clave, valor]);
}

// Familia activa: expira tras EXPIRA_MIN minutos sin actividad (escaneo o foto), para no mezclar familias.
async function familiaActiva() {
  const id = await getEstado('activa');
  const desde = parseInt((await getEstado('activa_actividad')) || '0', 10);
  if (!id) return null;
  if (Date.now() - desde > EXPIRA_MIN * 60 * 1000) {
    await setEstado('activa', '');
    return null;
  }
  const { rows } = await q(
    `SELECT f.id, f.token, f.nombre, f.mensaje, f.acepta_redes, f.creada,
            (SELECT COUNT(*)::int FROM fotos p WHERE p.familia_id=f.id) AS fotos
       FROM familias f WHERE f.id=$1`,
    [id]
  );
  return rows[0] || null;
}
async function tocarActividad() {
  await setEstado('activa_actividad', String(Date.now()));
}

let ultimaFotoSinFamilia = 0;
let ultimoContactoCorreoAcer = 0;

// ---------- páginas ----------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '5m' }));
app.get('/f/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'familia.html')));
app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------- API pública ----------
app.get('/api/autorizacion', (req, res) => res.json({ version: AUT.VERSION, tratamiento: AUT.TRATAMIENTO, redes: AUT.REDES }));

app.post('/api/registro', express.json({ limit: '10kb' }), async (req, res) => {
  try {
    if (limitar(req.ip)) return res.status(429).json({ error: 'Demasiados registros, intenta en unos minutos.' });
    const nombre = String(req.body.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const correo = String(req.body.correo || '').trim().toLowerCase().slice(0, 160);
    const mensaje = String(req.body.mensaje || '').trim().replace(/\s+/g, ' ');
    const aceptaT = req.body.acepta_tratamiento === true;
    const aceptaR = req.body.acepta_redes === true;
    if (nombre.length < 3) return res.status(400).json({ error: 'Escribe el nombre de quien autoriza.' });
    if (!correoValido(correo)) return res.status(400).json({ error: 'Revisa el correo electrónico.' });
    if (Array.from(mensaje).length > MAX_MENSAJE) return res.status(400).json({ error: `El mensaje puede tener máximo ${MAX_MENSAJE} caracteres.` });
    if (!aceptaT) return res.status(400).json({ error: 'Para recibir tu foto debes aceptar la autorización.' });
    const texto = AUT.TRATAMIENTO + (aceptaR ? ' ' + AUT.REDES : '');
    let token;
    for (let i = 0; i < 5; i++) {
      token = tokenFamilia();
      try {
        await q(
          `INSERT INTO familias(token,nombre,correo,mensaje,acepta_tratamiento,acepta_redes,version_autorizacion,texto_autorizacion,ip,agente)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [token, nombre, correo, mensaje, aceptaT, aceptaR, AUT.VERSION, texto, req.ip, String(req.get('user-agent') || '').slice(0, 300)]
        );
        break;
      } catch (e) {
        if (e.code !== '23505' || i === 4) throw e;
      }
    }
    res.json({ token });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No pudimos registrarte, intenta de nuevo.' });
  }
});

app.get('/api/f/:token', async (req, res) => {
  const token = String(req.params.token).toUpperCase();
  const { rows } = await q('SELECT id, nombre, mensaje FROM familias WHERE token=$1', [token]);
  if (!rows[0]) return res.status(404).json({ error: 'no_existe' });
  const fotos = await q('SELECT token, creada FROM fotos WHERE familia_id=$1 ORDER BY id', [rows[0].id]);
  const qr = await QRCode.toString(token, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.set('Cache-Control', 'no-store');
  res.json({
    nombre: rows[0].nombre.split(' ')[0],
    qr,
    codigo: token,
    fotos: fotos.rows.map((f, i) => ({
      url: `/p/${f.token}.jpg`,
      mini: `/p/${f.token}.jpg?mini=1`,
      descargar: `/p/${f.token}.jpg?dl=${i + 1}`,
    })),
  });
});

app.get('/p/:token.jpg', async (req, res) => {
  const campo = req.query.mini ? 'miniatura' : 'imagen';
  const { rows } = await q(`SELECT ${campo} AS img FROM fotos WHERE token=$1`, [req.params.token]);
  if (!rows[0]) return res.status(404).send('No encontrada');
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  if (req.query.dl) res.set('Content-Disposition', `attachment; filename="Navidad-IVB-2026-${parseInt(req.query.dl, 10) || 1}.jpg"`);
  res.send(rows[0].img);
});

// ---------- API de la estación (con clave) ----------
const est = express.Router();
est.use(requiereClave);

est.get('/estado', async (req, res) => {
  const activa = await familiaActiva();
  const recientes = await q(
    `SELECT p.token, p.creada, f.nombre FROM fotos p LEFT JOIN familias f ON f.id=p.familia_id ORDER BY p.id DESC LIMIT 8`
  );
  const totales = await q(`SELECT (SELECT COUNT(*) FROM familias)::int AS familias, (SELECT COUNT(*) FROM fotos)::int AS fotos`);
  res.set('Cache-Control', 'no-store');
  res.json({
    activa: activa && {
      ...activa,
      mensaje_en_foto: textoEnFoto(activa.mensaje),
      alerta_mensaje: sospechoso(activa.mensaje),
    },
    expira_min: EXPIRA_MIN,
    foto_sin_familia: Date.now() - ultimaFotoSinFamilia < 15000,
    recientes: recientes.rows.map((r) => ({ mini: `/p/${r.token}.jpg?mini=1`, token: r.token, nombre: r.nombre, creada: r.creada })),
    totales: totales.rows[0],
    correo_configurado: MODO === 'estacion' ? Date.now() - ultimoContactoCorreoAcer < 90000 : smtpListo,
    correo_modo: MODO,
  });
});

est.post('/activar', express.json(), async (req, res) => {
  let fila;
  if (req.body.id) {
    fila = (await q('SELECT id, nombre FROM familias WHERE id=$1', [req.body.id])).rows[0];
  } else {
    const token = extraerToken(req.body.leido);
    if (!token) return res.status(400).json({ error: 'No reconocí ese código.' });
    fila = (await q('SELECT id, nombre FROM familias WHERE token=$1', [token])).rows[0];
  }
  if (!fila) return res.status(404).json({ error: 'Ese QR no está registrado.' });
  await setEstado('activa', String(fila.id));
  await tocarActividad();
  res.json({ ok: true, nombre: fila.nombre });
});

est.post('/terminar', async (req, res) => {
  await setEstado('activa', '');
  res.json({ ok: true });
});

est.post('/mensaje', express.json(), async (req, res) => {
  const activa = await familiaActiva();
  if (!activa) return res.status(409).json({ error: 'No hay familia activa.' });
  const mensaje = String(req.body.mensaje || '').trim().replace(/\s+/g, ' ');
  if (Array.from(mensaje).length > MAX_MENSAJE) return res.status(400).json({ error: `Máximo ${MAX_MENSAJE} caracteres.` });
  await q('UPDATE familias SET mensaje=$1 WHERE id=$2', [mensaje, activa.id]);
  await tocarActividad();
  res.json({ ok: true });
});

est.get('/familias', async (req, res) => {
  const b = String(req.query.buscar || '').trim();
  const { rows } = await q(
    `SELECT f.id, f.nombre, f.correo, f.creada, (SELECT COUNT(*)::int FROM fotos p WHERE p.familia_id=f.id) AS fotos
       FROM familias f
      WHERE $1 = '' OR f.nombre ILIKE '%' || $1 || '%' OR f.correo ILIKE '%' || $1 || '%'
      ORDER BY f.id DESC LIMIT 25`,
    [b]
  );
  res.json(rows.map((r) => ({ ...r, correo: r.correo.replace(/^(.{2}).*(@.*)$/, '$1…$2') })));
});

est.post('/foto', express.raw({ type: ['image/jpeg', 'image/jpg', 'application/octet-stream'], limit: '60mb' }), async (req, res) => {
  try {
    if (!req.body || !req.body.length) return res.status(400).json({ error: 'Foto vacía' });
    const activa = await familiaActiva();
    if (!activa) {
      ultimaFotoSinFamilia = Date.now();
      return res.status(409).json({ error: 'sin_familia' });
    }
    const { imagen, miniatura } = await componer(req.body, activa.mensaje);
    const token = tokenFoto();
    await q('INSERT INTO fotos(token, familia_id, imagen, miniatura) VALUES($1,$2,$3,$4)', [token, activa.id, imagen, miniatura]);
    await tocarActividad();
    res.json({ ok: true, familia: activa.nombre, foto: `/p/${token}.jpg` });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo procesar la foto: ' + e.message });
  }
});

est.delete('/foto/:token', async (req, res) => {
  const r = await q('DELETE FROM fotos WHERE token=$1 RETURNING familia_id', [req.params.token]);
  if (r.rows[0]) await q(`UPDATE familias SET fotos_enviadas_correo = LEAST(fotos_enviadas_correo, (SELECT COUNT(*) FROM fotos WHERE familia_id=$1)) WHERE id=$1`, [r.rows[0].familia_id]);
  res.json({ ok: r.rowCount > 0 });
});

// Vista previa del marco con un mensaje de ejemplo (para ajustar el diseño)
est.post('/vista-previa', express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '60mb' }), async (req, res) => {
  const { imagen } = await componer(req.body, String(req.query.mensaje || ''));
  res.set('Content-Type', 'image/jpeg').send(imagen);
});

// Cola de correos para el subidor de la Acer (Render gratis bloquea SMTP)
est.get('/correos-pendientes', async (req, res) => {
  ultimoContactoCorreoAcer = Date.now();
  res.set('Cache-Control', 'no-store');
  res.json(MODO === 'estacion' ? await pendientes(BASE_URL) : []);
});
est.post('/correos-enviados', express.json(), async (req, res) => {
  const { id, n } = req.body || {};
  if (!Number.isInteger(id) || !Number.isInteger(n)) return res.status(400).json({ error: 'datos' });
  await marcarEnviado(id, n);
  res.json({ ok: true });
});

// Importar un marco desde una URL (exportación PNG de Canva). Se aplica a fotos verticales y horizontales.
async function cargarMarcoGuardado() {
  const { rows } = await q("SELECT nombre, datos FROM archivos WHERE nombre IN ('marco.png','marco.json')");
  const png = rows.find((r) => r.nombre === 'marco.png');
  const json = rows.find((r) => r.nombre === 'marco.json');
  if (png && json) {
    usarMarco(['vertical', 'horizontal'], png.datos, JSON.parse(json.datos.toString('utf8')));
    return true;
  }
  return false;
}
est.post('/importar-marco', express.json(), async (req, res) => {
  try {
    const url = String(req.body.url || '');
    if (!/^https:\/\//.test(url)) return res.status(400).json({ error: 'URL no válida' });
    const r = await fetch(url);
    if (!r.ok) return res.status(400).json({ error: 'No pude descargar el marco: ' + r.status });
    const { png, cfg } = await importarMarco(Buffer.from(await r.arrayBuffer()));
    await q("INSERT INTO archivos(nombre, datos) VALUES('marco.png',$1) ON CONFLICT(nombre) DO UPDATE SET datos=EXCLUDED.datos, actualizado=now()", [png]);
    await q("INSERT INTO archivos(nombre, datos) VALUES('marco.json',$1) ON CONFLICT(nombre) DO UPDATE SET datos=EXCLUDED.datos, actualizado=now()", [Buffer.from(JSON.stringify(cfg))]);
    await cargarMarcoGuardado();
    res.json({ ok: true, foto: cfg.foto, texto: cfg.texto, kb: png.length >> 10 });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});
est.get('/marco-actual.png', async (req, res) => {
  const { rows } = await q("SELECT datos FROM archivos WHERE nombre='marco.png'");
  if (!rows[0]) return res.status(404).send('sin marco importado');
  res.set('Content-Type', 'image/png').send(rows[0].datos);
});

// ---------- Administración: galería, ZIP, mover, subir, reenviar ----------
const archiver = require('archiver');
const limpiar = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'familia';
const horaBog = (d) => new Date(d).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false });
const fechaBog = (d) => new Date(d).toLocaleString('es-CO', { timeZone: 'America/Bogota', hour12: false });

est.get('/admin/familias', async (req, res) => {
  const fams = (await q(
    `SELECT id, nombre, correo, mensaje, acepta_redes, creada, fotos_enviadas_correo, ultimo_correo FROM familias ORDER BY id`
  )).rows;
  const fotos = (await q(`SELECT token, familia_id, creada FROM fotos ORDER BY id`)).rows;
  const porFam = new Map();
  for (const f of fotos) {
    if (!porFam.has(f.familia_id)) porFam.set(f.familia_id, []);
    porFam.get(f.familia_id).push({ token: f.token, creada: f.creada, mini: `/p/${f.token}.jpg?mini=1`, url: `/p/${f.token}.jpg` });
  }
  res.set('Cache-Control', 'no-store');
  res.json(fams.map((f) => ({ ...f, fotos: porFam.get(f.id) || [] })));
});

est.post('/admin/mover', express.json(), async (req, res) => {
  const { foto, familia } = req.body || {};
  const ft = (await q('SELECT familia_id FROM fotos WHERE token=$1', [String(foto)])).rows[0];
  const dest = (await q('SELECT id FROM familias WHERE id=$1', [parseInt(familia, 10)])).rows[0];
  if (!ft || !dest) return res.status(404).json({ error: 'Foto o familia no encontrada' });
  await q('UPDATE fotos SET familia_id=$1 WHERE token=$2', [dest.id, String(foto)]);
  // la familia de origen no debe recibir correo por esta foto; la de destino sí (la cola lo detecta sola)
  await q(`UPDATE familias SET fotos_enviadas_correo = LEAST(fotos_enviadas_correo, (SELECT COUNT(*) FROM fotos WHERE familia_id=$1)) WHERE id=$1`, [ft.familia_id]);
  res.json({ ok: true });
});

est.post('/admin/subir/:familia', express.raw({ type: ['image/jpeg', 'image/jpg', 'application/octet-stream'], limit: '60mb' }), async (req, res) => {
  try {
    const fam = (await q('SELECT id, mensaje FROM familias WHERE id=$1', [parseInt(req.params.familia, 10)])).rows[0];
    if (!fam) return res.status(404).json({ error: 'Familia no encontrada' });
    if (!req.body || !req.body.length) return res.status(400).json({ error: 'Foto vacía' });
    const { imagen, miniatura } = await componer(req.body, fam.mensaje);
    const token = tokenFoto();
    await q('INSERT INTO fotos(token, familia_id, imagen, miniatura) VALUES($1,$2,$3,$4)', [token, fam.id, imagen, miniatura]);
    res.json({ ok: true, foto: `/p/${token}.jpg` });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

est.post('/admin/reenviar/:familia', async (req, res) => {
  const r = await q('UPDATE familias SET fotos_enviadas_correo=0 WHERE id=$1', [parseInt(req.params.familia, 10)]);
  res.json({ ok: r.rowCount > 0 });
});

est.post('/admin/correo/:familia', express.json(), async (req, res) => {
  const correo = String((req.body || {}).correo || '').trim();
  if (!correoValido(correo)) return res.status(400).json({ error: 'Correo no válido' });
  await q('UPDATE familias SET correo=$1, fotos_enviadas_correo=0 WHERE id=$2', [correo, parseInt(req.params.familia, 10)]);
  res.json({ ok: true });
});

est.get('/admin/zip', async (req, res) => {
  const fams = (await q(`SELECT id, nombre, correo, mensaje, acepta_redes, creada FROM familias ORDER BY id`)).rows;
  const fotos = (await q(`SELECT id, token, familia_id, creada FROM fotos ORDER BY id`)).rows;
  const nombres = new Map(fams.map((f) => [f.id, f]));
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', 'attachment; filename="Spot-Navidad-IVB-2026.zip"');
  const zip = archiver('zip', { store: true });
  zip.on('error', (e) => { console.error(e); res.destroy(e); });
  zip.pipe(res);
  const csv = ['familia_id;nombre;correo;registrada;fotos;acepta_redes;mensaje'];
  const cuenta = new Map();
  for (const f of fotos) cuenta.set(f.familia_id, (cuenta.get(f.familia_id) || 0) + 1);
  const cel = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  for (const f of fams) csv.push([f.id, cel(f.nombre), cel(f.correo), cel(fechaBog(f.creada)), cuenta.get(f.id) || 0, f.acepta_redes ? 'si' : 'no', cel(f.mensaje)].join(';'));
  zip.append('\ufeff' + csv.join('\r\n'), { name: 'familias.csv' });
  const n = new Map();
  for (const f of fotos) {
    const fam = nombres.get(f.familia_id) || { id: 0, nombre: 'sin-familia' };
    const k = (n.get(fam.id) || 0) + 1; n.set(fam.id, k);
    const img = (await q('SELECT imagen FROM fotos WHERE id=$1', [f.id])).rows[0].imagen;
    const nombre = `${horaBog(f.creada).replace(':', 'h')}_F${String(fam.id).padStart(3, '0')}_${limpiar(fam.nombre)}_${k}.jpg`;
    zip.append(img, { name: `fotos/${nombre}`, date: new Date(f.creada) });
  }
  await zip.finalize();
});

app.use('/api/estacion', est);

// ---------- arranque ----------
(async () => {
  await migrar();
  if (await cargarMarcoGuardado()) console.log('Usando marco importado desde la base de datos');
  setInterval(() => revisarPendientes(BASE_URL).catch((e) => console.error('[correo]', e.message)), 20000);
  app.listen(PORT, () => console.log(`Spot navideño IVB en ${BASE_URL} (puerto ${PORT}) · correo ${MODO === 'estacion' ? 'desde la Acer' : smtpListo ? 'activo' : 'SIMULADO'}`));
})();
