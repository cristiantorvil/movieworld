// ── Autenticación del webhook ──
// La URL de este deployment es visible en el HTML de las páginas (y en el
// repo), así que sin esto cualquiera que la tenga podría leer, editar o
// borrar la Sheet. Cada pedido (GET o POST) tiene que traer ?token=<clave>
// igual a la Script Property APP_TOKEN.
// Primera vez (APP_TOKEN vacía): la primera clave que llega queda fijada
// como APP_TOKEN — así alcanza con inventar una contraseña en la app, sin
// pasos en el editor. Para cambiarla: borrar APP_TOKEN en Configuración del
// proyecto → Propiedades del script, y la próxima clave que se escriba en
// la app pasa a ser la nueva.
var MIN_APP_TOKEN_LENGTH = 6;
function _isAuthorized_(e) {
  var props = PropertiesService.getScriptProperties();
  var got = e && e.parameter && e.parameter.token;
  var expected = props.getProperty('APP_TOKEN');
  if (!expected) {
    if (typeof got !== 'string' || got.length < MIN_APP_TOKEN_LENGTH) return false;
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      expected = props.getProperty('APP_TOKEN');
      if (!expected) {
        props.setProperty('APP_TOKEN', got);
        return true;
      }
    } finally {
      lock.releaseLock();
    }
  }
  if (typeof got !== 'string' || got.length !== expected.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) {
    diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function _unauthorizedResponse_() {
  var configured = !!PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: false,
      error: 'unauthorized',
      msg: configured
        ? 'Clave de acceso inválida o ausente.'
        : 'Todavía no hay clave: escribí una de al menos ' + MIN_APP_TOKEN_LENGTH + ' caracteres y queda fijada.',
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

// Correr a mano desde el editor de Apps Script. Genera una clave nueva,
// la guarda en APP_TOKEN y la muestra en el log de ejecución. Rotarla
// invalida la clave guardada en todos los navegadores (te la vuelven a pedir).
function generarAppToken() {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('APP_TOKEN', token);
  Logger.log('APP_TOKEN nueva: ' + token);
  return token;
}

function doPost(e) {
  if (!_isAuthorized_(e)) return _unauthorizedResponse_();
  try {
    var data = JSON.parse(e.postData.contents);

    if (data && data.type === 'snapshot') {
      return handleSnapshot(data);
    }

    if (data && data.type === 'createSheet') {
      return handleCreateSheet(data);
    }

    if (data && data.type === 'deleteMovie') {
      return handleDeleteMovie(data.tmdbId || '', data.title || '', data.year || '', data.row || null);
    }

    if (data && data.type === 'tmdbMatchBatch') {
      return handleTmdbMatchBatch(data.items || []);
    }

    if (data && data.type === 'eloOps') {
      return handleEloOps(data.ops || []);
    }

    if (data && data.type === 'setFieldsBatch') {
      return handleSetFieldsBatch(data.items || []);
    }

    if (data && data.type === 'setDirectorFields') {
      return handleSetDirectorFields(data.items || []);
    }

    if (data && data.type === 'addDirectors') {
      return handleAddDirectors(data.items || []);
    }

    if (data && data.type === 'deleteDirectors') {
      return handleDeleteDirectors(data.items || []);
    }

    if (data && data.type === 'replaceMovieDirectors') {
      return handleReplaceMovieDirectors(data.items || []);
    }

    if (data && data.type === 'checkRelations') {
      return handleCheckRelations(data.items || []);
    }

    if (data && data.type === 'claudeRelations') {
      return handleClaudeRelations(data.director || '', data.detail || '');
    }

    if (data && data.type === 'addRelations') {
      return handleAddRelations(data.items || []);
    }

    if (data && data.type === 'deleteRelations') {
      return handleDeleteRelations(data.items || []);
    }

    if (data && data.type === 'setRelationDirectors') {
      return handleSetRelationDirectors(data.items || []);
    }

    if (data && (data.type === 'addShows' || data.type === 'addSeasons')) {
      return handleAddShows(data.items || []);
    }

    if (data && data.type === 'importSerializd') {
      return handleImportSerializd();
    }

    if (data && data.type === 'pullElo') {
      return handlePullElo(data.opIds || []);
    }

    var items = Array.isArray(data) ? data : [data];
    // Un resultado de duelo (allowCreate ausente) solo puede actualizar
    // filas que ya existen — nunca crear una nueva. Evita que una peli
    // borrada del Sheet pero todavía en el localStorage de alguien (pestaña
    // vieja, cache sin refrescar) "resucite" sola al guardarse un duelo.
    // Solo el alta explícita de una peli nueva manda allowCreate=1.
    var allowCreate = e && e.parameter && e.parameter.allowCreate === '1';

    // Sin lock+flush, esta escritura puede perderse en silencio si otra
    // ejecución concurrente del script pisa la Sheet al mismo tiempo (cada
    // vez más probable con sync en segundo plano desde varias pestañas +
    // Background Sync) — ver el mismo comentario en handleDeleteMovie.
    var lock = LockService.getScriptLock();
    try {
      lock.waitLock(15000);
    } catch (lockErr) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    try {

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('MOVIES');
    // Ver handleDeleteMovie: un filtro activo puede tener ocultas filas
    // que este batch necesita tocar y eso bloquea la escritura en silencio.
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var header = values[0];

    var titleCol = header.indexOf('movie');
    var idCol = header.indexOf('id');
    var yearColBatch = header.indexOf('year');
    var eloCol = header.indexOf('elo_rating');
    var gamesCol = header.indexOf('elo_games');
    var winCol = header.indexOf('elo_win');
    var lossCol = header.indexOf('elo_loss');
    var tieCol = header.indexOf('elo_tie');

    // Campos que solo se completan si la celda está vacía (no pisan
    // curación manual hecha directo en la Sheet). elo/games/wins/losses/
    // ties son distintos: esos SIEMPRE se actualizan, van aparte abajo.
    var fillFields = [
      { col: header.indexOf('id'), key: 'tmdbId' },
      { col: header.indexOf('year'), key: 'year' },
      { col: header.indexOf('rating'), key: 'rating' },
      { col: header.indexOf('diary_count'), key: 'plays' },
      { col: header.indexOf('director'), key: 'director' },
      { col: header.indexOf('genre'), key: 'genre' },
      { col: header.indexOf('poster_path'), key: 'poster' },
      { col: header.indexOf('country'), key: 'country' },
      { col: header.indexOf('original_language'), key: 'originalLanguage' },
      { col: header.indexOf('runtime'), key: 'runtime' },
      { col: header.indexOf('overview'), key: 'overview' },
      { col: header.indexOf('collection'), key: 'collection' },
      { col: header.indexOf('production_companies'), key: 'productionCompanies' },
      { col: header.indexOf('vote_average'), key: 'voteAverage' },
      { col: header.indexOf('vote_count'), key: 'voteCount' },
      { col: header.indexOf('cast'), key: 'cast' },
      { col: header.indexOf('tagline'), key: 'tagline' },
      { col: header.indexOf('backdrop_path'), key: 'backdrop' },
      { col: header.indexOf('imdb_id'), key: 'imdbId' },
    ].filter(function (f) { return f.col > -1; });

    // Índice primario por tmdbId (columna `id`); título+año queda como
    // fallback SOLO para las filas que todavía no tienen tmdbId asignado
    // (watchlist agregada a mano, nunca matcheada a TMDB) — nunca por
    // título solo, que es justo lo que pisaba filas homónimas entre sí
    // (dos "Wuthering Heights" con años distintos se resolvían siempre a
    // la misma fila porque `titleToRow` solo podía quedarse con una).
    var idToRow = {};
    var titleYearToRow = {};
    for (var i = 1; i < values.length; i++) {
      var rowId = idCol > -1 ? String(values[i][idCol] || '').trim() : '';
      if (rowId) {
        idToRow[rowId] = i + 1;
      } else {
        var rowYear = yearColBatch > -1 ? String(values[i][yearColBatch] || '') : '';
        titleYearToRow[values[i][titleCol] + '|' + rowYear] = i + 1;
      }
    }

    var updated = [];
    var created = [];
    var skipped = [];
    // Duelos ignorados porque la peli cambió de vista a watchlist (o al
    // revés) entre que se jugó el duelo y llegó este guardado — ver
    // expectRated más abajo.
    var stale = [];
    var ratingColBatch = header.indexOf('rating');

    // Las altas se juntan en newRows y se escriben con UN solo setValues al
    // final, en vez de un appendRow por película — con la hoja tan grande
    // (MOVIES ronda las 5000+ filas, con columnas calculadas en DIRECTORS
    // que dependen de ella vía SUMIF/COUNTIF) cada appendRow individual
    // dispara su propio recálculo de fórmulas en toda la hoja. En un
    // import de cientos de pelis nuevas eso alcanzaba a dejar el
    // LockService tomado varios minutos por request, haciendo que el resto
    // de las escrituras (duelos de cualquier pestaña abierta, altas desde
    // add.html, etc.) fallaran en cadena con "La Sheet está ocupada".
    var newRows = [];
    var newTitles = [];
    // key = tmdbId (si el item lo trae) o title|year (fallback) -> índice en
    // newRows, para no duplicar de alta la misma peli repetida en un batch.
    var pendingIndex = {};

    function keyForItem(item) {
      var id = String(item.tmdbId || '').trim();
      return id ? ('id:' + id) : ('title:' + item.title + '|' + (item.year || ''));
    }

    function buildNewRow(item) {
      var row = new Array(header.length).fill('');
      row[titleCol] = item.title;
      fillFields.forEach(function (f) {
        if (item[f.key]) row[f.col] = item[f.key];
      });
      if (eloCol > -1) row[eloCol] = item.elo;
      if (gamesCol > -1) row[gamesCol] = item.games;
      if (winCol > -1) row[winCol] = item.wins;
      if (lossCol > -1) row[lossCol] = item.losses;
      if (tieCol > -1) row[tieCol] = item.ties || 0;
      return row;
    }

    items.forEach(function (item) {
      var itemId = String(item.tmdbId || '').trim();
      var rowIndex = itemId ? idToRow[itemId] : titleYearToRow[item.title + '|' + (item.year || '')];

      if (!rowIndex) {
        if (!allowCreate) {
          skipped.push(item.title);
          return;
        }
        var key = keyForItem(item);
        if (pendingIndex.hasOwnProperty(key)) {
          // Misma peli repetida dos veces en este batch: nos quedamos con
          // la versión más nueva en vez de encolar una fila de más.
          newRows[pendingIndex[key]] = buildNewRow(item);
          return;
        }
        pendingIndex[key] = newRows.length;
        newRows.push(buildNewRow(item));
        newTitles.push(item.title);
        return;
      }

      fillFields.forEach(function (f) {
        if (!item[f.key]) return;
        var cell = sheet.getRange(rowIndex, f.col + 1);
        if (!cell.getValue()) cell.setValue(item[f.key]);
      });
      // expectRated (opcional, lo manda el "syncElo" que usan Cine Elo y
      // Watchlist para guardar duelos): si la peli estaba vista (true) o en
      // watchlist (false) cuando se jugó el duelo y eso ya no es así en la
      // Sheet, este guardado llegó tarde (ej. un duelo de watchlist
      // reintentado DESPUÉS de "Marcar como vista", que ya reseteó el elo) y
      // no debe pisar nada. Mismo criterio que el guard de handleSetFields.
      if (typeof item.expectRated === 'boolean' && ratingColBatch > -1) {
        var rawRating = values[rowIndex - 1][ratingColBatch];
        var rowRating = typeof rawRating === 'number'
          ? rawRating
          : parseFloat(String(rawRating).replace(',', '.')) || 0;
        if ((rowRating > 0) !== item.expectRated) {
          stale.push(item.title);
          return;
        }
        // Un guardado de duelo con MENOS duelos que los que ya tiene la
        // fila es uno viejo que llegó tarde (ej. el Service Worker
        // reenviando un pendiente después de que la página ya mandó uno más
        // nuevo) — si se aplicara, el elo/duelos "volverían atrás". Solo
        // "deshacer duelo" baja el conteo a propósito, y lo marca.
        if (gamesCol > -1 && !item.allowDecrease) {
          var rowGames = Number(values[rowIndex - 1][gamesCol]) || 0;
          if ((Number(item.games) || 0) < rowGames) {
            stale.push(item.title);
            return;
          }
        }
      }
      if (eloCol > -1) sheet.getRange(rowIndex, eloCol + 1).setValue(item.elo);
      if (gamesCol > -1) sheet.getRange(rowIndex, gamesCol + 1).setValue(item.games);
      if (winCol > -1) sheet.getRange(rowIndex, winCol + 1).setValue(item.wins);
      if (lossCol > -1) sheet.getRange(rowIndex, lossCol + 1).setValue(item.losses);
      if (tieCol > -1) sheet.getRange(rowIndex, tieCol + 1).setValue(item.ties || 0);
      updated.push(item.title);
    });

    if (newRows.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, newRows.length, header.length).setValues(newRows);
      created = newTitles;
    }
    SpreadsheetApp.flush();

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, updated: updated, created: created, skipped: skipped, stale: stale })
    ).setMimeType(ContentService.MimeType.JSON);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// ── Duelos como cambios (deltas), no como estado ──
// Antes cada duelo mandaba el estado COMPLETO de la peli ("elo 1312, 14
// duelos"). Con dos dispositivos jugando (Android + PC) eso se pisaba: el que
// no se había enterado de los duelos del otro mandaba un conteo más bajo, que
// o pisaba la Sheet (los duelos del otro "se reseteaban") o el guard de
// conteo lo descartaba (y los duelos de ESTE se perdían en silencio). Ahora
// cada duelo es una operación {opId, dElo, dGames, dWins} que se SUMA a lo
// que haya en la fila, así los dos dispositivos se combinan.
//
// opId: id único por duelo y por peli. La columna elo_ops guarda los últimos
// ELO_OPS_KEEP aplicados de cada fila, para que un reintento (la respuesta se
// perdió pero el cambio sí se escribió) no lo cuente dos veces.
var ELO_OPS_COL = 'elo_ops';
var ELO_OPS_KEEP = 60;

// Rellena columnas curadas de DIRECTORS (id, portrait_path, language,
// country) para una lista de directores, buscándolos por nombre exacto en la
// columna A. Solo escribe en celdas vacías: nunca pisa un valor existente.
// items: [{ director: 'S. S. Rajamouli', changes: { id: 147021, country: 'India' } }]
var DIRECTOR_FILLABLE_COLS = ['id', 'portrait_path', 'language', 'country', 'movement', 'detail'];

// MOVIE_DIRECTORS A:B (movie_id, director) hasta la última fila con id.
function _mdReadPairs_() {
  var md = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIE_DIRECTORS');
  var vals = md.getRange(2, 1, Math.max(md.getMaxRows() - 1, 1), 2).getValues();
  var last = 0;
  vals.forEach(function (r, i) { if (r[0] !== '' && r[0] !== null) last = i + 1; });
  return { sheet: md, pairs: vals.slice(0, last) };
}

function handlePullMovieDirectors() {
  return _jsonOut_({ ok: true, rows: _mdReadPairs_().pairs });
}

// Reemplaza las filas de MOVIE_DIRECTORS de cada película indicada por una
// fila por director, en el orden dado. Solo toca A:B (C en adelante son
// fórmulas que se recalculan solas). Las demás películas quedan igual.
// items: [{ movie_id: 10681, directors: ['Andrew Stanton'] }]
function handleReplaceMovieDirectors(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var read = _mdReadPairs_(), md = read.sheet, pairs = read.pairs;
    var repl = {};
    (items || []).forEach(function (it) {
      var dirs = (it.directors || []).map(function (d) { return String(d).trim(); }).filter(String);
      if (it.movie_id !== '' && it.movie_id !== null && dirs.length) repl[String(it.movie_id)] = { id: it.movie_id, dirs: dirs };
    });
    var done = {}, out = [];
    pairs.forEach(function (r) {
      var k = String(r[0]);
      if (!repl[k]) { out.push(r); return; }
      if (done[k]) return;
      done[k] = true;
      repl[k].dirs.forEach(function (d) { out.push([r[0], d]); });
    });
    var added = 0;
    Object.keys(repl).forEach(function (k) {
      if (done[k]) return;
      repl[k].dirs.forEach(function (d) { out.push([repl[k].id, d]); });
      added++;
    });
    var need = out.length + 1;
    if (md.getMaxRows() < need) md.insertRowsAfter(md.getMaxRows(), need - md.getMaxRows());
    md.getRange(2, 1, Math.max(pairs.length, out.length), 2).clearContent();
    if (out.length) md.getRange(2, 1, out.length, 2).setValues(out);
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, before: pairs.length, after: out.length,
      replaced: Object.keys(done).length, addedMovies: added });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Cambia target_director / source_director en RELATIONS. Cada item da la fila,
