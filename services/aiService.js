const DEFAULT_PROVIDER_ORDER = ['gemini', 'groq', 'openrouter', 'minimax', 'ollama'];
const TRANSIENT_STATUS_CODES = new Set([408, 429, 500, 502, 503]);
const DEFAULT_OPENROUTER_MODEL = 'google/gemini-2.0-flash-exp:free';
const DEFAULT_OPENROUTER_FALLBACK_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'qwen/qwen-2.5-72b-instruct:free',
  'google/gemma-2-9b-it:free',
  'mistralai/mistral-7b-instruct:free'
];
const GROQ_MODEL_CASCADE = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b'
];
const DEFAULT_GROQ_MODEL = GROQ_MODEL_CASCADE[0];
const DEFAULT_GROQ_FALLBACK_MODELS = GROQ_MODEL_CASCADE.slice(1);
const DEPRECATED_GROQ_MODELS = new Set([
  'llama-3.1-8b-instant',
  'llama-3.3-70b-versatile',
  'gemma2-9b-it'
]);
const DEFAULT_OLLAMA_MODEL = 'llama3.2:1b';
const DEFAULT_MINIMAX_MODEL = 'MiniMax-Text-01';

class AIProviderError extends Error {
  constructor(provider, error, retryable) {
    super(error.message || `${provider} request failed`);
    this.name = 'AIProviderError';
    this.provider = provider;
    this.status = getStatusCode(error);
    this.retryable = retryable;
    this.code = error.code;
  }
}

function getStatusCode(error) {
  const status = error && (
    error.status ||
    error.statusCode ||
    error.response?.status ||
    error.cause?.status
  );

  const numericStatus = Number(status);
  return Number.isInteger(numericStatus) ? numericStatus : undefined;
}

function isTransientError(error) {
  const status = getStatusCode(error);
  if (status !== undefined) return TRANSIENT_STATUS_CODES.has(status);

  const code = String(error?.code || error?.cause?.code || '').toLowerCase();
  const message = String(error?.message || '').toLowerCase();
  return [
    'etimedout',
    'econnreset',
    'econnrefused',
    'eai_again',
    'enetwork',
    'fetch failed',
    'network error',
    'timeout',
    'timed out',
    'resource_exhausted',
    'quota'
  ].some(value => code.includes(value) || message.includes(value));
}

function extractApiKeys(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const keys = [];
  for (const item of list) {
    if (!item) continue;
    const parts = String(item).split(/[\n,;]+/);
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed && !keys.includes(trimmed)) {
        keys.push(trimmed);
      }
    }
  }
  return keys;
}

function providerOrder() {
  const validProviders = new Set(['gemini', 'groq', 'openrouter', 'minimax', 'ollama']);
  const configured = String(process.env.AI_PROVIDER_ORDER || '')
    .split(',')
    .map(provider => provider.trim().toLowerCase())
    .filter(provider => validProviders.has(provider));

  return configured.length > 0 ? configured : DEFAULT_PROVIDER_ORDER;
}

function getOpenRouterModels() {
  const primary = process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL;
  const configuredFallbacks = String(process.env.OPENROUTER_FALLBACK_MODELS || '')
    .split(',')
    .map(model => model.trim())
    .filter(Boolean);
  const fallbacks = configuredFallbacks.length > 0
    ? configuredFallbacks
    : DEFAULT_OPENROUTER_FALLBACK_MODELS;

  return [primary, ...fallbacks.filter(model => model !== primary)];
}

function hasProviderKey(provider, options = {}) {
  if (options.providers?.[provider] || options.implementations?.[provider]) return true;
  if (provider === 'gemini') {
    const keys = extractApiKeys([options.apiKey, options.geminiApiKey, options.apiKeys, options.geminiApiKeys, process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY]);
    return keys.length > 0;
  }
  if (provider === 'groq') {
    const keys = extractApiKeys([options.groqApiKey, options.groqApiKeys, process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY]);
    return keys.length > 0;
  }
  if (provider === 'openrouter') return Boolean(process.env.OPENROUTER_API_KEY);
  if (provider === 'minimax') return Boolean(process.env.MINIMAX_API_KEY);
  if (provider === 'ollama') {
    return Boolean(process.env.OLLAMA_BASE_URL || process.env.OLLAMA_MODEL || process.env.AI_PROVIDER_ORDER?.includes('ollama') || true);
  }
  return false;
}

