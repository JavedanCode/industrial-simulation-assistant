import { AppError } from "../http/appError.js";
import { buildGroundedPrompt } from "./promptBuilder.js";
import { markTruncated } from "./replyText.js";
import type { AiGenerationInput, AiProvider } from "./types.js";

/**
 * Ollama runs a local LLM (e.g. via `ollama serve`). The backend talks to it over
 * HTTP on the same machine or LAN. No API key is required and nothing leaves
 * the local network.
 *
 * We use Ollama's native `/api/chat` endpoint rather than the OpenAI-compatible
 * `/v1` one because only the native endpoint accepts `num_ctx` per request.
 * Ollama's default context window is small (a few thousand tokens), and when a
 * prompt does not fit it silently truncates it, which can drop the report data
 * or the grounding rules. The report context alone is several thousand tokens.
 */
export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";
export const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b-instruct";
export const DEFAULT_OLLAMA_TIMEOUT_MS = 60_000;
export const DEFAULT_OLLAMA_NUM_CTX = 16_384;

/** Upper bound on reply length; also reserved out of the context window. */
const MAX_REPLY_TOKENS = 1_024;

/**
 * A deliberately pessimistic characters-per-token ratio. Report JSON is dense
 * with digits, punctuation, and identifiers, which tokenize worse than prose.
 */
const CHARS_PER_TOKEN_ESTIMATE = 3;

/** Per-message overhead for chat-template role markers. */
const MESSAGE_TOKEN_OVERHEAD = 8;

interface OllamaChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OllamaChatResponse {
  message?: {
    role?: string;
    content?: string;
  };
  done_reason?: string;
  error?: string | { message?: string };
}

export interface OllamaAiProviderOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  /** Context window requested from Ollama, in tokens. */
  numCtx?: number;
  /**
   * Injectable for offline tests. Production uses Node's built-in fetch.
   */
  fetchImpl?: typeof fetch;
}

function estimateTokens(text: string): number {
  return (
    Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE) + MESSAGE_TOKEN_OVERHEAD
  );
}

/**
 * Convert the provider-neutral conversation into Ollama chat messages.
 *
 * System instruction goes first, then history (user/assistant mapped as-is),
 * then the current question as the final user message. The oldest history is
 * dropped until the estimated prompt plus the reply budget fits in `numCtx`,
 * so Ollama never has to truncate the prompt itself.
 */
function buildOllamaMessages(
  prompt: ReturnType<typeof buildGroundedPrompt>,
  numCtx: number,
): OllamaChatMessage[] {
  const system: OllamaChatMessage = {
    role: "system",
    content: prompt.systemInstruction,
  };
  const question: OllamaChatMessage = {
    role: "user",
    content: prompt.question,
  };
  const budget = numCtx - MAX_REPLY_TOKENS;
  const requiredTokens =
    estimateTokens(system.content) + estimateTokens(question.content);

  if (requiredTokens > budget) {
    throw new AppError(
      502,
      `The report context is too large for the Ollama context window (OLLAMA_NUM_CTX=${numCtx}). Increase OLLAMA_NUM_CTX.`,
      "AI_PROVIDER_CONTEXT_TOO_LARGE",
    );
  }

  // Both roles are already "user" or "assistant" in our schema.
  const history: OllamaChatMessage[] = prompt.history.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  let historyTokens = history.reduce(
    (total, message) => total + estimateTokens(message.content),
    0,
  );

  while (history.length > 0 && requiredTokens + historyTokens > budget) {
    historyTokens -= estimateTokens(history.shift()!.content);
  }

  return [system, ...history, question];
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

/**
 * Build an Ollama-backed provider for local inference.
 *
 * A factory is used instead of a module-level singleton so tests can inject a
 * fake `fetch` and run the full request/response path without Ollama running.
 */
export function createOllamaAiProvider(
  options: OllamaAiProviderOptions = {},
): AiProvider {
  // Older configurations point at the OpenAI-compatible "/v1" endpoint.
  // Accept them unchanged and talk to the native API on the same server.
  const baseUrl = (options.baseUrl ?? DEFAULT_OLLAMA_BASE_URL)
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");
  const model = options.model ?? DEFAULT_OLLAMA_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OLLAMA_TIMEOUT_MS;
  const numCtx = options.numCtx ?? DEFAULT_OLLAMA_NUM_CTX;
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${baseUrl}/api/chat`;

  return {
    name: "ollama",

    async generateReply(input: AiGenerationInput): Promise<string> {
      const prompt = buildGroundedPrompt(input);

      // Conservative generation settings: a local 7B model should restate the
      // supplied report facts, not improvise or drift into general knowledge.
      // No top_p (it has no effect at temperature 0) and no frequency penalty
      // (report answers legitimately repeat metric names and numbers).
      const requestBody = {
        model,
        messages: buildOllamaMessages(prompt, numCtx),
        stream: false,
        options: {
          num_ctx: numCtx,
          num_predict: MAX_REPLY_TOKENS,
          temperature: 0,
          seed: 1337,
        },
      };

      let response: Response;

      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new AppError(
            504,
            "Ollama did not respond within the configured timeout. Is Ollama running?",
            "AI_PROVIDER_TIMEOUT",
          );
        }

        throw new AppError(
          502,
          "Could not reach Ollama. Make sure Ollama is running and accessible.",
          "AI_PROVIDER_UNAVAILABLE",
        );
      }

      if (!response.ok) {
        let apiMessage: string | null = null;

        try {
          const body = (await response.json()) as OllamaChatResponse;
          apiMessage =
            typeof body.error === "string"
              ? body.error
              : (body.error?.message ?? null);
        } catch {
          // ignore parse errors
        }

        if (response.status === 404) {
          throw new AppError(
            502,
            `Ollama model "${model}" was not found. Pull it with: ollama pull ${model}`,
            "AI_PROVIDER_MODEL_NOT_FOUND",
          );
        }

        // Ollama's own message stays in the server log; clients get a stable
        // category, as with Gemini.
        if (apiMessage && process.env.NODE_ENV !== "test") {
          console.error(
            `Ollama request failed (HTTP ${response.status}): ${apiMessage}`,
          );
        }

        if (response.status >= 500) {
          throw new AppError(
            502,
            "Ollama is temporarily unavailable.",
            "AI_PROVIDER_UNAVAILABLE",
          );
        }

        throw new AppError(
          502,
          "Ollama could not complete the request. Check the backend log for details.",
          "AI_PROVIDER_REQUEST_FAILED",
        );
      }

      let payload: OllamaChatResponse | null;

      try {
        payload = (await response.json()) as OllamaChatResponse | null;
      } catch {
        throw new AppError(
          502,
          "Ollama returned an unreadable response.",
          "AI_PROVIDER_INVALID_RESPONSE",
        );
      }

      const text = payload?.message?.content?.trim();

      if (!text) {
        throw new AppError(
          502,
          "Ollama returned an empty response.",
          "AI_PROVIDER_EMPTY_RESPONSE",
        );
      }

      return payload?.done_reason === "length" ? markTruncated(text) : text;
    },
  };
}