// el lado, el nombre esperado y el nuevo; si la celda ya no tiene el nombre
// esperado, no se toca.
// items: [{ row: 12, side: 'target', from: 'Joel Coen & Ethan Coen', to: 'Joel Coen' }]
function handleSetRelationDirectors(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var rel = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('RELATIONS');
    var header = rel.getRange(1, 1, 1, rel.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
    var results = (items || []).map(function (it) {
      var c = header.indexOf(it.side + '_director');
      if (c < 0) return { row: it.row, ok: false, error: 'lado inválido' };
      var cell = rel.getRange(Number(it.row), c + 1);
      var cur = String(cell.getValue()).trim();
      if (cur !== String(it.from).trim()) return { row: it.row, ok: false, error: 'tiene "' + cur + '"' };
      cell.setValue(String(it.to).trim());
      return { row: it.row, side: it.side, ok: true };
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Borra filas de DIRECTORS. Cada item da la fila y el nombre que se espera
// en la columna A; si no coincide (la hoja cambió), esa fila no se toca.
// Se borran de abajo hacia arriba para que los números de fila no se corran.
// items: [{ row: 889, director: 'Roger Donaldson' }]
function handleDeleteDirectors(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var sorted = (items || []).slice().sort(function (a, b) { return Number(b.row) - Number(a.row); });
    var results = sorted.map(function (it) {
      var row = Number(it.row), name = String(it.director || '').trim();
      if (!(row >= 2)) return { row: it.row, director: name, ok: false, error: 'fila inválida' };
      var actual = String(sheet.getRange(row, 1).getValue()).trim();
      if (actual !== name) return { row: row, director: name, ok: false, error: 'en esa fila está "' + actual + '"' };
      sheet.deleteRow(row);
      return { row: row, director: name, ok: true };
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function handleSetDirectorFields(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var header = values[0].map(function (h) { return String(h).trim(); });
    var colIdx = {};
    DIRECTOR_FILLABLE_COLS.forEach(function (c) {
      var i = header.indexOf(c);
      if (i < 0) throw new Error('DIRECTORS no tiene la columna "' + c + '"');
      colIdx[c] = i;
    });
    var rowByName = {};
    for (var r = 1; r < values.length; r++) {
      var name = String(values[r][0]).trim();
      if (name && rowByName[name] === undefined) rowByName[name] = r;
    }
    var results = (items || []).map(function (it) {
      var name = String((it && it.director) || '').trim();
      var r = rowByName[name];
      if (r === undefined) return { director: name, ok: false, error: 'no encontrado' };
      var written = [], skipped = [];
      Object.keys((it && it.changes) || {}).forEach(function (c) {
        if (colIdx[c] === undefined) { skipped.push(c + ' (columna no permitida)'); return; }
        var cur = values[r][colIdx[c]];
        // overwrite: true corrige un valor existente (ej. un id equivocado).
        if (cur !== '' && cur !== null && !(it && it.overwrite)) { skipped.push(c + ' (ya tenía valor)'); return; }
        sheet.getRange(r + 1, colIdx[c] + 1).setValue(it.changes[c]);
        values[r][colIdx[c]] = it.changes[c];
        written.push(c);
      });
      return { director: name, ok: true, row: r + 1, written: written, skipped: skipped };
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Agrega directores nuevos al final de DIRECTORS. Cada fila nueva copia (en
// R1C1, así las referencias quedan relativas a su propia fila) las fórmulas
// por fila de la última fila con director; las columnas que se calculan con
// un ARRAYFORMULA en el encabezado no tienen fórmula en el cuerpo y quedan
// vacías. Después escribe el nombre y los campos curados permitidos.
// Un nombre que ya existe en DIRECTORS se salta.
// items: [{ director: 'Ross White', changes: { id: 123, country: 'UK' } }]
function handleAddDirectors(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var lastCol = sheet.getLastColumn();
    var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
    var colIdx = {};
    DIRECTOR_FILLABLE_COLS.forEach(function (c) {
      var i = header.indexOf(c);
      if (i < 0) throw new Error('DIRECTORS no tiene la columna "' + c + '"');
      colIdx[c] = i;
    });
    var names = sheet.getRange(1, 1, sheet.getMaxRows(), 1).getValues();
    var lastRow = 1, existing = {};
    names.forEach(function (r, i) {
      var n = String(r[0]).trim();
      if (i > 0 && n) { lastRow = i + 1; existing[n] = true; }
    });
    var template = sheet.getRange(lastRow, 1, 1, lastCol).getFormulasR1C1()[0];

    var toAdd = [], results = [];
    (items || []).forEach(function (it) {
      var name = String((it && it.director) || '').trim();
      if (!name) return;
      if (existing[name]) { results.push({ director: name, ok: false, error: 'ya existe' }); return; }
      existing[name] = true;
      toAdd.push(it);
    });
    if (toAdd.length) {
      var start = lastRow + 1;
      if (sheet.getMaxRows() < start + toAdd.length - 1) {
        sheet.insertRowsAfter(sheet.getMaxRows(), start + toAdd.length - 1 - sheet.getMaxRows());
      }
      var formulas = toAdd.map(function () { return template.slice(); });
      // Solo las columnas con fórmula en la plantilla; el resto no se toca.
      template.forEach(function (f, c) {
        if (!f) return;
        sheet.getRange(start, c + 1, toAdd.length, 1)
          .setFormulasR1C1(formulas.map(function (row) { return [row[c]]; }));
      });
      sheet.getRange(start, 1, toAdd.length, 1)
        .setValues(toAdd.map(function (it) { return [String(it.director).trim()]; }));
      toAdd.forEach(function (it, k) {
        var written = [];
        Object.keys(it.changes || {}).forEach(function (c) {
          if (colIdx[c] === undefined) return;
          sheet.getRange(start + k, colIdx[c] + 1).setValue(it.changes[c]);
          written.push(c);
        });
        results.push({ director: String(it.director).trim(), ok: true, row: start + k, written: written });
      });
    }
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, templateRow: lastRow, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function _jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ── Series: una fila por serie en MOVIES ──
// Los ids de TMDB de series y de películas son espacios distintos y se
// repiten entre sí, así que una serie usa id "tv<serie>" (ej. tv1396): nunca
// choca con un id numérico de película y todo lo que ya busca filas por id
// (duelos, setFields, borrar) sigue funcionando igual. `director` lleva al
// creador del show (el "autor" de la serie), así cuenta en
// MOVIE_DIRECTORS/DIRECTORS como sus películas. `type` = "series".
// (Hasta el 2026-11-30 la unidad era la temporada, id "tv<serie>s<n>";
// convertSeasonsToShows pasó esas filas a una por serie.)
var SERIES_COLS = ['type', 'show_id'];

function _isMovieTmdbId_(id) {
  return /^\d+$/.test(String(id || '').trim());
}

function handleAddShows(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    return _jsonOut_(_addShows_(items));
  } finally {
    lock.releaseLock();
  }
}

// Importación única de las series de Serializd (series_serializd.csv). Ya
// corrió (SERIALIZD_OFFSET = total), así que hoy no hace nada; queda para
// que la app no falle si la llama.
var SERIALIZD_IDS = [43,64513,10283,4589,65495,246,119100,4613,60059,39754,42009,61222,1621,1396,80671,18347,30991,42699,75208,81349,12609,12971,33153,60622,2207,67070,2742,1668,615,70573,35466,40075,88329,537,1425,1100,19614,2710,222023,312697,67195,84958,34001,4607,86831,67744,2004,279471,73411,61889,38472,64254,1421,849,62560,63351,82193,92830,63926,109939,61617,8592,110492,6024,115497,1554,60625,2723,65170,1400,61664,19885,1274,90705,93405,61175,66732,84777,65708,92432,128876,1418,76479,65494,74577,69478,2490,54344,33880,76887,70331,96713,2316,2996,87739,204284,456,247767,36243,1402,1438,62699,46638,63535,75214,85271,63247,91363,83631,14769];
var SERIALIZD_CHUNK = 4;

function handleImportSerializd() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var props = PropertiesService.getScriptProperties();
    var offset = Number(props.getProperty('SERIALIZD_OFFSET') || 0);
    var total = SERIALIZD_IDS.length;
    if (offset >= total) return _jsonOut_({ ok: true, done: true, offset: total, total: total, created: [], errors: [] });
    var chunk = SERIALIZD_IDS.slice(offset, offset + SERIALIZD_CHUNK).map(function (id) { return { showId: id }; });
    var res = _addShows_(chunk);
    if (!res.ok) return _jsonOut_(res);
    offset = Math.min(offset + SERIALIZD_CHUNK, total);
    props.setProperty('SERIALIZD_OFFSET', String(offset));
    return _jsonOut_({ ok: true, done: offset >= total, offset: offset, total: total, created: res.created, errors: res.errors });
  } finally {
    lock.releaseLock();
  }
}

// Header de MOVIES con las columnas de series agregadas si faltan.
function _moviesHeaderWithSeries_(sheet) {
  var lastCol = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  var missing = SERIES_COLS.filter(function (c) { return header.indexOf(c) === -1; });
  if (missing.length) {
    sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
    header = header.concat(missing);
  }
  return header;
}

// Trae /tv/{id} de cada serie (fetchAll de a 20). Devuelve
// [{showId, d} | {showId, error}].
function _fetchShows_(showIds) {
  var apiKey = getTmdbApiKey_();
  var q = '?api_key=' + encodeURIComponent(apiKey) + '&language=en-US';
  var out = [];
  for (var i = 0; i < showIds.length; i += 20) {
    var batch = showIds.slice(i, i + 20);
    UrlFetchApp.fetchAll(batch.map(function (id) {
      return { url: 'https://api.themoviedb.org/3/tv/' + id + q, muteHttpExceptions: true };
    })).forEach(function (res, j) {
      if (res.getResponseCode() !== 200) out.push({ showId: batch[j], error: 'TMDB ' + res.getResponseCode() });
      else out.push({ showId: batch[j], d: JSON.parse(res.getContentText()) });
    });
  }
  return out;
}

// Campos de la fila de una serie a partir del detalle de TMDB.
function _showFields_(showId, d) {
  var creators = (d.created_by || []).map(function (c) { return c.name; });
  var runtimes = d.episode_run_time || [];
  var epRuntime = runtimes.length ? runtimes[0] : (d.last_episode_to_air && d.last_episode_to_air.runtime) || 0;
  var runtime = epRuntime && d.number_of_episodes ? epRuntime * d.number_of_episodes : '';
  var air = d.first_air_date || '';
  return {
    id: 'tv' + showId,
    movie: d.name,
    year: air ? Number(air.substring(0, 4)) : '',
    director: creators.join(', '),
    genre: (d.genres || []).map(function (g) { return g.name; }).join(', '),
    rating: 0,
    diary_count: 0,
    poster_path: d.poster_path || '',
    country: (d.production_countries || []).map(function (c) { return c.name; }).join(', '),
    original_language: d.original_language || '',
    runtime: runtime,
    overview: d.overview || '',
    vote_average: d.vote_average || '',
    vote_count: d.vote_count || '',
    backdrop_path: d.backdrop_path || '',
    type: 'series',
    show_id: Number(showId),
  };
}

function _fieldsToRow_(header, fields) {
  var row = new Array(header.length).fill('');
  Object.keys(fields).forEach(function (k) {
    var c = header.indexOf(k);
    if (c > -1) row[c] = fields[k];
  });
  return row;
}

// Núcleo de addShows, sin lock (lo toma quien llama). items: [{showId}].
// Agrega una fila por serie que todavía no esté (rating 0 = Watchlist).
function _addShows_(items) {
  if (!getTmdbApiKey_()) return { ok: false, error: 'Falta configurar TMDB_API_KEY en Script Properties.' };
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var header = _moviesHeaderWithSeries_(sheet);
    var idCol = header.indexOf('id');
    var n = Math.max(sheet.getLastRow() - 1, 0);
    var existing = {};
    if (n) {
      sheet.getRange(2, idCol + 1, n, 1).getValues().forEach(function (r) {
        if (r[0] !== '' && r[0] !== null) existing[String(r[0]).trim()] = true;
      });
    }
    var showIds = (items || []).map(function (it) { return String(it.showId || '').trim(); })
      .filter(function (id) { return _isMovieTmdbId_(id) && !existing['tv' + id]; });
    var rows = [];
    var created = [];
    var errors = [];
    _fetchShows_(showIds).forEach(function (s) {
      if (s.error) { errors.push(s.showId + ': ' + s.error); return; }
      if (existing['tv' + s.showId]) return;
      var fields = _showFields_(s.showId, s.d);
      fields.elo_rating = _computeWatchlistElo_(fields.vote_average, fields.vote_count);
      rows.push(_fieldsToRow_(header, fields));
      created.push(fields.movie);
      existing[fields.id] = true;
    });
    if (rows.length) {
      sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
    }
    SpreadsheetApp.flush();
    return { ok: true, created: created, errors: errors };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function _parseRating_(raw) {
  return typeof raw === 'number' ? raw : parseFloat(String(raw).replace(',', '.')) || 0;
}

// Lee solo las columnas pedidas (no la hoja entera: overview/cast/etc. son
// la mayor parte del peso). Devuelve {header, n, col(name) -> índice,
// get(name) -> array de valores de las filas 2..última}. Crea elo_ops al
// final del header si falta y se pide con create=true.
function _readColumns_(sheet, names, create) {
  var lastCol = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  if (create && header.indexOf(ELO_OPS_COL) === -1) {
    sheet.getRange(1, lastCol + 1).setValue(ELO_OPS_COL);
    header.push(ELO_OPS_COL);
  }
  var n = Math.max(sheet.getLastRow() - 1, 0);
  var data = {};
  names.forEach(function (name) {
    var c = header.indexOf(name);
    data[name] = c === -1 || n === 0
      ? null
      : sheet.getRange(2, c + 1, n, 1).getValues().map(function (r) { return r[0]; });
  });
  return {
    header: header,
    n: n,
    col: function (name) { return header.indexOf(name); },
    get: function (name) { return data[name]; },
  };
}

// Índice tmdbId -> fila (0-based dentro de los datos), con title|year de
// fallback solo para filas sin tmdbId — mismo criterio que doPost.
function _rowIndex_(cols) {
  var ids = cols.get('id') || [];
  var titles = cols.get('movie') || [];
  var years = cols.get('year') || [];
  var byId = {};
  var byTitleYear = {};
  for (var i = 0; i < cols.n; i++) {
    var id = String(ids[i] || '').trim();
    if (id) byId[id] = i;
    else if (titles[i]) byTitleYear[titles[i] + '|' + String(years[i] || '')] = i;
  }
  return function (item) {
    var id = String(item.tmdbId || '').trim();
    var r = id ? byId[id] : byTitleYear[item.title + '|' + String(item.year || '')];
    return r === undefined ? -1 : r;
  };
}

// ── Rewatch ──
// Pelis ya vistas que querés rever. `rewatch` marca la fila (1 / vacío) y
// rw_elo/rw_games/rw_win/rw_loss son un Elo APARTE ("cuál rever primero"),
// que no toca elo_rating (el ranking de calidad). rw_ops cumple el mismo rol
// que elo_ops para los duelos del modo Rewatch. Las columnas se agregan al
// final de MOVIES la primera vez que hacen falta.
var RW_COLS = { flag: 'rewatch', elo: 'rw_elo', games: 'rw_games', win: 'rw_win', loss: 'rw_loss', ops: 'rw_ops' };

function _ensureRewatchCols_(sheet) {
  var lastCol = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  var missing = [RW_COLS.flag, RW_COLS.elo, RW_COLS.games, RW_COLS.win, RW_COLS.loss, RW_COLS.ops]
    .filter(function (c) { return header.indexOf(c) === -1; });
  if (missing.length) {
    sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
  }
}

function _isRewatchFlag_(v) {
  if (v === true) return true;
  var s = String(v == null ? '' : v).trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'false' && s !== 'no';
}

function handleEloOps(ops) {
  if (!Array.isArray(ops) || !ops.length) return _jsonOut_({ ok: true, results: [], rows: [] });
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var anyRw = ops.some(function (op) { return op && op.target === 'rw'; });
    if (anyRw) _ensureRewatchCols_(sheet);
    var names = ['id', 'movie', 'year', 'rating', 'elo_rating', 'elo_games', 'elo_win', 'elo_loss', ELO_OPS_COL];
    if (anyRw) names = names.concat([RW_COLS.flag, RW_COLS.elo, RW_COLS.games, RW_COLS.win, RW_COLS.loss, RW_COLS.ops]);
    var cols = _readColumns_(sheet, names, true);
    var findRow = _rowIndex_(cols);
    var ratings = cols.get('rating') || [];
    var blank = function () { return new Array(cols.n).fill(''); };
    // Un juego de columnas por destino: el Elo de calidad (main) o el de
    // Rewatch (rw). Cada op elige con op.target.
    var sets = {
      main: {
        names: { elo: 'elo_rating', games: 'elo_games', win: 'elo_win', loss: 'elo_loss', ops: ELO_OPS_COL },
        elos: cols.get('elo_rating'), games: cols.get('elo_games'), wins: cols.get('elo_win'),
        losses: cols.get('elo_loss'), ops: cols.get(ELO_OPS_COL) || blank(), touched: {},
      },
    };
    if (!sets.main.elos || !sets.main.games || !sets.main.wins || !sets.main.losses) {
      return _jsonOut_({ ok: false, error: 'Faltan columnas de elo en MOVIES.' });
    }
    var flags = [];
    if (anyRw) {
      flags = cols.get(RW_COLS.flag) || blank();
      sets.rw = {
        names: { elo: RW_COLS.elo, games: RW_COLS.games, win: RW_COLS.win, loss: RW_COLS.loss, ops: RW_COLS.ops },
        elos: cols.get(RW_COLS.elo) || blank(), games: cols.get(RW_COLS.games) || blank(),
        wins: cols.get(RW_COLS.win) || blank(), losses: cols.get(RW_COLS.loss) || blank(),
        ops: cols.get(RW_COLS.ops) || blank(), touched: {},
      };
    }

    var results = [];
    ops.forEach(function (op) {
      var target = op && op.target === 'rw' ? 'rw' : 'main';
      var set = sets[target];
      var elos = set.elos, games = set.games, wins = set.wins, losses = set.losses, opsCol = set.ops;
      var touched = set.touched;
      var r = findRow(op);
      if (r === -1) {
        results.push({ opId: op.opId, status: 'missing' });
        return;
      }
      var seen = String(opsCol[r] || '').split(',').filter(String);
      if (op.opId && seen.indexOf(op.opId) !== -1) {
        results.push({ opId: op.opId, status: 'duplicate' });
        if (!touched[r]) touched[r] = 'read';
        return;
      }
      // La peli pasó de watchlist a vista (o al revés) desde que se jugó el
      // duelo: "Marcar como vista" ya reseteó el elo, este duelo no aplica.
      if (typeof op.expectRated === 'boolean' && (_parseRating_(ratings[r]) > 0) !== op.expectRated) {
        results.push({ opId: op.opId, status: 'stale' });
        return;
      }
      // Duelo de Rewatch de una peli que ya salió de la lista ("ya la reví"
      // o la quitaste): su Elo de rewatch se limpió, este duelo no aplica.
      if (target === 'rw' && !_isRewatchFlag_(flags[r])) {
        results.push({ opId: op.opId, status: 'stale' });
        return;
      }
      var dGames = Number(op.dGames) || 0;
      var dWins = Number(op.dWins) || 0;
      var curElo = Number(elos[r]);
      elos[r] = Math.round((isFinite(curElo) && elos[r] !== '' ? curElo : Number(op.baseElo) || 1200) + (Number(op.dElo) || 0));
      games[r] = Math.max((Number(games[r]) || 0) + dGames, 0);
      wins[r] = Math.max((Number(wins[r]) || 0) + dWins, 0);
      losses[r] = Math.max((Number(losses[r]) || 0) + dGames - dWins, 0);
      if (op.opId) {
        seen.push(op.opId);
        opsCol[r] = seen.slice(-ELO_OPS_KEEP).join(',');
      }
      touched[r] = 'write';
      results.push({ opId: op.opId, status: 'applied' });
    });

    var rows = [];
    var ids = cols.get('id') || [];
    var titles = cols.get('movie') || [];
    var years = cols.get('year') || [];
    Object.keys(sets).forEach(function (target) {
      var set = sets[target];
      var c = {
        elo: cols.col(set.names.elo), games: cols.col(set.names.games), win: cols.col(set.names.win),
        loss: cols.col(set.names.loss), ops: cols.col(set.names.ops),
      };
      Object.keys(set.touched).forEach(function (k) {
        var r = Number(k);
        if (set.touched[k] === 'write') {
          sheet.getRange(r + 2, c.elo + 1).setValue(set.elos[r]);
          sheet.getRange(r + 2, c.games + 1).setValue(set.games[r]);
          sheet.getRange(r + 2, c.win + 1).setValue(set.wins[r]);
          sheet.getRange(r + 2, c.loss + 1).setValue(set.losses[r]);
          sheet.getRange(r + 2, c.ops + 1).setValue(set.ops[r]);
        }
        var row = {
          tmdbId: ids[r], title: String(titles[r]), year: years[r],
          elo: set.elos[r], games: set.games[r], wins: set.wins[r], losses: set.losses[r],
          ops: String(set.ops[r] || '').split(',').filter(String),
        };
        if (target === 'rw') row.target = 'rw';
        rows.push(row);
      });
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results, rows: rows });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Pull liviano: solo lo que cambia con los duelos/ratings (sin metadata de
// TMDB), en arrays en vez de objetos — unas decenas de KB contra los ~2.5 MB
// del pull completo. opIds: los duelos que el cliente todavía tiene en su
// cola; vuelve en `applied` cuáles de esos YA están en la Sheet, para que no
// los sume dos veces encima de lo que trae este pull.
function handlePullElo(opIds) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    _ensureRewatchCols_(sheet);
    var names = ['id', 'movie', 'year', 'rating', 'diary_count', 'elo_rating', 'elo_games', 'elo_win', 'elo_loss',
      RW_COLS.flag, RW_COLS.elo, RW_COLS.games, RW_COLS.win, RW_COLS.loss];
    var cols = _readColumns_(sheet, opIds.length ? names.concat([ELO_OPS_COL, RW_COLS.ops]) : names, false);
    var data = names.map(function (n) { return cols.get(n) || []; });
    var flagIdx = names.indexOf(RW_COLS.flag);
    var rows = [];
    for (var i = 0; i < cols.n; i++) {
      if (!data[1][i]) continue;
      var row = data.map(function (d) { return d[i] === undefined ? '' : d[i]; });
      row[flagIdx] = _isRewatchFlag_(row[flagIdx]);
      rows.push(row);
    }
    var applied = [];
    if (opIds.length) {
      var want = {};
      opIds.forEach(function (id) { want[id] = true; });
      (cols.get(ELO_OPS_COL) || []).concat(cols.get(RW_COLS.ops) || []).forEach(function (cell) {
        String(cell || '').split(',').forEach(function (id) {
          if (id && want[id]) applied.push(id);
        });
      });
    }
    return _jsonOut_({
      ok: true,
      cols: ['tmdbId', 'title', 'year', 'rating', 'plays', 'elo', 'games', 'wins', 'losses',
        'rewatch', 'rwElo', 'rwGames', 'rwWins', 'rwLosses'],
      rows: rows,
      applied: applied,
    });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  }
}

function handleDebugSheet(name) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'sheet not found: ' + name })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var values = sheet.getRange(1, 1, Math.min(5, lastRow), lastCol).getValues();
    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        gid: sheet.getSheetId(),
        lastRow: lastRow,
        lastCol: lastCol,
        sample: values,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Diagnóstico puntual para el caso de "Long Way Back Home": deleteRow()
// reporta éxito repetidas veces pero la fila sigue estando ahí. Chequea
// protecciones (de rango y de la hoja entera), filtros y filas
// congeladas — cualquiera de esas cosas puede bloquear una escritura sin
// que Apps Script tire una excepción capturable.
function handleDiagnoseRow(tmdbId, title, year) {
  try {
    if (!tmdbId && !title) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Falta tmdbId o title.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var found = findMovieRowByTmdbId_(values, header, tmdbId, title, year);
    if (found.rowIndex === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({
          ok: false,
          error: movieNotFoundError_(found, tmdbId, title, year),
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var rowIndex = found.rowIndex;
    var sheetRow = rowIndex + 1;

    var sheetProtections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
    var rangeProtections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
    var protectionInfo = rangeProtections.map(function (p) {
      var r = p.getRange();
      return {
        a1: r.getA1Notation(),
        row1: r.getRow(),
        rowN: r.getRow() + r.getNumRows() - 1,
        coversTargetRow: sheetRow >= r.getRow() && sheetRow <= r.getRow() + r.getNumRows() - 1,
        canEdit: p.canEdit(),
      };
    });

    var filter = sheet.getFilter();
    var hiddenByFilter = null;
    try {
      hiddenByFilter = sheet.isRowHiddenByFilter(sheetRow);
    } catch (e) {
      hiddenByFilter = 'error: ' + String(e);
    }
    var namedRanges = SpreadsheetApp.getActiveSpreadsheet().getNamedRanges().map(function (nr) {
      return { name: nr.getName(), a1: nr.getRange().getA1Notation() };
    });

    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        title: title,
        sheetRow: sheetRow,
        isSheetProtected: sheetProtections.length > 0,
        sheetProtectionCanEdit: sheetProtections.length > 0 ? sheetProtections[0].canEdit() : null,
        rangeProtectionsCount: rangeProtections.length,
        rangeProtectionsCoveringRow: protectionInfo.filter(function (p) { return p.coversTargetRow; }),
        hasFilter: !!filter,
        hiddenByFilter: hiddenByFilter,
        frozenRows: sheet.getFrozenRows(),
        maxRows: sheet.getMaxRows(),
        lastRow: sheet.getLastRow(),
        namedRangesCount: namedRanges.length,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err), stack: err && err.stack ? String(err.stack) : null })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleCreateSheet(data) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var name = data.sheetName;
    var headers = data.headers || [];
    var rows = data.rows || [];

    var sheet = ss.getSheetByName(name);
    if (sheet) {
      ss.deleteSheet(sheet);
    }
    sheet = ss.insertSheet(name);

    if (headers.length > 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    if (rows.length > 0) {
      sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    }

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, sheet: name, rows: rows.length })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// `row` (opcional, 1-based, número real de fila de la Sheet) es un
// escape hatch de administración para el caso en que 2 filas comparten
// tmdbId Y title Y year (duplicado real de datos, ej. "A Summer's Tale" con
// apóstrofe recto vs. tipográfico) — ahí ni tmdbId ni title+year alcanzan
// para desambiguar, así que se apunta directo a la fila ya identificada a
// mano (ej. vía findDuplicateTmdbIds). No lo usa ningún cliente, solo yo
// desde curl para limpiezas puntuales.
function handleDeleteMovie(tmdbId, title, year, row) {
  // Confirmado en producción: sin lock, dos ejecuciones concurrentes de
  // este script (cada vez más probables desde que hay sync en segundo
  // plano, Background Sync y un refresco automático cada 20s desde varias
  // pestañas) pueden pisarse — deleteRow() reporta éxito pero la fila
  // sigue estando ahí, porque otra ejecución concurrente escribió su
  // propia copia (desactualizada) de la Sheet encima. El lock serializa
  // las ejecuciones de este script; el flush fuerza a que el borrado
  // quede escrito de verdad antes de contestar "ok".
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' })
    ).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    if (!tmdbId && !title && !row) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Falta tmdbId, title o row a borrar.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');

    // Causa real encontrada en producción (caso "Long Way Back Home"):
    // deleteRow() reporta éxito sin tirar excepción, pero la fila sigue
    // estando ahí si un filtro activo (Data > Crear un filtro) la tiene
    // oculta en ese momento — confirmado con isRowHiddenByFilter(). Sacar
    // el filtro (no borra datos, solo la vista/criterio) antes de tocar
    // filas evita el problema de raíz en vez de solo mitigarlo.
    var filter = sheet.getFilter();
    if (filter) filter.remove();

    // Borrado por `row`: BUG YA CORREGIDO — antes esto reusaba el loop de
    // reintentos de abajo, que en cada vuelta releía `row` como índice fijo
    // y volvía a borrar esa MISMA posición, que después de la primera vez
    // ya era una fila distinta (todo lo de abajo se corre para arriba) —
    // terminaba borrando 4 filas en cascada en vez de 1. Acá es un intento
    // único: se lee el contenido de esa fila ANTES de borrar (para
    // devolverlo y poder confirmar a ojo qué se borró) y se borra una sola
    // vez, sin loop.
    if (row) {
      var valuesForRow = sheet.getDataRange().getValues();
      var titleColForRow = valuesForRow[0].indexOf('movie');
      var idColForRow = valuesForRow[0].indexOf('id');
      var yearColForRow = valuesForRow[0].indexOf('year');
      var rowIdx = row - 1;
      if (rowIdx < 1 || rowIdx >= valuesForRow.length) {
        return ContentService.createTextOutput(
          JSON.stringify({ ok: false, error: 'Fila ' + row + ' fuera de rango.' })
        ).setMimeType(ContentService.MimeType.JSON);
      }
      var deletedRow = {
        row: row,
        title: valuesForRow[rowIdx][titleColForRow],
        year: valuesForRow[rowIdx][yearColForRow],
        tmdbId: valuesForRow[rowIdx][idColForRow],
      };
      sheet.deleteRow(row);
      SpreadsheetApp.flush();
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, deletedRow: deletedRow })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Además, releemos la Sheet después de cada intento y solo contestamos
    // "ok" cuando la fila de verdad ya no aparece — si sigue, reintentamos
    // unas veces antes de rendirnos con un error real en vez de un falso
    // positivo (red de contención por si hay otra causa además del filtro).
    for (var attempt = 0; attempt < 4; attempt++) {
      var values = sheet.getDataRange().getValues();
      var header = values[0];
      var found = findMovieRowByTmdbId_(values, header, tmdbId, title, year);
      var rowIndex = found.rowIndex;
      if (rowIndex === -1) {
        // Ya no está — sea porque este mismo intento recién la borró, o
        // porque ya no estaba desde antes de este pedido (doble click,
        // pedido repetido tras un timeout, etc.): el objetivo de "borrar
        // esta peli" ya está cumplido en cualquiera de los dos casos, así
        // que este endpoint contesta ok:true siempre — no solo cuando fue
        // este mismo intento el que la borró (attempt > 0). Antes devolvía
        // error si nunca la encontraba, lo que un cliente que revierte su
        // borrado optimista al ver ok:false (ver watchlist.html) interpreta
        // como "no se pudo borrar" y la vuelve a mostrar en un loop, aunque
        // la peli ya no esté — nunca vuelve a estar "ya borrada" en éxito.
        // Excepción: `ambiguous` sí es un error real — hay 2+ filas
        // candidatas (mismo tmdbId duplicado, o mismo title+year sin
        // tmdbId), sería una apuesta a ciegas borrar cualquiera de las dos.
        if (found.ambiguous) {
          return ContentService.createTextOutput(
            JSON.stringify({ ok: false, error: movieNotFoundError_(found, tmdbId, title, year) + ' No se borra ninguna.' })
          ).setMimeType(ContentService.MimeType.JSON);
        }
        return ContentService.createTextOutput(
          JSON.stringify({ ok: true, deleted: tmdbId || title })
        ).setMimeType(ContentService.MimeType.JSON);
      }
      sheet.deleteRow(rowIndex + 1);
      SpreadsheetApp.flush();
      Utilities.sleep(400);
    }
    return ContentService.createTextOutput(
      JSON.stringify({
        ok: false,
        error: 'El borrado no se pudo confirmar después de varios intentos — probá de nuevo.',
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function handleSnapshot(data) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('HISTORY');
    if (!sheet) {
      sheet = ss.insertSheet('HISTORY');
      sheet.appendRow(['timestamp', 'movie', 'tmdb_id', 'rank', 'elo']);
    }
    var tsChile = Utilities.formatDate(
      new Date(data.timestamp),
      'America/Santiago',
      'yyyy-MM-dd HH:mm:ss'
    );
    var entries = data.entries || [];
    var rows = entries.map(function (e) {
      return [tsChile, e.title, e.tmdbId || '', e.rank, e.elo];
    });
    if (rows.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, rows.length, 5).setValues(rows);
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, snapshotRows: rows.length })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  if (!_isAuthorized_(e)) return _unauthorizedResponse_();
  if (e && e.parameter && e.parameter.action === 'pull') {
    return handlePull();
  }
  if (e && e.parameter && e.parameter.action === 'pullMovieDirectors') {
    return handlePullMovieDirectors();
  }
  if (e && e.parameter && e.parameter.action === 'fixDirectorsHeader') {
    // DIRECTORS!A1 tiene que decir "director": lo usan MovieDirectors.js y
    // grafo.ipynb. Solo escribe si la celda está vacía.
    var dsh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
    var a1 = dsh.getRange(1, 1);
    var before = String(a1.getValue());
    if (before.trim() === '') a1.setValue('director');
    return _jsonOut_({ ok: true, before: before, after: String(a1.getValue()) });
  }
  if (e && e.parameter && e.parameter.action === 'pullWatchlist') {
    return handlePullWatchlist();
  }
  if (e && e.parameter && e.parameter.action === 'pullTitles') {
    return handlePullTitles();
  }
  if (e && e.parameter && e.parameter.action === 'recomputeWatchlistElo') {
    return handleRecomputeWatchlistElo();
  }
  if (e && e.parameter && e.parameter.action === 'pullHistory') {
    return handlePullHistory();
  }
  if (e && e.parameter && e.parameter.action === 'tmdbSearch') {
    return handleTmdbSearch(e.parameter.query || '', e.parameter.kind || '');
  }
  if (e && e.parameter && e.parameter.action === 'tmdbSearchWide') {
    return handleTmdbSearchWide(e.parameter.query || '', e.parameter.year || '');
  }
  if (e && e.parameter && e.parameter.action === 'fixTmdbMatch') {
    return handleFixTmdbMatch(
      e.parameter.tmdbId || '',
      e.parameter.newId || '',
      e.parameter.title || '',
      e.parameter.year || '',
      e.parameter.row ? Number(e.parameter.row) : null
    );
  }
  if (e && e.parameter && e.parameter.action === 'setField') {
    return handleSetField(
      e.parameter.tmdbId || '',
      e.parameter.col || '',
      e.parameter.value || '',
      e.parameter.title || '',
      e.parameter.year || ''
    );
  }
  if (e && e.parameter && e.parameter.action === 'setFields') {
    return handleSetFields(
      e.parameter.tmdbId || '',
      e.parameter.changes || '[]',
      e.parameter.title || '',
      e.parameter.year || ''
    );
  }
  if (e && e.parameter && e.parameter.action === 'relationsMeta') {
    return handleRelationsMeta();
  }
  if (e && e.parameter && e.parameter.action === 'directorsList') {
    return handleDirectorsList();
  }
  if (e && e.parameter && e.parameter.action === 'directorRelations') {
    return handleDirectorRelations(e.parameter.director || '');
  }
  if (e && e.parameter && e.parameter.action === 'searchMovies') {
    return handleSearchMovies(e.parameter.query || '');
  }
  if (e && e.parameter && e.parameter.action === 'tmdbFindByImdb') {
    return handleTmdbFindByImdb(e.parameter.imdbId || '');
  }
  if (e && e.parameter && e.parameter.action === 'tmdbImages') {
    return handleTmdbImages(e.parameter.id || '');
  }
  if (e && e.parameter && e.parameter.action === 'normalizePosterPaths') {
    return handleNormalizePosterPaths();
  }
  if (e && e.parameter && e.parameter.action === 'tmdbDetails') {
    return handleTmdbDetails(e.parameter.id || '');
  }
  if (e && e.parameter && e.parameter.action === 'debugSheet') {
    return handleDebugSheet(e.parameter.name || '');
  }
  if (e && e.parameter && e.parameter.action === 'diagnoseRow') {
    return handleDiagnoseRow(e.parameter.tmdbId || '', e.parameter.title || '', e.parameter.year || '');
  }
  if (e && e.parameter && e.parameter.action === 'cleanTitleYearSuffix') {
    return handleCleanTitleYearSuffix(e.parameter.dryRun === 'true');
  }
  if (e && e.parameter && e.parameter.action === 'findDuplicateTmdbIds') {
    return handleFindDuplicateTmdbIds();
  }
  if (e && e.parameter && e.parameter.action === 'addColumns') {
    try {
      agregarColumnasMovies_();
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true })
      ).setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: String(err) })
      ).setMimeType(ContentService.MimeType.JSON);
    }
  }
  if (e && e.parameter && e.parameter.action === 'undoRoofSexMistake') {
    try {
      var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
      var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      var eloCol = header.indexOf('elo_rating');
      // Fila 3368 = la "Roof Sex" real y distinta del duplicado corrupto
      // ("\nRoof Sex" en la 5340), pisada sin querer por fixBrokenElo por
      // matchear las dos filas solo por id de TMDB. Su elo real era 1198.
      sheet.getRange(3368, eloCol + 1).setValue(1198);
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, restaurado: 'fila 3368 (Roof Sex) a elo 1198' })
      ).setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: String(err) })
      ).setMimeType(ContentService.MimeType.JSON);
    }
  }
  if (e && e.parameter && e.parameter.action === 'fixBrokenElo') {
    try {
      var resultado = arreglarEloRotos_();
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, arregladas: resultado })
      ).setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: String(err) })
      ).setMimeType(ContentService.MimeType.JSON);
    }
  }
  if (e && e.parameter && e.parameter.action === 'backfillStart') {
    return handleBackfillStart(e.parameter.force === 'true');
  }
  if (e && e.parameter && e.parameter.action === 'backfillStatus') {
    return handleBackfillStatus();
  }
  if (e && e.parameter && e.parameter.action === 'backfillStop') {
    return handleBackfillStop();
  }
  if (e && e.parameter && e.parameter.action === 'backfillRunOnce') {
    return handleBackfillRunOnce(e.parameter.force === 'true');
  }
  if (e && e.parameter && e.parameter.action === 'auditStart') {
    return handleAuditStart();
  }
  if (e && e.parameter && e.parameter.action === 'auditStatus') {
    return handleAuditStatus();
  }
  if (e && e.parameter && e.parameter.action === 'auditStop') {
    return handleAuditStop();
  }
  if (e && e.parameter && e.parameter.action === 'auditRunOnce') {
    return handleAuditRunOnce();
  }
  return ContentService.createTextOutput(
    JSON.stringify({ ok: true, msg: "Cine Elo webhook activo" })
  ).setMimeType(ContentService.MimeType.JSON);
}

