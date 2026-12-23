const { Pool } = require('pg');

const ssl = process.env.DATABASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
  ? { rejectUnauthorized: false }
  : false;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 8 });

async function migrar() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS familias (
      id SERIAL PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      nombre TEXT NOT NULL,
      correo TEXT NOT NULL,
      mensaje TEXT NOT NULL DEFAULT '',
      acepta_tratamiento BOOLEAN NOT NULL,
      acepta_redes BOOLEAN NOT NULL DEFAULT false,
      version_autorizacion TEXT NOT NULL,
      texto_autorizacion TEXT NOT NULL,
      ip TEXT,
      agente TEXT,
      creada TIMESTAMPTZ NOT NULL DEFAULT now(),
      fotos_enviadas_correo INT NOT NULL DEFAULT 0,
      ultimo_correo TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS fotos (
      id SERIAL PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      familia_id INT REFERENCES familias(id) ON DELETE CASCADE,
      imagen BYTEA NOT NULL,
      miniatura BYTEA NOT NULL,
      original BYTEA,
      creada TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS fotos_familia ON fotos(familia_id);
    CREATE TABLE IF NOT EXISTS archivos (
      nombre TEXT PRIMARY KEY,
      datos BYTEA NOT NULL,
      actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS estado (
      clave TEXT PRIMARY KEY,
      valor TEXT
    );
  `);
}

module.exports = { pool, migrar, q: (text, params) => pool.query(text, params) };
