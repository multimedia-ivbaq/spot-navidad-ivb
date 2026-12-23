// Envío de correos con la cuenta de Google Workspace (SMTP + contraseña de aplicación).
// Agrupa: espera a que pase 1 minuto sin fotos nuevas de esa familia y manda UN correo con el enlace.
const nodemailer = require('nodemailer');
const { q } = require('./db');

const HASTA = process.env.CONSERVAR_HASTA || '20 de enero de 2027';
const ESPERA_SEG = parseInt(process.env.CORREO_ESPERA_SEG || '60', 10);
const MODO = (process.env.CORREO_MODO || 'servidor').toLowerCase(); // 'servidor' o 'estacion'
const smtpListo = MODO === 'servidor' && !!(process.env.SMTP_USER && process.env.SMTP_PASS);

const transporte = smtpListo
  ? nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    })
  : null;

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function cuerpo(nombre, enlace, n) {
  const fotosTxt = n === 1 ? 'tu foto' : `tus ${n} fotos`;
  const texto = `Hola ${nombre},\n\nGracias por acompañarnos esta Navidad en Iglesia Vertical Barranquilla. Aquí puedes ver y descargar ${fotosTxt}:\n\n${enlace}\n\nDescárgala antes del ${HASTA}: después de esa fecha se eliminará. El enlace es personal: compártelo solo con quien quieras.\n\n¡Feliz Navidad!\nIglesia Vertical Barranquilla`;
  const html = `<!doctype html><html><body style="margin:0;background:#F4EEE3;font-family:Arial,Helvetica,sans-serif;color:#1A1A1A">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border-radius:14px" cellpadding="0" cellspacing="0">
  <tr><td style="padding:32px 28px">
  <p style="margin:0 0 6px;font-size:13px;letter-spacing:2px;color:#E26A2C;font-weight:bold">NAVIDAD 2026</p>
  <h1 style="margin:0 0 16px;font-size:24px">¡${fotosTxt.charAt(0).toUpperCase() + fotosTxt.slice(1)} ${n === 1 ? 'está lista' : 'están listas'}!</h1>
  <p style="margin:0 0 20px;font-size:16px;line-height:1.5">Hola ${esc(nombre)}, gracias por acompañarnos esta Navidad en Iglesia Vertical Barranquilla.</p>
  <p style="margin:0 0 24px"><a href="${enlace}" style="display:inline-block;background:#1A1A1A;color:#ffffff;text-decoration:none;padding:14px 24px;border-radius:10px;font-weight:bold;font-size:16px">Ver y descargar ${fotosTxt}</a></p>
  <p style="margin:0;font-size:13px;color:#666;line-height:1.5"><b>Descárgala antes del ${HASTA}</b>: después de esa fecha se eliminará.<br>El enlace es personal: compártelo solo con quien quieras.<br>¡Feliz Navidad!</p>
  </td></tr></table></td></tr></table></body></html>`;
  return { texto, html };
}

async function pendientes(baseUrl) {
  const { rows } = await q(
    `SELECT f.id, f.nombre, f.correo, f.token, f.fotos_enviadas_correo, COUNT(p.id)::int AS n, MAX(p.creada) AS ultima
       FROM familias f JOIN fotos p ON p.familia_id = f.id
      GROUP BY f.id
     HAVING COUNT(p.id) > f.fotos_enviadas_correo
        AND MAX(p.creada) < now() - make_interval(secs => $1)`,
    [ESPERA_SEG]
  );
  return rows.map((fam) => {
    const enlace = `${baseUrl}/f/${fam.token}`;
    const { texto, html } = cuerpo(fam.nombre, enlace, fam.n);
    const nuevas = fam.n - fam.fotos_enviadas_correo;
    const asunto = fam.fotos_enviadas_correo === 0
      ? 'Tu foto navideña de Iglesia Vertical 🎄'
      : `Tienes ${nuevas} foto${nuevas > 1 ? 's' : ''} nueva${nuevas > 1 ? 's' : ''} de Navidad 🎄`;
    return { id: fam.id, n: fam.n, para: fam.correo, nombre: fam.nombre, enlace, asunto, texto, html };
  });
}

async function marcarEnviado(id, n) {
  await q('UPDATE familias SET fotos_enviadas_correo=GREATEST(fotos_enviadas_correo,$1), ultimo_correo=now() WHERE id=$2', [n, id]);
}

async function revisarPendientes(baseUrl, log = console.log) {
  if (MODO === 'estacion') return; // los envía el subidor de la Acer
  for (const fam of await pendientes(baseUrl)) {
    const { enlace, texto, html, asunto } = fam;
    fam.correo = fam.para;
    try {
      if (transporte) {
        await transporte.sendMail({
          from: `"Iglesia Vertical Barranquilla" <${process.env.SMTP_USER}>`,
          to: fam.correo,
          subject: asunto,
          text: texto,
          html,
        });
      } else {
        log(`[correo SIMULADO, falta SMTP] para=${fam.correo} asunto="${asunto}" enlace=${enlace}`);
      }
      await marcarEnviado(fam.id, fam.n);
    } catch (e) {
      log(`[correo] error con ${fam.correo}: ${e.message}`);
    }
  }
}

module.exports = { revisarPendientes, pendientes, marcarEnviado, smtpListo, MODO };
