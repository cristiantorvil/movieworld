// ── API de RELATIONS para elo/relations.html ──
// Cargar, revisar y borrar influencias entre directores sin abrir la Sheet.
//   GET  ?action=relationsMeta                     tipos (TYPES) + nombres de DIRECTORS
//   GET  ?action=directorsList                     DIRECTORS resumido, para filtrar por año, país, etc.
//   GET  ?action=directorRelations&director=<n>    detail + relaciones donde aparece
//   POST { type: 'checkRelations', items }          resuelve películas/directores sin escribir
//   POST { type: 'addRelations', items }            agrega filas al final de RELATIONS
//   POST { type: 'deleteRelations', items }         borra filas (verificando su contenido)
// item = { target_director, target_movie, source_director, source_movie, type,
//          target_movie_id?, source_movie_id? }  (un id explícito gana sobre el título)

var REL_VALUE_COLS = ['target_director', 'target_movie', 'source_director', 'source_movie', 'type'];

function _relApiRelSheet_() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName('RELATIONS');
}

function _relApiHeader_(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
}

// Última fila con target_director (getLastRow puede contar filas con solo
// formato o fórmulas vacías).
function _relApiLastRow_(sheet) {
  var vals = sheet.getRange(1, 1, sheet.getMaxRows(), 1).getValues();
  var last = 1;
  vals.forEach(function (r, i) { if (i > 0 && String(r[0]).trim()) last = i + 1; });
  return last;
}

function _relApiTypes_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('TYPES');
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 2).getValues()
    .filter(function (r) { return String(r[0]).trim(); })
    .map(function (r) { return { type: String(r[0]).trim(), desc: String(r[1] || '').trim() }; });
}

// "3", "3-General influence", "general influence" -> "3-General influence".
function _relApiNormType_(types, raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  var low = s.toLowerCase();
  for (var i = 0; i < types.length; i++) {
    var t = types[i].type, tl = t.toLowerCase();
    var num = tl.split('-')[0], name = tl.replace(/^\d+\s*-\s*/, '');
    if (low === tl || low === num || low === name || low.replace(/\s*-\s*/, '-') === tl) return t;
  }
  var m = low.match(/^(\d+)\b/);
  if (m) {
    for (var j = 0; j < types.length; j++) if (types[j].type.split('-')[0] === m[1]) return types[j].type;
  }
  return null;
}

function _relApiDirectorNames_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 1).getValues()
    .map(function (r) { return String(r[0]).trim(); })
    .filter(String);
}

// Índice de MOVIES por título (minúsculas) y por id, solo con las columnas
// que hacen falta.
function _relApiMovieIndex_() {
  var movies = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('MOVIES');
  var header = _relApiHeader_(movies);
  var c = { movie: header.indexOf('movie'), year: header.indexOf('year'), director: header.indexOf('director'), id: header.indexOf('id') };
  var n = movies.getLastRow() - 1;
  var byTitle = {}, byId = {};
  if (n < 1) return { byTitle: byTitle, byId: byId };
  var width = Math.max(c.movie, c.year, c.director, c.id) + 1;
  movies.getRange(2, 1, n, width).getValues().forEach(function (row) {
    var id = row[c.id];
    if (id === '' || id === null) return;
    var m = { id: id, title: String(row[c.movie]).trim(), year: row[c.year], director: String(row[c.director] || '') };
    byId[String(id)] = m;
    var key = m.title.toLowerCase();
    (byTitle[key] = byTitle[key] || []).push(m);
  });
  return { byTitle: byTitle, byId: byId };
}

// Mismo criterio que _relResolve_ (RelationsIds.js), pero devuelve los
// candidatos para que la página deje elegir cuando el título se repite.
function _relApiResolve_(idx, name, director, explicitId) {
  if (explicitId !== undefined && explicitId !== null && String(explicitId).trim() !== '') {
    var hit = idx.byId[String(explicitId).trim()];
    if (hit) return { state: 'ok', id: hit.id, candidates: [hit] };
    return { state: 'falta', id: '', candidates: [], error: 'el id ' + explicitId + ' no está en MOVIES' };
  }
  name = String(name == null ? '' : name).trim();
  if (!name) return { state: 'vacio', id: '', candidates: [] };
  var title = name, year = null;
  var m = name.match(/^(.*)\s+\((\d{4})\)$/);
  if (m) { title = m[1]; year = Number(m[2]); }
  var cands = idx.byTitle[title.toLowerCase()] || [];
  if (!cands.length && year === null) cands = idx.byTitle[name.toLowerCase()] || [];
  if (year !== null && cands.length > 1) {
    var byYear = cands.filter(function (x) { return Number(x.year) === year; });
    if (byYear.length) cands = byYear;
  }
  var dir = String(director || '').trim().toLowerCase();
  if (cands.length > 1 && dir) {
    var byDir = cands.filter(function (x) { return x.director.toLowerCase().indexOf(dir) !== -1; });
    if (byDir.length) cands = byDir;
  }
  if (!cands.length) return { state: 'falta', id: '', candidates: [] };
  if (cands.length > 1) return { state: 'ambiguo', id: cands[0].id, candidates: cands };
  return { state: 'ok', id: cands[0].id, candidates: cands };
}

