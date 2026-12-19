'use strict';

require('dotenv').config({ quiet: true });

const app = require('./app');
const db = require('./models');
const { revisarEsquema, explicarEsquema } = require('./utils/esquema');

const PORT = Number(process.env.PORT) || 3000;

// El esquema lo administran las migraciones (npm run db:migrate), no sync():
// así el estado de la base es reproducible y versionado.
db.sequelize.authenticate()
  .then(async () => {
    // Conectar no alcanza: si el código está más nuevo que la base, las
    // pantallas que usan una tabla o una columna que todavía no existe
    // responden 500 y el motivo solo se ve en este log. Mejor no arrancar.
    let esquema;
    try {
      esquema = await revisarEsquema(db);
    } catch (err) {
      console.error('❌ No se pudo revisar el estado de la base:', err.message);
      console.error('   Para un diagnóstico detallado: npm run db:check');
      await db.sequelize.close();
      process.exit(1);
    }

    if (!esquema.ok) {
      console.error('\n❌ La base de datos no está al día con el código.\n');
      for (const linea of explicarEsquema(esquema)) console.error(`   ${linea}`);
      console.error('');
      await db.sequelize.close();
      process.exit(1);
    }

    // El esquema alcanza para funcionar, así que se arranca igual: una tabla
    // creada a mano sirve aunque su migración figure como pendiente. Se avisa
    // para que no quede una base que no se puede reproducir en otra máquina.
    if (esquema.pendientes.length > 0) {
      console.warn(`\n⚠️  El esquema está completo, pero ${esquema.pendientes.length} migración(es) no figuran como corridas:`);
      for (const archivo of esquema.pendientes) console.warn(`     ${archivo}`);
      console.warn('   Pasa si una tabla se creó a mano. Revisalo con: npm run db:check\n');
    }

    app.listen(PORT, () => {
      console.log(`🚀 Servidor FoodieByte corriendo en http://localhost:${PORT}`);
      console.log(`   Origen permitido para CORS: ${app.locals.origenesPermitidos.join(', ')}`);
    });
  })
  .catch(err => {
    console.error('❌ No se pudo conectar a la base de datos:', err.message);
    console.error('   Revisá las credenciales del archivo .env y que PostgreSQL esté corriendo.');
    console.error('   Para un diagnóstico detallado: npm run db:check');
    process.exit(1);
  });
