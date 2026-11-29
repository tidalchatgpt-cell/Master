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

function getAiClient(): GoogleGenAI | null {
  if (cachedAi) return cachedAi;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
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

function getStatusCode(err: unknown): number {
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: number; code?: number; message?: string };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.code === 'number') return anyErr.code;
    const msg = anyErr.message ?? '';
    if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
    if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) return 429;
    if (msg.includes('503') || msg.includes('UNAVAILABLE')) return 503;
    if (msg.includes('400') || msg.includes('API_KEY_INVALID')) return 400;
    if (msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort')) {
      return 504;
    }
  }
  return 500;
}

function isDailyQuotaExhausted(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('PerDay') ||
    msg.includes('requests per day') ||
    msg.includes('GenerateRequestsPerDay')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ModelAttemptConfig {
  model: string;
  thinkingLevel: ThinkingLevel;
}

const MODEL_CHAIN: ModelAttemptConfig[] = [
  { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
  { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL },
];

async function startServer() {
  const app = express();
  const PORT = 3000;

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

    for (const candidate of MODEL_CHAIN) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model: candidate.model,
            contents: fullPrompt,
            config: {
              systemInstruction: SYSTEM_INSTRUCTION,
              thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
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
          const status = getStatusCode(err);

          // Auth errors won't be fixed by retrying or switching models
          if (status === 400 || status === 403) {
            break;
          }

          // Daily quota exhausted on this model -> move immediately to fallback model
          if (status === 429 && isDailyQuotaExhausted(err)) {
            break;
          }

          // Transient 429/503/504 -> one short retry before moving on
          if (attempt === 0 && (status === 429 || status === 503 || status === 500)) {
            await sleep(500);
            continue;
          }
          break;
        }
      }

      const status = getStatusCode(lastError);
      if (status === 400 || status === 403) {
        break;
      }
    }

    const status = getStatusCode(lastError);
    let message = 'Failed to process text correction. Please try again.';

    if (status === 403 || status === 400) {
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
        'The correction request timed out. Please try again with a shorter passage or retry in a moment.';
    } else if (lastError instanceof Error && lastError.message) {
      message = lastError.message;
    }

    res
      .status(status >= 400 && status < 600 ? status : 500)
      .json({ error: message });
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
