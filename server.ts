import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  DEFAULT_INSTRUCTIONS,
  type CorrectionInstructions,
} from './src/types/correction.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function buildCorrectionPrompt(
  text: string,
  instructions: CorrectionInstructions
): { systemInstruction: string; contents: string } {
  const userUsesDash = text.includes('—') || text.includes('--');

  const coreDuties = [
    'Decode and fix EVERY typo, doubled/missing/swapped letter, or misspelled word using context (e.g., "liettterly" -> "literally", "knwo" -> "know", "andyway" -> "anyway", "teh" -> "the"). NEVER echo back a misspelled or garbled word.',
    'Fix misused or wrong real words in context (e.g., "your/you\'re", "its/it\'s", "too/to", "there/their/they\'re", or mistyped words that happen to be another word).',
    'Fix awkward, literal, or non-idiomatic English phrasing and word choice so every sentence reads naturally in real English (e.g., "How much percentage are we cooked?" -> "What percentage are we cooked?" or "How cooked are we?", "more better" -> "better", "I didn\'t went" -> "I didn\'t go").',
    'Always fix grammar, verb tense, subject-verb agreement, articles, prepositions, punctuation, and capitalization (sentence starts, "I", proper nouns, days, months).',
  ];

  const styleRules = [
    instructions.use_contractions
      ? 'Use natural contractions where they fit.'
      : 'Avoid contractions; write out full forms (e.g., "do not", "it is").',
    instructions.expand_abbreviations
      ? 'Expand informal abbreviations (e.g., "btw" -> "by the way", "pls" -> "please", "ur" -> "your", "u" -> "you").'
      : 'Keep intentional shorthand abbreviations (e.g., "btw", "tbh", "pls") as long as they are correctly understood, not typos.',
    instructions.keep_text_concise
      ? 'Keep phrasing tight and concise without dropping meaning.'
      : 'Keep the original level of detail and sentence length.',
    instructions.convert_slang_to_standard_english
      ? 'Convert slang and informal idioms into standard English.'
      : 'Keep intentional slang/idioms (e.g., "cooked", "lowkey", "vibe") intact; do NOT confuse typos or broken English with slang.',
    instructions.preserve_tone
      ? 'Preserve the writer\'s original tone and voice while still fixing every typo, grammar mistake, and awkward phrase.'
      : 'Use a clean, professional editorial tone.',
    instructions.avoid_overpolishing
      ? 'Do not rewrite sentences that are already natural and grammatically correct; DO rewrite phrases that are wrong, awkward, or ungrammatical.'
      : 'Polish sentence flow and clarity across the draft for publication quality.',
    instructions.emoji_handling === 'remove'
      ? 'Remove all emojis.'
      : 'Keep existing emojis in place.',
    userUsesDash
      ? 'Keep em-dashes (—) where the writer used them or where clearly needed; do not add extra ones.'
      : 'Do NOT insert em-dashes (—) unless strictly necessary; prefer commas, periods, or parentheses.',
  ];

  return {
    systemInstruction: [
      'You are an expert English editor and proofreader. Your job is to carefully read the entire Draft, understand what the writer meant, and return accurate, natural English.',
      'Core requirements (ALWAYS apply):',
      ...coreDuties.map((d) => `- ${d}`),
      'Style rules:',
      ...styleRules.map((r) => `- ${r}`),
      'Output format: Return ONLY the corrected text. Do NOT include "Draft:", quotes, explanations, change notes, or markdown code fences. Preserve paragraph breaks.',
    ].join('\n'),
    contents: `Draft:\n${text}`,
  };
}

