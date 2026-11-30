import { describe, expect, it } from "vitest";
import {
  createOllamaAiProvider,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_NUM_CTX,
  type OllamaAiProviderOptions,
} from "../../src/server/ai/ollamaAiProvider.js";
import { TRUNCATED_REPLY_NOTE } from "../../src/server/ai/replyText.js";
import { createTestAiInput } from "../helpers/createAiInput.js";

interface OllamaRequestBody {
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
  stream: boolean;
  options: {
    num_ctx: number;
    num_predict: number;
    temperature: number;
    seed: number;
  };
}

interface CapturedRequest {
  url: string;
  init: RequestInit;
  body: OllamaRequestBody;
}

function createCapturingFetch(payload: unknown, status = 200) {
  let captured: CapturedRequest | null = null;

  const fetchImpl = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    captured = {
      url: String(url),
      init: init ?? {},
      body: JSON.parse(String(init?.body)) as OllamaRequestBody,
    };

    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  return {
    fetchImpl,
    request(): CapturedRequest {
      if (!captured) {
        throw new Error("The provider did not call fetch.");
      }

      return captured;
    },
  };
}

function createProvider(
  fetchImpl: typeof fetch,
  overrides: Partial<OllamaAiProviderOptions> = {},
) {
  return createOllamaAiProvider({
    model: "test-model",
    timeoutMs: 5_000,
    fetchImpl,
    ...overrides,
  });
}

function reply(text: string) {
  return {
    message: { role: "assistant", content: text },
    done: true,
    done_reason: "stop",
  };
}

describe("Ollama AI provider", () => {
  it("sends grounded context, history, and the current question to the local server", async () => {
    const input = await createTestAiInput({
      history: [
        { role: "user", content: "Earlier question" },
        { role: "assistant", content: "Earlier answer" },
      ],
    });
    const mock = createCapturingFetch(reply("Local answer."));

    const result = await createProvider(mock.fetchImpl).generateReply(input);
    const request = mock.request();

    expect(result).toBe("Local answer.");
    expect(request.url).toBe(`${DEFAULT_OLLAMA_BASE_URL}/api/chat`);
    expect(request.body.model).toBe("test-model");
    expect(request.body.stream).toBe(false);
    expect(request.body.options).toEqual({
      num_ctx: DEFAULT_OLLAMA_NUM_CTX,
      num_predict: 1_024,
      temperature: 0,
      seed: 1337,
    });

    const [system, ...conversation] = request.body.messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("REPORT CONTEXT");
    expect(system.content).toContain("AI Test Project");
    expect(conversation).toEqual([
      { role: "user", content: "Earlier question" },
      { role: "assistant", content: "Earlier answer" },
      {
        role: "user",
        content: "Which resource is the bottleneck?",
      },
    ]);
  });

  it.each([
    "http://192.168.1.20:11434",
    "http://192.168.1.20:11434/",
    "http://192.168.1.20:11434/v1",
    "http://192.168.1.20:11434/v1/",
  ])("uses the native chat endpoint for base URL %s", async (baseUrl) => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(reply("Answer."));

    await createProvider(mock.fetchImpl, { baseUrl }).generateReply(input);

    expect(mock.request().url).toBe("http://192.168.1.20:11434/api/chat");
  });

  it("sends the configured context window", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(reply("Answer."));

    await createProvider(mock.fetchImpl, { numCtx: 32_768 }).generateReply(
      input,
    );

    expect(mock.request().body.options.num_ctx).toBe(32_768);
  });

  it("drops the oldest history so the prompt fits the context window", async () => {
    const longTurn = "x".repeat(30_000);
    const input = await createTestAiInput({
      history: [
        { role: "user", content: `oldest ${longTurn}` },
        { role: "assistant", content: `old answer ${longTurn}` },
        { role: "user", content: "Recent question" },
        { role: "assistant", content: "Recent answer" },
      ],
    });
    const mock = createCapturingFetch(reply("Answer."));

    await createProvider(mock.fetchImpl, { numCtx: 8_000 }).generateReply(
      input,
    );

    const contents = mock
      .request()
      .body.messages.slice(1)
      .map((message) => message.content);
    expect(contents).toEqual([
      "Recent question",
      "Recent answer",
      "Which resource is the bottleneck?",
    ]);
  });

  it("refuses instead of letting Ollama truncate the report context", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(reply("Answer."));

    await expect(
      createProvider(mock.fetchImpl, { numCtx: 1_200 }).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "AI_PROVIDER_CONTEXT_TOO_LARGE",
    });
    expect(() => mock.request()).toThrow();
  });

  it("uses the documented defaults when no model is configured", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(reply("Answer."));

    await createOllamaAiProvider({ fetchImpl: mock.fetchImpl }).generateReply(
      input,
    );

    expect(mock.request().body.model).toBe(DEFAULT_OLLAMA_MODEL);
  });

  it("explains how to pull a missing model", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(
      { error: "model 'test-model' not found" },
      404,
    );

    await expect(
      createProvider(mock.fetchImpl).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "AI_PROVIDER_MODEL_NOT_FOUND",
      message: `Ollama model "test-model" was not found. Pull it with: ollama pull test-model`,
    });
  });

  it.each([500, 503])(
    "maps HTTP %i to an unavailable error",
    async (status) => {
      const input = await createTestAiInput();
      const mock = createCapturingFetch({ error: "crashed" }, status);

      await expect(
        createProvider(mock.fetchImpl).generateReply(input),
      ).rejects.toMatchObject({
        statusCode: 502,
        code: "AI_PROVIDER_UNAVAILABLE",
      });
    },
  );

  it("hides the raw provider message for other rejected requests", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch(
      { error: "context length exceeded" },
      400,
    );

    await expect(
      createProvider(mock.fetchImpl).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "AI_PROVIDER_REQUEST_FAILED",
      message:
        "Ollama could not complete the request. Check the backend log for details.",
    });
  });

  it("reports a timeout separately from an unreachable server", async () => {
    const input = await createTestAiInput();
    const timeoutFetch = (async () => {
      const error = new Error("The operation timed out.");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch;
    const refusedFetch = (async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
    }) as typeof fetch;

    await expect(
      createProvider(timeoutFetch).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 504,
      code: "AI_PROVIDER_TIMEOUT",
    });
    await expect(
      createProvider(refusedFetch).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  });

  it("marks a reply that hit the output-token limit as cut short", async () => {
    const input = await createTestAiInput();
    const mock = createCapturingFetch({
      message: { role: "assistant", content: "Partial answer" },
      done: true,
      done_reason: "length",
    });

    const result = await createProvider(mock.fetchImpl).generateReply(input);

    expect(result).toBe(`Partial answer\n\n${TRUNCATED_REPLY_NOTE}`);
  });

  it("rejects empty and unreadable responses", async () => {
    const input = await createTestAiInput();
    const empty = createCapturingFetch(reply("   "));
    const noChoices = createCapturingFetch({ done: true });
    const invalidJsonFetch = (async () =>
      new Response("not json", { status: 200 })) as typeof fetch;

    await expect(
      createProvider(empty.fetchImpl).generateReply(input),
    ).rejects.toMatchObject({ code: "AI_PROVIDER_EMPTY_RESPONSE" });
    await expect(
      createProvider(noChoices.fetchImpl).generateReply(input),
    ).rejects.toMatchObject({ code: "AI_PROVIDER_EMPTY_RESPONSE" });
    await expect(
      createProvider(invalidJsonFetch).generateReply(input),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "AI_PROVIDER_INVALID_RESPONSE",
    });
  });
});
