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
  const rules: string[] = [
    'Fix all spelling, grammar, punctuation, and capitalization errors.',
    instructions.use_contractions
      ? 'Use natural contractions.'
      : 'Expand contractions; avoid contracted forms.',
    instructions.expand_abbreviations
      ? 'Expand informal abbreviations.'
      : 'Keep standard abbreviations as written.',
    instructions.keep_text_concise
      ? 'Keep wording concise without losing meaning.'
      : 'Preserve original phrasing length.',
    instructions.convert_slang_to_standard_english
      ? 'Convert slang into standard English.'
      : 'Keep casual wording and slang intact.',
    instructions.preserve_tone
      ? 'Preserve the original tone and voice.'
      : 'Use a clean editorial tone.',
    instructions.avoid_overpolishing
      ? 'Make minimal edits; do not over-polish or rewrite.'
      : 'Polish phrasing for flow and clarity.',
    instructions.emoji_handling === 'remove'
      ? 'Remove all emojis.'
      : 'Keep existing emojis.',
  ];

  return {
    systemInstruction:
      `You are a master text correction assistant. Apply these rules to the text to edit and respond ONLY with the corrected text (no preamble, quotes, labels, or markdown fences), preserving paragraph breaks. Rules: ${rules.join(' ')}`,
    contents: `Text to edit:\n\n${text}`,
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

function getStatusCode(err: unknown): number {
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: number; code?: number; message?: string };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.code === 'number') return anyErr.code;
    const msg = anyErr.message ?? '';
    if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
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
  if (status === 403) return true;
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
}