// Mismas acciones que iniciarBackfillTmdb/progresoBackfillTmdb/
// detenerBackfillTmdb, pero accesibles por URL (desde el celu, sin pasar
// por el editor de Apps Script). backfillStart corre el primer lote antes
// de responder, así que la respuesta puede tardar un rato.
function handleBackfillStart(force) {
  try {
    if (force) {
      var props = PropertiesService.getScriptProperties();
      props.setProperty(BACKFILL_ROW_PROP, '2');
      props.setProperty(BACKFILL_FORCE_PROP, 'true');
    }
    iniciarBackfillTmdb(false);
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, force: !!force, progreso: _backfillProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleBackfillStatus() {
  try {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _backfillProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleBackfillStop() {
  try {
    detenerBackfillTmdb();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _backfillProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Diagnóstico: corre backfillTmdbBatch_ una vez, sincrónico, y devuelve el
// error completo (con stack) si explota — para ver qué está pasando cuando
// el trigger falla en silencio y no queda otra forma de ver el log.
function handleBackfillRunOnce(force) {
  try {
    if (force) {
      var props = PropertiesService.getScriptProperties();
      props.setProperty(BACKFILL_ROW_PROP, '2');
      props.setProperty(BACKFILL_FORCE_PROP, 'true');
    }
    var resultado = backfillTmdbBatch_();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _backfillProgreso_(), debug: resultado ? resultado.debug : null })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({
        ok: false,
        error: String(err),
        stack: err && err.stack ? String(err.stack) : null,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleAuditStart() {
  try {
    iniciarAuditoriaTmdb(false);
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _auditoriaProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleAuditStatus() {
  try {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _auditoriaProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleAuditStop() {
  try {
    detenerAuditoriaTmdb();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _auditoriaProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleAuditRunOnce() {
  try {
    auditarTmdbBatch_();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, progreso: _auditoriaProgreso_() })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({
        ok: false,
        error: String(err),
        stack: err && err.stack ? String(err.stack) : null,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function compartirHojaPublica() {
  var id = SpreadsheetApp.getActiveSpreadsheet().getId();
  DriveApp.getFileById(id).setSharing(
    DriveApp.Access.ANYONE_WITH_LINK,
    DriveApp.Permission.VIEW
  );
  Logger.log('Listo: hoja compartida como "cualquiera con el enlace: lector".');
}

// Utilidad manual: correr una sola vez para agregar las columnas nuevas de
// metadata de TMDB a MOVIES (país, idioma, duración, sinopsis, saga,
// productoras). Es idempotente: si una columna ya existe, no la duplica.
function agregarColumnasMovies_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var nuevas = [
    'country',
    'original_language',
    'runtime',
    'overview',
    'collection',
    'production_companies',
    'vote_average',
    'vote_count',
    'cast',
    'tagline',
    'backdrop_path',
    'imdb_id',
  ];
  var aAgregar = nuevas.filter(function (n) {
    return header.indexOf(n) === -1;
  });
  if (aAgregar.length === 0) {
    Logger.log('Ya estaban todas las columnas.');
    return;
  }
  sheet
    .getRange(1, header.length + 1, 1, aAgregar.length)
    .setValues([aAgregar]);
  Logger.log('Agregadas: ' + aAgregar.join(', '));
}

// Utilidad puntual (no de uso general): 5 películas quedaron con elo roto
// (vacío, "NaN", o un número absurdamente bajo tipo 31/32) — probablemente
// de un duelo de 4 viejo que se corrompió (4 de las 5 comparten exactamente
// 3 duelos jugados). No hay forma de reconstruir el elo "correcto" real sin
// el historial de rivales de esos duelos, así que las reseteamos al mismo
// valor inicial que le daría la app a una peli recién agregada con ese
// rating/veces vista — no se toca games/wins/losses, que sí se ven bien.
// 210548 (Roof Sex) sacado de esta lista a propósito: hay DOS filas con ese
// mismo id de TMDB (una legítima, otra un duplicado con el título corrupto
// "\nRoof Sex") y matchear solo por id pisó la fila legítima por error la
// primera vez — ver undoRoofSexMistake. Ya quedaron las dos arregladas a
// mano, no hace falta que este loop las vuelva a tocar.
var BROKEN_ELO_IDS = ['308', '844', '1271', '14161']; // Broken Flowers, 2046, 300, 2012

// Elo base para una peli de watchlist (sin ver, sin duelos): en vez de un
// valor fijo para todas, usamos el rating promedio de TMDB (vote_average,
// escala 0-10) pasado a la misma fórmula que _computeInitialElo_ usa para el
// rating propio (escala 0.5-5) — dividimos por 2 y aplicamos el mismo bonus.
// Sin votos (voteCount vacío/0) no hay señal real, así que queda en el
// neutro 1200 en vez de arrastrar un 0 que no significa "mala película".
function _computeWatchlistElo_(voteAverage, voteCount) {
  var v = typeof voteAverage === 'number' ? voteAverage : parseFloat(voteAverage);
  var count = typeof voteCount === 'number' ? voteCount : parseFloat(voteCount);
  if (!v || !count) return 1200;
  var r = v / 2;
  var ratingBonus = (r - 2.5) * 100;
  return Math.round(1200 + ratingBonus);
}

function _computeInitialElo_(rating, plays) {
  var r = typeof rating === 'number' ? rating : 2.5;
  var p = typeof plays === 'number' ? plays : 1;
  var ratingBonus = (r - 2.5) * 100;
  var playsBonus = Math.min(p - 1, 10) * 10;
  return Math.round(1200 + ratingBonus + playsBonus);
}

function arreglarEloRotos_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var values = sheet.getDataRange().getValues();
  var header = values[0];
  var idCol = header.indexOf('id');
  var titleCol = header.indexOf('movie');
  var ratingCol = header.indexOf('rating');
  var diaryCol = header.indexOf('diary_count');
  var eloCol = header.indexOf('elo_rating');

  var arregladas = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var idStr = String(row[idCol]);
    if (BROKEN_ELO_IDS.indexOf(idStr) === -1) continue;

    var ratingRaw = row[ratingCol];
    var rating =
      typeof ratingRaw === 'number'
        ? ratingRaw
        : parseFloat(String(ratingRaw).replace(',', '.'));
    var plays = Number(row[diaryCol]) || 1;
    var nuevoElo = _computeInitialElo_(rating, plays);
    var eloAnterior = row[eloCol];

    sheet.getRange(i + 1, eloCol + 1).setValue(nuevoElo);
    arregladas.push({
      movie: row[titleCol],
      id: idStr,
      eloAnterior: String(eloAnterior),
      eloNuevo: nuevoElo,
    });
  }
  Logger.log('Arregladas: ' + JSON.stringify(arregladas));
  return arregladas;
}

// ── Backfill de metadata de TMDB para las películas ya cargadas ──
// Con ~5000+ filas no entra en una sola ejecución (límite de 6 min de
// Apps Script), así que procesa de a lotes con un trigger cada 5 minutos
// hasta terminar, y se borra solo al llegar al final.
//
// Para arrancar: correr "iniciarBackfillTmdb" una vez.
// Para frenarlo a mitad de camino: correr "detenerBackfillTmdb" (el
// progreso queda guardado, así que "iniciarBackfillTmdb" lo retoma después).

var BACKFILL_ROW_PROP = 'BACKFILL_TMDB_ROW';
// Cuando está en 'true', el backfill vuelve a pisar TODAS las filas con id
// (no solo las que tienen algún campo vacío) — se usa para re-traducir el
// catálogo entero de español a inglés sin tener que borrar nada a mano.
var BACKFILL_FORCE_PROP = 'BACKFILL_TMDB_FORCE';
var BACKFILL_BATCH_SECONDS = 240; // margen bajo el límite de 6 min
var BACKFILL_SLEEP_MS = 150; // pausa entre tandas (no entre llamadas sueltas)
var BACKFILL_CHUNK_ROWS = 1000; // tope de filas leídas/escritas por lote
var BACKFILL_GROUP_SIZE = 40; // pedidos en paralelo por tanda (fetchAll)

function iniciarBackfillTmdb(correrPrimerLoteYa) {
  _borrarTriggerBackfill_();
  ScriptApp.newTrigger('backfillTmdbBatch_').timeBased().everyMinutes(5).create();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(BACKFILL_ROW_PROP)) {
    props.setProperty(BACKFILL_ROW_PROP, '2'); // fila 1 = encabezado
  }
  // Desde el editor conviene correr el primer lote ya mismo (da feedback
  // inmediato en el log). Desde el webhook (celular) NO, para no dejar
  // colgado el pedido HTTP varios minutos — el trigger de 5 min lo agarra solo.
  if (correrPrimerLoteYa !== false) {
    Logger.log('Backfill arrancado. Corriendo el primer lote ahora mismo...');
    backfillTmdbBatch_();
  } else {
    Logger.log('Backfill arrancado. El trigger va a correr el primer lote en breve.');
  }
}

function detenerBackfillTmdb() {
  _borrarTriggerBackfill_();
  Logger.log('Backfill pausado. El progreso queda guardado para retomar con iniciarBackfillTmdb.');
}

// Re-traduce TODO el catálogo (país/idioma/duración/sinopsis/saga/
// productoras) de español a inglés — pisa lo que ya estaba, no solo lo
// vacío. Es lo mismo que iniciarBackfillTmdb pero arrancando de cero y en
// modo "force". También accesible por URL: ?action=backfillStart&force=true
function reiniciarBackfillEnIngles() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty(BACKFILL_ROW_PROP, '2');
  props.setProperty(BACKFILL_FORCE_PROP, 'true');
  iniciarBackfillTmdb();
}

// Corré esta en cualquier momento (no toca nada, solo lee) para ver cuánto
// falta. El resultado queda en el log de la ejecución (Ver → Registros de
// ejecución, o Ctrl+Enter después de correrla).
function progresoBackfillTmdb() {
  var p = _backfillProgreso_();
  Logger.log(
    'Progreso: ' + p.hechas + ' / ' + p.total + ' filas (' + p.pct + '%).' +
    (p.completo ? ' COMPLETO.' : p.hayTrigger ? ' Trigger activo, sigue solo.' : ' Sin trigger activo — corré iniciarBackfillTmdb para retomar.')
  );
}

function _backfillProgreso_() {
  var props = PropertiesService.getScriptProperties();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var lastRow = sheet.getLastRow();
  var startRow = Number(props.getProperty(BACKFILL_ROW_PROP) || '2');
  var total = Math.max(lastRow - 1, 0); // sin contar el encabezado
  var hechas = Math.max(Math.min(startRow - 2, total), 0);
  var pct = total > 0 ? Math.round((hechas / total) * 100) : 100;
  var hayTrigger = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'backfillTmdbBatch_';
  });
  return {
    hechas: hechas,
    total: total,
    pct: pct,
    hayTrigger: hayTrigger,
    completo: startRow > lastRow,
  };
}

function _borrarTriggerBackfill_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backfillTmdbBatch_') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

function backfillTmdbBatch_() {
  var start = Date.now();
  var deadline = start + BACKFILL_BATCH_SECONDS * 1000;
  var props = PropertiesService.getScriptProperties();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var lastCol = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];

  var cols = {
    id: header.indexOf('id'),
    country: header.indexOf('country'),
    lang: header.indexOf('original_language'),
    runtime: header.indexOf('runtime'),
    overview: header.indexOf('overview'),
    collection: header.indexOf('collection'),
    companies: header.indexOf('production_companies'),
    voteAverage: header.indexOf('vote_average'),
    voteCount: header.indexOf('vote_count'),
    cast: header.indexOf('cast'),
    tagline: header.indexOf('tagline'),
    backdrop: header.indexOf('backdrop_path'),
    imdbId: header.indexOf('imdb_id'),
  };
  var faltaColumna = Object.keys(cols).some(function (k) { return cols[k] === -1; });
  if (faltaColumna) {
    Logger.log('Faltan columnas en MOVIES. Corré agregarColumnasMovies_ (o formatearHojasEstetica) primero.');
    _borrarTriggerBackfill_();
    return;
  }

  var apiKey = getTmdbApiKey_();
  var force = props.getProperty(BACKFILL_FORCE_PROP) === 'true';
  var totalProcesadas = 0;
  var totalSaltadas = 0;
  var chunks = 0;

  // Seguimos encadenando chunks de a BACKFILL_CHUNK_ROWS filas mientras
  // quede presupuesto de tiempo en esta ejecución — con fetchAll cada
  // chunk suele ser rápido, así que en una sola corrida podemos avanzar
  // bastante más que un solo chunk.
  var allDebug = [];
  while (Date.now() < deadline) {
    var lastRow = sheet.getLastRow();
    var startRow = Number(props.getProperty(BACKFILL_ROW_PROP) || '2');
    if (startRow > lastRow) {
      _borrarTriggerBackfill_();
      // Ojo: a propósito NO borramos BACKFILL_ROW_PROP acá. Dejarlo en su
      // valor final (> lastRow) es lo que hace que _backfillProgreso_
      // reporte "completo" correctamente, y de paso permite que si más
      // adelante agregás películas nuevas (lastRow crece), la próxima
      // corrida las detecte y siga solo con esas.
      if (force) props.deleteProperty(BACKFILL_FORCE_PROP);
      Logger.log(
        'Backfill completo. Total esta corrida: ' + totalProcesadas +
        ' actualizadas, ' + totalSaltadas + ' saltadas, en ' + chunks + ' chunk(s).'
      );
      return { totalProcesadas: totalProcesadas, totalSaltadas: totalSaltadas, chunks: chunks, debug: allDebug };
    }

    var resultado = _backfillChunk_(sheet, startRow, lastRow, lastCol, cols, apiKey, deadline, force);
    totalProcesadas += resultado.procesadas;
    totalSaltadas += resultado.saltadas;
    chunks++;
    allDebug = allDebug.concat(resultado.debug);
    props.setProperty(BACKFILL_ROW_PROP, String(resultado.nextRow));

    if (resultado.cortoPorTiempo) break;
  }

  var startRowFinal = Number(props.getProperty(BACKFILL_ROW_PROP) || '2');
  var lastRowFinal = sheet.getLastRow();
  Logger.log(
    'Lote: ' + totalProcesadas + ' actualizadas, ' + totalSaltadas +
    ' saltadas (sin id o ya completas), en ' + chunks + ' chunk(s). ' +
    'Sigue en fila ' + startRowFinal + ' de ' + lastRowFinal + '.'
  );
  return { totalProcesadas: totalProcesadas, totalSaltadas: totalSaltadas, chunks: chunks, debug: allDebug };
}

function _backfillChunk_(sheet, startRow, lastRow, lastCol, cols, apiKey, deadline, force) {
  var chunkSize = Math.min(lastRow - startRow + 1, BACKFILL_CHUNK_ROWS);
  var range = sheet.getRange(startRow, 1, chunkSize, lastCol);
  var values = range.getValues();
  var procesadas = 0;
  var i = values.length; // si no cortamos antes, el chunk entero queda resuelto
  var cortoPorTiempo = false;

  // Separamos las filas que realmente necesitan llamar a TMDB (tienen id y
  // les falta algo, o cualquiera con id si force==true) del resto, para
  // pedirlas en tandas en paralelo con fetchAll en vez de una por una —
  // mucho más rápido que ir de a una.
  var pendientes = [];
  for (var k = 0; k < values.length; k++) {
    var r = values[k];
    // imdbId como "gate" de la tanda de campos más nueva (rating de TMDB,
    // reparto, tagline, backdrop, imdb_id): si falta, reprocesamos la fila
    // aunque el resto (país/duración/sinopsis) ya estuviera completo.
    var yaCompleto = r[cols.country] && r[cols.runtime] && r[cols.overview] && r[cols.imdbId];
    // Las temporadas (id "tv…s…") no son películas: /movie/ no las conoce.
    if (_isMovieTmdbId_(r[cols.id]) && (force || !yaCompleto)) pendientes.push(k);
  }
  var saltadas = values.length - pendientes.length;
  var debug = [];

  for (var g = 0; g < pendientes.length; g += BACKFILL_GROUP_SIZE) {
    if (Date.now() > deadline) {
      i = pendientes[g]; // todo lo anterior a este índice ya quedó resuelto
      cortoPorTiempo = true;
      break;
    }
    var grupo = pendientes.slice(g, g + BACKFILL_GROUP_SIZE);
    // Dos pedidos por película (detalle + créditos, para el reparto) —
    // van intercalados en el mismo fetchAll para que sigan siendo paralelos.
    var requests = [];
    grupo.forEach(function (idx) {
      var tmdbId = encodeURIComponent(values[idx][cols.id]);
      requests.push({
        url: 'https://api.themoviedb.org/3/movie/' + tmdbId +
          '?api_key=' + encodeURIComponent(apiKey) + '&language=en-US',
        muteHttpExceptions: true,
      });
      requests.push({
        url: 'https://api.themoviedb.org/3/movie/' + tmdbId +
          '/credits?api_key=' + encodeURIComponent(apiKey),
        muteHttpExceptions: true,
      });
    });

    var tFetch = Date.now();
    var responses;
    try {
      responses = UrlFetchApp.fetchAll(requests);
    } catch (e) {
      responses = [];
    }
    debug.push({
      grupo: g,
      pelis: grupo.length,
      requests: requests.length,
      ms: Date.now() - tFetch,
      responses: responses.length,
    });

    for (var r2 = 0; r2 < grupo.length; r2++) {
      var row = values[grupo[r2]];
      try {
        var resp = responses[r2 * 2];
        var creditsResp = responses[r2 * 2 + 1];
        if (resp && resp.getResponseCode() === 200) {
          var d = JSON.parse(resp.getContentText());
          var country = (d.production_countries || []).map(function (c) { return c.name; }).join(', ');
          var companies = (d.production_companies || [])
            .slice(0, 3)
            .map(function (c) { return c.name; })
            .join(', ');
          var collection = d.belongs_to_collection ? d.belongs_to_collection.name : '';
          var cast = '';
          if (creditsResp && creditsResp.getResponseCode() === 200) {
            var creditsData = JSON.parse(creditsResp.getContentText());
            cast = (creditsData.cast || [])
              .slice(0, 5)
              .map(function (c) { return c.name; })
              .join(', ');
          }

          if (country && (force || !row[cols.country])) row[cols.country] = country;
          if (d.original_language && (force || !row[cols.lang])) row[cols.lang] = d.original_language;
          if (d.runtime && (force || !row[cols.runtime])) row[cols.runtime] = d.runtime;
          if (d.overview && (force || !row[cols.overview])) row[cols.overview] = d.overview;
          if (collection && (force || !row[cols.collection])) row[cols.collection] = collection;
          if (companies && (force || !row[cols.companies])) row[cols.companies] = companies;
          if (d.vote_average && (force || !row[cols.voteAverage])) row[cols.voteAverage] = d.vote_average;
          if (d.vote_count && (force || !row[cols.voteCount])) row[cols.voteCount] = d.vote_count;
          if (cast && (force || !row[cols.cast])) row[cols.cast] = cast;
          if (d.tagline && (force || !row[cols.tagline])) row[cols.tagline] = d.tagline;
          if (d.backdrop_path && (force || !row[cols.backdrop])) row[cols.backdrop] = d.backdrop_path;
          if (d.imdb_id && (force || !row[cols.imdbId])) row[cols.imdbId] = d.imdb_id;
        }
        procesadas++;
      } catch (e2) {
        // seguimos con la próxima
      }
    }
    Utilities.sleep(BACKFILL_SLEEP_MS);
  }

  // Solo se reescriben las columnas de metadata que este backfill completa —
  // antes era range.setValues(values) sobre las filas ENTERAS, leídas al
  // principio del lote: si en los segundos que tarda TMDB se guardaba un
  // duelo (elo_rating/elo_games) de alguna de esas filas, este setValues lo
  // pisaba con el valor viejo y el duelo "se reiniciaba".
  ['country', 'lang', 'runtime', 'overview', 'collection', 'companies', 'voteAverage', 'voteCount', 'cast', 'tagline', 'backdrop', 'imdbId'].forEach(function (key) {
    var c = cols[key];
    if (c == null || c < 0) return;
    sheet.getRange(startRow, c + 1, values.length, 1).setValues(values.map(function (r) { return [r[c]]; }));
  });
  return {
    nextRow: startRow + i,
    procesadas: procesadas,
    saltadas: saltadas,
    cortoPorTiempo: cortoPorTiempo,
    debug: debug,
  };
}

// ── Auditoría: título/director/poster guardados vs. lo que dice TMDB hoy ──
// Solo LEE y anota en una pestaña nueva (AUDIT_TMDB) — no toca MOVIES para
// nada. Misma infraestructura de lotes/trigger que el backfill.
//
// Para arrancar: correr "iniciarAuditoriaTmdb" una vez (o
// ?action=auditStart / auditRunOnce por URL, mismo patrón que el backfill).

var AUDIT_ROW_PROP = 'AUDIT_TMDB_ROW';
var AUDIT_SHEET_NAME = 'AUDIT_TMDB';

function iniciarAuditoriaTmdb(correrPrimerLoteYa) {
  _borrarTriggerAuditoria_();
  ScriptApp.newTrigger('auditarTmdbBatch_').timeBased().everyMinutes(5).create();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(AUDIT_ROW_PROP)) {
    props.setProperty(AUDIT_ROW_PROP, '2'); // fila 1 = encabezado
    _prepararHojaAuditoria_();
  }
  if (correrPrimerLoteYa !== false) {
    Logger.log('Auditoría arrancada. Corriendo el primer lote ahora mismo...');
    auditarTmdbBatch_();
  } else {
    Logger.log('Auditoría arrancada. El trigger va a correr el primer lote en breve.');
  }
}

function detenerAuditoriaTmdb() {
  _borrarTriggerAuditoria_();
  Logger.log('Auditoría pausada. El progreso queda guardado para retomar con iniciarAuditoriaTmdb.');
}

function progresoAuditoriaTmdb() {
  var p = _auditoriaProgreso_();
  Logger.log(
    'Progreso: ' + p.hechas + ' / ' + p.total + ' filas (' + p.pct + '%). ' +
    'Inconsistencias encontradas hasta ahora: ' + p.encontradas + '.' +
    (p.completo ? ' COMPLETO.' : p.hayTrigger ? ' Trigger activo, sigue solo.' : ' Sin trigger activo — corré iniciarAuditoriaTmdb para retomar.')
  );
}

function _auditoriaProgreso_() {
  var props = PropertiesService.getScriptProperties();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var lastRow = sheet.getLastRow();
  var startRow = Number(props.getProperty(AUDIT_ROW_PROP) || '2');
  var total = Math.max(lastRow - 1, 0);
  var hechas = Math.max(Math.min(startRow - 2, total), 0);
  var pct = total > 0 ? Math.round((hechas / total) * 100) : 100;
  var hayTrigger = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'auditarTmdbBatch_';
  });
  var auditSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUDIT_SHEET_NAME);
  var encontradas = auditSheet ? Math.max(auditSheet.getLastRow() - 1, 0) : 0;
  return {
    hechas: hechas,
    total: total,
    pct: pct,
    hayTrigger: hayTrigger,
    completo: startRow > lastRow,
    encontradas: encontradas,
  };
}

function _borrarTriggerAuditoria_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'auditarTmdbBatch_') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

function _prepararHojaAuditoria_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(AUDIT_SHEET_NAME);
  if (sheet) ss.deleteSheet(sheet);
  sheet = ss.insertSheet(AUDIT_SHEET_NAME);
  sheet.appendRow([
    'movie', 'year', 'tmdb_id', 'tmdb_title', 'coincide_titulo',
    'director_sheet', 'director_tmdb', 'coincide_director',
    'poster_sheet', 'poster_tmdb', 'coincide_poster',
    'tipo_inconsistencia', 'link_tmdb',
  ]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, 13).setFontWeight('bold');
}

// Identificador primario de una fila de MOVIES: tmdbId (columna `id`). Si no
// hay tmdbId (fila vieja, todavía sin matchear a TMDB), cae a title+year —
// nunca a título solo, porque eso es justo lo que rompía con películas
// homónimas (ej. "Wuthering Heights" 1939/1992/2011): dos filas con el mismo
// título pisándose en cualquier búsqueda/edición/borrado por texto exacto.
// `values`/`header` ya leídos por el caller (evita releer la Sheet acá).
// Devuelve { rowIndex, matchedBy } (rowIndex = índice en `values`, no fila de
// sheet — sumar 1 para sheetRow) o { rowIndex: -1 } si no encuentra nada, o
// { rowIndex: -1, ambiguous: true } si el fallback title+year tiene más de un
// candidato (no arriesga un match a ciegas).
function findMovieRowByTmdbId_(values, header, tmdbId, fallbackTitle, fallbackYear) {
  var idCol = header.indexOf('id');
  var titleCol = header.indexOf('movie');
  var yearCol = header.indexOf('year');

  var id = String(tmdbId || '').trim();
  if (id && idCol > -1) {
    var idMatches = [];
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][idCol] || '').trim() === id) idMatches.push(i);
    }
    if (idMatches.length === 1) {
      return { rowIndex: idMatches[0], matchedBy: 'tmdbId' };
    }
    if (idMatches.length > 1) {
      // Confirmado en producción (ver findDuplicateTmdbIds/incidente
      // "Roof Sex"): dos filas distintas a veces terminan con el mismo
      // tmdbId por error. Si el caller también mandó title+year, lo usamos
      // para desempatar entre las filas candidatas en vez de operar a
      // ciegas sobre la primera.
      if (fallbackTitle) {
        var narrowed = idMatches.filter(function (idx) {
          var titleOk = String(values[idx][titleCol]) === String(fallbackTitle);
          var yearOk = !fallbackYear || yearCol === -1 ||
            String(values[idx][yearCol] || '') === String(fallbackYear);
          return titleOk && yearOk;
        });
        if (narrowed.length === 1) {
          return { rowIndex: narrowed[0], matchedBy: 'tmdbId+title+year' };
        }
      }
      return { rowIndex: -1, ambiguous: true, duplicateTmdbId: true, duplicateRows: idMatches.map(function (idx) { return idx + 1; }) };
    }
    // tmdbId presente pero no encontrado: no caemos a título automáticamente
    // acá — eso escondería un tmdbId viejo/inválido detrás de un match por
    // texto potencialmente equivocado si hay 2 pelis con ese título.
  }

  if (!id && fallbackTitle) {
    var title = String(fallbackTitle);
    var year = fallbackYear != null && fallbackYear !== '' ? String(fallbackYear) : null;
    var candidate = -1;
    for (var j = 1; j < values.length; j++) {
      if (String(values[j][titleCol]) !== title) continue;
      if (year && yearCol > -1 && String(values[j][yearCol] || '') !== year) continue;
      if (candidate !== -1) {
        return { rowIndex: -1, ambiguous: true };
      }
      candidate = j;
    }
    if (candidate !== -1) return { rowIndex: candidate, matchedBy: 'title+year' };
  }

  return { rowIndex: -1 };
}

