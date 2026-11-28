// ── Directores desde TMDB, persona por persona ──
// MOVIES.director quedó a veces con un solo nombre cuando TMDB tiene varios
// ("[REC]" → solo Jaume Balagueró) y otras veces como una dupla escrita a mano
// ("Joel Coen & Ethan Coen"), que DIRECTORS trata como una sola persona.
// Esto se arregla en pasos, sin borrar nada:
//
//  1. extraerDirectoresTmdb(): vuelve a pedir a TMDB los directores de TODAS
//     las películas de MOVIES y los anota en DIRECTORES_TMDB (una fila por
//     película). No toca MOVIES. Corre por lotes con un trigger, como la
//     auditoría; progresoDirectoresTmdb() dice por dónde va.
//  2. agregarDirectoresIndividuales(): agrega a DIRECTORS cada director de
//     TMDB que todavía no tiene fila propia (con su id de persona de TMDB),
//     sin borrar las duplas. Lo agregado queda listado en DIRECTORES_AGREGADOS,
//     y las duplas de DIRECTORS (para revisarlas y borrarlas después) en
//     DUPLAS_DIRECTORS. Se puede correr las veces que haga falta: no repite.

var DT_SHEET = 'DIRECTORES_TMDB';
var DT_ADDED_SHEET = 'DIRECTORES_AGREGADOS';
var DT_DUOS_SHEET = 'DUPLAS_DIRECTORS';
var DT_ROW_PROP = 'DIRECTORES_TMDB_ROW';
var DT_SEP = ' | '; // los nombres de TMDB pueden traer comas, " | " no
var DT_HEADER = ['movie_id', 'movie', 'year', 'director_sheet', 'directores_tmdb',
  'ids_tmdb', 'n_tmdb', 'coincide', 'estado'];

// ── Paso 1 ──

function extraerDirectoresTmdb() {
  _dtBorrarTrigger_();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(DT_ROW_PROP)) {
    props.setProperty(DT_ROW_PROP, '2');
    _dtPrepararHoja_();
  }
  ScriptApp.newTrigger('extraerDirectoresTmdbBatch_').timeBased().everyMinutes(5).create();
  extraerDirectoresTmdbBatch_();
}

// Empieza de cero (borra DIRECTORES_TMDB y vuelve a la primera fila).
function reiniciarDirectoresTmdb() {
  _dtBorrarTrigger_();
  PropertiesService.getScriptProperties().deleteProperty(DT_ROW_PROP);
  extraerDirectoresTmdb();
}

function detenerDirectoresTmdb() {
  _dtBorrarTrigger_();
  Logger.log('Pausado. Se retoma con extraerDirectoresTmdb().');
}

function progresoDirectoresTmdb() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var total = ss.getSheetByName('MOVIES').getLastRow() - 1;
  var next = Number(PropertiesService.getScriptProperties().getProperty(DT_ROW_PROP) || '2');
  var sh = ss.getSheetByName(DT_SHEET);
  var resumen = { filas: 0, varios: 0, distintos: 0, errores: 0 };
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, DT_HEADER.length).getValues().forEach(function (r) {
      resumen.filas++;
      if (Number(r[6]) > 1) resumen.varios++;
      if (r[7] === 'NO') resumen.distintos++;
      if (r[8] !== 'ok') resumen.errores++;
    });
  }
  var hayTrigger = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'extraerDirectoresTmdbBatch_';
  });
  var msg = 'DIRECTORES_TMDB: ' + Math.min(Math.max(next - 2, 0), total) + ' / ' + total +
    ' películas. Con varios directores: ' + resumen.varios +
    '. Distintas a MOVIES.director: ' + resumen.distintos +
    '. Sin datos / error: ' + resumen.errores +
    (next - 2 >= total ? '. COMPLETO.' : hayTrigger ? '. Sigue solo.' : '. Pausado.');
  Logger.log(msg);
  return msg;
}

function _dtBorrarTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'extraerDirectoresTmdbBatch_') ScriptApp.deleteTrigger(t);
  });
}

