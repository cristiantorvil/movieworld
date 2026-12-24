// ── Claude desde la app ──
//   POST { type: 'claudeRelations', director, detail }
// Lee el consolidado de un director y devuelve influencias candidatas, con el
// mismo formato de item que checkRelations/addRelations. NO escribe nada en
// la Sheet: la página las muestra para revisar y guardar.
//
// La clave de la API vive en la Script Property ANTHROPIC_API_KEY (nunca en
// el repo ni en el navegador). Se usa HTTP directo porque el SDK oficial no
// corre en Apps Script. Cada llamada se cobra a la cuenta de esa clave.

var CLAUDE_MODEL = 'claude-opus-5-6';
// Bajo a propósito: es extraer de un texto dado, y UrlFetchApp corta las
// respuestas que demoran demasiado.
var CLAUDE_EFFORT = 'low';
var CLAUDE_MAX_TOKENS = 16000;

function _claudeRelationsSchema_(types) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['relations'],
    properties: {
      relations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['target_director', 'target_movie', 'source_director', 'source_movie', 'type', 'evidence'],
          properties: {
            target_director: { type: 'string' },
            target_movie: { type: 'string', description: 'Vacío si no hay una película concreta' },
            source_director: { type: 'string' },
            source_movie: { type: 'string', description: 'Vacío si no se nombra ninguna' },
            type: { type: 'string', enum: types.map(function (t) { return t.type; }) },
            evidence: { type: 'string', description: 'Frase breve del consolidado que la respalda' }
          }
        }
      }
    }
  };
}

function _claudeRelationsPrompt_(director, detail, types, loaded) {
  var loadedLines = loaded.map(function (r) {
    return [r.target_director, r.target_movie, r.source_director, r.source_movie, r.type].join(' | ');
  }).join('\n') || '(ninguna)';
  return [
    'Extrae del consolidado las influencias cinematográficas de ' + director + ' que tengan respaldo concreto en ese texto. ' +
      'No agregues influencias que conozcas por otro lado. Si no hay ninguna, devuelve la lista vacía.',
    '',
    'Reglas:',
    '- target_director es quien recibe la influencia (normalmente ' + director + '); source_director es quien influye.',
    '- target_movie: la película donde se ve la influencia; vacío si no hay una concreta.',
    '- source_movie: la película del director que influye; vacío solo si no se nombra ninguna.',
    '- Títulos y nombres como en TMDB (títulos en inglés si así figuran). Si el título se repite con otra película, agrega el año: "Suspiria (1977)".',
    '- Una entrada por cada par de películas; si una misma fuente justifica dos tipos, elige el más específico.',
    '- No repitas las que ya están cargadas.',
    '',
    '<tipos>', types.map(function (t) { return t.desc || t.type; }).join('\n'), '</tipos>',
    '',
    '<ya_cargadas>', loadedLines, '</ya_cargadas>',
    '',
    '<consolidado>', detail, '</consolidado>'
  ].join('\n');
}

// Devuelve el JSON que respondió Claude o lanza un Error con un mensaje para
// mostrar tal cual en la página.
function _claudeJson_(prompt, schema) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) {
    throw new Error('falta ANTHROPIC_API_KEY en Apps Script (Configuración del proyecto → Propiedades del script)');
  }
  var resp;
  try {
    resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01'
      },
      payload: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: CLAUDE_MAX_TOKENS,
        fallbacks: 'default',
        output_config: { effort: CLAUDE_EFFORT, format: { type: 'json_schema', schema: schema } },
        messages: [{ role: 'user', content: prompt }]
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    throw new Error('Claude no respondió a tiempo o no hubo conexión (' + err + '). Queda "Copiar prompt" como alternativa.');
  }
  var code = resp.getResponseCode();
  var body;
  try { body = JSON.parse(resp.getContentText()); } catch (e) { body = {}; }
  if (code !== 200) {
    var detail = (body.error && body.error.message) || '';
    if (code === 401) throw new Error('ANTHROPIC_API_KEY no es válida');
    if (code === 429) throw new Error('límite de uso de la API alcanzado, espera un poco. ' + detail);
    throw new Error('la API de Claude respondió ' + code + (detail ? ': ' + detail : ''));
  }
  if (body.stop_reason === 'max_tokens') throw new Error('la respuesta quedó cortada: prueba con un consolidado más corto');
  if (body.stop_reason === 'refusal') throw new Error('Claude no quiso responder este consolidado');
  if (body.stop_reason !== 'end_turn') throw new Error('respuesta incompleta (' + body.stop_reason + '), prueba de nuevo');
  var texts = (body.content || []).filter(function (b) { return b.type === 'text'; });
  if (!texts.length) throw new Error('Claude devolvió una respuesta vacía');
  return JSON.parse(texts[texts.length - 1].text);
}

function handleClaudeRelations(director, detail) {
  try {
    var name = String(director || '').trim();
    var text = String(detail || '').trim();
    if (!name) return _jsonOut_({ ok: false, error: 'falta director' });
    if (!text) return _jsonOut_({ ok: false, error: 'el consolidado está vacío' });
    var types = _relApiTypes_();
    var rel = _relApiRelSheet_();
    var low = name.toLowerCase();
    var loaded = _relApiReadRows_(rel, _relApiHeader_(rel)).filter(function (o) {
      return String(o.target_director).trim().toLowerCase() === low;
    });
    var out = _claudeJson_(_claudeRelationsPrompt_(name, text, types, loaded), _claudeRelationsSchema_(types));
    return _jsonOut_({ ok: true, items: out.relations });
  } catch (err) {
    return _jsonOut_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}
