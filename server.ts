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

const SYSTEM_INSTRUCTION =
  'You are a master text correction assistant. Respond ONLY with the corrected text.';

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
      timeout: 12000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedAi;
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

const modelCooldowns = new Map<string, number>();

function getOrderedModels(): ModelAttemptConfig[] {
  const now = Date.now();
  const ready = MODEL_CHAIN.filter(
    (m) => (modelCooldowns.get(m.model) ?? 0) <= now
  );
  if (ready.length > 0) return ready;
  // If all models are in cooldown, try them in default order anyway
  return MODEL_CHAIN;
}

function markModelCooldown(model: string, err: unknown) {
  const status = getStatusCode(err);
  if (status === 429 && isDailyQuotaExhausted(err)) {
    modelCooldowns.set(model, Date.now() + 10 * 60 * 1000);
  } else if (status === 503 || status === 429) {
    modelCooldowns.set(model, Date.now() + 60 * 1000);
  }
}

const FIRST_TOKEN_TIMEOUT_MS = 4500;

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
      'Daily free-tier request limit reached for your Gemini API key. You can upgrade to a paid tier or select a billing-enabled key in Settings > Secrets.';
  } else if (status === 503) {
    message =
      'The Gemini model is experiencing temporary high demand. Please try again in a few moments.';
  } else if (status === 504) {
    message =
      'The correction request timed out. Please try again in a moment.';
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
    const fullPrompt = JSON.stringify({
      task: 'master_text_correction',
      instructions: sanitizedInstructions,
      input: text,
      output_format: 'corrected_text_only',
    });

    let lastError: unknown = null;
    const candidates = getOrderedModels();

    for (const candidate of candidates) {
      try {
        const response = await ai.models.generateContent({
          model: candidate.model,
          contents: fullPrompt,
          config: {
            systemInstruction: SYSTEM_INSTRUCTION,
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
        if (isAuthError(err)) {
          break;
        }
        markModelCooldown(candidate.model, err);
      }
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
    const fullPrompt = JSON.stringify({
      task: 'master_text_correction',
      instructions: sanitizedInstructions,
      input: text,
      output_format: 'corrected_text_only',
    });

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

    let lastError: unknown = null;
    const ordered = getOrderedModels();
    // Retry the primary fast model once immediately if it stalls before first token
    const candidates: ModelAttemptConfig[] =
      ordered.length > 0 ? [ordered[0], ...ordered] : MODEL_CHAIN;

    for (const candidate of candidates) {
      if (clientClosed) {
        res.end();
        return;
      }

      let hasStreamed = false;
      let iterator: AsyncIterator<{ text?: string }> | null = null;
      try {
        const stream = await raceWithTimeout(
          ai.models.generateContentStream({
            model: candidate.model,
            contents: fullPrompt,
            config: {
              systemInstruction: SYSTEM_INSTRUCTION,
              ...(candidate.thinkingLevel
                ? { thinkingConfig: { thinkingLevel: candidate.thinkingLevel } }
                : {}),
            },
          }),
          FIRST_TOKEN_TIMEOUT_MS,
          `${candidate.model} connect`
        );

        iterator = stream[Symbol.asyncIterator]();
        let accumulated = '';

        while (true) {
          if (clientClosed) {
            await iterator.return?.().catch(() => {});
            res.end();
            return;
          }

          const nextPromise = iterator.next();
          const step = hasStreamed
            ? await nextPromise
            : await raceWithTimeout(
                nextPromise,
                FIRST_TOKEN_TIMEOUT_MS,
                `${candidate.model} first token`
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

        res.write(`data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`);
        res.end();
        return;
      } catch (err) {
        if (iterator) {
          await iterator.return?.().catch(() => {});
        }
        lastError = err;
        if (clientClosed) {
          res.end();
          return;
        }
        if (hasStreamed || isAuthError(err)) {
          break;
        }
        markModelCooldown(candidate.model, err);
      }
    }

    const formatted = formatGeminiError(lastError);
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