function _relApiReadRows_(sheet, header) {
  var last = _relApiLastRow_(sheet);
  if (last < 2) return [];
  var vals = sheet.getRange(2, 1, last - 1, header.length).getValues();
  return vals.map(function (row, i) {
    var o = { row: i + 2 };
    header.forEach(function (h, c) { if (h) o[h] = row[c] instanceof Date ? String(row[c]) : row[c]; });
    return o;
  }).filter(function (o) { return String(o.target_director || '').trim(); });
}

function _relApiKey_(o, tId, sId) {
  var norm = function (v) { return String(v == null ? '' : v).trim().toLowerCase(); };
  return [norm(o.target_director), tId !== '' && tId != null ? 'id:' + tId : norm(o.target_movie),
          norm(o.source_director), sId !== '' && sId != null ? 'id:' + sId : norm(o.source_movie)].join('|');
}

function handleRelationsMeta() {
  try {
    return _jsonOut_({ ok: true, types: _relApiTypes_(), directors: _relApiDirectorNames_() });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  }
}

// Un objeto por director. `years` son los años (sin repetir, en orden) de sus
// películas en MOVIE_DIRECTORS: `year` de DIRECTORS solo trae la primera.
function handleDirectorsList() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var years = {};
    var md = ss.getSheetByName('MOVIE_DIRECTORS');
    if (md && md.getLastRow() > 1) {
      md.getRange(2, 1, md.getLastRow() - 1, 4).getValues().forEach(function (r) {
        var d = String(r[1]).trim().toLowerCase(), y = Number(r[3]);
        if (!d || !(y > 1800)) return;
        (years[d] = years[d] || {})[y] = true;
      });
    }
    var sh = ss.getSheetByName('DIRECTORS');
    var h = _relApiHeader_(sh);
    var n = sh.getLastRow() - 1;
    if (n < 1) return _jsonOut_({ ok: true, directors: [] });
    var directors = sh.getRange(2, 1, n, h.length).getValues().filter(function (row) {
      return String(row[0]).trim();
    }).map(function (row) {
      var val = function (c) { var i = h.indexOf(c); return i < 0 ? '' : row[i]; };
      var name = String(row[0]).trim();
      return {
        name: name,
        years: Object.keys(years[name.toLowerCase()] || {}).map(Number).sort(function (a, b) { return a - b; }),
        country: String(val('country')).trim(),
        movement: String(val('movement')).trim(),
        max: Number(val('max relations')) || 0,
        in: Number(val('in')) || 0,
        out: Number(val('out')) || 0,
        hasDetail: !!String(val('detail')).trim()
      };
    });
    return _jsonOut_({ ok: true, directors: directors });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  }
}

function handleDirectorRelations(director) {
  try {
    var name = String(director || '').trim();
    if (!name) return _jsonOut_({ ok: false, error: 'falta director' });
    var dsh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DIRECTORS');
    var dh = _relApiHeader_(dsh);
    var detailCol = dh.indexOf('detail');
    var dvals = dsh.getRange(2, 1, Math.max(dsh.getLastRow() - 1, 1), dh.length).getValues();
    var found = null;
    for (var i = 0; i < dvals.length; i++) {
      if (String(dvals[i][0]).trim() === name) { found = { row: i + 2, values: dvals[i] }; break; }
    }
    var rel = _relApiRelSheet_();
    var rows = _relApiReadRows_(rel, _relApiHeader_(rel));
    var low = name.toLowerCase();
    var pick = function (o) {
      return { row: o.row, target_director: o.target_director, target_movie: o.target_movie,
        source_director: o.source_director, source_movie: o.source_movie, type: o.type,
        target_movie_id: o.target_movie_id, source_movie_id: o.source_movie_id };
    };
    return _jsonOut_({
      ok: true,
      director: name,
      exists: !!found,
      row: found ? found.row : null,
      detail: found && detailCol > -1 ? String(found.values[detailCol] || '') : '',
      movement: found && dh.indexOf('movement') > -1 ? String(found.values[dh.indexOf('movement')] || '') : '',
      asTarget: rows.filter(function (o) { return String(o.target_director).trim().toLowerCase() === low; }).map(pick),
      asSource: rows.filter(function (o) { return String(o.source_director).trim().toLowerCase() === low; }).map(pick)
    });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  }
}

