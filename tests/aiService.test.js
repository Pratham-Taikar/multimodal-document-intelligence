const assert = require("node:assert/strict");
const { test, beforeEach, afterEach } = require("node:test");
const { generateText } = require("../services/aiService");

const FREE_PRIMARY = "google/gemma-4-31b-it:free";
const FREE_FALLBACK_1 = "google/gemma-4-26b-a4b-it:free";
const FREE_FALLBACK_2 = "qwen/qwen3.8-27b:free";
const MODEL_CHAIN = [FREE_PRIMARY, FREE_FALLBACK_1, FREE_FALLBACK_2];

const originalEnvironment = { ...process.env };
const originalFetch = global.fetch;
let logs;
let errorLogs;

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "test-openrouter-key";
  process.env.OPENROUTER_BASE_URL = "https://openrouter.test/api/v1";
  process.env.OPENROUTER_MODEL = FREE_PRIMARY;
  process.env.OPENROUTER_FALLBACK_MODELS = `${FREE_FALLBACK_1},${FREE_FALLBACK_2}`;
  process.env.AI_PROVIDER_ORDER = "openrouter";
  process.env.AI_MAX_RETRIES = "1";
  process.env.AI_RETRY_BASE_DELAY_MS = "0";
  logs = [];
  errorLogs = [];
  console.info = (...args) => logs.push(args);
  console.warn = (...args) => logs.push(args);
  console.error = (...args) => errorLogs.push(args);
});

afterEach(() => {
  global.fetch = originalFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, originalEnvironment);
});

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("1. Free primary model succeeds with native fallback chain and :free suffix preserved", async () => {
  let request;
  global.fetch = async (url, options) => {
    request = { url, options: { ...options, body: JSON.parse(options.body) } };
    return response({
      model: FREE_PRIMARY,
      choices: [{ message: { content: "primary free result" } }],
    });
  };

  assert.equal(await generateText("prompt"), "primary free result");
  assert.equal(request.url, "https://openrouter.test/api/v1/chat/completions");
  assert.deepEqual(request.options.body.models, MODEL_CHAIN);
  assert.equal(request.options.body.model, FREE_PRIMARY);
  assert.equal(request.options.body.route, "fallback");
  assert.equal(
    request.options.headers.Authorization,
    "Bearer test-openrouter-key",
  );
});

test("2. Primary fails internally, OpenRouter reports fallback 1 was used (model field reflects fallback)", async () => {
  let request;
  global.fetch = async (url, options) => {
    request = { url, options: { ...options, body: JSON.parse(options.body) } };
    return response({
      model: FREE_FALLBACK_1,
      choices: [{ message: { content: "fallback 1 result" } }],
    });
  };

  const result = await generateText("prompt");
  assert.equal(result, "fallback 1 result");
  assert.deepEqual(request.options.body.models, MODEL_CHAIN);
  const successLog = logs.find(
    ([, details]) => details?.successfulModel === FREE_FALLBACK_1,
  );
  assert.equal(!!successLog, true);
});

test("3. Primary and fallback 1 fail internally, OpenRouter reports fallback 2 was used", async () => {
  let request;
  global.fetch = async (url, options) => {
    request = { url, options: { ...options, body: JSON.parse(options.body) } };
    return response({
      model: FREE_FALLBACK_2,
      choices: [{ message: { content: "fallback 2 result" } }],
    });
  };

  const result = await generateText("prompt");
  assert.equal(result, "fallback 2 result");
  assert.deepEqual(request.options.body.models, MODEL_CHAIN);
  const successLog = logs.find(
    ([, details]) => details?.successfulModel === FREE_FALLBACK_2,
  );
  assert.equal(!!successLog, true);
});

test("4. All three models fail (non-retryable 402 payment required) -> clean error", async () => {
  process.env.AI_MAX_RETRIES = "0";
  global.fetch = async () =>
    response(
      {
        error: {
          message:
            "Payment required: credits exhausted or free daily limit reached",
        },
      },
      402,
    );

  await assert.rejects(
    generateText("prompt"),
    /non-retryable configuration or request error \(402\)/,
  );
});

test("5. Transient 503 is retried and succeeds on second attempt", async () => {
  let attempts = 0;
  global.fetch = async () => {
    attempts += 1;
    return attempts === 1
      ? response({ error: { message: "gateway unavailable" } }, 503)
      : response({
          model: FREE_PRIMARY,
          choices: [{ message: { content: "recovered" } }],
        });
  };

  assert.equal(await generateText("prompt"), "recovered");
  assert.equal(attempts, 2);
});

test("6. No API key is logged on success path", async () => {
  global.fetch = async () =>
    response({
      model: FREE_PRIMARY,
      choices: [{ message: { content: "done" } }],
    });

  await generateText("prompt");

  const logged = JSON.stringify(logs);
  assert.equal(logged.includes("test-openrouter-key"), false);
  assert.equal(logged.includes("Bearer "), false);
});

test("7. No API key is logged on failure path", async () => {
  process.env.AI_MAX_RETRIES = "0";
  global.fetch = async () => response({ error: { message: "bad" } }, 400);

  await assert.rejects(generateText("prompt"), /non-retryable/);

  const logged = JSON.stringify([...logs, ...errorLogs]);
  assert.equal(logged.includes("test-openrouter-key"), false);
});

