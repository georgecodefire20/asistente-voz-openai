// Pruebas con peticiones de Alexa simuladas y OpenAI falso.  Ejecuta: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const SKILL_ID = 'amzn1.ask.skill.prueba';
const env = { SKILL_ID, OPENAI_API_KEY: 'sk-falsa', MODELO: 'modelo-x', MAX_TOKENS: '100', TURNOS_DE_MEMORIA: '2' };

let llamadas = [];
let respuestaFalsa = () => ({ status: 200, body: { choices: [{ message: { content: '**Hola** & <adiós>\n- uno' } }] } });
globalThis.fetch = async (url, opts) => {
  llamadas.push({ url, body: JSON.parse(opts.body) });
  const { status, body } = respuestaFalsa();
  return new Response(JSON.stringify(body), { status });
};

const peticion = (request, { appId = SKILL_ID, attrs = {}, ts = new Date().toISOString() } = {}) =>
  new Request('https://x.workers.dev/', {
    method: 'POST',
    body: JSON.stringify({
      version: '1.0',
      session: { application: { applicationId: appId }, attributes: attrs },
      context: { System: { application: { applicationId: appId } } },
      request: { timestamp: ts, locale: 'es-MX', ...request },
    }),
  });
const intent = (name, q) => ({
  type: 'IntentRequest',
  intent: { name, slots: q === undefined ? {} : { pregunta: { name: 'pregunta', value: q } } },
});
const llamar = async (req, e = env) => {
  const r = await worker.fetch(req, e);
  return { status: r.status, json: r.status === 200 ? await r.json().catch(() => null) : null };
};

test('rechaza otra skill, peticiones viejas y falta de SKILL_ID', async () => {
  assert.equal((await llamar(peticion({ type: 'LaunchRequest' }, { appId: 'otra' }))).status, 403);
  assert.equal((await llamar(peticion({ type: 'LaunchRequest' }, { ts: '2020-01-01T00:00:00Z' }))).status, 400);
  assert.equal((await llamar(peticion({ type: 'LaunchRequest' }), { ...env, SKILL_ID: '' })).status, 503);
  assert.equal((await worker.fetch(new Request('https://x/'), env)).status, 200);
});

test('LaunchRequest saluda y deja la sesión abierta', async () => {
  const { json } = await llamar(peticion({ type: 'LaunchRequest' }));
  assert.match(json.response.outputSpeech.ssml, /qué quieres saber/);
  assert.equal(json.response.shouldEndSession, false);
});

test('pregunta: antepone prefijo, limpia SSML y guarda historial', async () => {
  llamadas = [];
  const { json } = await llamar(peticion(intent('PreguntaQueIntent', 'es la luna')));
  assert.equal(llamadas[0].body.messages.at(-1).content, 'qué es la luna');
  assert.equal(llamadas[0].body.model, 'modelo-x');
  assert.equal(json.response.outputSpeech.ssml, '<speak>Hola y menor que adiós mayor que uno</speak>');
  assert.equal(json.sessionAttributes.historial.length, 2);

  // segunda pregunta manda el contexto
  await llamar(peticion(intent('PreguntaGeneralIntent', 'y el sol'), { attrs: json.sessionAttributes }));
  assert.equal(llamadas[1].body.messages.length, 4); // system + 2 historial + nueva
});

test('historial se recorta a TURNOS_DE_MEMORIA', async () => {
  let attrs = {};
  for (let i = 0; i < 5; i++) attrs = (await llamar(peticion(intent('PreguntaGeneralIntent', 'q' + i), { attrs }))).json.sessionAttributes;
  assert.equal(attrs.historial.length, 4);
});

test('errores de OpenAI se dicen en voz', async () => {
  respuestaFalsa = () => ({ status: 429, body: { error: { message: 'sin saldo' } } });
  const { json } = await llamar(peticion(intent('PreguntaComoIntent', 'hago pan')));
  assert.match(json.response.outputSpeech.ssml, /saldo/);
  respuestaFalsa = () => ({ status: 401, body: { error: { message: 'clave' } } });
  assert.match((await llamar(peticion(intent('PreguntaComoIntent', 'x')))).json.response.outputSpeech.ssml, /clave/);
});

test('pregunta vacía, fallback, ayuda y salir', async () => {
  assert.match((await llamar(peticion(intent('PreguntaQueIntent', '')))).json.response.outputSpeech.ssml, /repites/);
  assert.match((await llamar(peticion(intent('AMAZON.FallbackIntent')))).json.response.outputSpeech.ssml, /No te entendí/);
  assert.match((await llamar(peticion(intent('AMAZON.HelpIntent')))).json.response.outputSpeech.ssml, /Pregúntame/);
  const stop = (await llamar(peticion(intent('AMAZON.StopIntent')))).json;
  assert.equal(stop.response.shouldEndSession, true);
  assert.equal(stop.response.reprompt, undefined);
  const fin = (await llamar(peticion({ type: 'SessionEndedRequest' }))).json;
  assert.deepEqual(fin.response, {});
});