// Revisa cada item sin escribir nada: tipo válido, directores en DIRECTORS,
// películas en MOVIES (con candidatos si el título se repite) y si la
// relación ya está cargada.
function _relApiCheck_(items, ctx) {
  ctx = ctx || {};
  var types = ctx.types || _relApiTypes_();
  var dirSet = {};
  (ctx.directors || _relApiDirectorNames_()).forEach(function (d) { dirSet[d.toLowerCase()] = d; });
  var idx = ctx.idx || _relApiMovieIndex_();
  var existing = {};
  (ctx.rows || []).forEach(function (o) {
    existing[_relApiKey_(o, o.target_movie_id, o.source_movie_id)] = o;
  });
  return (items || []).map(function (it, i) {
    it = it || {};
    var r = { i: i, errors: [], warnings: [] };
    var td = String(it.target_director || '').trim(), sd = String(it.source_director || '').trim();
    if (!td) r.errors.push('falta target_director');
    if (!sd) r.errors.push('falta source_director');
    if (td && sd && td.toLowerCase() === sd.toLowerCase()) r.errors.push('el director se influye a sí mismo');
    r.type = _relApiNormType_(types, it.type);
    if (r.type === null) { r.errors.push('tipo desconocido: "' + it.type + '"'); r.type = ''; }
    else if (!r.type) r.warnings.push('sin tipo');
    r.targetDirector = { name: dirSet[td.toLowerCase()] || td, exists: !!dirSet[td.toLowerCase()] };
    r.sourceDirector = { name: dirSet[sd.toLowerCase()] || sd, exists: !!dirSet[sd.toLowerCase()] };
    if (td && !r.targetDirector.exists) r.warnings.push(td + ' no está en DIRECTORS');
    if (sd && !r.sourceDirector.exists) r.warnings.push(sd + ' no está en DIRECTORS');
    r.target = _relApiResolve_(idx, it.target_movie, td, it.target_movie_id);
    r.source = _relApiResolve_(idx, it.source_movie, sd, it.source_movie_id);
    [['target', it.target_movie], ['source', it.source_movie]].forEach(function (p) {
      var res = r[p[0]];
      if (res.error) r.errors.push(res.error);
      else if (res.state === 'falta') r.warnings.push('"' + p[1] + '" no está en MOVIES');
      else if (res.state === 'ambiguo') r.warnings.push('"' + p[1] + '" está repetida: elegí cuál');
    });
    var key = _relApiKey_({ target_director: td, target_movie: it.target_movie, source_director: sd, source_movie: it.source_movie },
      r.target.id, r.source.id);
    var dup = existing[key];
    if (dup) {
      if (String(dup.type || '').trim() === r.type) {
        r.duplicateRow = dup.row;
        r.errors.push('ya está cargada (fila ' + dup.row + ')');
      } else {
        r.warnings.push('ya existe con tipo "' + dup.type + '" (fila ' + dup.row + ')');
      }
    }
    return r;
  });
}

function handleCheckRelations(items) {
  try {
    var rel = _relApiRelSheet_();
    var rows = _relApiReadRows_(rel, _relApiHeader_(rel));
    return _jsonOut_({ ok: true, results: _relApiCheck_(items, { rows: rows }) });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  }
}