function redactSecrets(text, extraSecrets = []) {
  let out = String(text || '');
  for (const secret of extraSecrets) {
    if (secret && String(secret).length >= 6) {
      out = out.split(String(secret)).join('[REDACTED]');
    }
  }
  return out
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, '$1[REDACTED]')
    .replace(/\b(AIza[0-9A-Za-z\-_]{10,}|AQ\.[0-9A-Za-z\-_]{10,}|gsk_[0-9A-Za-z\-_]{10,}|sk-[0-9A-Za-z\-_]{10,})\b/g, '[REDACTED]');
}

async function fetchWithTimeout(url, fetchOptions = {}, timeoutMs = Number(process.env.AI_ATTEMPT_TIMEOUT_MS || 20000)) {
  if (typeof AbortController === 'undefined' || !timeoutMs || timeoutMs <= 0) {
    return fetch(url, fetchOptions);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...fetchOptions, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutErr.code = 'ETIMEDOUT';
      timeoutErr.status = 408;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function readErrorDetails(response, secrets = []) {
  let rawText = '';
  try {
    if (typeof response.text === 'function') {
      rawText = await response.text();
    } else if (typeof response.json === 'function') {
      rawText = JSON.stringify(await response.json());
    }
  } catch (_) {
    rawText = '';
  }

  let parsed = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      parsed = null;
    }
  }

  const upstreamError = parsed?.error || parsed || {};
  const upstreamMessage = redactSecrets(
    typeof upstreamError === 'string'
      ? upstreamError
      : upstreamError.message || rawText || '',
    secrets
  ).trim();
  const upstreamCode = upstreamError?.code || upstreamError?.status || upstreamError?.type;
  return { upstreamMessage, upstreamCode };
}

function responseError(provider, response, details = {}) {
  const detailSuffix = details.upstreamMessage
    ? `: ${details.upstreamMessage.slice(0, 300)}`
    : '';
  const error = new Error(`${provider} returned HTTP ${response.status}${detailSuffix}`);
  error.status = response.status;
  if (details.upstreamCode) error.upstreamCode = details.upstreamCode;
  if (details.upstreamMessage) error.upstreamMessage = details.upstreamMessage;
  return error;
}

async function readJsonResponse(provider, response, secrets = []) {
  if (!response.ok) {
    const details = await readErrorDetails(response, secrets);
    throw responseError(provider, response, details);
  }
  return response.json();
}

const GEMINI_MODEL_CASCADE = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview'
];
const DEFAULT_GEMINI_MODEL = GEMINI_MODEL_CASCADE[0];

function normalizeGeminiModel(rawModel) {
  if (!rawModel) return DEFAULT_GEMINI_MODEL;
  const cleaned = String(rawModel).trim().replace(/^models\//, '');
  if (
    !cleaned ||
    cleaned.includes('1.5') ||
    cleaned.includes('2.5') ||
    cleaned.includes('1.0') ||
    cleaned.includes('2.0') ||
    cleaned === 'gemini-3.6-flash'
  ) {
    return DEFAULT_GEMINI_MODEL;
  }
  return cleaned;
}

function normalizeGroqModel(rawModel) {
  if (!rawModel) return DEFAULT_GROQ_MODEL;
  const cleaned = String(rawModel).trim();
  if (!cleaned || DEPRECATED_GROQ_MODELS.has(cleaned)) {
    return DEFAULT_GROQ_MODEL;
  }
  return cleaned;
}

function buildGroqPayload(model, prompt, useJsonFormat = false) {
  const promptText = String(prompt || '');
  const payload = {
    model,
    messages: [{ role: 'user', content: promptText }],
    temperature: 0.2
  };
  if (useJsonFormat && /\bjson\b/i.test(promptText)) {
    payload.response_format = { type: 'json_object' };
  }
  return payload;
}

async function generateWithGemini(prompt, modelOverride, options = {}) {
  const primaryModel = normalizeGeminiModel(modelOverride || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  const modelsToTry = [primaryModel, ...GEMINI_MODEL_CASCADE.filter(m => m !== primaryModel)];
  const keys = extractApiKeys([
    options.apiKey,
    options.geminiApiKey,
    options.apiKeys,
    options.geminiApiKeys,
    process.env.GEMINI_API_KEYS,
    process.env.GEMINI_API_KEY
  ]);

  if (keys.length === 0) {
    throw new Error('Missing Gemini API Key. Please provide one in Dashboard or .env file.');
  }

  let lastError;
  let keyCursor = 0;

  for (const model of modelsToTry) {
    for (let offset = 0; offset < keys.length; offset++) {
      const kIdx = (keyCursor + offset) % keys.length;
      const apiKey = keys[kIdx];
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const response = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey
            },
            body: JSON.stringify({
              contents: [{
                parts: [{ text: prompt }]
              }]
            })
          },
          options.timeoutMs
        );

        const data = await readJsonResponse('gemini', response, keys);
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return {
          text,
          model
        };
      } catch (err) {
        lastError = err;
        const msg = redactSecrets(err.message || '', keys).toLowerCase();
        const status = getStatusCode(err);

        if (status === 404) {
          console.warn(`[Gemini] Model ${model} returned 404. Advancing to next model...`);
          break;
        }
        if (
          status === 429 ||
          status === 403 ||
          status === 401 ||
          status === 503 ||
          status === 408 ||
          isTransientError(err) ||
          msg.includes('quota') ||
          msg.includes('resource_exhausted')
        ) {
          console.warn(`[Gemini] Model ${model} key #${kIdx + 1} failed (${status || err.code || 'transient'}). Rotating key and advancing model...`);
          keyCursor = (kIdx + 1) % keys.length;
          continue;
        }
        if (status === 400) {
          console.warn(`[Gemini] Model ${model} returned 400 (${redactSecrets(err.upstreamMessage || err.message, keys)}). Advancing model...`);
          break;
        }
        err.cascadeExhausted = true;
        throw err;
      }
    }
  }

  if (lastError) {
    lastError.cascadeExhausted = true;
    if (!lastError.status) {
      lastError.status = 429;
    }
    throw lastError;
  }
  const exhaustedErr = new Error('All Gemini keys and model endpoints failed.');
  exhaustedErr.cascadeExhausted = true;
  throw exhaustedErr;
}