const MODEL_CHAIN: ModelAttemptConfig[] = [
  { model: 'gemini-3.1-flash-lite' },
  { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
];

const dailyQuotaCooldowns = new Map<string, number>();
const transientCooldowns = new Map<string, number>();

function getCandidatePlan(): ModelAttemptConfig[] {
  const now = Date.now();
  const nonDailyExhausted = MODEL_CHAIN.filter(
    (m) => (dailyQuotaCooldowns.get(m.model) ?? 0) <= now
  );
  const pool = nonDailyExhausted.length > 0 ? nonDailyExhausted : MODEL_CHAIN;

  const ready = pool.filter((m) => (transientCooldowns.get(m.model) ?? 0) <= now);
  const cooled = pool.filter((m) => (transientCooldowns.get(m.model) ?? 0) > now);
  return [...ready, ...cooled];
}

function markModelCooldown(model: string, err: unknown) {
  const status = getStatusCode(err);
  if (status === 429 && isDailyQuotaExhausted(err)) {
    dailyQuotaCooldowns.set(model, Date.now() + 10 * 60 * 1000);
  } else if (status === 429) {
    transientCooldowns.set(model, Date.now() + 15 * 1000);
  } else if (status === 503 || status === 504) {
    transientCooldowns.set(model, Date.now() + 5 * 1000);
    if (status === 504) {
      resetAiClient();
    }
  }
}

const FIRST_TOKEN_TIMEOUT_MS = 5000;
const CHUNK_TIMEOUT_MS = 10000;
const MAX_SERVER_ELAPSED_MS = 18000;
const RETRY_DELAYS_MS = [250, 600];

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

function formatGeminiError(lastError: unknown): { status: number; message: string } {
  const status = getStatusCode(lastError);
  const rawMsg = lastError instanceof Error ? lastError.message : '';
  let message = 'Failed to process text correction. Please try again.';

  if (isAuthError(lastError)) {
    message =
      'Unable to authenticate with Gemini API. Please check your API key in Settings > Secrets.';
  } else if (status === 429) {
    message =
      'Gemini API rate or daily free-tier limit reached. Wait a moment or use a billing-enabled key in Settings > Secrets.';
  } else if (status === 503) {
    message =
      'Gemini servers are experiencing temporary high demand (503). Please try again in a few moments.';
  } else if (status === 504) {
    message =
      'The correction request timed out. Please try again.';
  } else if (rawMsg) {
    message = rawMsg;
  }

  console.error('[Gemini Error]', status, rawMsg);

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message,
  };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/correct', async (req, res) => {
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

    const ai = getAiClient();
    if (!ai) {
      res.status(500).json({
        error:
          'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const sanitizedInstructions = sanitizeInstructions(instructions);
    const { systemInstruction, contents } = buildCorrectionPrompt(
      text,
      sanitizedInstructions
    );

    let lastError: unknown = null;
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

    const formatted = formatGeminiError(lastError);
    res.status(formatted.status).json({ error: formatted.message });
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

    const ai = getAiClient();
    if (!ai) {
      res.status(500).json({
        error:
          'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const sanitizedInstructions = sanitizeInstructions(instructions);
    const { systemInstruction, contents } = buildCorrectionPrompt(
      text,
      sanitizedInstructions
    );

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(': connected\n\n');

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

    const runStreamingAttempt = async (
      candidate: ModelAttemptConfig
    ): Promise<boolean> => {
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
          FIRST_TOKEN_TIMEOUT_MS,
          `${candidate.model} connect`
        );

        iterator = stream[Symbol.asyncIterator]() as TextStreamIterator;
        let accumulated = '';

        while (true) {
          if (clientClosed) {
            detachAndCloseIterator(iterator);
            res.end();
            return true;
          }
          const nextPromise = iterator.next();
          // Prevent unhandled rejection if raceWithTimeout fires first and nextPromise rejects later
          nextPromise.catch(() => {});

          const step = await raceWithTimeout(
            nextPromise,
            hasStreamed ? CHUNK_TIMEOUT_MS : FIRST_TOKEN_TIMEOUT_MS,
            hasStreamed
              ? `${candidate.model} stream chunk`
              : `${candidate.model} first token`
          );

          if (step.done) break;

          const piece = step.value?.text ?? '';
          if (piece) {
            hasStreamed = true;
            accumulated += piece;
            res.write(`data: ${JSON.stringify({ chunk: piece })}\n\n`);
          }
        }

        const finalText = accumulated.trim();
        if (!finalText) {
          throw new Error('Empty response returned from model.');
        }

        res.write(
          `data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`
        );
        res.end();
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
    const plan = getCandidatePlan();

    // Round 1: Try each ready model sequentially (never wasting quota on parallel calls)
    // Rounds 2-3: Retry primary/available models with jittered backoff if transient 503/504
    for (let round = 0; round <= RETRY_DELAYS_MS.length; round++) {
      if (clientClosed) {
        res.end();
        return;
      }

      if (round > 0) {
        if (!hasTimeBudget()) break;
        const delay =
          RETRY_DELAYS_MS[round - 1] + Math.floor(Math.random() * 200);
        res.write(': keepalive\n\n');
        await sleep(delay);
        if (clientClosed) {
          res.end();
          return;
        }
      }

      const roundCandidates =
        round === 0
          ? plan
          : getCandidatePlan().slice(0, round === RETRY_DELAYS_MS.length ? 1 : 2);

      for (const candidate of roundCandidates) {
        if (clientClosed) {
          res.end();
          return;
        }
        if (round > 0 && !hasTimeBudget()) break;
        try {
          const finished = await runStreamingAttempt(candidate);
          if (finished) return;
        } catch (err) {
          lastError = err;
          if (!primaryError) primaryError = err;

          if ((err as { __partialStreamed?: boolean })?.__partialStreamed) {
            const formatted = formatGeminiError(err);
            res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
            res.end();
            return;
          }

          if (isAuthError(err)) {
            const formatted = formatGeminiError(err);
            res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
            res.end();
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

    // Final fallback: single non-streaming call on primary fast model in case streaming endpoint is congested
    const allDailyExhausted = MODEL_CHAIN.every(
      (c) => (dailyQuotaCooldowns.get(c.model) ?? 0) > Date.now()
    );
    if (!clientClosed && !isAuthError(lastError) && !allDailyExhausted && hasTimeBudget()) {
      try {
        res.write(': keepalive\n\n');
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
          FIRST_TOKEN_TIMEOUT_MS,
          `${fallbackCandidate.model} non-stream fallback`
        );
        const finalText = response.text?.trim();
        if (finalText) {
          res.write(
            `data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`
          );
          res.end();
          return;
        }
      } catch (fallbackErr) {
        lastError = fallbackErr;
        markModelCooldown((getCandidatePlan()[0] ?? MODEL_CHAIN[0]).model, fallbackErr);
      }
    }

    if (clientClosed) {
      res.end();
      return;
    }

    // Prefer reporting 503 if primary hit 503 and backup hit quota 429
    const reportErr =
      getStatusCode(primaryError) === 503 && getStatusCode(lastError) === 429
        ? primaryError
        : lastError;
    const formatted = formatGeminiError(reportErr);
    res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
    res.end();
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
