// Mi asistente — skill de Alexa en Cloudflare Workers que responde con un modelo de OpenAI.
//
// Variables (wrangler.toml → [vars]):  SKILL_ID, MODELO, MAX_TOKENS, TEMPERATURA, TURNOS_DE_MEMORIA, VOZ
// Secreto (wrangler secret put):        OPENAI_API_KEY

const TIMEOUT_MS = 6500; // Alexa corta a los ~8 s
const MAX_DESFASE_MS = 150_000; // Alexa rechaza peticiones con más de 150 s de antigüedad

const PROMPT_SISTEMA =
  'Eres un asistente de voz que responde en español de México a través de Alexa. ' +
  'Responde de forma clara, natural y breve: normalmente 1 a 3 oraciones, salvo que te pidan más detalle. ' +
  'Tu respuesta será leída en voz alta, así que NO uses markdown, viñetas, tablas, emojis, URLs ni símbolos raros. ' +
  'Escribe los números y unidades de forma que suenen bien al leerlos. ' +
  'Si la pregunta parece cortada o incompleta, interpreta lo más probable y responde.';

// Alexa "se come" la palabra con la que empiezas la pregunta; cada intent sabe cuál fue.
const PREFIJOS = {
  PreguntaLibreIntent: '', // atrapa-todo: trae la frase completa en el slot "texto"
  PreguntaGeneralIntent: '',
  PreguntaQueIntent: 'qué',
  PreguntaComoIntent: 'cómo',
  PreguntaCualIntent: 'cuál',
  PreguntaQuienIntent: 'quién',
  PreguntaDondeIntent: 'dónde',
  PreguntaCuandoIntent: 'cuándo',
  PreguntaPorQueIntent: 'por qué',
  PreguntaCuantoIntent: 'cuánto',
  PreguntaEsIntent: 'es',
};

const REPROMPT = '¿Algo más que quieras saber?';

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('Mi asistente está en línea.', { status: 200 });
    }
    if (!env.SKILL_ID) {
      return new Response('Falta configurar SKILL_ID', { status: 503 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return new Response('Petición no válida', { status: 400 });
    }

    // Seguridad: solo atendemos a TU skill y peticiones recientes.
    const appId =
      body?.session?.application?.applicationId || body?.context?.System?.application?.applicationId;
    if (appId !== env.SKILL_ID) return new Response('Prohibido', { status: 403 });
    const ts = Date.parse(body?.request?.timestamp);
    if (!ts || Math.abs(Date.now() - ts) > MAX_DESFASE_MS) {
      return new Response('Petición caducada', { status: 400 });
    }

    try {
      return Response.json(await manejar(body, env));
    } catch (err) {
      console.error('Error inesperado:', err);
      return Response.json(responder('Ocurrió un error. Intenta de nuevo.', { reprompt: REPROMPT }));
    }
  },
};

// ---------- lógica de la skill ----------

async function manejar(body, env) {
  const req = body.request || {};
  const atributos = body.session?.attributes || {};

  if (req.type === 'LaunchRequest') {
    return responder('Hola, ¿qué quieres saber?', { reprompt: 'Puedes preguntarme lo que quieras.' });
  }
  if (req.type === 'SessionEndedRequest') {
    return { version: '1.0', response: {} };
  }
  if (req.type !== 'IntentRequest') {
    return responder('No entendí eso.', { reprompt: REPROMPT });
  }

  const intent = req.intent?.name;

  if (intent in PREFIJOS) {
    const slots = req.intent.slots || {};
    const valor = (slots.pregunta?.value || slots.texto?.value || '').trim();
    if (!valor) {
      return responder('No alcancé a escuchar tu pregunta. ¿Me la repites?', { reprompt: '¿Qué quieres saber?', atributos });
    }
    const pregunta = `${PREFIJOS[intent]} ${valor}`.trim();
    const historial = Array.isArray(atributos.historial) ? atributos.historial : [];

    let respuesta;
    try {
      respuesta = await preguntarAOpenAI(env, [...historial, { role: 'user', content: pregunta }]);
    } catch (err) {
      console.error('Error de OpenAI:', err.status || err.name, err.message);
      return responder(mensajeDeError(err), { reprompt: REPROMPT, atributos });
    }

    const turnos = Number(env.TURNOS_DE_MEMORIA ?? 4);
    historial.push({ role: 'user', content: pregunta }, { role: 'assistant', content: respuesta });
    return responder(prepararParaVoz(respuesta, env.VOZ), {
      reprompt: REPROMPT,
      atributos: { ...atributos, historial: historial.slice(-turnos * 2) },
    });
  }

  switch (intent) {
    case 'AMAZON.HelpIntent':
      return responder(
        'Pregúntame lo que quieras. Funciona mejor si empiezas con palabras como qué, cómo, ' +
          'cuál, quién, por qué, o con dime. Por ejemplo: dime una receta fácil con pollo. ' +
          'Para salir, di adiós.',
        { reprompt: '¿Qué quieres saber?', atributos }
      );
    case 'AMAZON.CancelIntent':
    case 'AMAZON.StopIntent':
    case 'AMAZON.NavigateHomeIntent':
      return responder('¡Hasta luego!', { terminar: true });
    default: // AMAZON.FallbackIntent y cualquier otro
      return responder('No te entendí bien. Intenta empezar tu pregunta con dime, qué o cómo.', {
        reprompt: '¿Qué quieres saber?',
        atributos,
      });
  }
}

// ---------- OpenAI ----------

async function preguntarAOpenAI(env, mensajes) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: env.MODELO || 'gpt-5.4-nano',
      messages: [{ role: 'system', content: PROMPT_SISTEMA }, ...mensajes],
      max_completion_tokens: Number(env.MAX_TOKENS ?? 250),
      temperature: Number(env.TEMPERATURA ?? 0.5),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const texto = json.choices?.[0]?.message?.content?.trim();
  if (!texto) throw new Error('OpenAI devolvió una respuesta vacía');
  return texto;
}

function mensajeDeError(err) {
  if (err.name === 'TimeoutError' || err.name === 'AbortError') {
    return 'Me tardé demasiado pensando la respuesta. Intenta preguntarlo de forma más corta.';
  }
  if (err.status === 401) return 'La clave de OpenAI no es válida. Hay que volver a guardarla en Cloudflare.';
  if (err.status === 429) return 'OpenAI rechazó la petición: puede que no tengas saldo o llegaste al límite. Revisa tu cuenta.';
  if (err.status === 404) return 'El modelo configurado no existe o no tienes acceso a él. Revisa el nombre del modelo.';
  return 'Tuve un problema al conectarme con OpenAI. Intenta de nuevo en un momento.';
}

// ---------- respuesta para Alexa ----------

/** Limpia el texto del modelo para que Alexa lo lea bien y sea SSML válido. */
function prepararParaVoz(texto, voz) {
  const limpio = texto
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*#+\s*/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/&/g, 'y')
    .replace(/</g, ' menor que ')
    .replace(/>/g, ' mayor que ')
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return voz ? `<voice name="${voz}">${limpio}</voice>` : limpio;
}

function responder(ssmlInterno, { reprompt, terminar = false, atributos = {} } = {}) {
  const r = {
    version: '1.0',
    sessionAttributes: atributos,
    response: {
      outputSpeech: { type: 'SSML', ssml: `<speak>${ssmlInterno}</speak>` },
      shouldEndSession: terminar,
    },
  };
  if (reprompt && !terminar) {
    r.response.reprompt = { outputSpeech: { type: 'SSML', ssml: `<speak>${reprompt}</speak>` } };
  }
  return r;
}