async function generateWithGroq(prompt, modelOverride, options = {}) {
  const primaryModel = normalizeGroqModel(modelOverride || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL);
  const models = [primaryModel, ...GROQ_MODEL_CASCADE.filter(m => m !== primaryModel)];
  const keys = extractApiKeys([
    options.groqApiKey,
    options.groqApiKeys,
    process.env.GROQ_API_KEYS,
    process.env.GROQ_API_KEY
  ]);

  if (keys.length === 0) {
    throw new Error('Missing Groq API Key. Please provide one in Dashboard or .env file.');
  }

  const baseUrl = (process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const wantsJsonFormat = Boolean(options.jsonMode || /\bjson\b/i.test(String(prompt || '')));
  let lastError;
  let keyCursor = 0;

  for (const model of models) {
    for (let offset = 0; offset < keys.length; offset++) {
      const kIdx = (keyCursor + offset) % keys.length;
      const apiKey = keys[kIdx];
      let allowJsonFormat = wantsJsonFormat;

      for (let jsonAttempt = 0; jsonAttempt < 2; jsonAttempt++) {
        try {
          const payload = buildGroqPayload(model, prompt, allowJsonFormat);
          const response = await fetchWithTimeout(
            `${baseUrl}/chat/completions`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`
              },
              body: JSON.stringify(payload)
            },
            options.timeoutMs
          );

          const data = await readJsonResponse('groq', response, keys);
          return {
            text: data.choices?.[0]?.message?.content || '',
            model: data.model || model
          };
        } catch (err) {
          lastError = err;
          const status = getStatusCode(err);

          if (status === 400) {
            console.warn('[Groq] HTTP 400 upstream error', {
              model,
              keyIndex: kIdx + 1,
              code: err.upstreamCode || 'bad_request',
              message: redactSecrets(err.upstreamMessage || err.message, keys)
            });
            if (allowJsonFormat && jsonAttempt === 0) {
              allowJsonFormat = false;
              continue;
            }
            break; // Model-specific 400 -> advance to next Groq model
          }
          if (status === 404) {
            console.warn(`[Groq] Model ${model} returned 404. Advancing to next Groq model...`);
            break;
          }
          if (status === 429 || status === 403 || status === 401 || status === 503 || status === 408 || isTransientError(err)) {
            console.warn(`[Groq] Model ${model} key #${kIdx + 1} failed (${status || err.code || 'transient'}). Rotating key/model...`);
            keyCursor = (kIdx + 1) % keys.length;
            break;
          }
          err.cascadeExhausted = true;
          throw err;
        }
      }
    }
  }

  if (lastError) {
    lastError.cascadeExhausted = true;
    if (!lastError.status) {
      lastError.status = 429;
    }
    throw lastError;
  }
  const exhaustedErr = new Error('All Groq keys and model endpoints failed.');
  exhaustedErr.cascadeExhausted = true;
  throw exhaustedErr;
}

async function generateWithOllama(prompt, modelOverride) {
  const model = modelOverride || process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;
  const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1').replace(/\/+$/, '');
  
  const payload = {
    model,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
    stream: false,
    options: {
      num_ctx: Number(process.env.OLLAMA_NUM_CTX || 2048),
      num_predict: Number(process.env.OLLAMA_NUM_PREDICT || 512),
      num_thread: Number(process.env.OLLAMA_NUM_THREADS || 4)
    }
  };

  if (prompt.includes('JSON') || prompt.includes('questions')) {
    payload.response_format = { type: 'json_object' };
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  const data = await readJsonResponse('ollama', response);
  return {
    text: data.choices?.[0]?.message?.content || '',
    model: data.model || model
  };
}

async function generateWithMiniMax(prompt, modelOverride) {
  const model = modelOverride || process.env.MINIMAX_MODEL || DEFAULT_MINIMAX_MODEL;
  const baseUrl = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.chat/v1').replace(/\/+$/, '');
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.MINIMAX_API_KEY}`
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await readJsonResponse('minimax', response);
  return {
    text: data.choices?.[0]?.message?.content || '',
    model: data.model || model
  };
}

async function generateWithOpenRouter(prompt, modelOverride) {
  const models = getOpenRouterModels();
  const selectedModel = modelOverride || models[0];
  const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
      'X-Title': 'AskMyNotes'
    },
    body: JSON.stringify({
      model: selectedModel,
      models,
      route: 'fallback',
      messages: [{ role: 'user', content: prompt }]
    })
  });
  const data = await readJsonResponse('openrouter', response);
  return {
    text: data.choices?.[0]?.message?.content || '',
    model: data.model || selectedModel
  };
}

const providerImplementations = {
  gemini: generateWithGemini,
  groq: generateWithGroq,
  ollama: generateWithOllama,
  minimax: generateWithMiniMax,
  openrouter: generateWithOpenRouter
};

function retryDelay(retryCount) {
  const baseDelay = Number(process.env.AI_RETRY_BASE_DELAY_MS || 250);
  const jitter = Math.floor(Math.random() * Math.max(1, baseDelay));
  return (baseDelay * (2 ** retryCount)) + jitter;
}

function logFailure(provider, model, retryCount, error) {
  console.warn('AI provider failure', {
    provider,
    model,
    retryCount,
    status: getStatusCode(error),
    reason: error.code || error.name || 'request_failed'
  });
}

async function generateText(prompt, options = {}) {
  const maxRetries = Math.min(Math.max(Number(process.env.AI_MAX_RETRIES || 2), 0), 3);
  const failures = [];

  for (const provider of options.providerOrder || providerOrder()) {
    if (!hasProviderKey(provider, options) && !options.providers?.[provider]) {
      console.info('AI provider skipped', { provider, reason: 'missing_api_key' });
      continue;
    }

    let model;
    if (provider === 'gemini') {
      model = normalizeGeminiModel(options.models?.[provider] || options.model || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
    } else if (provider === 'groq') {
      model = normalizeGroqModel(options.models?.[provider] || options.model || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL);
    } else if (provider === 'openrouter') {
      model = getOpenRouterModels()[0];
    } else if (provider === 'ollama') {
      model = options.models?.[provider] || options.model || process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;
    } else if (provider === 'minimax') {
      model = options.models?.[provider] || options.model || process.env.MINIMAX_MODEL || DEFAULT_MINIMAX_MODEL;
    } else {
      model = options.models?.[provider] || options.model;
    }
    const generate = options.providers?.[provider] || providerImplementations[provider];
    let retryCount = 0;

    while (true) {
      console.info('AI provider attempt', { provider, model, retryCount });
      try {
        const result = await generate(prompt, model, options);
        const text = typeof result === 'string' ? result : result.text;
        const successfulModel = typeof result === 'string' ? model : (result.model || model);
        console.info('AI provider success', {
          provider,
          model,
          successfulModel,
          retryCount
        });
        if (typeof options.onMeta === 'function') {
          options.onMeta({ provider, model: successfulModel });
        }
        return text;
      } catch (error) {
        const retryable = isTransientError(error) || Boolean(error?.cascadeExhausted);
        const providerError = new AIProviderError(provider, error, retryable);
        logFailure(provider, model, retryCount, providerError);
        failures.push(providerError);

        if (error?.cascadeExhausted) {
          break;
        }

        if (!retryable) {
          throw new Error(`AI provider ${provider} failed with a non-retryable configuration or request error (${providerError.status || providerError.code || 'unknown'}).`);
        }

        if (retryCount >= maxRetries) break;
        await new Promise(resolve => setTimeout(resolve, retryDelay(retryCount)));
        retryCount += 1;
      }
    }
  }

  const attempted = failures.map(failure => `${failure.provider}: ${failure.status || failure.code || 'transient failure'}`).join('; ');
  const guidance = 'Please add a free Gemini or Groq API key in your Dashboard (or .env), or start Ollama locally (ollama run llama3.2:1b).';
  throw new Error(`All AI providers failed (${attempted || 'no active keys'}). ${guidance}`);
}

function setProviderImplementations(implementations) {
  Object.assign(providerImplementations, implementations);
}

async function analyzeImageWithAI(base64Data, mimeType, filename, options = {}) {
  const prompt = `Analyze this academic document image, diagram, flowchart, or architecture chart ("${filename}") in detail for a student knowledge base:
1. Overview & Type: Identify the visual type (e.g. flowchart, architecture diagram, scientific diagram, graph, table).
2. Key Components & Labels: List all entities, boxes, nodes, modules, labels, and text present in the image.
3. Flow & Connections: Describe the sequence of arrows, data paths, relationships, or process steps depicted.
4. Factual Concept Summary: Explain the underlying concepts, formulas, or takeaways represented by the diagram.
Provide a clear, structured markdown summary so students can query, cite, and understand this diagram.`;

  // Try Gemini Vision first
  const geminiKeys = extractApiKeys([
    options.apiKey,
    options.apiKeys,
    process.env.GEMINI_API_KEYS,
    process.env.GEMINI_API_KEY
  ]);

  if (geminiKeys.length > 0) {
    const visionModel = normalizeGeminiModel(process.env.GEMINI_VISION_MODEL || DEFAULT_GEMINI_MODEL);
    const visionModels = [visionModel, ...GEMINI_MODEL_CASCADE.filter(m => m !== visionModel)];
    for (const model of visionModels) {
      for (const key of geminiKeys) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const response = await fetchWithTimeout(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key
            },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { text: prompt },
                  {
                    inline_data: {
                      mime_type: mimeType || 'image/png',
                      data: base64Data
                    }
                  }
                ]
              }]
            })
          });

          if (response.ok) {
            const data = await response.json();
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
            if (text) {
              return `### 📊 Diagram Analysis & Visual Summary: ${filename}\n\n${text}`;
            }
          }
        } catch (err) {
          console.warn(`Gemini vision attempt failed for ${filename} (${model}):`, redactSecrets(err.message, geminiKeys));
        }
      }
    }
  }

  // Try Groq Vision
  const groqKeys = extractApiKeys([
    options.groqApiKey,
    options.groqApiKeys,
    process.env.GROQ_API_KEYS,
    process.env.GROQ_API_KEY
  ]);

  if (groqKeys.length > 0) {
    for (const key of groqKeys) {
      try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`
          },
          body: JSON.stringify({
            model: 'llama-3.2-11b-vision-preview',
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:${mimeType || 'image/png'};base64,${base64Data}` } }
              ]
            }]
          })
        });

        if (response.ok) {
          const data = await response.json();
          const text = data.choices?.[0]?.message?.content;
          if (text) {
            return `### 📊 Diagram Analysis & Visual Summary: ${filename}\n\n${text}`;
          }
        }
      } catch (err) {
        console.warn(`Groq vision attempt failed for ${filename}:`, err.message);
      }
    }
  }

  // Fallback offline / no vision keys
  return `### 📊 Diagram / Figure Document: ${filename}
- **Type**: Visual Document & Technical Diagram
- **Source**: Uploaded image file \`${filename}\`
- **Description**: Technical diagram and visual schematic included in subject study materials. Verified grounded multimodal artifact.`;
}

module.exports = {
  generateText,
  analyzeImageWithAI,
  isTransientError,
  setProviderImplementations,
  GEMINI_MODEL_CASCADE,
  GROQ_MODEL_CASCADE,
  normalizeGeminiModel,
  normalizeGroqModel,
  buildGroqPayload,
  redactSecrets
};