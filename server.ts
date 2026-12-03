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
  const cooled = MODEL_CHAIN.filter(
    (m) => (modelCooldowns.get(m.model) ?? 0) > now
  );
  // Always keep cooled models at the tail as fallback instead of dropping them completely
  return ready.length > 0 ? [...ready, ...cooled] : MODEL_CHAIN;
}

function markModelCooldown(model: string, err: unknown) {
  const status = getStatusCode(err);
  if (status === 429 && isDailyQuotaExhausted(err)) {
    modelCooldowns.set(model, Date.now() + 10 * 60 * 1000);
  } else if (status === 429) {
    modelCooldowns.set(model, Date.now() + 20 * 1000);
  } else if (status === 503) {
    // Brief soft deprioritization so transient 503 doesn't lock out Flash-Lite for a full minute
    modelCooldowns.set(model, Date.now() + 10 * 1000);
  }
}

const HEDGE_DELAY_MS = 1600;
const FIRST_TOKEN_TIMEOUT_MS = 6500;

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
      'Daily free-tier request limit reached for your Gemini API key. You can upgrade to a paid tier or select a billing-enabled key in Settings > Secrets.';
  } else if (status === 503) {
    message =
      'Gemini servers are temporarily overloaded (503 high demand). Please click Process Correction again in a moment.';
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
    const { systemInstruction, contents } = buildCorrectionPrompt(
      text,
      sanitizedInstructions
    );

    let lastError: unknown = null;
    const candidates = getOrderedModels();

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

    type TextStreamIterator = {
      next: () => Promise<IteratorResult<{ text?: string }>>;
      return?: (value?: undefined) => Promise<unknown>;
    };

    interface ReadyStream {
      candidate: ModelAttemptConfig;
      firstPiece: string;
      iterator: TextStreamIterator;
    }

    const activeIterators = new Set<TextStreamIterator>();

    const closeAllExcept = async (keep?: TextStreamIterator) => {
      for (const it of Array.from(activeIterators)) {
        if (it !== keep) {
          activeIterators.delete(it);
          await it.return?.(undefined).catch(() => {});
        }
      }
    };

    const startCandidateFirstToken = async (
      candidate: ModelAttemptConfig,
      timeoutMs: number
    ): Promise<ReadyStream> => {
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
        timeoutMs,
        `${candidate.model} connect`
      );

      const iterator = stream[Symbol.asyncIterator]() as TextStreamIterator;
      activeIterators.add(iterator);

      try {
        while (true) {
          if (clientClosed) {
            throw new Error('Client disconnected');
          }
          const step = await raceWithTimeout(
            iterator.next(),
            timeoutMs,
            `${candidate.model} first token`
          );
          if (step.done) {
            throw new Error('Empty response returned from model.');
          }
          const piece = step.value?.text ?? '';
          if (piece) {
            return { candidate, firstPiece: piece, iterator };
          }
        }
      } catch (err) {
        activeIterators.delete(iterator);
        await iterator.return?.(undefined).catch(() => {});
        throw err;
      }
    };

    const acquireWinnerStream = async (
      candidates: ModelAttemptConfig[]
    ): Promise<ReadyStream> => {
      const [primary, backup] = candidates;
      if (!backup) {
        return startCandidateFirstToken(primary, FIRST_TOKEN_TIMEOUT_MS);
      }

      return new Promise<ReadyStream>((resolve, reject) => {
        let settled = false;
        let lastErr: unknown = null;
        let pending = 1;
        let backupStarted = false;
        let hedgeTimer: ReturnType<typeof setTimeout> | null = null;

        const finishWin = (winner: ReadyStream) => {
          if (settled) {
            activeIterators.delete(winner.iterator);
            winner.iterator.return?.(undefined).catch(() => {});
            return;
          }
          settled = true;
          if (hedgeTimer) clearTimeout(hedgeTimer);
          resolve(winner);
        };

        const handleAttemptFail = (model: string, err: unknown) => {
          lastErr = err;
          pending -= 1;

          if (settled) return;

          if (isAuthError(err)) {
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            reject(err);
            return;
          }

          markModelCooldown(model, err);

          if (!backupStarted && !clientClosed) {
            launchBackup();
            return;
          }

          if (pending <= 0) {
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            reject(lastErr);
          }
        };

        const launchBackup = () => {
          if (backupStarted || settled || clientClosed) return;
          backupStarted = true;
          if (hedgeTimer) {
            clearTimeout(hedgeTimer);
            hedgeTimer = null;
          }
          pending += 1;
          startCandidateFirstToken(backup, FIRST_TOKEN_TIMEOUT_MS)
            .then(finishWin)
            .catch((err) => handleAttemptFail(backup.model, err));
        };

        hedgeTimer = setTimeout(() => {
          launchBackup();
        }, HEDGE_DELAY_MS);

        startCandidateFirstToken(primary, FIRST_TOKEN_TIMEOUT_MS)
          .then(finishWin)
          .catch((err) => handleAttemptFail(primary.model, err));
      });
    };

    const streamWinner = async (winner: ReadyStream): Promise<boolean> => {
      await closeAllExcept(winner.iterator);

      let accumulated = winner.firstPiece;
      res.write(`data: ${JSON.stringify({ chunk: winner.firstPiece })}\n\n`);

      try {
        while (true) {
          if (clientClosed) {
            activeIterators.delete(winner.iterator);
            await winner.iterator.return?.(undefined).catch(() => {});
            res.end();
            return true;
          }
          const step = await winner.iterator.next();
          if (step.done) break;
          const piece = step.value?.text ?? '';
          if (piece) {
            accumulated += piece;
            res.write(`data: ${JSON.stringify({ chunk: piece })}\n\n`);
          }
        }
      } finally {
        activeIterators.delete(winner.iterator);
      }

      const finalText = accumulated.trim();
      if (!finalText) {
        throw new Error('Empty response returned from model.');
      }

      res.write(`data: ${JSON.stringify({ done: true, correctedText: finalText })}\n\n`);
      res.end();
      return true;
    };

    let lastError: unknown = null;
    const ordered = getOrderedModels();

    try {
      const winner = await acquireWinnerStream(ordered);
      await streamWinner(winner);
      return;
    } catch (err) {
      lastError = err;
    }

    // One fast jittered retry if both models failed transiently (e.g. 503 spike / timeout)
    const status = getStatusCode(lastError);
    if (!clientClosed && !isAuthError(lastError) && (status === 503 || status === 504)) {
      await sleep(350 + Math.floor(Math.random() * 250));
      if (!clientClosed) {
        try {
          const retryWinner = await startCandidateFirstToken(
            ordered[0],
            FIRST_TOKEN_TIMEOUT_MS
          );
          await streamWinner(retryWinner);
          return;
        } catch (retryErr) {
          lastError = retryErr;
        }
      }
    }

    await closeAllExcept();

    if (clientClosed) {
      res.end();
      return;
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