// Agrega al final de RELATIONS. Cada fila nueva copia en R1C1 las fórmulas
// de la última fila cargada (max relations, años, ratings) y su formato y
// validación (lista desplegable de type). Los items con error (tipo
// desconocido, ya cargada, etc.) se saltan; un reintento de un pedido que sí
// se escribió cae en "ya está cargada" y no duplica.
function handleAddRelations(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var rel = _relApiRelSheet_();
    var header = _relApiHeader_(rel);
    var cols = {};
    REL_VALUE_COLS.concat([REL_ID_COLS.target, REL_ID_COLS.source]).forEach(function (h) {
      cols[h] = header.indexOf(h);
      if (cols[h] < 0) throw new Error('RELATIONS no tiene la columna "' + h + '"');
    });
    var rows = _relApiReadRows_(rel, header);
    var checks = _relApiCheck_(items, { rows: rows });

    var toAdd = [], results = [];
    // Un mismo lote con la misma relación dos veces: solo la primera.
    var seen = {};
    checks.forEach(function (r, i) {
      var it = items[i] || {};
      if (r.errors.length) { results.push({ i: i, ok: false, error: r.errors.join('; ') }); return; }
      var key = _relApiKey_({ target_director: r.targetDirector.name, target_movie: it.target_movie,
        source_director: r.sourceDirector.name, source_movie: it.source_movie }, r.target.id, r.source.id) + '|' + r.type;
      if (seen[key]) { results.push({ i: i, ok: false, error: 'repetida en este lote' }); return; }
      seen[key] = true;
      toAdd.push({ i: i, it: it, r: r });
    });

    if (toAdd.length) {
      var lastRow = _relApiLastRow_(rel);
      var start = lastRow + 1, n = toAdd.length, width = header.length;
      if (rel.getMaxRows() < start + n - 1) rel.insertRowsAfter(rel.getMaxRows(), start + n - 1 - rel.getMaxRows());
      // Plantilla: la última fila (de las últimas 50) que tenga fórmulas; una
      // fila cargada a mano sin fórmulas no sirve de modelo.
      var tmplRow = lastRow;
      if (lastRow >= 2) {
        var from = Math.max(2, lastRow - 49);
        var recent = rel.getRange(from, 1, lastRow - from + 1, width).getFormulasR1C1();
        for (var q = recent.length - 1; q >= 0; q--) {
          if (recent[q].some(function (f) { return f; })) { tmplRow = from + q; break; }
        }
      }
      if (lastRow >= 2) {
        var tmplRange = rel.getRange(tmplRow, 1, 1, width);
        for (var k = 0; k < n; k++) {
          tmplRange.copyTo(rel.getRange(start + k, 1, 1, width), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
          tmplRange.copyTo(rel.getRange(start + k, 1, 1, width), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
        }
        var template = tmplRange.getFormulasR1C1()[0];
        template.forEach(function (f, c) {
          if (!f) return;
          var name = header[c];
          if (REL_VALUE_COLS.indexOf(name) !== -1 || name === REL_ID_COLS.target || name === REL_ID_COLS.source) return;
          rel.getRange(start, c + 1, n, 1).setFormulasR1C1(toAdd.map(function () { return [f]; }));
        });
      }
      var setCol = function (name, values) {
        rel.getRange(start, cols[name] + 1, n, 1).setValues(values.map(function (v) { return [v]; }));
      };
      setCol('target_director', toAdd.map(function (a) { return a.r.targetDirector.name; }));
      setCol('target_movie', toAdd.map(function (a) { return String(a.it.target_movie || '').trim(); }));
      setCol('source_director', toAdd.map(function (a) { return a.r.sourceDirector.name; }));
      setCol('source_movie', toAdd.map(function (a) { return String(a.it.source_movie || '').trim(); }));
      setCol('type', toAdd.map(function (a) { return a.r.type; }));
      ['target', 'source'].forEach(function (side) {
        var range = rel.getRange(start, cols[REL_ID_COLS[side]] + 1, n, 1);
        range.setValues(toAdd.map(function (a) { return [a.r[side].id]; }));
        // Mismas marcas que onEdit/migrarRelationsAIds: rojo si no está en
        // MOVIES (y se escribió título), sin marca si se resolvió.
        range.setBackgrounds(toAdd.map(function (a) {
          return [a.r[side].state === 'falta' ? REL_NOTE_FALTA : null];
        }));
        range.setNotes(toAdd.map(function (a) {
          return [a.r[side].state === 'falta' ? 'No está en MOVIES' : ''];
        }));
      });
      toAdd.forEach(function (a, k) {
        results.push({ i: a.i, ok: true, row: start + k, warnings: a.r.warnings });
      });
    }
    SpreadsheetApp.flush();
    results.sort(function (a, b) { return a.i - b.i; });
    return _jsonOut_({ ok: true, added: toAdd.length, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// items: [{ row, target_director, source_director, target_movie, source_movie }]
// Solo borra si la fila todavía tiene esos valores (la hoja pudo cambiar).
function handleDeleteRelations(items) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return _jsonOut_({ ok: false, error: 'La Sheet está ocupada, probá de nuevo.' });
  }
  try {
    var rel = _relApiRelSheet_();
    var header = _relApiHeader_(rel);
    var norm = function (v) { return String(v == null ? '' : v).trim(); };
    var sorted = (items || []).slice().sort(function (a, b) { return Number(b.row) - Number(a.row); });
    var results = sorted.map(function (it) {
      var row = Number(it.row);
      if (!(row >= 2)) return { row: it.row, ok: false, error: 'fila inválida' };
      var vals = rel.getRange(row, 1, 1, header.length).getValues()[0];
      var mismatch = ['target_director', 'source_director', 'target_movie', 'source_movie'].filter(function (h) {
        return it[h] !== undefined && norm(vals[header.indexOf(h)]) !== norm(it[h]);
      });
      if (mismatch.length) return { row: row, ok: false, error: 'la fila cambió (' + mismatch.join(', ') + ')' };
      rel.deleteRow(row);
      return { row: row, ok: true };
    });
    SpreadsheetApp.flush();
    return _jsonOut_({ ok: true, results: results });
  } catch (err) {
    return _jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
