# MovieWorld

Proyecto unificado de dos apps que antes vivían separadas (ELO y GRAFO), con una sola base de datos compartida.

## Estructura

- `index.html` — portada, enlaza a las dos apps, a `elo/add.html`, a `elo/edit.html` y a `elo/relations.html` (carga de influencias entre directores).
- `elo/` — **Cine Elo**: app de ranking por comparación (React, standalone), con tres modos sobre el mismo catálogo: **Vistas** (`elo/index.html`, pelis con rating), **Watchlist** (`elo/index.html?modo=watchlist`, pelis sin ver; `elo/watchlist.html` redirige ahí) y **Rewatch** (`elo/index.html?modo=rewatch`, pelis vistas marcadas para rever; se marcan con 🔁 en el Ranking de Vistas o desde "Mis pelis" en Rewatch). Rewatch tiene su propio Elo de prioridad en las columnas `rewatch`, `rw_elo`, `rw_games`, `rw_win`, `rw_loss` y `rw_ops` de `movies`; sus duelos van con `target: "rw"` y nunca tocan `elo_rating`. En Watchlist, los filtros de Comparar y Ranking tienen "Solo con influencias": pelis que aparecen en al menos una influencia entre directores, recibida o dada (campo `influences` del pull). El modo Rewatch queda bloqueado hasta que un pull confirma que el backend publicado ya conoce esas columnas. Los tres modos son la misma app: mismas pantallas (Comparar, Ranking, Torneo, Resumen, Mis pelis), mismo catálogo local, misma sincronización con la base y la misma cola durable de guardados — el modo solo decide qué subconjunto se muestra. `apps-script/` es el backend viejo, de respaldo; `frontend/` tiene el código fuente `.jsx` y `shared-engine.js` (Elo, merge con la base y cola de guardados, compartido también con add/edit). `add.html` es una página aparte (sin build, vanilla JS) para agregar una película rápido sin abrir toda la app; `edit.html` es su equivalente para corregir una peli ya cargada (rating, poster, TMDB, director, u otro campo suelto).
- `grafo/` — **Directors Graph**: grafo de influencias entre directores, en vivo desde la base (vis-network). `lib/` son librerías JS de terceros (vis.js, tom-select); `posters/`/`profiles/` son imágenes cacheadas localmente.

## Cómo regenerar `elo/index.html`

`elo/index.html` es el bundle de `elo/frontend/cine-elo.jsx` (+ `build/entry.jsx` y `shared-engine.js`). Después de tocar cualquiera de esos:

```
cd elo/frontend/build
npm install
node build.mjs
```

## Base de datos

Todo vive en **Supabase** (Postgres), proyecto `movieworld`. Las migraciones están en `supabase/migrations/`.

- `movies`: catálogo. `id` es el de TMDB como texto; las series usan `tv<id>` y las agregadas a mano, `local-<uuid>`.
- `directors`: una ficha por director. `detail` es el consolidado; `detail_unavailable` marca que se buscó y no hay información; `listed = false` son fichas automáticas de directores que solo aparecen en una película.
- `movie_directors`, `relations`, `relation_types`: quién dirigió qué, influencias y sus tipos. En `relations`, el tipo dice qué pasó de una película a otra (6) y `support` quién lo dice: `declared` (el director o su equipo, nombrando ambas películas), `inferred` (la pareja la elegimos nosotros) o `critical` (solo alguien de afuera). `rejected` marca las que se evitaron a propósito.
- `elo_snapshots` y `elo_snapshot_entries`: historial del ranking.
- Vistas `director_stats` y `movie_stats`: lo que antes eran fórmulas de la Sheet (cupos, apariciones, influencias recibidas y dadas).

Las tablas no se pueden leer desde afuera. Las páginas pasan por la Edge Function `api` (`supabase/functions/api`), que responde las mismas acciones y el mismo JSON que respondía Apps Script. Se despliega con un `index.ts` que importa el del repo fijado a un commit. Usa el secreto `TMDB_API_KEY`.

El artifact de Influencias en Claude (código en `supabase/artifact-influencias/`) lee y guarda en la misma base con el conector de Supabase.

La Google Sheet "elo" y `elo/apps-script/` quedan como respaldo de antes del 24-12-2026: ya no se usan.

### Respaldo

`respaldo.guardar()` corre sola los domingos (pg_cron): copia películas, directores, influencias y tipos en `respaldo.copias` (quedan 8 semanas) y las fotos nuevas del ranking en `respaldo.historial`. Para recuperar una tabla: `select r.* from respaldo.copias c, jsonb_populate_recordset(null::public.movies, c.datos) r where c.tabla = 'movies' and c.dia = '2026-12-24'`. Está en la misma base, así que no cubre perder el proyecto completo.

## App instalable y sin conexión

`manifest.webmanifest` hace instalable la web. `sw.js` (portada) y `elo/sw.js` (Cine Elo y edición) usan `offline.js`: con internet siempre cargan lo publicado y sin internet muestran la última copia. Los duelos hechos sin conexión quedan en la cola y se guardan al volver. Buscar en TMDB, los afiches y el grafo necesitan internet. Si se agrega una página, sumarla a `OFFLINE.pages`.