test("8. aiService contains standard provider endpoints", async () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(
    require.resolve("../services/aiService"),
    "utf8",
  );
  assert.equal(source.includes("openrouter.ai/api/v1"), true);
  assert.equal(source.includes("generativelanguage.googleapis.com"), true);
});

test("9. Environment overrides are preferred over defaults; :free suffix propagated exactly", async () => {
  process.env.OPENROUTER_MODEL = "custom/model:free";
  process.env.OPENROUTER_FALLBACK_MODELS = "fallback/a:free,fallback/b:free";
  let request;
  global.fetch = async (url, options) => {
    request = { body: JSON.parse(options.body) };
    return response({
      model: "custom/model:free",
      choices: [{ message: { content: "ok" } }],
    });
  };

  await generateText("p");
  assert.deepEqual(request.body.models, [
    "custom/model:free",
    "fallback/a:free",
    "fallback/b:free",
  ]);
  assert.equal(request.body.model, "custom/model:free");
});

test("10. Ollama provider works offline without API key", async () => {
  process.env.AI_PROVIDER_ORDER = "ollama";
  process.env.OLLAMA_MODEL = "llama3.2";
  process.env.OLLAMA_BASE_URL = "http://localhost:11434/v1";
  let request;
  global.fetch = async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return response({
      model: "llama3.2",
      choices: [{ message: { content: "ollama offline response" } }],
    });
  };

  const text = await generateText("hello ollama");
  assert.equal(text, "ollama offline response");
  assert.equal(request.url, "http://localhost:11434/v1/chat/completions");
  assert.equal(request.body.model, "llama3.2");
});

test("11. MiniMax provider works with authorization header", async () => {
  process.env.AI_PROVIDER_ORDER = "minimax";
  process.env.MINIMAX_API_KEY = "test-minimax-key";
  process.env.MINIMAX_MODEL = "MiniMax-Text-01";
  process.env.MINIMAX_BASE_URL = "https://api.minimax.chat/v1";
  let request;
  global.fetch = async (url, options) => {
    request = { url, options: { ...options, body: JSON.parse(options.body) } };
    return response({
      model: "MiniMax-Text-01",
      choices: [{ message: { content: "minimax response" } }],
    });
  };

  const text = await generateText("hello minimax");
  assert.equal(text, "minimax response");
  assert.equal(request.url, "https://api.minimax.chat/v1/chat/completions");
  assert.equal(request.options.headers.Authorization, "Bearer test-minimax-key");
  assert.equal(request.options.body.model, "MiniMax-Text-01");
});

test("12. Gemini provider sends x-goog-api-key header (never in URL) and upgrades retired 1.5 model", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_MODEL = "gemini-1.5-flash";
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return response({
      candidates: [
        {
          content: {
            parts: [{ text: "gemini fast response" }]
          }
        }
      ]
    });
  };

  const text = await generateText("hello gemini");
  assert.equal(text, "gemini fast response");
  assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(request.url.includes("key="), false);
  assert.equal(request.options.headers["x-goog-api-key"], "test-gemini-key");
  assert.equal(JSON.stringify(logs).includes("test-gemini-key"), false);
});

test("13. Groq provider works with Bearer auth and active gpt-oss model", async () => {
  process.env.AI_PROVIDER_ORDER = "groq";
  process.env.GROQ_API_KEY = "gsk-test-key";
  process.env.GROQ_MODEL = "llama-3.1-8b-instant";
  let request;
  global.fetch = async (url, options) => {
    request = { url, options: { ...options, body: JSON.parse(options.body) } };
    return response({
      model: "openai/gpt-oss-120b",
      choices: [{ message: { content: "groq ultra fast response" } }],
    });
  };

  const text = await generateText("hello groq");
  assert.equal(text, "groq ultra fast response");
  assert.equal(request.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(request.options.headers.Authorization, "Bearer gsk-test-key");
  assert.equal(request.options.body.model, "openai/gpt-oss-120b");
});

test("14. Gemini multi-key rotation rotates from exhausted key1 (429) to key2 via header", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini";
  process.env.GEMINI_API_KEYS = "key-exhausted,key-active";
  const attemptedKeys = [];

  global.fetch = async (url, options) => {
    const key = options?.headers?.["x-goog-api-key"] || "";
    attemptedKeys.push(key);

    if (key === "key-exhausted") {
      return response({ error: { message: "Quota exceeded for quota metric", code: 429 } }, 429);
    }
    return response({
      candidates: [{ content: { parts: [{ text: "success with key2" }] } }]
    });
  };

  const text = await generateText("test rotation");
  assert.equal(text, "success with key2");
  assert.equal(attemptedKeys.includes("key-exhausted"), true);
  assert.equal(attemptedKeys.includes("key-active"), true);
});

