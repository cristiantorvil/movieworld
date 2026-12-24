# MovieWorld

Proyecto unificado de dos apps que antes vivían separadas (ELO y GRAFO), con una sola base de datos compartida.

## Estructura

- `index.html` — portada, enlaza a las dos apps, a `elo/add.html`, a `elo/edit.html` y a `elo/relations.html` (carga de influencias entre directores).
- `elo/` — **Cine Elo**: app de ranking por comparación (React, standalone), con tres modos sobre el mismo catálogo: **Vistas** (`elo/index.html`, pelis con rating), **Watchlist** (`elo/index.html?modo=watchlist`, pelis sin ver; `elo/watchlist.html` redirige ahí) y **Rewatch** (`elo/index.html?modo=rewatch`, pelis vistas marcadas para rever; se marcan con 🔁 en el Ranking de Vistas o desde "Mis pelis" en Rewatch). Rewatch tiene su propio Elo de prioridad en las columnas `rewatch`, `rw_elo`, `rw_games`, `rw_win`, `rw_loss` y `rw_ops` de MOVIES (Apps Script las crea solas al final de la hoja); sus duelos van con `target: "rw"` y nunca tocan `elo_rating`. El modo queda bloqueado hasta que un pull confirma que el backend publicado ya conoce esas columnas. Los tres modos son la misma app: mismas pantallas (Comparar, Ranking, Torneo, Resumen, Mis pelis), mismo catálogo local, misma sincronización con la Sheet y la misma cola durable de guardados — el modo solo decide qué subconjunto se muestra. `apps-script/` tiene el backend (Google Apps Script, manejado con `clasp`); `frontend/` tiene el código fuente `.jsx` y `shared-engine.js` (Elo, merge con la Sheet y cola de guardados, compartido también con add/edit). `add.html` es una página aparte (sin build, vanilla JS) para agregar una película rápido sin abrir toda la app; `edit.html` es su equivalente para corregir una peli ya cargada (rating, poster, TMDB, director, u otro campo suelto).
- `grafo/` — **Directors Graph**: grafo de influencias entre directores (notebook `grafo.ipynb` + PyVis). `lib/` son librerías JS de terceros (vis.js, tom-select); `posters/`/`profiles/` son imágenes cacheadas localmente.

## Cómo regenerar `elo/index.html`

`elo/index.html` es el bundle de `elo/frontend/cine-elo.jsx` (+ `build/entry.jsx` y `shared-engine.js`). Después de tocar cualquiera de esos:

```
cd elo/frontend/build
npm install
node build.mjs
```

Si cambia algo en `elo/apps-script/`, el workflow `.github/workflows/apps-script.yml` lo sube solo al mergear a `main`: corre `clasp push` y publica una versión nueva en el deployment que ya usa la URL de las páginas (también se puede lanzar a mano desde Actions). Necesita la API de Apps Script activada y el secreto `CLASPRC_JSON` con el contenido de `~/.clasprc.json`. El repo manda: lo que se pegue a mano en el editor web y no esté en el repo se reemplaza en la próxima subida.

## Base de datos única

Todo (películas, ratings de Elo, relaciones entre directores, metadata curada de directores) vive en **una sola hoja de Google Sheets** ("elo", en Drive), con estos tabs:

- `MOVIES` — catálogo de películas (título, año, director, género, rating, id de TMDB, poster, stats de Elo, país, idioma original, duración, sinopsis, saga y productoras, y `references`/`in`/`out` calculados por fórmula).
- `DIRECTORS` — un director por fila. `appearances`, `rating_sum`, `rating_avg`, `plays`, `year`, `max relations`, `diff`, `in`, `out`, `references` son **fórmulas nativas de Sheets** (SUMIF/COUNTIF, exactamente las mismas que tenía `directors_favs_rev.xlsx`, solo traducidas de sintaxis Excel a Sheets); `id`, `portrait_path`, `language`, `country`, `movement`, `detail` son curados a mano.
- `RELATIONS` — relaciones de influencia entre directores. `target_director`/`target_movie`/`source_director`/`source_movie`/`type` son curados a mano; `max relations`/`target_year`/`target_movie_rating`/`source_year`/`source_movie_rating` son XLOOKUP hacia `DIRECTORS`/`MOVIES`.
- `TYPES` — catálogo de tipos de influencia.
- `HISTORY` — snapshots históricos del ranking de Elo.

La hoja está compartida como "cualquiera con el enlace: lector", así que `grafo.ipynb` lee `MOVIES`/`DIRECTORS`/`RELATIONS` ya calculados directo vía export CSV (`https://docs.google.com/spreadsheets/d/<ID>/export?format=csv&gid=<gid>`), sin credenciales y sin recalcular nada en Python — el cálculo vive en la hoja, no en el notebook.

## Cómo agregar una película nueva

Dos formas, ambas pegan directo a la misma Sheet vía el webhook de Apps Script:

- Desde la app Cine Elo (`elo/index.html`, tab "Mis pelis") — al escribir el título, busca en TMDB automáticamente y completa director/género/año/poster antes de guardar.
- Desde `elo/add.html` (enlazada en la portada) — versión rápida standalone, sin abrir todo Cine Elo ni cargar el catálogo completo. Busca en TMDB, dejás elegir rating/veces vista opcional, y guarda. No aparece en Cine Elo hasta la próxima sincronización con la Sheet ahí (botón "restaurar desde el Sheet", o al abrir la app sin progreso local).

