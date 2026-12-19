'use strict';

const fs = require('fs');
const path = require('path');
const { QueryTypes } = require('sequelize');

const CARPETA_MIGRACIONES = path.join(__dirname, '..', 'migrations');

/** Las tablas que los modelos dan por existentes. */
const tablasDeLosModelos = (db) => Object.keys(db)
  .filter(nombre => nombre !== 'sequelize' && nombre !== 'Sequelize')
  .map(nombre => db[nombre].getTableName())
  // getTableName puede devolver { tableName, schema } si el modelo declara esquema.
  .map(tabla => (typeof tabla === 'string' ? tabla : tabla.tableName));

/** Las tablas que realmente hay en la base. */
const tablasEnLaBase = async (sequelize) => {
  const filas = await sequelize.query(
    `SELECT tablename::text AS nombre FROM pg_tables WHERE schemaname = 'public'`,
    { logging: false, type: QueryTypes.SELECT }
  );
  return filas.map(fila => fila.nombre);
};

/** Los archivos de migrations/, en el orden en que se aplican. */
const migracionesEnDisco = () => fs.readdirSync(CARPETA_MIGRACIONES)
  .filter(archivo => archivo.endsWith('.js'))
  .sort();

/**
 * Las migraciones que todavía no se corrieron. Si no existe SequelizeMeta la
 * base está sin migrar: están todas pendientes.
 */
const migracionesPendientes = async (sequelize) => {
  const tablas = await tablasEnLaBase(sequelize);
  if (!tablas.includes('SequelizeMeta')) return migracionesEnDisco();

  const aplicadas = await sequelize.query(
    'SELECT name::text AS nombre FROM "SequelizeMeta"',
    { logging: false, type: QueryTypes.SELECT }
  );
  const yaEstan = new Set(aplicadas.map(fila => fila.nombre));
  return migracionesEnDisco().filter(archivo => !yaEstan.has(archivo));
};

/**
 * Revisa que la base tenga todas las tablas que usan los modelos.
 *
 * Sirve para detectar al arrancar lo que, si no, aparece como un error 500
 * suelto al usar la pantalla que toca la tabla que falta: el caso típico es
 * haber actualizado el código sin volver a correr las migraciones.
 *
 * Devuelve { ok, faltantes, pendientes }.
 */
const revisarEsquema = async (db) => {
  const presentes = new Set(await tablasEnLaBase(db.sequelize));
  const faltantes = tablasDeLosModelos(db).filter(tabla => !presentes.has(tabla)).sort();
  const pendientes = await migracionesPendientes(db.sequelize);

  return { ok: faltantes.length === 0, faltantes, pendientes };
};

/** Texto de ayuda común al arranque y a npm run db:check. */
const explicarEsquema = ({ faltantes, pendientes }) => {
  const lineas = [];

  if (faltantes.length > 0) {
    lineas.push(`Faltan tablas en la base: ${faltantes.join(', ')}.`);
  }
  if (pendientes.length > 0) {
    lineas.push(`Migraciones sin correr (${pendientes.length}):`);
    for (const archivo of pendientes) lineas.push(`  ${archivo}`);
  }

  lineas.push('');
  lineas.push('Para ponerla al día, desde la carpeta server/:');
  lineas.push('  npm run db:migrate');
  lineas.push('  npm run db:seed      (solo si querés los datos de demostración)');

  return lineas;
};

module.exports = { revisarEsquema, explicarEsquema, migracionesPendientes };