test("15. Automatic cascade from Gemini (exhausted) to Groq", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini,groq";
  process.env.GEMINI_API_KEY = "exhausted-gemini";
  process.env.GROQ_API_KEY = "active-groq";
  process.env.AI_MAX_RETRIES = "0";

  let calledGroq = false;
  global.fetch = async (url) => {
    if (url.includes("generativelanguage.googleapis.com")) {
      return response({ error: { message: "RESOURCE_EXHAUSTED", status: "RESOURCE_EXHAUSTED" } }, 429);
    }
    if (url.includes("api.groq.com")) {
      calledGroq = true;
      return response({
        choices: [{ message: { content: "groq rescued response" } }]
      });
    }
    return response({ error: "unexpected url" }, 500);
  };

  const text = await generateText("cascade test");
  assert.equal(text, "groq rescued response");
  assert.equal(calledGroq, true);
});

test("16. Automatic cascade from Gemini and Groq to Ollama", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini,groq,ollama";
  process.env.GEMINI_API_KEY = "exhausted-gemini";
  process.env.GROQ_API_KEY = "exhausted-groq";
  process.env.OLLAMA_MODEL = "llama3.2:1b";
  process.env.AI_MAX_RETRIES = "0";

  let calledOllama = false;
  global.fetch = async (url) => {
    if (url.includes("generativelanguage.googleapis.com") || url.includes("api.groq.com")) {
      return response({ error: "rate limit" }, 429);
    }
    if (url.includes("11434")) {
      calledOllama = true;
      return response({
        choices: [{ message: { content: "ollama local rescue" } }]
      });
    }
    return response({ error: "unexpected" }, 500);
  };

  const text = await generateText("ollama fallback test");
  assert.equal(text, "ollama local rescue");
  assert.equal(calledOllama, true);
});

test("17. Gemini 3.x model failover advances immediately on 429/503 without retrying same model 3 times", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini";
  process.env.GEMINI_API_KEY = "AIzaSyTestSecretKey123456";
  process.env.AI_MAX_RETRIES = "2";
  delete process.env.GEMINI_MODEL;

  const attemptedModels = [];
  global.fetch = async (url, options) => {
    assert.equal(url.includes("key="), false);
    assert.equal(options.headers["x-goog-api-key"], "AIzaSyTestSecretKey123456");
    const match = url.match(/models\/([^:]+):generateContent/);
    const model = match ? match[1] : "";
    attemptedModels.push(model);

    if (model === "gemini-3.8-flash") {
      return response({ error: { message: "Resource exhausted" } }, 429);
    }
    if (model === "gemini-3.5-flash-lite") {
      return response({ error: { message: "Service unavailable" } }, 503);
    }
    return response({
      candidates: [{ content: { parts: [{ text: "served by 3.1-flash-lite" }] } }]
    });
  };

  const text = await generateText("test 3.x failover");
  assert.equal(text, "served by 3.1-flash-lite");
  assert.deepEqual(attemptedModels, [
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite"
  ]);
  assert.equal(JSON.stringify(logs).includes("AIzaSyTestSecretKey123456"), false);
});

test("18. Valid GEMINI_MODEL override is honored first before Gemini 3.x cascade", async () => {
  process.env.AI_PROVIDER_ORDER = "gemini";
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "gemini-3-flash-preview";

  const attemptedModels = [];
  global.fetch = async (url) => {
    const match = url.match(/models\/([^:]+):generateContent/);
    attemptedModels.push(match[1]);
    if (match[1] === "gemini-3-flash-preview") {
      return response({ error: { message: "Not found" } }, 404);
    }
    return response({
      candidates: [{ content: { parts: [{ text: "fallback ok" }] } }]
    });
  };

  const text = await generateText("override test");
  assert.equal(text, "fallback ok");
  assert.deepEqual(attemptedModels, ["gemini-3-flash-preview", "gemini-3.8-flash"]);
});

test("19. Groq free-tier model failover (openai/gpt-oss-120b -> openai/gpt-oss-20b) & JSON-mode 400 retry", async () => {
  process.env.AI_PROVIDER_ORDER = "groq";
  process.env.GROQ_API_KEY = "gsk_secret_test_value_12345";
  delete process.env.GROQ_MODEL;

  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ model: body.model, response_format: body.response_format });

    if (body.model === "openai/gpt-oss-120b" && body.response_format) {
      return response(
        { error: { message: "json_object unsupported on this model", code: "invalid_request_error" } },
        400
      );
    }
    if (body.model === "openai/gpt-oss-120b") {
      return response(
        { error: { message: "model overloaded", code: "model_unavailable" } },
        400
      );
    }
    return response({
      model: body.model,
      choices: [{ message: { content: '{"ok": true}' } }]
    });
  };

  const text = await generateText("Return valid JSON object", { jsonMode: true });
  assert.equal(text, '{"ok": true}');
  assert.deepEqual(calls, [
    { model: "openai/gpt-oss-120b", response_format: { type: "json_object" } },
    { model: "openai/gpt-oss-120b", response_format: undefined },
    { model: "openai/gpt-oss-20b", response_format: { type: "json_object" } }
  ]);
  const logged = JSON.stringify(logs);
  assert.equal(logged.includes("json_object unsupported on this model"), true);
  assert.equal(logged.includes("gsk_secret_test_value_12345"), false);
});