## Cómo agregar una película nueva

Dos formas, ambas guardan en la misma base:

- Desde la app Cine Elo (`elo/index.html`, tab "Mis pelis") — al escribir el título, busca en TMDB automáticamente y completa director/género/año/poster antes de guardar.
- Desde `elo/add.html` (enlazada en la portada) — versión rápida standalone, sin abrir todo Cine Elo ni cargar el catálogo completo. Busca en TMDB, dejás elegir rating/veces vista opcional, y guarda. Aparece en Cine Elo en la próxima sincronización.

## Cómo corregir una película ya cargada

Desde `elo/edit.html` (enlazada en la portada) — buscá por título y editá rating dorado, poster, director o cualquier otra columna suelta (`setFields`). Si el match de TMDB está mal (título equivocado, poster que no corresponde), poné el ID correcto de TMDB y usá "Resync": trae de nuevo director/género/poster/país/etc. desde ese ID (`fixTmdbMatch`), igual que se usó para corregir varios matches mal hechos durante la auditoría inicial.

## Cómo cargar influencias entre directores

Desde `elo/relations.html` (enlazada en la portada como "Influencias"):

1. Abrí un director escribiendo su nombre o desde "Explorar directores", que filtra por año o década de su película más antigua en el catálogo, país, movimiento y estado de sus influencias (o entrá con `relations.html?director=<nombre>`). Se ven sus relaciones ya cargadas (como influido y como influencia, con botón para borrar) y su consolidado (`directors.detail`), que se puede editar y guardar ahí mismo.
2. "Copiar prompt para Claude" arma un mensaje con el consolidado, los tipos de influencia y lo ya cargado, y le pide a Claude que devuelva las influencias en este formato, una por línea:
   `target_director | target_movie | source_director | source_movie | tipo`
   (con 4 campos se asume el director abierto como `target_director`; el tipo puede ser el número; `Título (AAAA)` desempata remakes).
3. Pegá la respuesta en "Pegar desde Claude" → "Revisar". Cada fila se revisa contra la base (action `checkRelations`): ✔ todo resuelto, ⚠ película repetida (elegís cuál), película o director que no está en la base (botón para agregarlo), ✖ tipo desconocido o relación ya cargada. Solo las ✔ quedan marcadas por defecto; también se puede agregar una fila a mano.
4. "Guardar marcadas" (action `addRelations`) las guarda con los ids de película ya resueltos. Una relación ya cargada se salta, así que reintentar un guardado no duplica.

El backend de esto está en `supabase/functions/api/relations.ts` (`relationsMeta`, `directorsList`, `directorRelations`, `checkRelations`, `addRelations`, `deleteRelations`). El grafo se actualiza solo (ver abajo).

### Criterios de los tipos

Están en la base, para que el artifact, la web y Claude usen los mismos: `relation_types.description` (qué es cada tipo, con ejemplos y contraejemplos) y `guides` (`influencias`: precedencia, qué cuenta y conteo de puntos; `investigar`: orden de fuentes y método). Se cambian editando esas filas; el texto inicial está en `supabase/migrations/20261224200000_criterios_influencias.sql`.

Al leer un tipo manda el nombre, no el número: la numeración cambió con el tiempo y los consolidados antiguos traen la anterior.

## Cómo se actualiza el grafo de directores

Solo. `grafo/index.html` pide los datos a la base cada vez que se abre (acción `grafoPublico`, en `supabase/functions/api/grafo.ts`), así que una influencia nueva aparece en menos de dos minutos. `grafo/datos.js` los convierte en nodos y aristas, y las fotos vienen directo de TMDB.

- `grafoPublico` es la única acción sin clave: devuelve solo lo que el grafo muestra (nombres, años, países, géneros, imágenes, tamaños y conexiones), sin ratings ni consolidados.
- `grafo/datos.json` es una copia de reserva para cuando la base no responde. Se refresca guardando ahí la respuesta de `grafoPublico`.
- `grafo/grafo.ipynb`, `posters/` y `profiles/` son la versión anterior, que se corría a mano: la página ya no los usa.

## Clave de acceso

El backend exige una contraseña en cada pedido (encabezado `x-app-token`) y rechaza lo demás con `{ok:false, error:"unauthorized"}`. En la base solo se guarda su hash (`app.acceso`); **nunca** se commitea.

- **En cada navegador:** la app la pide una sola vez y la guarda. Si es incorrecta, la vuelve a pedir; los guardados pendientes quedan en la cola y salen solos después.
- **Primera vez:** con `app.acceso` vacía, la clave se valida contra el Apps Script viejo, para seguir usando la misma.
- **Cambiarla:** `update app.acceso set hash = extensions.crypt('clave nueva', extensions.gen_salt('bf', 10));`
- El código que llame al backend no hace nada especial: `elo/frontend/shared-engine.js` agrega la clave a cada `fetch`.

## Sync con GitHub

Una tarea programada de Windows (`CineEloGitHubSync`) vigila la carpeta de Descargas por nuevos exports de `index.html` de Cine Elo y los sube solos a este repo.
