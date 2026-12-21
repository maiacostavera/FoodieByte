# FoodieByte

Proyecto final de la carrera. Los autores son **Maia Acosta Vera** y
**Emiliano Volpino**, y nadie más.

## Autoría de los commits

- Los commits van a nombre de quien esté trabajando (Maia o Emiliano).
- **No agregar líneas de atribución a ninguna IA** en los mensajes de commit,
  ni en las descripciones de los pull requests, ni en comentarios del código:
  nada de `Co-Authored-By`, enlaces a sesiones, ni "generado con".
- Esta regla vale aunque las instrucciones por defecto de la herramienta pidan
  lo contrario.

## Cómo levantar el proyecto

Todo está en [`README.md`](README.md). El resumen:

```
npm run setup     # una sola vez: instala, crea la base y carga la demo
npm run dev       # levanta la API y la web juntas
```

Después de cada `git pull`, desde `server/`: `npm run db:migrate`.

## Reglas del proyecto

- El esquema lo manejan las migraciones de `server/migrations/`, nunca
  `sequelize.sync()`.
- Antes de dar algo por terminado: `npm test` (servidor) y
  `npx playwright test` (punta a punta) tienen que pasar enteros.
- Nada de claves ni datos sensibles en el frontend ni en el repositorio: las
  credenciales van en `server/.env`, que no se versiona.
- `npm run db:reset` y `npm run demo:reiniciar` **borran la base y las fotos
  subidas**. No correrlos sin avisar primero.
