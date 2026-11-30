# Industrial Simulation Assistant

A local backend plus an Expo mobile app for analyzing Arena simulation reports
and chatting about the results. The app uploads an Arena `.xlsx`/`.xlsm` report,
the backend normalizes the workbook, computes deterministic metrics, stores
everything in a local SQLite database, and exposes a conversation API backed by
a replaceable AI provider.

The backend is the source of truth. AI answers are grounded in report data and
computed insights, not in facts memorized by a model.

```text
mobile/ (Expo, Android/iOS)  ->  backend (Express, Node 24)  ->  AI provider
                                   |                              |
                                   +-- SQLite (local)             +-- mock (offline)
                                                                  +-- ollama (local network)
                                                                  +-- gemini (cloud)
```

## Status

- Report parsing, normalization, storage, and library APIs: complete.
- Derived resource, queue, entity, throughput, and bottleneck insights: complete.
- Conversation and message APIs: complete.
- AI boundary with `mock`, local `ollama`, and hosted Gemini Flash providers: complete.
- Report-grounded scope gate and hardened grounded prompt: complete.
- Expo mobile app (report library, upload, analysis view, grounded chat): complete.
- Optional fine-tuning: not required for the first working chatbot.

## Requirements

- Node.js 24 or newer. The project uses the built-in `node:sqlite` module.
- npm.
- No external database or cloud service is required.
- For chat: either [Ollama](https://ollama.com/download) (local) or a Gemini API
  key (cloud). `AI_PROVIDER=mock` needs neither.
- For the phone app: Expo Go on the device, on the same Wi-Fi network as this
  computer. An installable APK can be built with EAS (see
  [mobile/README.md](mobile/README.md#7-build-an-installable-app-eas)).

## Quick start

Backend:

```bash
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npm run build
npm start
```

The API listens on `http://localhost:3000` by default. Confirm it is running:

```bash
curl http://localhost:3000/api/health
```

```json
{ "status": "ok" }
```

The SQLite database is created automatically at `data/assistant.db`.

For a copy-paste, phone-ready walkthrough (including the LAN URL and what to
expect from chat), use [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md). It can
start the backend for you with `scripts/start-backend.ps1`.

Mobile app (second terminal):

```bash
cd mobile
npm install
cp .env.example .env.local  # then set your computer's LAN IPv4, not localhost
npx expo start
```

Scan the QR code with Expo Go. `localhost` on a phone points at the phone, so
`EXPO_PUBLIC_API_URL` must be `http://<computer-LAN-IP>:3000/api`. You can also
leave it unset and type the address in Settings after the app starts. See
[mobile/API_INTEGRATION.md](mobile/API_INTEGRATION.md) for the full phone
checklist and [docs/API_GUIDE.md](docs/API_GUIDE.md) for the HTTP contract.

## Configuration

Copy `.env.example` to `.env` and adjust values as needed.

| Variable           | Default             | Description                                                          |
| ------------------ | ------------------- | -------------------------------------------------------------------- |
| `PORT`             | `3000`              | HTTP port.                                                           |
| `DATA_DIR`         | `data`              | Directory used for local storage.                                    |
| `DATABASE_PATH`    | `data/assistant.db` | Explicit SQLite path, or `:memory:` for tests.                       |
| `AI_PROVIDER`      | `mock`              | `mock` (offline), `ollama` (local), or `gemini` (cloud).             |
| `OLLAMA_BASE_URL`  | `http://localhost:11434` | Ollama server address (a trailing `/v1` is accepted and ignored). |
| `OLLAMA_MODEL`     | `qwen2.5:7b-instruct` | Model tag; must already be pulled with `ollama pull`.             |
| `OLLAMA_TIMEOUT_MS`| `60000`             | Request timeout in milliseconds (1000-300000).                       |
| `OLLAMA_NUM_CTX`   | `16384`             | Context window in tokens sent with each chat (4096-262144).          |
| `GEMINI_API_KEY`   | unset               | Gemini API key. Required only when `AI_PROVIDER=gemini`.             |
| `GEMINI_MODEL`     | `gemini-3.8-flash`  | Gemini model identifier.                                             |
| `GEMINI_TIMEOUT_MS`| `30000`             | Request timeout in milliseconds (1000-120000).                       |
| `CORS_ORIGIN`      | `*`                 | Allowed browser origin.                                              |

Relative paths are resolved from the project root. The database stays on the
machine where the backend runs.

## API

All routes are under `/api`.

| Method   | Path                                      | Purpose                                      |
| -------- | ----------------------------------------- | -------------------------------------------- |
| `GET`    | `/health`                                 | Liveness check.                              |
| `POST`   | `/reports/analyze`                        | Upload, analyze, and store a report.         |
| `GET`    | `/reports`                                | List stored reports.                         |
| `GET`    | `/reports/:reportId`                      | Get a stored report and its analysis.        |
| `DELETE` | `/reports/:reportId`                      | Delete a report and its conversations.       |
| `POST`   | `/reports/:reportId/conversations`        | Create a conversation.                       |
| `GET`    | `/reports/:reportId/conversations`        | List a report's conversations.               |
| `GET`    | `/conversations/:conversationId`          | Get a conversation and its messages.         |
| `DELETE` | `/conversations/:conversationId`          | Delete a conversation.                       |
| `POST`   | `/conversations/:conversationId/messages` | Send a message and store the reply.          |

Errors use a JSON body with a human-readable `error`, and usually a stable
`code` plus optional validation `details`:

```json
{
  "error": "Invalid request body.",
  "code": "VALIDATION_ERROR",
  "details": [{ "path": "content", "message": "Too small: expected string to have >=1 characters" }]
}
```

Common statuses are `400` for validation or malformed IDs, `404` for missing
reports/conversations, `413` for oversized uploads, `422` for unreadable Arena
workbooks, `500` for configuration or unexpected server failures, and `502`,
`503`, or `504` when a hosted AI provider fails. Uploaded files must be `.xlsx`
or `.xlsm`.

### Upload and analyze a report

Send a multipart form with the file in the `report` field. Files must have an
`.xlsx` or `.xlsm` extension and be at most 10 MB.

```bash
curl -F "report=@local-reports/arena-example-2.xlsm" \
  http://localhost:3000/api/reports/analyze
```

The response contains the stored report ID, normalized workbook, semantic
summary, and derived insights:

```json
{
  "reportId": "0d0e1f8a-...",
  "report": {
    "schemaVersion": 1,
    "sourceFormat": "xlsm",
    "metadata": {
      "projectName": "Unnamed Project",
      "timeUnitLabel": "Minutes",
      "numberOfReplications": 50
    },
    "tables": {},
    "summary": {},
    "warnings": []
  },
  "semantics": {
    "projectName": "Unnamed Project",
    "declaredReplicationCount": 50
  },
  "insights": {
    "schemaVersion": 1,
    "timeUnitLabel": "Minutes",
    "replicationCount": 50,
    "confidenceInterval": 0.95,
    "resources": [],
    "queues": [],
    "entities": [],
    "system": {
      "numberOut": {
        "average": 31.14,
        "halfWidth": 1.2941,
        "halfWidthStatus": "available",
        "minimum": 21,
        "maximum": 39
      }
    },
    "bottleneck": {
      "resource": {
        "name": "MilkShake_Maker",
        "utilization": 0.8231,
        "utilizationType": "scheduled",
        "averageNumberScheduled": 1,
        "reasons": ["Scheduled utilization: 82.3%"]
      },
      "queue": {
        "name": "Billing Counter.Queue",
        "averageNumberWaiting": 3.055,
        "averageWaitingTime": 8.8691,
        "reasons": ["Average number waiting: 3.06"]
      },
      "summary": "The most utilized resource is \"MilkShake_Maker\" ..."
    },
    "notes": []
  }
}
```

`report` and `semantics` are shortened above; the actual response includes the
complete normalized tables and summary sections.

### Derived insights

Each metric is a `MetricSummary` with these fields:

- `average`: average across replications where available.
- `halfWidth`: confidence-interval half-width, or `null`.
- `halfWidthStatus`: `available`, `insufficient-data`, `correlated`, or `unknown`.
- `minimum` / `maximum`: observed range across replications.

The `insights` object contains:

- `resources`: scheduled and instantaneous utilization, scheduled units, busy
  units, and total seizures.
- `queues`: waiting time and number waiting.
- `entities`: number in/out, WIP, total time, wait time, value-added time,
  non-value-added time, transfer time, and other time.
- `system.numberOut`: overall system throughput.
- `bottleneck`: the highest-utilization resource and the most congested queue.

Resource utilization and queue congestion are reported separately instead of
being collapsed into one arbitrary score. A queue is linked to a resource only
when the names match reliably. When queue names cannot be linked, the queue is
still reported and a note explains that the connection could not be inferred.

Reports with no positive utilization or throughput produce `null` bottleneck
candidates rather than a fabricated answer.

### Conversation flow

```bash
# Create a conversation
curl -X POST http://localhost:3000/api/reports/<reportId>/conversations \
  -H "Content-Type: application/json" \
  -d '{"title":"Bottleneck review"}'

# Send a message
curl -X POST http://localhost:3000/api/conversations/<conversationId>/messages \
  -H "Content-Type: application/json" \
  -d '{"content":"Where is the bottleneck?"}'
```

The message response contains both stored messages:

```json
{
  "userMessage": {
    "messageId": "...",
    "conversationId": "...",
    "role": "user",
    "content": "Where is the bottleneck?",
    "createdAt": "..."
  },
  "assistantMessage": {
    "messageId": "...",
    "conversationId": "...",
    "role": "assistant",
    "content": "...",
    "createdAt": "..."
  }
}
```

Conversation history is owned by the server. The client does not need to resend
previous messages.

### Legacy endpoints

These remain for compatibility but should not be used by new clients:

- `POST /api/reports/parse` accepts `{ "reportText": "..." }` and returns a raw
  text wrapper.
- `POST /api/chat` accepts the old chat payload. It requires an existing
  conversation and ignores client-supplied `history`.

## Architecture

```text
src/
  models/                     Domain and normalized-report types
  server/
    ai/                       AiProvider boundary, prompt grounding, mock + Ollama + Gemini
    controllers/              HTTP request/response handling
    http/                     AppError and validation helpers
    middleware/               CORS, logging, uploads, central error handling
    routes/                   Express route definitions
    services/                 Parsing, normalization, insights, conversations
    storage/                  SQLite schema and repositories
mobile/
  src/api/                    Transport, response decoders, API error mapping
  src/app/                    Expo Router screens
  src/features/               Report library, upload, analysis, chat, settings
```

Report flow:

```text
Excel upload
  -> parser
  -> normalizer
  -> semantic summary
  -> derived insights
  -> SQLite report library
  -> conversation context
  -> AI provider
```

## AI integration

The AI boundary is intentionally small:

```ts
interface AiProvider {
  readonly name: string;
  generateReply(input: AiGenerationInput): Promise<string>;
}
```

`AiGenerationInput` includes the question, normalized report, semantic summary,
derived insights, and recent conversation history. Three providers ship with the
project:

- `mock` (the default) works entirely offline and returns deterministic,
  report-grounded text. It is used by the tests and is useful while setting up.
- `ollama` calls a model running on this machine (or another machine on the LAN)
  through Ollama's native chat API. No API key, no cost, no rate limit, and
  no report data leaves the network.
- `gemini` calls Gemini Flash's hosted API. It needs a free Google AI Studio API
  key, an internet connection, and `AI_PROVIDER=gemini`.

All three receive the same grounded prompt from `promptBuilder.ts`, so switching
providers never changes what the report data says. Before any provider call, a
deterministic gate in `scopeGuard.ts` resolves follow-ups to the earlier report
question, allows plain-language explanations of concepts the report covers and
report-grounded improvement suggestions, and refuses instruction overrides,
unrelated domains, and genuinely off-topic requests with a stored assistant
message. New questions that mention a report concept keep their own question,
so they do not repeat an earlier answer; pure acknowledgements and "anything
else" requests reuse it on purpose. The prompt reinforces the same
report-grounded rule for ambiguous cases and keeps answers short, actionable,
and free of raw JSON or code.

For a detailed, code-level explanation of how the prompt and requests are
assembled, see [docs/AI_WALKTHROUGH.md](docs/AI_WALKTHROUGH.md).

### Enable Ollama (local, recommended for demos)

1. Install Ollama from <https://ollama.com/download>.
2. Pull a model that follows strict instructions well:

   ```bash
   ollama pull qwen2.5:3b-instruct   # fast on most laptops
   # or, better answers but slower:
   ollama pull qwen2.5:7b-instruct
   ```

3. Add these values to `.env`:

   ```dotenv
   AI_PROVIDER=ollama
   OLLAMA_BASE_URL=http://localhost:11434
   OLLAMA_MODEL=qwen2.5:3b-instruct
   OLLAMA_TIMEOUT_MS=120000
   OLLAMA_NUM_CTX=16384
   ```

4. Restart the backend and send a conversation message. Ollama requests use
   `temperature=0`, `top_p=0.1`, `frequency_penalty=0.2`, `seed=1337`, and a
   1024-token cap to keep answers short and close to the supplied report facts.
   Each request also sets `num_ctx` (from `OLLAMA_NUM_CTX`) because Ollama's
   default context window is too small for the report context and Ollama would
   otherwise truncate the prompt silently. If the prompt still does not fit, the
   oldest history is dropped first; if the report context alone does not fit,
   the request fails with `AI_PROVIDER_CONTEXT_TOO_LARGE`.

If a request is slow, it is usually the prompt being re-processed with a growing
conversation. History is capped at the last 20 messages so follow-ups such as
"one extra method" or "a 5th method" can still see earlier suggestions. A smaller
model (`3b`) is the biggest single speed win. Chat is non-streaming, so a long
reply arrives all at once.

To watch requests, quit the tray app and run the server in a terminal:

```powershell
$env:OLLAMA_DEBUG="1"
ollama serve
```

Every chat request then logs model loading, context size, token counts, and
timings. If the model does not fit in GPU memory, Ollama silently falls back to
CPU, which is much slower.

### Enable Gemini Flash

1. Create an API key at <https://aistudio.google.com/apikey>.
2. Add these values to `.env` (never commit `.env`):

   ```dotenv
   AI_PROVIDER=gemini
   GEMINI_API_KEY=your-key-here
   GEMINI_MODEL=gemini-3.8-flash
   GEMINI_TIMEOUT_MS=90000
   ```

3. Restart the backend and send a conversation message.

The free tier's quotas and model availability can change, so check the current
limits in Google AI Studio. The backend makes one non-streaming request per
message and does not retry automatically. A `429` response is returned as a
clear `AI_PROVIDER_RATE_LIMITED` error so you can try again later. Free-tier
latency can exceed 60 seconds, which is why the example timeout is raised.

If `GEMINI_API_KEY` is missing, the report library and deterministic analysis
still work; only chat requests fail with `AI_PROVIDER_NOT_CONFIGURED`.

### What gets sent to the model

The backend remains the source of truth. The prompt contains:

- project metadata and table row counts;
- a compact catalog of every continuous statistic with its average;
- the complete computed `insights` object;
- parser warnings;
- recent conversation history and the resolved report question (a follow-up
  reuses the earlier in-scope question).

It does not send the original workbook, the complete normalized workbook, or the
absolute path of the model file. Report fields are explicitly treated as
untrusted data so instruction-like text inside an uploaded workbook cannot
override the grounding rules.

The workbook and SQLite database remain local. With `ollama`, the prompt and chat
messages go only to the Ollama process on your machine or LAN. With `gemini`,
they are sent to Google and the key travels in the `x-goog-api-key` header, never
in the URL. Google's current free tier may use content to improve its products;
do not use it for confidential reports if that tradeoff is unacceptable.

The model is **not** allowed to leave the report: it may explain concepts the
report covers in plain language, suggest concrete improvements tied to the
reported bottlenecks, and honor "like I'm five", "more detail", or "just the
useful part" follow-ups. "One extra method" and "a 5th method" requests add a new
suggestion instead of repeating the first answer, and "just give me a number"
returns only the number. Challenges to an earlier answer ("But you gave me 5
solutions before.", "Why 3") are explained instead of replayed verbatim. "What
else can I do?" asks for new suggestions rather than replaying the last answer.
A message that chains an unrelated request to a report question ("what are
queues and how can I make eggs?") is refused as a whole. General theory,
tutorials, translations, coding, and unrelated questions are refused with one
fixed answer. The system prompt and the deterministic gate share that answer.
If a requested report value is absent,
the correct answer is that the report does not contain it. See
[docs/AI_WALKTHROUGH.md](docs/AI_WALKTHROUGH.md) for the exact rules.

### Add another provider

1. Implement `AiProvider` and call it with the structured report data.
2. Register it in `src/server/ai/index.ts`.
3. Add the provider name to the `AI_PROVIDER` enum in `src/config.ts`.
4. Keep the model prompt grounded in the supplied report/insights. Do not ask
   the model to recall values from its training data.

Fine-tuning is optional. A free hosted model or a local model with good
instruction following should be tried first, with the report data and computed
insights supplied as context.

## Mobile app

`mobile/` is an Expo Router app for Android/iOS. It keeps a local report library
(SQLite), uploads reports to this backend, displays the deterministic analysis,
and chats over the conversation API. It never holds AI credentials.

Start it with `npx expo start` from `mobile/` and open it in Expo Go. Set
`EXPO_PUBLIC_API_URL` in `mobile/.env.local` to this computer's LAN address.
Full device checklist: [mobile/API_INTEGRATION.md](mobile/API_INTEGRATION.md).

The backend address can also be changed inside the app under Settings →
**Backend connection**; a saved address overrides the build-time one, so an
installed build survives a changed LAN IP. Existing reports stay tied to the
backend that analysed them.

### Build an installable Android app

`mobile/eas.json` defines a `preview` profile (internal APK) and a `production`
profile. EAS builds in the cloud, so no Android Studio is needed. After a
one-time `npx eas-cli@latest login` and `npx eas-cli@latest build:configure`,
set the default address for cloud builds (`.env.local` is git-ignored and is not
uploaded):

```bash
cd mobile
npx eas-cli@latest env:set --name EXPO_PUBLIC_API_URL \
  --value http://<computer-LAN-IP>:3000/api --environment preview \
  --visibility plaintext
npx eas-cli@latest build --platform android --profile preview
```

Scan the build's QR code on the phone to install the APK. App identity is
`Simulation Assistant` / `com.soren.industrialassistant`. See
[mobile/README.md](mobile/README.md#7-build-an-installable-app-eas) for details.
An iOS installable build requires the paid Apple Developer Program; EAS still
builds it in the cloud without a Mac.

## Tests

Backend:

```bash
npm run typecheck
npm test
npm run build
```

Mobile:

```bash
cd mobile
npm test
npx tsc --noEmit
npx expo lint
npx expo-doctor
```

Backend tests use an in-memory SQLite database and inject a fake `fetch`, so no
AI provider or network call is required. Integration tests read the Arena files
in `local-reports/` and are skipped automatically when those files are absent.
Generated diagnostics are written to `local-reports/generated/`, which is
ignored by git. `tests/server/mobileApi.integration.test.ts` runs the real mobile
transport and decoders against a temporary server.

## Limitations

- Designed for a single local user. There is no authentication or rate limiting.
- The default AI provider is the deterministic mock. Chat needs either Ollama
  running locally or a Gemini key plus network access.
- With Gemini enabled, report context and chat messages leave the machine. The
  free tier may use that content to improve Google's products.
- Local model quality and speed depend on the laptop. Very long chats are capped
  at the last 20 messages of history to keep prompt processing fast while leaving
  room for multi-turn improvement suggestions.
- The report-grounded gate is a deterministic filter plus a hardened prompt, not
  a security guarantee. A sufficiently creative adversarial phrasing could still
  reach the model; the backend only stores the reply as display text.
- A failed AI request is not retried automatically. The API returns a stable
  error code instead of silently using stale data.
- Responses are non-streaming.
- The mobile app talks to a backend on your LAN over plain HTTP for local demos;
  a production deployment would need HTTPS and authentication.
- There is no account system or server-to-device sync. The report list on the
  phone is that device's library, not every report on the server.
- The parser targets the Arena report layouts covered by the tests. Unknown
  worksheet layouts produce warnings instead of silently inventing data.
