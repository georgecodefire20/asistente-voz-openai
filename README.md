# Mi asistente: skill de voz para Alexa con OpenAI

Skill de Alexa en español (México): le preguntas cualquier cosa a tu Echo y te responde con voz usando un modelo de OpenAI. El servidor corre en Cloudflare Workers y usa **tu propia clave** de OpenAI.

> Proyecto independiente, sin relación oficial con Amazon ni con OpenAI.

## Cómo funciona

```mermaid
flowchart LR
    A[Tu Echo] -->|voz| B[Alexa]
    B -->|petición JSON| C[Cloudflare Worker]
    C -->|pregunta e historial| D[OpenAI]
    D -->|texto| C
    C -->|SSML| B
    B -->|voz| A
```

1. Dices "Alexa, abre mi asistente" y haces tu pregunta.
2. Alexa detecta el *intent* y envía el texto al Worker.
3. El Worker comprueba que la petición trae el ID de tu skill y que es reciente (menos de 150 segundos).
4. Reconstruye la pregunta. Alexa separa la palabra inicial ("qué", "cómo", "cuál"...), así que el Worker la vuelve a poner.
5. Envía a OpenAI la pregunta junto con los últimos turnos de la conversación.
6. Limpia la respuesta (markdown, URLs, símbolos) y la devuelve para que Alexa la lea.

El historial vive solo en la sesión de Alexa: el Worker no guarda conversaciones.

## Capturas

Respuestas reales del servidor en local, incluido el rechazo de una petición de otra skill:

![Peticiones de prueba y respuestas del servidor](docs/servidor-local.png)

Pruebas automáticas:

![Resultado de npm test con seis pruebas correctas](docs/pruebas.png)

## Ejemplos de uso

| Dices | Qué pasa |
|---|---|
| "Alexa, abre mi asistente" | Abre la conversación |
| "Alexa, pregúntale a mi asistente cómo hago un pastel" | Pregunta directa en una sola frase |
| "¿Y en Francia?" | Usa el contexto de la conversación |
| "Adiós" | Cierra la skill |

## Instalación

Necesitas Node.js 22 o posterior, y cuentas de [Cloudflare](https://dash.cloudflare.com), [Amazon Developer](https://developer.amazon.com/alexa/console/ask) y [OpenAI](https://platform.openai.com) con saldo en la API. Tu Echo debe usar la misma cuenta de Amazon que la consola de desarrollador y estar en **Español (México)**.

### 1. Publica el servidor

Desde la carpeta del repositorio:

```bash
cd worker
npm ci
npx wrangler login
npx wrangler deploy
```

Guarda la URL que aparece al final (`https://....workers.dev`). Todavía no atenderá a Alexa: falta el ID de la skill.

### 2. Crea la skill

En la [consola de Alexa](https://developer.amazon.com/alexa/console/ask):

1. Crea una skill en **Spanish (MX)**, de tipo **Custom** y con la opción **Provision your own**.
2. En **Interaction Model → JSON Editor**, pega el contenido de `skill-package/interactionModels/custom/es-MX.json`. Guarda y compila el modelo.
3. En **Endpoint**, elige **HTTPS**, pega la URL de tu Worker y selecciona la opción de certificado *wildcard* (subdominio de un dominio con certificado comodín).
4. Copia el ID de la skill (`amzn1.ask.skill....`).

`skill-package/skill.json` es el manifiesto, por si prefieres usar ASK CLI. Cambia antes la URL de ejemplo por la tuya.

### 3. Conecta las dos partes

Pega el ID en `SKILL_ID`, dentro de `worker/wrangler.toml`. Después, desde `worker`:

```bash
npx wrangler secret put OPENAI_API_KEY
npx wrangler deploy
```

El primer comando te pide la clave y la guarda cifrada en Cloudflare.

### 4. Pruébala

En la pestaña **Test** de la consola, activa **Development** y di "Alexa, abre mi asistente".

## Ajustes

Están en `worker/wrangler.toml`. Vuelve a publicar con `npx wrangler deploy` después de cambiarlos.

| Variable | Para qué sirve |
|---|---|
| `SKILL_ID` | ID de la única skill que el servidor atiende |
| `MODELO` | Modelo de OpenAI. Conviene uno rápido: Alexa espera unos 8 segundos |
| `MAX_TOKENS` | Largo máximo de la respuesta |
| `TEMPERATURA` | 0 es más preciso, 1 es más creativo |
| `TURNOS_DE_MEMORIA` | Preguntas anteriores que recuerda |
| `VOZ` | Vacío usa la voz de Alexa; `Mia` usa la voz mexicana de Amazon Polly |

La personalidad está en `PROMPT_SISTEMA`, al inicio de `worker/src/index.js`.

## Desarrollo

Desde `worker`:

```bash
npm test
npm run logs
```

Las pruebas simulan Alexa y OpenAI, así que no necesitan clave ni gastan saldo. `npm run logs` muestra los registros del servidor publicado.

```text
worker/          Servidor, ajustes y pruebas
skill-package/   Manifiesto y frases que entiende la skill
docs/            Capturas
```

## Seguridad

- Nunca pongas tu clave de OpenAI en el código ni en `wrangler.toml`. Usa `wrangler secret put`.
- El Worker filtra por ID de skill y antigüedad, pero **no verifica la firma criptográfica de Alexa**. Quien conozca tu URL y tu ID de skill podría falsificar peticiones y gastar tu saldo, así que no los publiques.
- Pon un límite de gasto en tu cuenta de OpenAI.
- Está pensada para uso personal en modo desarrollo. Para publicarla en la tienda de Alexa hay que añadir la verificación de firma.

## Problemas comunes

| Síntoma | Solución |
|---|---|
| "La clave de OpenAI no es válida" | Repite `npx wrangler secret put OPENAI_API_KEY` |
| "Puede que no tengas saldo" | Revisa el saldo de la API. ChatGPT Plus no lo incluye |
| "Me tardé demasiado" | Baja `MAX_TOKENS` o usa un modelo más rápido |
| "El modelo configurado no existe" | Cambia `MODELO` y vuelve a publicar |
| El servidor responde 503 | Falta `SKILL_ID` en `wrangler.toml` |
| El servidor responde 403 | `SKILL_ID` no coincide con el de tu skill |
| Alexa no encuentra la skill | Revisa la cuenta, el idioma del Echo y que **Test** esté en Development |