function _dtPrepararHoja_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(DT_SHEET);
  if (sh) ss.deleteSheet(sh);
  sh = ss.insertSheet(DT_SHEET);
  sh.getRange(1, 1, 1, DT_HEADER.length).setValues([DT_HEADER]).setFontWeight('bold');
  sh.setFrozenRows(1);
}

function extraerDirectoresTmdbBatch_() {
  // Si el trigger y una corrida a mano se pisan, las filas saldrían dobles.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 'Ya hay un lote corriendo.';
  try {
    return _dtBatch_();
  } finally {
    lock.releaseLock();
  }
}

function _dtBatch_() {
  var deadline = Date.now() + BACKFILL_BATCH_SECONDS * 1000;
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var movies = ss.getSheetByName('MOVIES');
  var out = ss.getSheetByName(DT_SHEET);
  if (!out) { _dtPrepararHoja_(); out = ss.getSheetByName(DT_SHEET); }
  var mh = _mdHeaderCols_(movies);
  ['movie', 'year', 'director', 'id'].forEach(function (c) {
    if (mh[c] === undefined) throw new Error('MOVIES no tiene la columna "' + c + '"');
  });
  var apiKey = getTmdbApiKey_();
  if (!apiKey) throw new Error('Falta TMDB_API_KEY en Script Properties.');

  var lastRow = movies.getLastRow();
  var startRow = Number(props.getProperty(DT_ROW_PROP) || '2');
  while (startRow <= lastRow && Date.now() < deadline) {
    var n = Math.min(BACKFILL_GROUP_SIZE, lastRow - startRow + 1);
    var col = function (name) { return movies.getRange(startRow, mh[name] + 1, n, 1).getValues(); };
    var ids = col('id'), titles = col('movie'), years = col('year'), dirs = col('director');

    var conId = [];
    for (var i = 0; i < n; i++) if (String(ids[i][0]).trim()) conId.push(i);
    var resps = _dtFetchCredits_(conId.map(function (i) { return String(ids[i][0]).trim(); }), apiKey);

    var rows = [];
    for (var j = 0; j < n; j++) {
      var id = String(ids[j][0]).trim();
      var base = [id, titles[j][0], years[j][0], dirs[j][0]];
      if (!id) { rows.push(base.concat(['', '', 0, '', 'sin id de TMDB'])); continue; }
      var resp = resps[conId.indexOf(j)];
      if (!resp || resp.code !== 200) {
        rows.push(base.concat(['', '', 0, '', 'error ' + (resp ? resp.code : 'red')]));
        continue;
      }
      var people = [], seen = {};
      (resp.json.crew || []).forEach(function (c) {
        if (c.job === 'Director' && !seen[c.id]) { seen[c.id] = true; people.push(c); }
      });
      var names = people.map(function (p) { return p.name; });
      rows.push(base.concat([
        names.join(DT_SEP),
        people.map(function (p) { return p.id; }).join(DT_SEP),
        names.length,
        _dtMismoCredito_(dirs[j][0], names) ? 'sí' : 'NO',
        names.length ? 'ok' : 'TMDB sin director',
      ]));
    }
    out.getRange(out.getLastRow() + 1, 1, rows.length, DT_HEADER.length).setValues(rows);
    startRow += n;
    props.setProperty(DT_ROW_PROP, String(startRow));
    Utilities.sleep(BACKFILL_SLEEP_MS);
  }
  if (startRow > lastRow) _dtBorrarTrigger_();
  return progresoDirectoresTmdb();
}

// Pide /credits de cada id en paralelo; los 429 (límite de TMDB) se reintentan
// una vez tras una pausa. Devuelve [{code, json}] en el mismo orden.
function _dtFetchCredits_(ids, apiKey) {
  var url = function (id) {
    return 'https://api.themoviedb.org/3/movie/' + encodeURIComponent(id) +
      '/credits?api_key=' + encodeURIComponent(apiKey);
  };
  var fetch = function (list) {
    try {
      return UrlFetchApp.fetchAll(list.map(function (id) { return { url: url(id), muteHttpExceptions: true }; }));
    } catch (e) {
      return list.map(function () { return null; });
    }
  };
  var out = fetch(ids).map(function (r) { return r ? { code: r.getResponseCode(), r: r } : null; });
  var retry = [];
  out.forEach(function (o, i) { if (!o || o.code === 429) retry.push(i); });
  if (retry.length) {
    Utilities.sleep(2000);
    fetch(retry.map(function (i) { return ids[i]; })).forEach(function (r, k) {
      if (r) out[retry[k]] = { code: r.getResponseCode(), r: r };
    });
  }
  return out.map(function (o) {
    if (!o) return null;
    var json = {};
    if (o.code === 200) { try { json = JSON.parse(o.r.getContentText()); } catch (e) { o.code = 'json'; } }
    return { code: o.code, json: json };
  });
}