// Mensaje de error compartido por los 5 handlers que usan
// findMovieRowByTmdbId_ — distingue el caso de tmdbId duplicado (dato roto
// en la Sheet, requiere revisión manual) del caso de título+año ambiguo sin
// tmdbId, del caso de simplemente no encontrar nada.
function movieNotFoundError_(found, tmdbId, title, year) {
  if (found.duplicateTmdbId) {
    return 'tmdbId="' + tmdbId + '" está repetido en ' + found.duplicateRows.length +
      ' filas de la Sheet (filas ' + found.duplicateRows.join(', ') + ') y title/year no alcanzó para desambiguar — revisar a mano.';
  }
  if (found.ambiguous) {
    return 'Más de una fila matchea "' + title + '" (' + year + ') sin tmdbId para desambiguar.';
  }
  return 'No se encontró tmdbId="' + tmdbId + '" / title="' + title + '" en la Sheet.';
}

function _normTitle_(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/\(\d{4}\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function _normDirector_(d) {
  return String(d || '')
    .split(',')
    .map(function (s) { return s.trim().toLowerCase(); })
    .filter(Boolean)
    .sort()
    .join('|');
}

function auditarTmdbBatch_() {
  var start = Date.now();
  var deadline = start + BACKFILL_BATCH_SECONDS * 1000;
  var props = PropertiesService.getScriptProperties();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var lastCol = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var cols = {
    title: header.indexOf('movie'),
    year: header.indexOf('year'),
    id: header.indexOf('id'),
    director: header.indexOf('director'),
    poster: header.indexOf('poster_path'),
  };
  var faltaColumna = Object.keys(cols).some(function (k) { return cols[k] === -1; });
  if (faltaColumna) {
    Logger.log('Faltan columnas base en MOVIES (movie/year/id/director/poster_path).');
    _borrarTriggerAuditoria_();
    return;
  }

  var auditSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUDIT_SHEET_NAME);
  if (!auditSheet) {
    _prepararHojaAuditoria_();
    auditSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUDIT_SHEET_NAME);
  }

  var apiKey = getTmdbApiKey_();
  var totalChecked = 0;
  var totalFound = 0;
  var chunks = 0;

  while (Date.now() < deadline) {
    var lastRow = sheet.getLastRow();
    var startRow = Number(props.getProperty(AUDIT_ROW_PROP) || '2');
    if (startRow > lastRow) {
      _borrarTriggerAuditoria_();
      Logger.log(
        'Auditoría completa. Revisadas: ' + totalChecked +
        ', con inconsistencias: ' + totalFound + ', en ' + chunks + ' chunk(s).'
      );
      return;
    }

    var resultado = _auditarChunk_(sheet, auditSheet, startRow, lastRow, lastCol, cols, apiKey, deadline);
    totalChecked += resultado.checked;
    totalFound += resultado.found;
    chunks++;
    props.setProperty(AUDIT_ROW_PROP, String(resultado.nextRow));

    if (resultado.cortoPorTiempo) break;
  }

  var startRowFinal = Number(props.getProperty(AUDIT_ROW_PROP) || '2');
  var lastRowFinal = sheet.getLastRow();
  Logger.log(
    'Lote: ' + totalChecked + ' revisadas, ' + totalFound +
    ' con inconsistencias, en ' + chunks + ' chunk(s). ' +
    'Sigue en fila ' + startRowFinal + ' de ' + lastRowFinal + '.'
  );
}

