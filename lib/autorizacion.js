// TEXTO BASE para revisión de la administración de IVB (no es asesoría legal).
// Si cambias el texto, sube la VERSION: cada familia queda guardada con la versión y el texto exacto que aceptó.
const CONTACTO = process.env.CONTACTO_CORREO || 'multimedia@iglesiaverticalbarranquilla.com';
const CONSERVAR_HASTA = process.env.CONSERVAR_HASTA || '20 de enero de 2027';

const VERSION = 'v2-2026-12-23';

const TRATAMIENTO =
  `Autorizo a Iglesia Vertical Barranquilla (IVB) a tomar y editar fotografías mías y de quienes me acompañan, ` +
  `y a usar mi nombre y mi correo electrónico solo para entregarme esas fotos en una página web personal y por correo. ` +
  `Declaro que soy mayor de edad y que represento o tengo autorización de los padres o acudientes de los menores ` +
  `que aparecen conmigo en la foto. Sé que, conforme a la Ley 1581 de 2012, puedo conocer, actualizar, rectificar ` +
  `y pedir que se eliminen mis datos y mis fotos, y revocar esta autorización, escribiendo a ${CONTACTO}. ` +
  `Las fotos y los datos se conservarán hasta el ${CONSERVAR_HASTA} y después se eliminarán, salvo las fotos ` +
  `que autorice publicar.`;

const REDES =
  `Autorizo además a IVB a publicar estas fotos en sus redes sociales, su página web y sus medios, sin ningún pago.`;

module.exports = { VERSION, TRATAMIENTO, REDES, CONTACTO };