function _dtKey_(name) {
  return String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// ¿MOVIES.director nombra exactamente a las mismas personas que TMDB?
// ("Joel Coen & Ethan Coen" vs. ["Joel Coen", "Ethan Coen"] → sí.)
function _dtMismoCredito_(credit, names) {
  var a = _mdParts_(credit).map(_dtKey_).sort().join('|');
  var b = names.map(_dtKey_).sort().join('|');
  return a === b;
}

// ── Paso 2 ──

function agregarDirectoresIndividuales() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var src = ss.getSheetByName(DT_SHEET);
  if (!src || src.getLastRow() < 2) throw new Error('Primero correr extraerDirectoresTmdb().');
  var dirs = ss.getSheetByName('DIRECTORS');
  var dh = _mdHeaderCols_(dirs);
  var idCol = dh.id;
  if (idCol === undefined) throw new Error('DIRECTORS no tiene la columna "id"');

  // Lo que ya hay en DIRECTORS, por nombre normalizado y por id de TMDB.
  var nDirs = dirs.getLastRow() - 1;
  var dvals = dirs.getRange(2, 1, nDirs, dirs.getLastColumn()).getValues();
  var byName = {}, byId = {};
  dvals.forEach(function (r) {
    var name = String(r[0]).trim();
    if (!name) return;
    byName[_dtKey_(name)] = name;
    // Una dupla suele tener el id de uno de sus integrantes: no cuenta como
    // que ese integrante ya tenga fila propia.
    if (_mdParts_(name).length === 1 && String(r[idCol]).trim()) byId[String(r[idCol]).trim()] = name;
  });

  // Cada persona que TMDB da como director, con sus películas.
  var people = {}, order = [];
  src.getRange(2, 1, src.getLastRow() - 1, DT_HEADER.length).getValues().forEach(function (r) {
    if (r[8] !== 'ok') return;
    var names = String(r[4]).split(DT_SEP), ids = String(r[5]).split(DT_SEP);
    names.forEach(function (name, k) {
      var pid = String(ids[k] || '').trim();
      var key = pid || _dtKey_(name);
      if (!people[key]) { people[key] = { name: name.trim(), id: pid, movies: [], varios: false }; order.push(key); }
      people[key].movies.push(r[1] + ' (' + r[2] + ')');
      if (Number(r[6]) > 1) people[key].varios = true;
    });
  });

  var nuevos = [], variantes = [];
  order.forEach(function (key) {
    var p = people[key];
    var exact = byName[_dtKey_(p.name)];
    if (exact) {
      if (exact !== p.name) variantes.push([p.name, p.id, 'ya está como "' + exact + '" (acentos/mayúsculas)', p.movies.join('; ')]);
      return;
    }
    if (p.id && byId[p.id]) {
      variantes.push([p.name, p.id, 'mismo id de TMDB que "' + byId[p.id] + '"', p.movies.join('; ')]);
      return;
    }
    nuevos.push(p);
  });

  var msg = _mdWithoutFilter_(dirs, function () {
    if (!nuevos.length) return 'DIRECTORS: no faltaba ningún director.';
    var lastCol = dirs.getLastColumn();
    // Primera fila con la columna A vacía después del último director (no
    // getLastRow: puede haber fórmulas sueltas más abajo).
    var last = 0;
    dvals.forEach(function (r, i) { if (String(r[0]).trim()) last = i + 2; });
    var first = last + 1;
    var count = nuevos.length;
    dirs.getRange(first, 1, count, 1).setValues(nuevos.map(function (p) { return [p.name]; }));
    dirs.getRange(first, idCol + 1, count, 1).setValues(nuevos.map(function (p) {
      return [p.id ? Number(p.id) : ''];
    }));
    // Columnas con fórmula fila por fila (max relations, rating_avg, diff...):
    // se copia la de la última fila con director. Las ARRAYFORMULA del
    // encabezado (appearances, rating_sum, plays, year) se extienden solas.
    var tpl = dirs.getRange(last, 1, 1, lastCol).getFormulasR1C1()[0];
    tpl.forEach(function (f, c) {
      if (!f || c === 0 || c === idCol) return;
      dirs.getRange(first, c + 1, count, 1).setFormulaR1C1(f);
    });
    return 'DIRECTORS: ' + count + ' directores agregados (filas ' + first + '-' + (first + count - 1) + ').';
  });

  _dtEscribirHoja_(ss, DT_ADDED_SHEET,
    ['director', 'id_tmdb', 'estado', 'películas'],
    nuevos.map(function (p) {
      return [p.name, p.id, p.varios ? 'agregado (codirigió)' : 'agregado', p.movies.join('; ')];
    }).concat(variantes.map(function (v) { return [v[0], v[1], 'NO agregado: ' + v[2], v[3]]; })));

  var duos = _dtListarDuplas_(ss, dvals, byName);
  msg += '\nVariantes de nombre no agregadas (revisar en ' + DT_ADDED_SHEET + '): ' + variantes.length +
    '\nDuplas en DIRECTORS (para borrar después, ver ' + DT_DUOS_SHEET + '): ' + duos +
    '\nFalta: correr aplicarMaxRelations() para que las filas nuevas tengan max relations.';
  Logger.log(msg);
  return msg;
}