function _auditarChunk_(sheet, auditSheet, startRow, lastRow, lastCol, cols, apiKey, deadline) {
  var chunkSize = Math.min(lastRow - startRow + 1, BACKFILL_CHUNK_ROWS);
  var values = sheet.getRange(startRow, 1, chunkSize, lastCol).getValues();
  var checked = 0;
  var found = 0;
  var i = values.length;
  var cortoPorTiempo = false;

  var pendientes = [];
  for (var k = 0; k < values.length; k++) {
    if (_isMovieTmdbId_(values[k][cols.id])) pendientes.push(k);
  }

  var hallazgos = [];

  for (var g = 0; g < pendientes.length; g += BACKFILL_GROUP_SIZE) {
    if (Date.now() > deadline) {
      i = pendientes[g];
      cortoPorTiempo = true;
      break;
    }
    var grupo = pendientes.slice(g, g + BACKFILL_GROUP_SIZE);
    var requests = [];
    grupo.forEach(function (idx) {
      var tmdbId = encodeURIComponent(values[idx][cols.id]);
      requests.push({
        url: 'https://api.themoviedb.org/3/movie/' + tmdbId +
          '?api_key=' + encodeURIComponent(apiKey) + '&language=en-US',
        muteHttpExceptions: true,
      });
      requests.push({
        url: 'https://api.themoviedb.org/3/movie/' + tmdbId +
          '/credits?api_key=' + encodeURIComponent(apiKey),
        muteHttpExceptions: true,
      });
    });

    var responses;
    try {
      responses = UrlFetchApp.fetchAll(requests);
    } catch (e) {
      responses = [];
    }

    for (var r2 = 0; r2 < grupo.length; r2++) {
      var row = values[grupo[r2]];
      checked++;
      try {
        var resp = responses[r2 * 2];
        var creditsResp = responses[r2 * 2 + 1];
        if (!resp || resp.getResponseCode() !== 200) continue;
        var d = JSON.parse(resp.getContentText());

        var tmdbDirector = '';
        if (creditsResp && creditsResp.getResponseCode() === 200) {
          var creditsData = JSON.parse(creditsResp.getContentText());
          tmdbDirector = (creditsData.crew || [])
            .filter(function (c) { return c.job === 'Director'; })
            .map(function (c) { return c.name; })
            .join(', ');
        }

        var sheetTitle = row[cols.title];
        var sheetDirector = row[cols.director];
        var sheetPoster = row[cols.poster];

        var titleMatch = _normTitle_(sheetTitle) === _normTitle_(d.title);
        var directorMatch = _normDirector_(sheetDirector) === _normDirector_(tmdbDirector);
        // El poster "por defecto" de TMDB cambia con el tiempo (votos de la
        // comunidad) aunque el id esté perfecto — comparar sin la barra
        // inicial (formatos viejos la guardaban sin ella) y NO usarlo solo
        // para decidir si la fila es una inconsistencia real, para no
        // llenar el reporte de falsos positivos. Se guarda igual, como dato.
        var posterMatch =
          String(sheetPoster || '').replace(/^\//, '') ===
          String(d.poster_path || '').replace(/^\//, '');

        if (!titleMatch || !directorMatch) {
          found++;
          var tipos = [];
          if (!titleMatch) tipos.push('título');
          if (!directorMatch) tipos.push('director');
          if (!posterMatch) tipos.push('poster (informativo)');
          hallazgos.push([
            sheetTitle,
            row[cols.year],
            values[grupo[r2]][cols.id],
            d.title || '',
            titleMatch ? 'sí' : 'NO',
            sheetDirector,
            tmdbDirector,
            directorMatch ? 'sí' : 'NO',
            sheetPoster,
            d.poster_path || '',
            posterMatch ? 'sí' : 'NO',
            tipos.join(' + '),
            'https://www.themoviedb.org/movie/' + values[grupo[r2]][cols.id],
          ]);
        }
      } catch (e2) {
        // seguimos con la próxima
      }
    }
    Utilities.sleep(BACKFILL_SLEEP_MS);
  }

  if (hallazgos.length > 0) {
    var startAppend = auditSheet.getLastRow() + 1;
    auditSheet
      .getRange(startAppend, 1, hallazgos.length, hallazgos[0].length)
      .setValues(hallazgos);
  }

  return {
    nextRow: startRow + i,
    checked: checked,
    found: found,
    cortoPorTiempo: cortoPorTiempo,
  };
}

function autorizarTmdb() {
  var apiKey = PropertiesService.getScriptProperties().getProperty('TMDB_API_KEY');
  var resp = UrlFetchApp.fetch(
    'https://api.themoviedb.org/3/configuration?api_key=' + encodeURIComponent(apiKey)
  );
  Logger.log(resp.getContentText());
}

function getTmdbApiKey_() {
  return PropertiesService.getScriptProperties().getProperty('TMDB_API_KEY');
}

// kind = 'tv' busca series (para agregar temporadas desde el form).
function handleTmdbSearch(query, kind) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Falta configurar TMDB_API_KEY en Script Properties.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    if (!query) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, results: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var tv = kind === 'tv';
    var url = 'https://api.themoviedb.org/3/search/' + (tv ? 'tv' : 'movie') + '?api_key=' +
      encodeURIComponent(apiKey) + '&query=' + encodeURIComponent(query) +
      '&language=en-US&include_adult=false';
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    var json = JSON.parse(resp.getContentText());
    var results = (json.results || []).slice(0, 6).map(function (m) {
      var date = tv ? m.first_air_date : m.release_date;
      return {
        tmdbId: m.id,
        title: tv ? m.name : m.title,
        year: date ? date.substring(0, 4) : '',
        poster: m.poster_path || '',
      };
    });
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, results: results })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Búsqueda ampliada para casos difíciles del audit: filtra por año y trae
// el director de cada candidato (via fetchAll paralelo) para poder
// desambiguar sin tener que pedir tmdbDetails uno por uno.
function handleTmdbSearchWide(query, year) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey || !query) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, results: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var url = 'https://api.themoviedb.org/3/search/movie?api_key=' +
      encodeURIComponent(apiKey) + '&query=' + encodeURIComponent(query) +
      '&language=en-US&include_adult=false';
    if (year) {
      url += '&primary_release_year=' + encodeURIComponent(year);
    }
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    var json = JSON.parse(resp.getContentText());
    var base = (json.results || []).slice(0, 15);
    var creditUrls = base.map(function (m) {
      return 'https://api.themoviedb.org/3/movie/' + m.id + '/credits?api_key=' +
        encodeURIComponent(apiKey) + '&language=en-US';
    });
    var creditResps = creditUrls.length
      ? UrlFetchApp.fetchAll(creditUrls.map(function (u) {
          return { url: u, muteHttpExceptions: true };
        }))
      : [];
    var results = base.map(function (m, i) {
      var director = '';
      try {
        var crew = JSON.parse(creditResps[i].getContentText()).crew || [];
        director = crew.filter(function (c) { return c.job === 'Director'; })
          .map(function (c) { return c.name; }).join(', ');
      } catch (e2) {}
      return {
        tmdbId: m.id,
        title: m.title,
        year: m.release_date ? m.release_date.substring(0, 4) : '',
        director: director,
        popularity: m.popularity,
        poster: m.poster_path || '',
      };
    });
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, results: results })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Match en lote contra TMDB para el importador de watchlist (elo/watchlist.html):
// recibe [{title, year}] y devuelve la metadata completa de cada match (misma
// forma que handleTmdbDetails) para poder crear las filas nuevas de una vez,
// sin pedir de a una película por vez — con ~900 pelis en un CSV de
// Letterboxd, eso sería inviable. Solo LEE de TMDB, no toca la Sheet.
function handleTmdbMatchBatch(items) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey || !items || !items.length) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, results: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // OJO: a propósito NO se manda primary_release_year acá. Letterboxd y
    // TMDB frecuentemente difieren en un año para pelis de festival/estreno
    // lento (ej. "Quo Vadis, Aida?": 2020 en Letterboxd, 2021 en TMDB) —
    // ese parámetro filtra EXACTO, así que una peli real quedaba sin match
    // (resultado vacío) solo por el desfasaje de año. En cambio, se pide
    // sin filtrar y se elige abajo el resultado cuyo año quede más cerca
    // del de Letterboxd, con margen de un año.
    var searchRequests = items.map(function (it) {
      var url = 'https://api.themoviedb.org/3/search/movie?api_key=' +
        encodeURIComponent(apiKey) + '&query=' + encodeURIComponent(it.title || '') +
        '&language=en-US&include_adult=false';
      return { url: url, muteHttpExceptions: true };
    });
    var searchResponses;
    try {
      searchResponses = UrlFetchApp.fetchAll(searchRequests);
    } catch (e) {
      searchResponses = [];
    }
    var matchedIds = items.map(function (it, i) {
      try {
        var json = JSON.parse(searchResponses[i].getContentText());
        var results = json.results || [];
        if (!results.length) return null;
        var wantedYear = it.year ? Number(it.year) : null;
        if (wantedYear) {
          var best = null;
          var bestDiff = Infinity;
          results.forEach(function (r) {
            var y = r.release_date ? Number(r.release_date.substring(0, 4)) : null;
            if (!y) return;
            var diff = Math.abs(y - wantedYear);
            if (diff <= 1 && diff < bestDiff) { best = r; bestDiff = diff; }
          });
          if (best) return best.id;
        }
        return results[0].id;
      } catch (e2) {
        return null;
      }
    });

    // Segunda tanda solo para las que sí matchearon: detalle + créditos,
    // igual que handleTmdbDetails, pero todas juntas en un solo fetchAll.
    var detailRequests = [];
    matchedIds.forEach(function (id) {
      if (id == null) return;
      detailRequests.push({
        url: 'https://api.themoviedb.org/3/movie/' + id + '?api_key=' +
          encodeURIComponent(apiKey) + '&language=en-US',
        muteHttpExceptions: true,
      });
      detailRequests.push({
        url: 'https://api.themoviedb.org/3/movie/' + id + '/credits?api_key=' +
          encodeURIComponent(apiKey),
        muteHttpExceptions: true,
      });
    });
    var detailResponses = [];
    try {
      detailResponses = detailRequests.length ? UrlFetchApp.fetchAll(detailRequests) : [];
    } catch (e3) {
      detailResponses = [];
    }

    var results = [];
    var di = 0; // avanza de a 2 en detailResponses, solo cuando hubo match
    for (var i = 0; i < items.length; i++) {
      var id = matchedIds[i];
      if (id == null) {
        results.push({ title: items[i].title, year: items[i].year || '', matched: false });
        continue;
      }
      var detailsResp = detailResponses[di];
      var creditsResp = detailResponses[di + 1];
      di += 2;
      try {
        var d = JSON.parse(detailsResp.getContentText());
        var credits = creditsResp ? JSON.parse(creditsResp.getContentText()) : { crew: [], cast: [] };
        var director = (credits.crew || [])
          .filter(function (c) { return c.job === 'Director'; })
          .map(function (c) { return c.name; })
          .join(', ');
        var genre = (d.genres || []).map(function (g) { return g.name; }).join(', ');
        var country = (d.production_countries || []).map(function (c) { return c.name; }).join(', ');
        var companies = (d.production_companies || [])
          .slice(0, 3)
          .map(function (c) { return c.name; })
          .join(', ');
        var collection = d.belongs_to_collection ? d.belongs_to_collection.name : '';
        var cast = (credits.cast || [])
          .slice(0, 5)
          .map(function (c) { return c.name; })
          .join(', ');
        results.push({
          title: d.title || items[i].title,
          year: d.release_date ? d.release_date.substring(0, 4) : (items[i].year || ''),
          matched: true,
          tmdbId: id,
          director: director,
          genre: genre,
          poster: d.poster_path || '',
          country: country,
          originalLanguage: d.original_language || '',
          runtime: d.runtime || '',
          overview: d.overview || '',
          collection: collection,
          productionCompanies: companies,
          voteAverage: d.vote_average || '',
          voteCount: d.vote_count || '',
          cast: cast,
          tagline: d.tagline || '',
          backdrop: d.backdrop_path || '',
          imdbId: d.imdb_id || '',
        });
      } catch (e4) {
        results.push({ title: items[i].title, year: items[i].year || '', matched: false });
      }
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, results: results })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Corrige una fila cuyo id de TMDB guardado apunta a la película/serie
// equivocada (detectado por el audit): re-pisa TODOS los campos derivados
// de TMDB con los datos frescos del id correcto. A diferencia del sync
// normal (fillFields), acá SIEMPRE pisa, porque el dato guardado es el
// que está mal.
// Búsqueda liviana por substring de título (case-insensitive) — para la
// página edit.html: encontrar una peli ya cargada sin bajar toda la Sheet
// como hace pull(). Devuelve de una los campos editables + los necesarios
// para mostrar la ficha, así no hace falta un segundo request al elegir
// un resultado.
function handleSearchMovies(query) {
  try {
    var q = String(query || '').trim().toLowerCase();
    if (q.length < 2) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, results: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var col = function (name) { return header.indexOf(name); };
    var titleCol = col('movie');
    var yearCol = col('year');
    var ratingCol = col('rating');
    var playsCol = col('diary_count');
    var idCol = col('id');
    var directorCol = col('director');
    var genreCol = col('genre');
    var posterCol = col('poster_path');
    var countryCol = col('country');
    var langCol = col('original_language');
    var runtimeCol = col('runtime');
    var collectionCol = col('collection');
    var imdbCol = col('imdb_id');
    var eloCol = col('elo_rating');

    var results = [];
    for (var i = 1; i < values.length && results.length < 25; i++) {
      var row = values[i];
      var title = String(row[titleCol] || '');
      if (!title || title.toLowerCase().indexOf(q) === -1) continue;
      results.push({
        title: title,
        year: yearCol > -1 ? row[yearCol] : '',
        rating: ratingCol > -1 ? row[ratingCol] : '',
        plays: playsCol > -1 ? row[playsCol] : '',
        tmdbId: idCol > -1 ? row[idCol] : '',
        director: directorCol > -1 ? String(row[directorCol] || '') : '',
        genre: genreCol > -1 ? String(row[genreCol] || '') : '',
        poster: posterCol > -1 ? String(row[posterCol] || '') : '',
        country: countryCol > -1 ? String(row[countryCol] || '') : '',
        originalLanguage: langCol > -1 ? String(row[langCol] || '') : '',
        runtime: runtimeCol > -1 ? row[runtimeCol] : '',
        collection: collectionCol > -1 ? String(row[collectionCol] || '') : '',
        imdbId: imdbCol > -1 ? String(row[imdbCol] || '') : '',
        elo: eloCol > -1 ? row[eloCol] : '',
      });
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, results: results })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Setter genérico de una sola celda por título exacto — para revertir a
// mano un campo que un fix automático (fixTmdbMatch, etc.) pisó de más.
function handleSetField(tmdbId, col, value, title, year) {
  // Ver el comentario en handleDeleteMovie: sin lock+flush, una escritura
  // acá puede perderse en silencio si otra ejecución concurrente del
  // script pisa la Sheet al mismo tiempo (cada vez más probable con sync
  // en segundo plano desde varias pestañas + Background Sync).
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' })
    ).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    if ((!tmdbId && !title) || !col) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Faltan tmdbId/title o col.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    // Ver handleDeleteMovie: un filtro activo puede tener oculta la fila
    // que se quiere tocar y eso bloquea la escritura en silencio.
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var colIdx = header.indexOf(col);
    if (colIdx === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'No existe la columna "' + col + '".' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var found = findMovieRowByTmdbId_(values, header, tmdbId, title, year);
    if (found.rowIndex === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({
          ok: false,
          error: movieNotFoundError_(found, tmdbId, title, year),
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var rowIndex = found.rowIndex;
    sheet.getRange(rowIndex + 1, colIdx + 1).setValue(value);
    SpreadsheetApp.flush();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, tmdbId: tmdbId, title: title, col: col, value: value })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

// Como handleSetField, pero para varios campos de una sola peli en un solo
// viaje — evita hacer un getDataRange().getValues() de las ~5200 filas de
// MOVIES (¡el costo real, no el de escribir!) por cada campo tocado. edit.html
// guardaba antes con una llamada a setField por campo cambiado, y con eso un
// guardado de 3 campos (ej. rating + veces vista + elo inicial) tardaba
// 10-12s en vez de los ~3-4s de una sola lectura de la Sheet.
function handleSetFields(tmdbId, changesJson, title, year) {
  // Ver el comentario en handleDeleteMovie: sin lock+flush, una escritura
  // acá puede perderse en silencio si otra ejecución concurrente del
  // script pisa la Sheet al mismo tiempo (cada vez más probable con sync
  // en segundo plano desde varias pestañas + Background Sync).
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' })
    ).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    if (!tmdbId && !title) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Faltan tmdbId o title.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var changes;
    try {
      changes = JSON.parse(changesJson || '[]');
    } catch (parseErr) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'changes no es JSON válido.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    if (!Array.isArray(changes) || !changes.length) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'No hay cambios para guardar.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    // Ver handleDeleteMovie: un filtro activo puede tener oculta la fila
    // que se quiere tocar y eso bloquea la escritura en silencio.
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var result = _applySetFields_(sheet, values, tmdbId, changes, title, year);
    SpreadsheetApp.flush();
    return _jsonOut_(result);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

// Varios setFields (de distintas pelis) en un solo pedido: un lock y UNA
// lectura de la hoja para todos, en vez de un pedido de 10-20s por cambio —
// con una cola de 100+ cambios pendientes eso era media hora. Cada item se
// aplica en orden; los que fallan (peli no encontrada) vuelven en results
// con ok:false, sin frenar al resto.
function handleSetFieldsBatch(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var results = (items || []).map(function (it) {
      if (!it || !Array.isArray(it.changes) || !it.changes.length) {
        return { ok: false, title: it && it.title, error: 'No hay cambios para guardar.' };
      }
      return _applySetFields_(sheet, values, it.tmdbId || '', it.changes, it.title || '', it.year || '');
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Núcleo de handleSetFields, sin lock ni lectura propia: escribe en la hoja
// y también actualiza `values` en memoria, para que el próximo item de un
// mismo lote vea lo que este dejó escrito (ej. el rating recién puesto).
function _applySetFields_(sheet, values, tmdbId, changes, title, year) {
    var header = values[0];
    var found = findMovieRowByTmdbId_(values, header, tmdbId, title, year);
    if (found.rowIndex === -1) {
      return { ok: false, title: title, error: movieNotFoundError_(found, tmdbId, title, year) };
    }
    var rowIndex = found.rowIndex;

    // Confirmado en producción (Symbiopsychotaxiplasm: Take One, Minions &
    // Monsters): una peli dueleada muchas veces en la watchlist (elo/juegos
    // altos, sin rating) y recién marcada "vista" (rating + elo/juegos
    // reseteados a 0) podía volver a mostrar el elo/juegos VIEJOS si un
    // guardado de un duelo de watchlist para esa MISMA fila, encolado
    // ANTES de marcarla vista pero recién entregado/reintentado DESPUÉS
    // (ej. por una cuota de ejecuciones simultáneas de Apps Script, o
    // cualquier réplica de red), llegaba tarde — sin importar el orden en
    // que se encolaron, gana el que responde último. Ahora: una fila que
    // YA tiene rating no acepta un pisón de elo/duelos salvo que el MISMO
    // guardado también traiga el cambio de `rating` (o sea, sea el propio
    // "Marcar como vista" el que lo está escribiendo).
    var ratingCol = header.indexOf('rating');
    var currentRatingRaw = ratingCol > -1 ? values[rowIndex][ratingCol] : '';
    var currentRating = typeof currentRatingRaw === 'number'
      ? currentRatingRaw
      : parseFloat(String(currentRatingRaw).replace(',', '.')) || 0;
    var changesHasRating = changes.some(function (c) { return c.col === 'rating'; });
    var ELO_DUEL_COLS = ['elo_rating', 'elo_games', 'elo_win', 'elo_loss', 'elo_tie'];

    var applied = [];
    var failed = [];
    changes.forEach(function (c) {
      var colIdx = header.indexOf(c.col);
      if (colIdx === -1) {
        failed.push({ col: c.col, error: 'No existe la columna "' + c.col + '".' });
        return;
      }
      if (currentRating && !changesHasRating && ELO_DUEL_COLS.indexOf(c.col) !== -1) {
        failed.push({
          col: c.col,
          error: 'Fila ya vista (rating=' + currentRating + ') — se ignora este campo de duelo de watchlist (probable reintento atrasado).',
        });
        return;
      }
      sheet.getRange(rowIndex + 1, colIdx + 1).setValue(c.value);
      values[rowIndex][colIdx] = c.value;
      applied.push({ col: c.col, value: c.value });
    });
    return { ok: true, title: title, applied: applied, failed: failed };
}

// Identificamos la fila por el tmdbId VIEJO que el cliente ya tiene cargado
// (el que se está corrigiendo) — con title+year como fallback solo para
// filas que nunca tuvieron ningún tmdbId. Nunca por título solo: sería
// ambiguo con películas homónimas, y es justo el tipo de match que esta
// función existe para arreglar, no para repetir.
// `row` (opcional, 1-based) — mismo escape hatch de administración que
// handleDeleteMovie, para el caso de 2 filas con tmdbId Y title Y year
// compartidos (ej. 2 películas DISTINTAS que terminaron con el mismo tmdbId
// por error: ahí ni siquiera title+year alcanza para saber cuál corregir).
function handleFixTmdbMatch(tmdbId, newId, title, year, row) {
  try {
    if ((!tmdbId && !title && !row) || !newId) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Faltan tmdbId/title/row o newId.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var apiKey = getTmdbApiKey_();
    if (!apiKey) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Falta configurar TMDB_API_KEY en Script Properties.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var titleCol = header.indexOf('movie');
    var found = row
      ? { rowIndex: row - 1 <= values.length - 1 ? row - 1 : -1 }
      : findMovieRowByTmdbId_(values, header, tmdbId, title, year);
    if (found.rowIndex === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({
          ok: false,
          error: row ? ('Fila ' + row + ' fuera de rango.') : movieNotFoundError_(found, tmdbId, title, year),
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var rowIndex = found.rowIndex;

    var detUrl = 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(newId) +
      '?api_key=' + encodeURIComponent(apiKey) + '&language=en-US';
    var credUrl = 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(newId) +
      '/credits?api_key=' + encodeURIComponent(apiKey) + '&language=en-US';
    var responses = UrlFetchApp.fetchAll([
      { url: detUrl, muteHttpExceptions: true },
      { url: credUrl, muteHttpExceptions: true },
    ]);
    if (responses[0].getResponseCode() !== 200) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'TMDB details falló para id ' + newId })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var d = JSON.parse(responses[0].getContentText());
    var crew = [];
    try { crew = JSON.parse(responses[1].getContentText()).crew || []; } catch (e2) {}
    var director = crew.filter(function (c) { return c.job === 'Director'; })
      .map(function (c) { return c.name; }).join(', ');
    var cast = [];
    try { cast = JSON.parse(responses[1].getContentText()).cast || []; } catch (e3) {}
    var castNames = cast.slice(0, 5).map(function (c) { return c.name; }).join(', ');

    var fields = {
      id: d.id,
      year: d.release_date ? d.release_date.substring(0, 4) : '',
      director: director,
      genre: (d.genres || []).map(function (g) { return g.name; }).join(', '),
      poster_path: d.poster_path || '',
      country: (d.production_countries || []).map(function (c) { return c.name; }).join(', '),
      original_language: d.original_language || '',
      runtime: d.runtime || '',
      overview: d.overview || '',
      collection: d.belongs_to_collection ? d.belongs_to_collection.name : '',
      production_companies: (d.production_companies || []).slice(0, 3).map(function (c) { return c.name; }).join(', '),
      vote_average: d.vote_average || '',
      vote_count: d.vote_count || '',
      cast: castNames,
      tagline: d.tagline || '',
      backdrop_path: d.backdrop_path || '',
      imdb_id: d.imdb_id || '',
    };
    var applied = {};
    Object.keys(fields).forEach(function (col) {
      var colIdx = header.indexOf(col);
      if (colIdx === -1) return;
      sheet.getRange(rowIndex + 1, colIdx + 1).setValue(fields[col]);
      applied[col] = fields[col];
    });
    // El título también se actualiza acá: antes solo se pisaba la metadata
    // (poster/director/etc), así que corregir un match mal hecho (ej. un
    // título de watchlist que había matcheado con la peli equivocada) dejaba
    // el nombre viejo e incorrecto aunque el ID de TMDB ya estuviera bien.
    // Comparamos contra el título ACTUAL de la fila (no el `title` que
    // mandó el cliente, que ahora puede venir vacío si identificó la fila
    // solo por tmdbId) para no reescribirlo en cada resync sin necesidad.
    var currentTitle = titleCol > -1 ? String(values[rowIndex][titleCol] || '') : '';
    if (d.title && d.title !== currentTitle && titleCol > -1) {
      sheet.getRange(rowIndex + 1, titleCol + 1).setValue(d.title);
    }

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, tmdbId: newId, oldTmdbId: tmdbId, title: currentTitle, newTitle: d.title, applied: applied })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Casos del audit tan obscuros que ni la búsqueda por texto ni por año los
// encuentran (shorts/documentales muy poco populares): resolvemos por
// imdb_id, que sacamos de fuentes externas (letterboxd, imdb) a mano.
function handleTmdbFindByImdb(imdbId) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey || !imdbId) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, results: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var url = 'https://api.themoviedb.org/3/find/' + encodeURIComponent(imdbId) +
      '?api_key=' + encodeURIComponent(apiKey) + '&external_source=imdb_id&language=en-US';
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    var json = JSON.parse(resp.getContentText());
    var movies = json.movie_results || [];
    var creditUrls = movies.map(function (m) {
      return 'https://api.themoviedb.org/3/movie/' + m.id + '/credits?api_key=' +
        encodeURIComponent(apiKey) + '&language=en-US';
    });
    var creditResps = creditUrls.length
      ? UrlFetchApp.fetchAll(creditUrls.map(function (u) {
          return { url: u, muteHttpExceptions: true };
        }))
      : [];
    var results = movies.map(function (m, i) {
      var director = '';
      try {
        var crew = JSON.parse(creditResps[i].getContentText()).crew || [];
        director = crew.filter(function (c) { return c.job === 'Director'; })
          .map(function (c) { return c.name; }).join(', ');
      } catch (e2) {}
      return {
        tmdbId: m.id,
        title: m.title,
        year: m.release_date ? m.release_date.substring(0, 4) : '',
        director: director,
        poster: m.poster_path || '',
      };
    });
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, results: results, tvResults: (json.tv_results || []).length })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Para el selector de poster en edit.html: todos los posters que TMDB
// tiene cargados para esa peli (no solo el que quedó pisado en la Sheet),
// ordenados por vote_average — así se puede elegir uno distinto sin tener
// que resincronizar todo el resto de los campos.
function handleTmdbImages(id) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey || !id) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, posters: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var url = 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(id) +
      '/images?api_key=' + encodeURIComponent(apiKey);
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'TMDB images falló para id ' + id })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var json = JSON.parse(resp.getContentText());
    var posters = (json.posters || [])
      .sort(function (a, b) { return (b.vote_average || 0) - (a.vote_average || 0); })
      .slice(0, 40)
      .map(function (p) {
        return {
          path: p.file_path,
          language: p.iso_639_1 || '',
          voteAverage: p.vote_average || 0,
          width: p.width,
          height: p.height,
        };
      });
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, posters: posters })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Migración one-off: la Sheet original guardaba poster_path sin la "/"
// inicial (~5100 de ~5200 filas); TMDB siempre la devuelve con "/" y
// fixTmdbMatch/edit.html la escriben tal cual viene de la API. Uniforma
// todo al formato con "/" en un solo batch write (no una llamada por
// fila) para que add.html/edit.html, que arman la URL por concatenación
// directa sin normalizar, funcionen igual con cualquier poster de la
// Sheet. Idempotente: correrla de nuevo no toca las filas ya migradas.
function handleNormalizePosterPaths() {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var posterCol = header.indexOf('poster_path');
    if (posterCol === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'No existe la columna "poster_path".' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var changed = 0;
    var column = [];
    for (var i = 1; i < values.length; i++) {
      var v = String(values[i][posterCol] || '');
      if (v && v.charAt(0) !== '/') {
        v = '/' + v;
        changed++;
      }
      column.push([v]);
    }
    if (changed > 0) {
      sheet.getRange(2, posterCol + 1, column.length, 1).setValues(column);
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, changed: changed, total: column.length })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleTmdbDetails(tmdbId) {
  try {
    var apiKey = getTmdbApiKey_();
    if (!apiKey || !tmdbId) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Falta TMDB_API_KEY o id.' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var detailsUrl = 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(tmdbId) +
      '?api_key=' + encodeURIComponent(apiKey) + '&language=en-US';
    var creditsUrl = 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(tmdbId) +
      '/credits?api_key=' + encodeURIComponent(apiKey);

    var details = JSON.parse(UrlFetchApp.fetch(detailsUrl, { muteHttpExceptions: true }).getContentText());
    var credits = JSON.parse(UrlFetchApp.fetch(creditsUrl, { muteHttpExceptions: true }).getContentText());

    var director = (credits.crew || [])
      .filter(function (c) { return c.job === 'Director'; })
      .map(function (c) { return c.name; })
      .join(', ');
    var genre = (details.genres || []).map(function (g) { return g.name; }).join(', ');
    var country = (details.production_countries || [])
      .map(function (c) { return c.name; })
      .join(', ');
    var companies = (details.production_companies || [])
      .slice(0, 3)
      .map(function (c) { return c.name; })
      .join(', ');
    var collection = details.belongs_to_collection
      ? details.belongs_to_collection.name
      : '';
    var cast = (credits.cast || [])
      .slice(0, 5)
      .map(function (c) { return c.name; })
      .join(', ');

    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        title: details.title || '',
        year: details.release_date ? details.release_date.substring(0, 4) : '',
        director: director,
        genre: genre,
        poster: details.poster_path || '',
        country: country,
        originalLanguage: details.original_language || '',
        runtime: details.runtime || '',
        overview: details.overview || '',
        collection: collection,
        productionCompanies: companies,
        voteAverage: details.vote_average || '',
        voteCount: details.vote_count || '',
        cast: cast,
        tagline: details.tagline || '',
        backdrop: details.backdrop_path || '',
        imdbId: details.imdb_id || '',
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handlePullHistory() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('HISTORY');
    if (!sheet) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, snapshots: [] })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var values = sheet.getDataRange().getValues();
    // Columnas por posición fija, no por nombre de header:
    // A=timestamp, B=movie, C=tmdb_id, D=rank, E=elo
    var grouped = {};
    var order = [];
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var tsRaw = row[0];
      var title = row[1];
      var tmdbId = row[2];
      var rank = row[3];
      var elo = row[4];
      if (!title || rank === '' || rank === undefined) continue;
      var tsKey = tsRaw instanceof Date ? tsRaw.getTime() : String(tsRaw);
      if (!grouped[tsKey]) {
        grouped[tsKey] = [];
        order.push(tsKey);
      }
      grouped[tsKey].push({
        title: title,
        tmdbId: tmdbId || '',
        rank: rank,
        elo: elo,
      });
    }
    var snapshots = order.map(function (key) {
      var t =
        typeof key === 'number'
          ? key
          : new Date(String(key).replace(' ', 'T')).getTime();
      return { t: t, entries: grouped[key] };
    });
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, snapshots: snapshots })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