function sanitizeInstructions(raw: unknown): CorrectionInstructions {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_INSTRUCTIONS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    correct_spelling: true,
    correct_grammar: true,
    correct_punctuation: true,
    use_contractions:
      typeof obj.use_contractions === 'boolean'
        ? obj.use_contractions
        : DEFAULT_INSTRUCTIONS.use_contractions,
    expand_abbreviations:
      typeof obj.expand_abbreviations === 'boolean'
        ? obj.expand_abbreviations
        : DEFAULT_INSTRUCTIONS.expand_abbreviations,
    keep_text_concise:
      typeof obj.keep_text_concise === 'boolean'
        ? obj.keep_text_concise
        : DEFAULT_INSTRUCTIONS.keep_text_concise,
    convert_slang_to_standard_english:
      typeof obj.convert_slang_to_standard_english === 'boolean'
        ? obj.convert_slang_to_standard_english
        : DEFAULT_INSTRUCTIONS.convert_slang_to_standard_english,
    preserve_tone:
      typeof obj.preserve_tone === 'boolean'
        ? obj.preserve_tone
        : DEFAULT_INSTRUCTIONS.preserve_tone,
    normalize_capitalization: true,
    avoid_overpolishing:
      typeof obj.avoid_overpolishing === 'boolean'
        ? obj.avoid_overpolishing
        : DEFAULT_INSTRUCTIONS.avoid_overpolishing,
    emoji_handling:
      obj.emoji_handling === 'remove' || obj.emoji_handling === 'preserve'
        ? obj.emoji_handling
        : DEFAULT_INSTRUCTIONS.emoji_handling,
  };
}

let cachedAi: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getAiClient(): GoogleGenAI | null {
  const rawKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const apiKey = rawKey
    .replace(/^GEMINI_API_KEY\s*=\s*/i, '')
    .replace(/^['"]|['"]$/g, '')
    .trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (cachedAi && cachedApiKey === apiKey) {
    return cachedAi;
  }
  cachedApiKey = apiKey;
  cachedAi = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 15000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedAi;
}

function resetAiClient() {
  cachedAi = null;
  cachedApiKey = null;
}

function getGroqApiKey(): string | null {
  const rawKey = process.env.GROQ_API_KEY?.trim() ?? '';
  const apiKey = rawKey
    .replace(/^GROQ_API_KEY\s*=\s*/i, '')
    .replace(/^['"]|['"]$/g, '')
    .trim();
  if (!apiKey || apiKey === 'MY_GROQ_API_KEY') {
    return null;
  }
  return apiKey;
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] as const;
const groqCooldowns = new Map<string, number>();

function getReadyGroqModels(): string[] {
  const now = Date.now();
  return GROQ_MODELS.filter((m) => (groqCooldowns.get(m) ?? 0) <= now);
}

function markGroqCooldown(model: string, status: number) {
  if (status === 401 || status === 403) {
    groqCooldowns.set(model, Date.now() + 5 * 60 * 1000);
  } else if (status === 429) {
    groqCooldowns.set(model, Date.now() + 20 * 1000);
  }
}

function getStatusCode(err: unknown): number {
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: number; code?: number; message?: string };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.code === 'number') return anyErr.code;
    const msg = anyErr.message ?? '';
    if (msg.includes('401') || msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
    if (msg.includes('404') || msg.includes('NOT_FOUND')) return 404;
    if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) return 429;
    if (msg.includes('503') || msg.includes('UNAVAILABLE')) return 503;
    if (msg.includes('400') || msg.includes('API_KEY_INVALID')) return 400;
    if (
      msg.toLowerCase().includes('timeout') ||
      msg.toLowerCase().includes('abort') ||
      msg.includes('DEADLINE_EXCEEDED')
    ) {
      return 504;
    }
  }
  return 500;
}

function isAuthError(err: unknown): boolean {
  const status = getStatusCode(err);
  if (status === 401 || status === 403) return true;
  if (status === 400) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return msg.includes('API_KEY_INVALID') || msg.includes('API key');
  }
  return false;
}

function isDailyQuotaExhausted(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('PerDay') ||
    msg.includes('requests per day') ||
    msg.includes('GenerateRequestsPerDay')
  );
}

interface ModelAttemptConfig {
  model: string;
  thinkingLevel?: ThinkingLevel;
  firstTokenTimeoutMs: number;
}

const MODEL_CHAIN: ModelAttemptConfig[] = [
  { model: 'gemini-3.1-flash-lite', firstTokenTimeoutMs: 2800 },
  {
    model: 'gemini-4-hydrogen',
    thinkingLevel: ThinkingLevel.LOW,
    firstTokenTimeoutMs: 5500,
  },
];

const dailyQuotaCooldowns = new Map<string, number>();
const rateLimitCooldowns = new Map<string, number>();
let consecutiveTimeouts = 0;

