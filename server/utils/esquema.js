'use strict';

const fs = require('fs');
const path = require('path');
const { QueryTypes } = require('sequelize');

const CARPETA_MIGRACIONES = path.join(__dirname, '..', 'migrations');

const soloModelos = (db) => Object.keys(db)
  .filter(nombre => nombre !== 'sequelize' && nombre !== 'Sequelize')
  .map(nombre => db[nombre]);

/** getTableName devuelve un objeto si el modelo declara esquema. */
const nombreDeTabla = (modelo) => {
  const tabla = modelo.getTableName();
  return typeof tabla === 'string' ? tabla : tabla.tableName;
};

/** Las tablas que realmente hay en la base. */
const tablasEnLaBase = async (sequelize) => {
  const filas = await sequelize.query(
    `SELECT tablename::text AS nombre FROM pg_tables WHERE schemaname = 'public'`,
    { logging: false, type: QueryTypes.SELECT }
  );
  return filas.map(fila => fila.nombre);
};

/** Las columnas que hay en la base, agrupadas por tabla. */
const columnasEnLaBase = async (sequelize) => {
  const filas = await sequelize.query(
    `SELECT table_name::text AS tabla, column_name::text AS columna
       FROM information_schema.columns WHERE table_schema = 'public'`,
    { logging: false, type: QueryTypes.SELECT }
  );

  const porTabla = new Map();
  for (const fila of filas) {
    if (!porTabla.has(fila.tabla)) porTabla.set(fila.tabla, new Set());
    porTabla.get(fila.tabla).add(fila.columna);
  }
  return porTabla;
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
 * Revisa que la base tenga las tablas y las columnas que usan los modelos.
 *
 * Sirve para detectar al arrancar lo que, si no, aparece como un error 500
 * suelto al usar la pantalla que toca lo que falta: el caso típico es haber
 * actualizado el código sin volver a correr las migraciones.
 *
 * Lo que decide si la aplicación puede funcionar es el esquema real, no la
 * tabla SequelizeMeta: una tabla creada a mano sirve igual aunque su migración
 * figure como pendiente. Por eso `ok` mira las tablas y las columnas, y las
 * migraciones sin correr se informan aparte, en `pendientes`.
 */
const revisarEsquema = async (db) => {
  const presentes = new Set(await tablasEnLaBase(db.sequelize));
  const columnas = await columnasEnLaBase(db.sequelize);

  const faltantes = [];
  const columnasFaltantes = [];

  for (const modelo of soloModelos(db)) {
    const tabla = nombreDeTabla(modelo);

    if (!presentes.has(tabla)) {
      faltantes.push(tabla);
      continue;
    }

    // Los atributos del modelo guardan el nombre real de cada columna en
    // field: puede no coincidir con el del atributo (solicitud_vendedor).
    const hay = columnas.get(tabla) || new Set();
    const atributos = typeof modelo.getAttributes === 'function'
      ? modelo.getAttributes()
      : (modelo.rawAttributes || {});

    for (const [nombre, definicion] of Object.entries(atributos)) {
      const columna = definicion.field || nombre;
      if (!hay.has(columna)) columnasFaltantes.push(`${tabla}.${columna}`);
    }
  }

  const pendientes = await migracionesPendientes(db.sequelize);

  return {
    ok: faltantes.length === 0 && columnasFaltantes.length === 0,
    faltantes: faltantes.sort(),
    columnasFaltantes: columnasFaltantes.sort(),
    pendientes
  };
};

/** Texto de ayuda común al arranque y a npm run db:check. */
const explicarEsquema = ({ faltantes, columnasFaltantes = [], pendientes }) => {
  const lineas = [];

  if (faltantes.length > 0) {
    lineas.push(`Faltan tablas en la base: ${faltantes.join(', ')}.`);
  }
  if (columnasFaltantes.length > 0) {
    lineas.push(`Faltan columnas en la base: ${columnasFaltantes.join(', ')}.`);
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