function handlePull() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('MOVIES');
    _ensureRewatchCols_(sheet);
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var rwFlagCol = header.indexOf(RW_COLS.flag);
    var rwEloCol = header.indexOf(RW_COLS.elo);
    var rwGamesCol = header.indexOf(RW_COLS.games);
    var rwWinCol = header.indexOf(RW_COLS.win);
    var rwLossCol = header.indexOf(RW_COLS.loss);

    var titleCol = header.indexOf('movie');
    var yearCol = header.indexOf('year');
    var ratingCol = header.indexOf('rating');
    var diaryCol = header.indexOf('diary_count');
    var idCol = header.indexOf('id');
    var eloCol = header.indexOf('elo_rating');
    var gamesCol = header.indexOf('elo_games');
    var winCol = header.indexOf('elo_win');
    var lossCol = header.indexOf('elo_loss');

    // Campos de texto simple: mismo nombre de columna en la Sheet, misma
    // key en el JSON de salida. Siempre viajan como string ('' si la
    // columna no existe o la celda está vacía).
    //
    // A propósito NO viajan acá: overview, cast, tagline, production_companies.
    // Son texto largo (con ~5300 pelis, el pull completo pasó de pesar unos
    // pocos cientos de KB a 4.6 MB y tardar ~13s solo por esto) y hoy nada
    // en la app los muestra — quedan en la Sheet igual, solo no se bajan acá.
    // Si en algún momento se usan en la UI, agregarlos de nuevo a esta lista.
    var textFields = [
      { col: header.indexOf('director'), key: 'director' },
      { col: header.indexOf('genre'), key: 'genre' },
      { col: header.indexOf('poster_path'), key: 'poster' },
      { col: header.indexOf('country'), key: 'country' },
      { col: header.indexOf('original_language'), key: 'originalLanguage' },
      { col: header.indexOf('collection'), key: 'collection' },
      { col: header.indexOf('backdrop_path'), key: 'backdrop' },
      { col: header.indexOf('imdb_id'), key: 'imdbId' },
      { col: header.indexOf('type'), key: 'type' },
    ];
    // Campos numéricos: null si no hay columna o celda vacía, en vez de ''.
    var numFields = [
      { col: header.indexOf('runtime'), key: 'runtime' },
      { col: header.indexOf('vote_average'), key: 'voteAverage' },
      { col: header.indexOf('vote_count'), key: 'voteCount' },
    ];

    var result = [];
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      if (!row[titleCol]) continue;
      var movie = {
        title: String(row[titleCol]),
        year: yearCol > -1 ? row[yearCol] : null,
        rating: ratingCol > -1 ? row[ratingCol] : null,
        plays: diaryCol > -1 ? row[diaryCol] : null,
        tmdbId: idCol > -1 ? row[idCol] : '',
        elo: eloCol > -1 ? row[eloCol] : null,
        games: gamesCol > -1 ? row[gamesCol] : 0,
        wins: winCol > -1 ? row[winCol] : 0,
        losses: lossCol > -1 ? row[lossCol] : 0,
        rewatch: rwFlagCol > -1 ? _isRewatchFlag_(row[rwFlagCol]) : false,
        rwElo: rwEloCol > -1 ? row[rwEloCol] : '',
        rwGames: rwGamesCol > -1 ? row[rwGamesCol] : 0,
        rwWins: rwWinCol > -1 ? row[rwWinCol] : 0,
        rwLosses: rwLossCol > -1 ? row[rwLossCol] : 0,
      };
      textFields.forEach(function (f) {
        movie[f.key] = f.col > -1 ? String(row[f.col] || '') : '';
      });
      numFields.forEach(function (f) {
        movie[f.key] = f.col > -1 ? row[f.col] : null;
      });
      result.push(movie);
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, movies: result })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Igual que handlePull pero solo con las filas rating=0 (watchlist, ver
// add.html/cine-elo.jsx: una peli sin ver se guarda con rating 0 y nunca
// entra al ranking normal). Para elo/watchlist.html — bajar solo esto en vez
// del catálogo entero (~5000+ filas) hace la carga mucho más liviana.
function handlePullWatchlist() {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var col = function (name) { return header.indexOf(name); };
    var titleCol = col('movie');
    var yearCol = col('year');
    var ratingCol = col('rating');
    var idCol = col('id');
    var directorCol = col('director');
    var genreCol = col('genre');
    var posterCol = col('poster_path');
    var countryCol = col('country');
    var langCol = col('original_language');
    var runtimeCol = col('runtime');
    var eloCol = col('elo_rating');
    var gamesCol = col('elo_games');
    var winCol = col('elo_win');
    var lossCol = col('elo_loss');
    var tieCol = col('elo_tie');

    var result = [];
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var title = row[titleCol];
      if (!title) continue;
      var ratingRaw = ratingCol > -1 ? row[ratingCol] : 0;
      var rating =
        typeof ratingRaw === 'number'
          ? ratingRaw
          : parseFloat(String(ratingRaw).replace(',', '.')) || 0;
      if (rating) continue; // ya vista, no es watchlist
      result.push({
        title: String(title),
        year: yearCol > -1 ? row[yearCol] : '',
        tmdbId: idCol > -1 ? row[idCol] : '',
        director: directorCol > -1 ? String(row[directorCol] || '') : '',
        genre: genreCol > -1 ? String(row[genreCol] || '') : '',
        poster: posterCol > -1 ? String(row[posterCol] || '') : '',
        country: countryCol > -1 ? String(row[countryCol] || '') : '',
        originalLanguage: langCol > -1 ? String(row[langCol] || '') : '',
        runtime: runtimeCol > -1 && row[runtimeCol] !== '' ? row[runtimeCol] : null,
        elo: eloCol > -1 && row[eloCol] !== '' ? row[eloCol] : 950,
        games: gamesCol > -1 ? row[gamesCol] || 0 : 0,
        wins: winCol > -1 ? row[winCol] || 0 : 0,
        losses: lossCol > -1 ? row[lossCol] || 0 : 0,
        ties: tieCol > -1 ? row[tieCol] || 0 : 0,
      });
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, movies: result })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Lista liviana de título+año de TODO MOVIES (vistas y watchlist) — para que
// el importador de elo/watchlist.html pueda saltear del CSV de Letterboxd
// las que ya están cargadas, sin bajar el catálogo completo con toda su
// metadata solo para chequear duplicados.
function handlePullTitles() {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var titleCol = header.indexOf('movie');
    var yearCol = header.indexOf('year');
    var idCol = header.indexOf('id');
    var result = [];
    for (var i = 1; i < values.length; i++) {
      var title = values[i][titleCol];
      if (!title) continue;
      result.push({
        title: String(title),
        year: yearCol > -1 ? values[i][yearCol] : '',
        // tmdbId: dedupe autoritativo para el importador de watchlist.html —
        // el title+year de arriba es solo un pre-filtro barato, no siempre
        // alcanza (dos años levemente distintos para la misma peli real).
        id: idCol > -1 ? String(values[i][idCol] || '') : '',
      });
    }
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, titles: result })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Limpieza one-off: saca cualquier sufijo " (AÑO)" pegado al final del
// título en MOVIES — workaround manual de cuando el título era la única
// forma de desambiguar películas homónimas (ya no hace falta con tmdbId
// como identificador primario). En loop porque se confirmó al menos un caso
// con el sufijo duplicado dos veces ("... (2004) (2004)"). dryRun=true solo
// reporta los cambios sin escribir — correr así primero siempre.
function handleCleanTitleYearSuffix(dryRun) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var titleCol = header.indexOf('movie');
    var yearCol = header.indexOf('year');
    var SUFFIX_RE = /\s*\(\d{4}\)\s*$/;

    var changes = [];
    var column = [];
    for (var i = 1; i < values.length; i++) {
      var raw = String(values[i][titleCol] || '');
      var cleaned = raw;
      while (SUFFIX_RE.test(cleaned)) {
        cleaned = cleaned.replace(SUFFIX_RE, '');
      }
      cleaned = cleaned.trim();
      if (cleaned !== raw && cleaned) {
        changes.push({
          row: i + 1,
          before: raw,
          after: cleaned,
          year: yearCol > -1 ? values[i][yearCol] : null,
        });
      }
      column.push([cleaned || raw]);
    }

    if (!dryRun && changes.length > 0) {
      sheet.getRange(2, titleCol + 1, column.length, 1).setValues(column);
      SpreadsheetApp.flush();
    }

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, dryRun: !!dryRun, changedCount: changes.length, changes: changes })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Solo-lectura: agrupa MOVIES por tmdbId y devuelve los que se repiten en
// más de una fila. Verificación previa a confiar en tmdbId como identificador
// primario — ya hubo un incidente real (ver undoRoofSexMistake más arriba)
// de un fix automático que matcheaba solo por tmdbId y pisó una fila
// distinta porque dos filas locales compartían el mismo id por error. No
// corrige nada solo, solo reporta para revisión manual.
function handleFindDuplicateTmdbIds() {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var titleCol = header.indexOf('movie');
    var yearCol = header.indexOf('year');
    var idCol = header.indexOf('id');
    if (idCol === -1) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'No existe la columna "id".' })
      ).setMimeType(ContentService.MimeType.JSON);
    }
    var byId = {};
    for (var i = 1; i < values.length; i++) {
      var id = String(values[i][idCol] || '').trim();
      if (!id) continue;
      if (!byId[id]) byId[id] = [];
      byId[id].push({
        row: i + 1,
        title: String(values[i][titleCol] || ''),
        year: yearCol > -1 ? values[i][yearCol] : null,
      });
    }
    var duplicates = Object.keys(byId)
      .filter(function (id) { return byId[id].length > 1; })
      .map(function (id) { return { tmdbId: id, rows: byId[id] }; });

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, duplicateCount: duplicates.length, duplicates: duplicates })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// Recalcula el elo base de las pelis de watchlist (rating 0) que TODAVÍA no
// jugaron ningún duelo (elo_games 0/vacío) usando _computeWatchlistElo_ —
// las que ya duelearon quedan intactas, para no pisar elo movido por
// comparaciones reales. Mantenimiento puntual: correr una vez después de
// sumar el rating de TMDB como elo base, y de nuevo si se importan más
// pelis desde afuera de watchlist.html (que ya lo aplica al crear).
function handleRecomputeWatchlistElo() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' })
    ).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var values = sheet.getDataRange().getValues();
    var header = values[0];
    var col = function (name) { return header.indexOf(name); };
    var ratingCol = col('rating');
    var eloCol = col('elo_rating');
    var gamesCol = col('elo_games');
    var voteAvgCol = col('vote_average');
    var voteCountCol = col('vote_count');
    var titleCol = col('movie');

    var updated = [];
    var candidates = 0;
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      var ratingRaw = row[ratingCol];
      var rating = typeof ratingRaw === 'number' ? ratingRaw : parseFloat(String(ratingRaw).replace(',', '.')) || 0;
      if (rating) continue; // ya vista
      var games = Number(row[gamesCol]) || 0;
      if (games) continue; // ya jugó duelos, no le tocamos el elo
      candidates++;

      var newElo = _computeWatchlistElo_(row[voteAvgCol], row[voteCountCol]);
      var currentElo = Number(row[eloCol]) || 0;
      if (newElo === currentElo) continue;
      sheet.getRange(i + 1, eloCol + 1).setValue(newElo);
      updated.push({ title: row[titleCol], from: currentElo, to: newElo });
    }
    SpreadsheetApp.flush();
    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, updated: updated.length, candidates: candidates, sample: updated.slice(0, 10) })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