## Cómo corregir una película ya cargada

Desde `elo/edit.html` (enlazada en la portada) — buscá por título (sin cargar el catálogo completo, usa el action `searchMovies` del backend) y editá rating dorado, poster, director o cualquier otra columna suelta vía `setField`. Si el match de TMDB está mal (título equivocado, poster que no corresponde), poné el ID correcto de TMDB y usá "Resync": trae de nuevo director/género/poster/país/etc. desde ese ID (`fixTmdbMatch`), igual que se usó para corregir varios matches mal hechos durante la auditoría inicial.

## Cómo cargar influencias entre directores

Desde `elo/relations.html` (enlazada en la portada como "Influencias"), sin abrir la Sheet:

1. Abrí un director escribiendo su nombre o desde "Explorar directores", que filtra por año (de alguna película o de la primera en el catálogo), década, país, movimiento y estado de sus influencias (o entrá con `relations.html?director=<nombre>`). Se ven sus relaciones ya cargadas (como influido y como influencia, con botón para borrar) y su consolidado (`DIRECTORS.detail`), que se puede editar y guardar ahí mismo.
2. "Extraer con Claude" manda el consolidado a la API de Claude y deja las influencias propuestas, cada una con la frase que la respalda, listas para el paso de revisión (no guarda nada solo). Alternativa manual: "Copiar prompt para Claude" arma un mensaje con el consolidado, la tabla de `TYPES` y lo ya cargado, y le pide a Claude que devuelva las influencias en este formato, una por línea:
   `target_director | target_movie | source_director | source_movie | tipo`
   (con 4 campos se asume el director abierto como `target_director`; el tipo puede ser el número; `Título (AAAA)` desempata remakes).
3. Si usaste el prompt manual, pegá la respuesta en "Pegar desde Claude" → "Revisar". En ambos casos cada fila se revisa contra la Sheet (action `checkRelations`): ✔ todo resuelto, ⚠ película repetida (elegís cuál), película fuera de `MOVIES` o director fuera de `DIRECTORS` (botón para agregarlo), ✖ tipo desconocido o relación ya cargada. Solo las ✔ quedan marcadas por defecto; también se puede agregar una fila a mano.
4. "Guardar marcadas" (action `addRelations`) agrega las filas al final de `RELATIONS` con `target_movie_id`/`source_movie_id` ya resueltos y copia fórmulas, formato y validación de la última fila con fórmulas. Una relación ya cargada se salta, así que reintentar un guardado no duplica.

El backend de esto está en `elo/apps-script/RelationsApi.js` (`relationsMeta`, `directorsList`, `directorRelations`, `checkRelations`, `addRelations`, `deleteRelations`). El grafo se sigue regenerando a mano (ver abajo).

### Activar "Extraer con Claude" (una sola vez)

1. Crear una API key en https://platform.claude.com. Se paga por uso, aparte de la suscripción a claude.ai; conviene ponerle un límite de gasto.
2. En Apps Script: Configuración del proyecto → Propiedades del script → agregar `ANTHROPIC_API_KEY` con esa clave.

La clave queda en Apps Script: nunca pasa por el navegador ni por el repo. El código está en `elo/apps-script/ClaudeApi.js` (`claudeRelations`); ahí se cambian el modelo y el esfuerzo.

## Cómo actualizar el grafo de directores

Correr `grafo/grafo.ipynb` de punta a punta (lee la hoja "elo" en vivo, recalcula todo, regenera `grafo/index.html`). Es un paso manual — no está automatizado a propósito, ya que también implica bajar posters/retratos nuevos.

## Clave de acceso al webhook

La URL del webhook de Apps Script está en el HTML de las páginas, así que el backend exige una contraseña en cada pedido (`?token=...`) y rechaza todo lo demás con `{ok:false, error:"unauthorized"}`. La contraseña vive en la Script Property `APP_TOKEN` y **nunca** se commitea.

- **Primera vez:** mientras `APP_TOKEN` está vacía, la primera contraseña que se escribe en la app (mínimo 6 caracteres) queda fijada. No hace falta ningún paso en el editor.
- **En cada navegador:** la app pide la contraseña una sola vez y la guarda (`localStorage`, más Cache Storage para el Service Worker). Si es incorrecta, la vuelve a pedir; los guardados pendientes quedan en la cola y salen solos después.
- **Cambiarla u olvidada:** en Apps Script, Configuración del proyecto → Propiedades del script, borrar `APP_TOKEN` (o ver ahí la actual). La próxima contraseña que se escriba pasa a ser la nueva. `generarAppToken()` sigue disponible para poner una aleatoria.
- Las llamadas pasan por un envoltorio de `fetch` en `elo/frontend/shared-engine.js`, así que el código nuevo que llame al webhook no tiene que hacer nada especial.

## Sync con GitHub

Una tarea programada de Windows (`CineEloGitHubSync`) vigila la carpeta de Descargas por nuevos exports de `index.html` de Cine Elo y los sube solos a este repo.