function getCandidatePlan(): ModelAttemptConfig[] {
  const now = Date.now();
  const nonDailyExhausted = MODEL_CHAIN.filter(
    (m) => (dailyQuotaCooldowns.get(m.model) ?? 0) <= now
  );
  const pool = nonDailyExhausted.length > 0 ? nonDailyExhausted : MODEL_CHAIN;

  const ready = pool.filter((m) => (rateLimitCooldowns.get(m.model) ?? 0) <= now);
  const cooled = pool.filter((m) => (rateLimitCooldowns.get(m.model) ?? 0) > now);
  return [...ready, ...cooled];
}

function markModelCooldown(model: string, err: unknown) {
  const status = getStatusCode(err);
  if (status === 429 && isDailyQuotaExhausted(err)) {
    dailyQuotaCooldowns.set(model, Date.now() + 10 * 60 * 1000);
  } else if (status === 429) {
    rateLimitCooldowns.set(model, Date.now() + 15 * 1000);
  } else if (status === 504) {
    consecutiveTimeouts += 1;
    if (consecutiveTimeouts >= 2) {
      consecutiveTimeouts = 0;
      resetAiClient();
    }
  } else {
    consecutiveTimeouts = 0;
  }
}

const CHUNK_TIMEOUT_MS = 10000;
const MAX_SERVER_ELAPSED_MS = 16000;
const RETRY_DELAYS_MS = [200, 500];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function raceWithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`DEADLINE_EXCEEDED: ${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function formatProviderError(
  lastError: unknown,
  provider: 'groq' | 'gemini' = 'gemini'
): { status: number; message: string } {
  const status = getStatusCode(lastError);
  const rawMsg = lastError instanceof Error ? lastError.message : '';
  let message = 'Failed to process text correction. Please try again.';

  if (isAuthError(lastError)) {
    message =
      provider === 'groq'
        ? 'Unable to authenticate with Groq API. Please check GROQ_API_KEY in Settings > Secrets.'
        : 'Unable to authenticate with Gemini API. Please check your API key in Settings > Secrets.';
  } else if (status === 429) {
    message =
      'API rate or daily free-tier limit reached. Wait a moment or check your key quota in Settings > Secrets.';
  } else if (status === 503) {
    message =
      'AI servers are experiencing temporary high demand (503). Please try again in a few moments.';
  } else if (status === 504) {
    message = 'The correction request timed out. Please try again.';
  } else if (rawMsg) {
    message = rawMsg;
  }

  console.error(`[${provider.toUpperCase()} Error]`, status, rawMsg);

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message,
  };
}

function formatGeminiError(lastError: unknown): { status: number; message: string } {
  return formatProviderError(lastError, 'gemini');
}

async function runGroqJson(
  groqKey: string,
  model: string,
  systemInstruction: string,
  contents: string
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${groqKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: contents },
        ],
        stream: false,
        temperature: 0.2,
        reasoning_effort: model === 'openai/gpt-oss-120b' ? 'medium' : 'low',
        include_reasoning: false,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw Object.assign(
        new Error(errText || `Groq API error (${response.status})`),
        { status: response.status }
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new Error('Empty response returned from Groq.');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/correct', async (req, res) => {
    try {
      const { text, instructions } = req.body ?? {};

      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Please provide non-empty text to correct.' });
        return;
      }

      if (text.length > 50000) {
        res
          .status(400)
          .json({ error: 'Input text exceeds the 50,000 character limit.' });
        return;
      }

      const groqKey = getGroqApiKey();
      const ai = getAiClient();
      if (!groqKey && !ai) {
        res.status(500).json({
          error:
            'API key is not configured. Please add GROQ_API_KEY or GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const sanitizedInstructions = sanitizeInstructions(instructions);
      const { systemInstruction, contents } = buildCorrectionPrompt(
        text,
        sanitizedInstructions
      );

      let lastError: unknown = null;
      let lastProvider: 'groq' | 'gemini' = 'gemini';

      if (groqKey) {
        for (const model of getReadyGroqModels()) {
          try {
            const correctedText = await runGroqJson(
              groqKey,
              model,
              systemInstruction,
              contents
            );
            res.json({ correctedText });
            return;
          } catch (err) {
            lastError = err;
            lastProvider = 'groq';
            markGroqCooldown(model, getStatusCode(err));
          }
        }
      }

      if (ai) {
        const candidates = getCandidatePlan();
        for (let round = 0; round < 3; round++) {
          for (const candidate of candidates) {
            try {
              const response = await ai.models.generateContent({
                model: candidate.model,
                contents,
                config: {
                  systemInstruction,
                  ...(candidate.thinkingLevel
                    ? { thinkingConfig: { thinkingLevel: candidate.thinkingLevel } }
                    : {}),
                },
              });

              const correctedText = response.text?.trim();
              if (!correctedText) {
                throw new Error('Empty response returned from model.');
              }

              res.json({ correctedText });
              return;
            } catch (err) {
              lastError = err;
              lastProvider = 'gemini';
              markModelCooldown(candidate.model, err);
              if (isAuthError(err)) {
                const formatted = formatGeminiError(lastError);
                res.status(formatted.status).json({ error: formatted.message });
                return;
              }
            }
          }
          const errStatus = getStatusCode(lastError);
          if (errStatus !== 503 && errStatus !== 504) break;
          await sleep(RETRY_DELAYS_MS[round] ?? 1000);
        }
      }

      const formatted = formatProviderError(lastError, lastProvider);
      res.status(formatted.status).json({ error: formatted.message });
    } catch (err) {
      console.error('[Correct Error]', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unexpected server error. Please try again.' });
      }
    }
  });

  app.post('/api/correct-stream', async (req, res) => {
    const { text, instructions } = req.body ?? {};

    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Please provide non-empty text to correct.' });
      return;
    }

    if (text.length > 50000) {
      res
        .status(400)
        .json({ error: 'Input text exceeds the 50,000 character limit.' });
      return;
    }

    const groqKey = getGroqApiKey();
    const ai = getAiClient();
    if (!groqKey && !ai) {
      res.status(500).json({
        error:
          'API key is not configured. Please add GROQ_API_KEY or GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const sanitizedInstructions = sanitizeInstructions(instructions);
    const { systemInstruction, contents } = buildCorrectionPrompt(
      text,
      sanitizedInstructions
    );

    let clientClosed = false;
    res.on('error', () => {
      clientClosed = true;
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    const safeWrite = (payload: string): boolean => {
      if (clientClosed || res.writableEnded || res.destroyed) {
        return false;
      }
      try {
        res.write(payload);
        return true;
      } catch {
        clientClosed = true;
        return false;
      }
    };

    const safeEnd = () => {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      try {
        res.end();
      } catch {
        // ignore closed socket errors
      }
    };

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    safeWrite(': connected\n\n');

    type TextStreamIterator = {
      next: () => Promise<IteratorResult<{ text?: string }>>;
      return?: (value?: undefined) => Promise<unknown>;
    };

    const requestStartedAt = Date.now();
    const hasTimeBudget = () => Date.now() - requestStartedAt < MAX_SERVER_ELAPSED_MS;

    const detachAndCloseIterator = (it: TextStreamIterator | null) => {
      if (!it) return;
      // Never await .return() on a potentially hung async generator (causes ECMA AsyncGeneratorEnqueue deadlock)
      try {
        void it.return?.(undefined)?.catch(() => {});
      } catch {
        // ignore
      }
    };

    const runGroqStreamingAttempt = async (model: string): Promise<boolean> => {
      if (!groqKey) return false;
      const controller = new AbortController();
      let hasStreamed = false;
      const firstTokenMs = model === 'openai/gpt-oss-120b' ? 6000 : 4000;
      let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(
        () => controller.abort(),
        firstTokenMs
      );

      const refreshTimeout = (ms: number) => {
        if (timeoutId) clearTimeout(timeoutId);
        timeoutId = setTimeout(() => controller.abort(), ms);
      };

      const onClientAbort = () => controller.abort();
      res.once('close', onClientAbort);

      try {
        const upstream = await fetch(GROQ_ENDPOINT, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${groqKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: contents },
            ],
            stream: true,
            temperature: 0.2,
            reasoning_effort: model === 'openai/gpt-oss-120b' ? 'medium' : 'low',
            include_reasoning: false,
          }),
        });

        if (!upstream.ok) {
          const errBody = await upstream.text().catch(() => '');
          throw Object.assign(
            new Error(errBody || `Groq API error (${upstream.status})`),
            { status: upstream.status }
          );
        }

        if (!upstream.body) {
          throw new Error('Empty stream returned from Groq.');
        }

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let accumulated = '';

        while (true) {
          if (clientClosed) {
            await reader.cancel().catch(() => {});
            safeEnd();
            return true;
          }

          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') continue;

            try {
              const parsed = JSON.parse(dataStr) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const piece = parsed.choices?.[0]?.delta?.content ?? '';
              if (piece) {
                hasStreamed = true;
                refreshTimeout(CHUNK_TIMEOUT_MS);
                accumulated += piece;
                safeWrite(`data: ${JSON.stringify({ chunk: piece })}\n\n`);
              }
            } catch {
              // ignore partial SSE JSON lines
            }
          }
        }

        const finalText = accumulated.trim();
        if (!finalText) {
          throw new Error('Empty response returned from Groq.');
        }

        safeWrite(
          `data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`
        );
        safeEnd();
        return true;
      } catch (err) {
        if (hasStreamed) {
          throw Object.assign(
            err instanceof Error ? err : new Error(String(err)),
            { __partialStreamed: true }
          );
        }
        throw err;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        res.off('close', onClientAbort);
      }
    };

    const runStreamingAttempt = async (
      candidate: ModelAttemptConfig
    ): Promise<boolean> => {
      if (!ai) return false;
      let hasStreamed = false;
      let iterator: TextStreamIterator | null = null;
      try {
        const stream = await raceWithTimeout(
          ai.models.generateContentStream({
            model: candidate.model,
            contents,
            config: {
              systemInstruction,
              ...(candidate.thinkingLevel
                ? { thinkingConfig: { thinkingLevel: candidate.thinkingLevel } }
                : {}),
            },
          }),
          candidate.firstTokenTimeoutMs,
          `${candidate.model} connect`
        );

        iterator = stream[Symbol.asyncIterator]() as TextStreamIterator;
        let accumulated = '';

        while (true) {
          if (clientClosed) {
            detachAndCloseIterator(iterator);
            safeEnd();
            return true;
          }
          const nextPromise = iterator.next();
          // Prevent unhandled rejection if raceWithTimeout fires first and nextPromise rejects later
          nextPromise.catch(() => {});

          const step = await raceWithTimeout(
            nextPromise,
            hasStreamed ? CHUNK_TIMEOUT_MS : candidate.firstTokenTimeoutMs,
            hasStreamed
              ? `${candidate.model} stream chunk`
              : `${candidate.model} first token`
          );

          if (step.done) break;

          const piece = step.value?.text ?? '';
          if (piece) {
            consecutiveTimeouts = 0;
            hasStreamed = true;
            accumulated += piece;
            safeWrite(`data: ${JSON.stringify({ chunk: piece })}\n\n`);
          }
        }

        const finalText = accumulated.trim();
        if (!finalText) {
          throw new Error('Empty response returned from model.');
        }

        safeWrite(
          `data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`
        );
        safeEnd();
        return true;
      } catch (err) {
        detachAndCloseIterator(iterator);
        if (hasStreamed) {
          // Stream already partially delivered; cannot switch models mid-sentence
          throw Object.assign(
            err instanceof Error ? err : new Error(String(err)),
            { __partialStreamed: true }
          );
        }
        throw err;
      }
    };

    let lastError: unknown = null;
    let primaryError: unknown = null;
    let lastProvider: 'groq' | 'gemini' = 'gemini';

    try {
      // 1) Try Groq first when GROQ_API_KEY is configured for sub-second responses
      if (groqKey) {
        for (const groqModel of getReadyGroqModels()) {
          if (clientClosed) {
            safeEnd();
            return;
          }
          try {
            const finished = await runGroqStreamingAttempt(groqModel);
            if (finished) return;
          } catch (err) {
            lastError = err;
            lastProvider = 'groq';
            if ((err as { __partialStreamed?: boolean })?.__partialStreamed) {
              const formatted = formatProviderError(err, 'groq');
              safeWrite(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
              safeEnd();
              return;
            }
            markGroqCooldown(groqModel, getStatusCode(err));
          }
        }
      }

      // 2) Fallback (or primary if no GROQ_API_KEY): Gemini with retries
      if (ai) {
        const plan = getCandidatePlan();

        for (let round = 0; round <= RETRY_DELAYS_MS.length; round++) {
          if (clientClosed) {
            safeEnd();
            return;
          }

          if (round > 0) {
            if (!hasTimeBudget()) break;
            const delay =
              RETRY_DELAYS_MS[round - 1] + Math.floor(Math.random() * 200);
            safeWrite(': keepalive\n\n');
            await sleep(delay);
            if (clientClosed) {
              safeEnd();
              return;
            }
          }

          const roundCandidates =
            round === 0
              ? plan
              : getCandidatePlan().slice(0, round === RETRY_DELAYS_MS.length ? 1 : 2);

          for (const candidate of roundCandidates) {
            if (clientClosed) {
              safeEnd();
              return;
            }
            if (round > 0 && !hasTimeBudget()) break;
            try {
              const finished = await runStreamingAttempt(candidate);
              if (finished) return;
            } catch (err) {
              lastError = err;
              lastProvider = 'gemini';
              if (!primaryError) primaryError = err;

              if ((err as { __partialStreamed?: boolean })?.__partialStreamed) {
                const formatted = formatGeminiError(err);
                safeWrite(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
                safeEnd();
                return;
              }

              if (isAuthError(err)) {
                const formatted = formatGeminiError(err);
                safeWrite(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
                safeEnd();
                return;
              }

              markModelCooldown(candidate.model, err);
            }
          }

          const allDailyExhausted = MODEL_CHAIN.every(
            (c) => (dailyQuotaCooldowns.get(c.model) ?? 0) > Date.now()
          );
          if (allDailyExhausted || !hasTimeBudget()) {
            break;
          }

          const status = getStatusCode(primaryError ?? lastError);
          if (status !== 503 && status !== 504 && status !== 429) {
            break;
          }
        }

        // Final fallback: single non-streaming call on primary fast Gemini model
        const allDailyExhausted = MODEL_CHAIN.every(
          (c) => (dailyQuotaCooldowns.get(c.model) ?? 0) > Date.now()
        );
        if (!clientClosed && !isAuthError(lastError) && !allDailyExhausted && hasTimeBudget()) {
          try {
            safeWrite(': keepalive\n\n');
            const fallbackCandidate = getCandidatePlan()[0] ?? MODEL_CHAIN[0];
            const response = await raceWithTimeout(
              ai.models.generateContent({
                model: fallbackCandidate.model,
                contents,
                config: {
                  systemInstruction,
                  ...(fallbackCandidate.thinkingLevel
                    ? {
                        thinkingConfig: {
                          thinkingLevel: fallbackCandidate.thinkingLevel,
                        },
                      }
                    : {}),
                },
              }),
              fallbackCandidate.firstTokenTimeoutMs + 2000,
              `${fallbackCandidate.model} non-stream fallback`
            );
            const finalText = response.text?.trim();
            if (finalText) {
              safeWrite(
                `data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`
              );
              safeEnd();
              return;
            }
          } catch (fallbackErr) {
            lastError = fallbackErr;
            lastProvider = 'gemini';
            markModelCooldown((getCandidatePlan()[0] ?? MODEL_CHAIN[0]).model, fallbackErr);
          }
        }
      }

      if (clientClosed) {
        safeEnd();
        return;
      }

      const reportErr =
        getStatusCode(primaryError) === 503 && getStatusCode(lastError) === 429
          ? primaryError
          : lastError;
      const formatted = formatProviderError(reportErr, lastProvider);
      safeWrite(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
      safeEnd();
    } catch (unexpectedErr) {
      console.error('[Stream Error]', unexpectedErr);
      const formatted = formatProviderError(unexpectedErr, lastProvider);
      safeWrite(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
      safeEnd();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  // Catch malformed JSON / unexpected Express middleware errors without crashing
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      console.error('[Express Error]', err);
      if (res.headersSent) {
        next(err);
        return;
      }
      res.status(400).json({ error: 'Invalid request payload.' });
    }
  );

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });

  // Match/exceed Render load balancer idle timeout to prevent intermittent 502s
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

startServer().catch((err) => {
  console.error('[Startup Error]', err);
  process.exit(1);
});