// ── Formateo estético de MOVIES / DIRECTORS / RELATIONS ──
// Utilidad manual: elegí "formatearHojasEstetica" en el dropdown de
// funciones del editor de Apps Script y Run. Es idempotente (limpia
// bandings/formato condicional propios antes de reaplicar), así que se
// puede correr de nuevo después de agregar filas o columnas sin acumular
// reglas viejas.

var ESTETICA_PALETA = {
  MOVIES: { header: '#3B5BDB', headerText: '#FFFFFF', bandingTint: '#EAF0FE' },
  DIRECTORS: { header: '#7C4DFF', headerText: '#FFFFFF', bandingTint: '#F1ECFE' },
  RELATIONS: { header: '#F2C14E', headerText: '#14151A', bandingTint: '#FFF6DF' },
};

// Un color por prefijo numérico de "type" (1-Narrative influence, 2-..., etc).
var ESTETICA_TIPOS = [
  { prefijo: '1-', bg: '#4C6EF5', fg: '#FFFFFF' },
  { prefijo: '2-', bg: '#12B886', fg: '#FFFFFF' },
  { prefijo: '3-', bg: '#82C91E', fg: '#14151A' },
  { prefijo: '4-', bg: '#F2C14E', fg: '#14151A' },
  { prefijo: '5-', bg: '#FAB005', fg: '#14151A' },
  { prefijo: '6-', bg: '#FD7E14', fg: '#FFFFFF' },
  { prefijo: '7-', bg: '#E64980', fg: '#FFFFFF' },
  { prefijo: '8-', bg: '#7048E8', fg: '#FFFFFF' },
];