// Filas de DIRECTORS que nombran a más de una persona, con lo que habría que
// mirar antes de borrarlas: si sus integrantes ya tienen fila propia, cuántas
// RELATIONS las usan y si tienen datos curados a mano que conviene pasar.
function _dtListarDuplas_(ss, dvals, byNameBefore) {
  var dirs = ss.getSheetByName('DIRECTORS');
  var dh = _mdHeaderCols_(dirs);
  var now = {};
  dirs.getRange(2, 1, dirs.getLastRow() - 1, 1).getValues().forEach(function (r) {
    if (String(r[0]).trim()) now[_dtKey_(r[0])] = true;
  });
  var rel = ss.getSheetByName('RELATIONS');
  var rh = _mdHeaderCols_(rel);
  var relUses = {};
  if (rel.getLastRow() > 1) {
    rel.getRange(2, 1, rel.getLastRow() - 1, rel.getLastColumn()).getValues().forEach(function (r) {
      ['target_director', 'source_director'].forEach(function (c) {
        if (rh[c] === undefined) return;
        var k = _dtKey_(r[rh[c]]);
        relUses[k] = (relUses[k] || 0) + 1;
      });
    });
  }
  var curated = ['portrait_path', 'language', 'country', 'movement', 'detail'].filter(function (c) {
    return dh[c] !== undefined;
  });
  var rows = [];
  dvals.forEach(function (r, i) {
    var parts = _mdParts_(r[0]);
    if (parts.length < 2) return;
    var faltan = parts.filter(function (p) { return !now[_dtKey_(p)]; });
    var datos = curated.filter(function (c) { return String(r[dh[c]]).trim(); });
    rows.push([
      String(r[0]).trim(), i + 2, parts.join(DT_SEP),
      faltan.length ? 'falta: ' + faltan.join(DT_SEP) : 'sí, todos',
      relUses[_dtKey_(r[0])] || 0,
      datos.join(', '),
    ]);
  });
  _dtEscribirHoja_(ss, DT_DUOS_SHEET,
    ['dupla', 'fila_DIRECTORS', 'integrantes', 'integrantes_con_fila_propia', 'usos_en_RELATIONS', 'datos_curados'],
    rows);
  return rows.length;
}

function _dtEscribirHoja_(ss, name, header, rows) {
  var sh = ss.getSheetByName(name);
  if (sh) sh.clearContents(); else sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, header.length).setValues(rows);
}