function formatearHojasEstetica() {
  // Idempotente: de paso asegura que existan las columnas de metadata de
  // TMDB, por si "agregarColumnasMovies_" no aparece en tu dropdown de
  // funciones (bug de refresco conocido del editor de Apps Script).
  agregarColumnasMovies_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  _formatearMovies_(ss.getSheetByName('MOVIES'));
  _formatearDirectors_(ss.getSheetByName('DIRECTORS'));
  _formatearRelations_(ss.getSheetByName('RELATIONS'));
  Logger.log('Listo: MOVIES, DIRECTORS y RELATIONS formateadas.');
}

function _headerIndex_(header, nombre) {
  var i = header.indexOf(nombre);
  if (i === -1) throw new Error('No se encontró la columna "' + nombre + '"');
  return i + 1; // los Range de Apps Script son 1-indexados
}

function _colALetra_(col) {
  var letra = '';
  while (col > 0) {
    var resto = (col - 1) % 26;
    letra = String.fromCharCode(65 + resto) + letra;
    col = Math.floor((col - 1) / 26);
  }
  return letra;
}

function _limpiarFormatoPrevio_(sheet) {
  var numRows = Math.max(sheet.getLastRow(), 1);
  var numCols = Math.max(sheet.getLastColumn(), 1);
  sheet.getRange(1, 1, numRows, numCols).clearFormat();
  sheet.setConditionalFormatRules([]);
  sheet.getBandings().forEach(function (b) {
    try {
      b.remove();
    } catch (e) {
      // Bandings viejas con celdas combinadas a veces no se pueden borrar
      // limpiamente; seguimos igual, las vamos a tapar con fondo estático.
    }
  });
}

// Alternamos el fondo de las filas a mano (en vez de Range.applyRowBanding,
// que tira "Unexpected error" apenas hay una celda combinada en el rango,
// como pasa con las notas largas de DIRECTORS.detail).
function _aplicarBandasFilas_(sheet, numRows, numCols, tint) {
  if (numRows <= 1) return;
  var backgrounds = [];
  for (var r = 2; r <= numRows; r++) {
    var color = r % 2 === 0 ? tint : '#FFFFFF';
    var row = [];
    for (var c = 0; c < numCols; c++) row.push(color);
    backgrounds.push(row);
  }
  sheet.getRange(2, 1, numRows - 1, numCols).setBackgrounds(backgrounds);
}

function _colorScale_(sheet, range, colorMin, colorMax) {
  var rules = sheet.getConditionalFormatRules();
  rules.push(
    SpreadsheetApp.newConditionalFormatRule()
      .setGradientMinpoint(colorMin)
      .setGradientMaxpoint(colorMax)
      .setRanges([range])
      .build()
  );
  sheet.setConditionalFormatRules(rules);
}

function _formatearBase_(sheet, paleta) {
  var values = sheet.getDataRange().getValues();
  var numRows = values.length;
  var numCols = values[0].length;
  _limpiarFormatoPrevio_(sheet);

  sheet
    .getRange(1, 1, 1, numCols)
    .setBackground(paleta.header)
    .setFontColor(paleta.headerText)
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(1);

  _aplicarBandasFilas_(sheet, numRows, numCols, paleta.bandingTint);

  sheet.getRange(1, 1, numRows, numCols)
    .setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);

  return values[0]; // header
}

function _formatearMovies_(sheet) {
  if (!sheet) return;
  var header = _formatearBase_(sheet, ESTETICA_PALETA.MOVIES);
  var numRows = sheet.getLastRow();

  var ratingCol = _headerIndex_(header, 'rating');
  var eloCol = _headerIndex_(header, 'elo_rating');
  _colorScale_(sheet, sheet.getRange(2, ratingCol, numRows - 1, 1), '#F03E3E', '#40C057');
  _colorScale_(sheet, sheet.getRange(2, eloCol, numRows - 1, 1), '#F03E3E', '#40C057');
  sheet.getRange(2, ratingCol, numRows - 1, 1).setNumberFormat('0.0');
  sheet.getRange(2, eloCol, numRows - 1, 1).setNumberFormat('0');

  sheet.setColumnWidth(_headerIndex_(header, 'id'), 60);
  sheet.setColumnWidth(_headerIndex_(header, 'poster_path'), 90);
  sheet.autoResizeColumn(_headerIndex_(header, 'movie'));
  sheet.autoResizeColumn(_headerIndex_(header, 'director'));
}

function _formatearDirectors_(sheet) {
  if (!sheet) return;
  var header = _formatearBase_(sheet, ESTETICA_PALETA.DIRECTORS);
  var numRows = sheet.getLastRow();

  var ratingCol = _headerIndex_(header, 'rating_avg');
  var appearCol = _headerIndex_(header, 'appearances');
  var maxRelCol = _headerIndex_(header, 'max relations');
  _colorScale_(sheet, sheet.getRange(2, ratingCol, numRows - 1, 1), '#F03E3E', '#40C057');
  _colorScale_(sheet, sheet.getRange(2, appearCol, numRows - 1, 1), '#FFF3BF', '#F2C14E');
  _colorScale_(sheet, sheet.getRange(2, maxRelCol, numRows - 1, 1), '#E5DBFF', '#7C4DFF');
  sheet.getRange(2, ratingCol, numRows - 1, 1).setNumberFormat('0.0');

  // Fila completa resaltada para directores que ya tienen nota curada en
  // "detail" — se agrega DESPUÉS de las escalas de color de arriba para que
  // esas columnas conserven su gradiente en vez de taparlo con el resalte.
  var detailCol = _headerIndex_(header, 'detail');
  var detailLetra = _colALetra_(detailCol);
  var filaCompleta = sheet.getRange(2, 1, numRows - 1, sheet.getLastColumn());
  var rulesResalte = sheet.getConditionalFormatRules();
  rulesResalte.push(
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$' + detailLetra + '2<>""')
      .setBackground('#FFDDAA')
      .setRanges([filaCompleta])
      .build()
  );
  sheet.setConditionalFormatRules(rulesResalte);

  sheet.setColumnWidth(detailCol, 320);
  sheet.setColumnWidth(_headerIndex_(header, 'id'), 60);
  sheet.setColumnWidth(_headerIndex_(header, 'portrait_path'), 90);
  sheet.autoResizeColumn(_headerIndex_(header, 'director'));
}

function _formatearRelations_(sheet) {
  if (!sheet) return;
  var header = _formatearBase_(sheet, ESTETICA_PALETA.RELATIONS);
  var numRows = sheet.getLastRow();

  var maxRelCol = _headerIndex_(header, 'max relations');
  _colorScale_(sheet, sheet.getRange(2, maxRelCol, numRows - 1, 1), '#E5DBFF', '#7C4DFF');

  // Badges de color por tipo de relación (prefijo numérico "1-".."8-").
  var typeCol = _headerIndex_(header, 'type');
  var typeRange = sheet.getRange(2, typeCol, numRows - 1, 1);
  var rules = sheet.getConditionalFormatRules();
  ESTETICA_TIPOS.forEach(function (t) {
    rules.push(
      SpreadsheetApp.newConditionalFormatRule()
        .whenTextStartsWith(t.prefijo)
        .setBackground(t.bg)
        .setFontColor(t.fg)
        .setRanges([typeRange])
        .build()
    );
  });
  // "type" sin clasificar todavía (tus notas en DIRECTORS.detail las marcan
  // como "TIPO PENDIENTE ⚑") — gris en vez de dejarlas sin ningún color.
  rules.push(
    SpreadsheetApp.newConditionalFormatRule()
      .whenCellEmpty()
      .setBackground('#495057')
      .setFontColor('#FFFFFF')
      .setRanges([typeRange])
      .build()
  );
  sheet.setConditionalFormatRules(rules);

  sheet.autoResizeColumn(_headerIndex_(header, 'target_director'));
  sheet.autoResizeColumn(_headerIndex_(header, 'target_movie'));
  sheet.autoResizeColumn(_headerIndex_(header, 'source_director'));
  sheet.autoResizeColumn(_headerIndex_(header, 'source_movie'));
  sheet.autoResizeColumn(typeCol);
}
// Conversión única (correr desde el editor): pasa las filas de temporadas
// (id "tv<serie>s<n>") a una fila por serie. Nota de la serie = promedio de
// las temporadas puntuadas, redondeado a 0,5 (sin ninguna puntuada queda en
// 0 = Watchlist); diary_count = cuántas temporadas tenía puntuadas. Si TMDB
// no da creador, se usa el `director` que más se repetía en sus temporadas.
// Si TMDB falla para alguna serie no toca nada.
function convertSeasonsToShows() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
    var filter = sheet.getFilter();
    if (filter) filter.remove();
    var header = _moviesHeaderWithSeries_(sheet);
    var n = sheet.getLastRow() - 1;
    var values = sheet.getRange(2, 1, n, header.length).getValues();
    var c = function (name) { return header.indexOf(name); };
    var seasonRe = /^tv(\d+)s\d+$/;
    var existing = {};
    var shows = {};
    var order = [];
    var seasonRows = [];
    values.forEach(function (r, i) {
      var id = String(r[c('id')]).trim();
      existing[id] = true;
      var m = seasonRe.exec(id);
      if (!m) return;
      seasonRows.push(i + 2);
      var sid = m[1];
      if (!shows[sid]) { shows[sid] = { ratings: [], directors: {} }; order.push(sid); }
      var rating = _parseRating_(r[c('rating')]);
      if (rating > 0) shows[sid].ratings.push(rating);
      var dir = String(r[c('director')] || '').trim();
      if (dir) shows[sid].directors[dir] = (shows[sid].directors[dir] || 0) + 1;
    });
    Logger.log(seasonRows.length + ' filas de temporadas, ' + order.length + ' series.');
    if (!seasonRows.length) { Logger.log('Nada para convertir.'); return; }

    var toAdd = order.filter(function (sid) { return !existing['tv' + sid]; });
    var fetched = _fetchShows_(toAdd);
    var errors = fetched.filter(function (s) { return s.error; });
    if (errors.length) {
      Logger.log('TMDB falló para: ' + errors.map(function (s) { return s.showId + ' ' + s.error; }).join(' | ') + '. No se tocó nada; probá de nuevo.');
      return;
    }
    var rows = fetched.map(function (s) {
      var info = shows[s.showId];
      var f = _showFields_(s.showId, s.d);
      if (!f.director) {
        var best = Object.keys(info.directors).sort(function (a, b) { return info.directors[b] - info.directors[a]; })[0];
        if (best) f.director = best;
      }
      if (info.ratings.length) {
        var avg = info.ratings.reduce(function (a, b) { return a + b; }, 0) / info.ratings.length;
        f.rating = Math.round(avg * 2) / 2;
        f.diary_count = info.ratings.length;
        f.elo_rating = _computeInitialElo_(f.rating, 1);
      } else {
        f.elo_rating = _computeWatchlistElo_(f.vote_average, f.vote_count);
      }
      return _fieldsToRow_(header, f);
    });

    // Primero se agregan las series y después se borran las temporadas, de
    // abajo hacia arriba, por tramos contiguos.
    if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
    SpreadsheetApp.flush();
    var k = seasonRows.length - 1;
    while (k >= 0) {
      var endRow = seasonRows[k];
      var startRow = endRow;
      while (k > 0 && seasonRows[k - 1] === startRow - 1) { k--; startRow--; }
      sheet.deleteRows(startRow, endRow - startRow + 1);
      k--;
    }
    SpreadsheetApp.flush();
    var left = sheet.getRange(2, c('id') + 1, sheet.getLastRow() - 1, 1).getValues()
      .filter(function (r) { return seasonRe.test(String(r[0]).trim()); }).length;
    Logger.log('Listo: ' + rows.length + ' series agregadas, ' + seasonRows.length + ' temporadas borradas' +
      (left ? ' — OJO: quedaron ' + left + ' temporadas sin borrar' : '') + '.');
  } finally {
    lock.releaseLock();
  }
}
