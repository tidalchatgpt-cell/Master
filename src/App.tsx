import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Eraser,
  FileText,
  Loader2,
  Moon,
  Sparkles,
  Sun,
} from 'lucide-react';
import { DiffStats, DiffViewer } from './components/DiffViewer';
import { HistoryDrawer } from './components/HistoryDrawer';
import { RulesPanel } from './components/RulesPanel';
import {
  CORRECTION_PRESETS,
  DEFAULT_INSTRUCTIONS,
  SAMPLE_DRAFTS,
  type CorrectionHistoryItem,
  type CorrectionInstructions,
} from './types/correction';

const HISTORY_STORAGE_KEY = 'mtc_revision_history_v1';
const THEME_STORAGE_KEY = 'mtc_theme_v1';
const MAX_HISTORY_ITEMS = 25;

type OutputViewMode = 'diff' | 'clean';
type ThemeMode = 'dark' | 'light';

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export default function App() {
  const [inputText, setInputText] = useState('');
  const [correctedText, setCorrectedText] = useState('');
  const [lastProcessedInput, setLastProcessedInput] = useState('');
  const [instructions, setInstructions] = useState<CorrectionInstructions>({
    ...DEFAULT_INSTRUCTIONS,
  });
  const [activePresetId, setActivePresetId] = useState<string>('natural');
  const [viewMode, setViewMode] = useState<OutputViewMode>('clean');
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [isLoading, setIsLoading] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sampleIndex, setSampleIndex] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<CorrectionHistoryItem[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Ignore storage quota errors
    }
  }, [history]);

  useEffect(() => {
    let lastWarm = Date.now();
    fetch('/api/health').catch(() => {});
    const onVisible = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastWarm > 180000
      ) {
        lastWarm = Date.now();
        fetch('/api/health').catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  const inputWords = useMemo(() => countWords(inputText), [inputText]);
  const outputWords = useMemo(
    () => countWords(correctedText),
    [correctedText]
  );

  const diffCounts = useMemo(() => {
    if (!correctedText || !lastProcessedInput) {
      return { additions: 0, removals: 0 };
    }
    return DiffStats(lastProcessedInput, correctedText);
  }, [lastProcessedInput, correctedText]);

  const activePresetLabel = useMemo(() => {
    const found = CORRECTION_PRESETS.find((p) => p.id === activePresetId);
    return found ? found.label : 'Custom Rules';
  }, [activePresetId]);

  const handleSelectPreset = useCallback((presetId: string) => {
    const preset = CORRECTION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setInstructions({ ...preset.instructions });
  }, []);

  const handleChangeInstruction = useCallback(
    <K extends keyof CorrectionInstructions>(
      key: K,
      value: CorrectionInstructions[K]
    ) => {
      setInstructions((prev) => {
        const next = { ...prev, [key]: value };
        const matched = CORRECTION_PRESETS.find(
          (p) => JSON.stringify(p.instructions) === JSON.stringify(next)
        );
        setActivePresetId(matched ? matched.id : 'custom');
        return next;
      });
    },
    []
  );

  const handleResetRules = useCallback(() => {
    setActivePresetId('natural');
    setInstructions({ ...DEFAULT_INSTRUCTIONS });
  }, []);

  const handleProcessCorrection = useCallback(async () => {
    const trimmed = inputText.trim();
    if (!trimmed) return;

    // Abort any in-flight request so re-clicking immediately overrides a stalled call
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    const requestId = ++activeRequestIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setStreamingText('');
    setErrorMsg(null);

    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 60000);

    const runAttempt = async (): Promise<string> => {
      const response = await fetch('/api/correct-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          text: inputText,
          instructions,
        }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(
          typeof data?.error === 'string'
            ? data.error
            : `Request failed with status ${response.status}. Please try again.`
        );
      }

      const contentType = response.headers.get('content-type') ?? '';
      let finalResult = '';

      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let liveText = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (requestId !== activeRequestIdRef.current) {
            await reader.cancel().catch(() => {});
            return '';
          }
          buffer += decoder.decode(value, { stream: true });

          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() ?? '';

          for (const evt of events) {
            const line = evt
              .split(/\r?\n/)
              .find((l) => l.startsWith('data: '));
            if (!line) continue;
            let payload: {
              error?: unknown;
              chunk?: unknown;
              done?: unknown;
              correctedText?: unknown;
            };
            try {
              payload = JSON.parse(line.slice(6).trim());
            } catch {
              continue;
            }
            if (typeof payload.error === 'string') {
              throw new Error(payload.error);
            }
            if (typeof payload.chunk === 'string') {
              liveText += payload.chunk;
              if (requestId === activeRequestIdRef.current) {
                setStreamingText(liveText);
              }
            }
            if (payload.done && typeof payload.correctedText === 'string') {
              finalResult = payload.correctedText.trim();
            }
          }
        }

        if (!finalResult && liveText.trim()) {
          finalResult = liveText.trim();
        }
      } else {
        const data = await response.json().catch(() => ({}));
        finalResult =
          typeof data?.correctedText === 'string'
            ? data.correctedText.trim()
            : '';
      }

      return finalResult;
    };

    try {
      let finalResult = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          finalResult = await runAttempt();
          break;
        } catch (attemptErr) {
          const msg =
            attemptErr instanceof Error ? attemptErr.message : '';
          const isTransient =
            msg.includes('503') ||
            msg.toLowerCase().includes('high demand') ||
            msg.toLowerCase().includes('overloaded') ||
            msg.toLowerCase().includes('timed out');
          const aborted =
            attemptErr instanceof DOMException &&
            attemptErr.name === 'AbortError';

          if (
            attempt === 0 &&
            !aborted &&
            !timedOut &&
            isTransient &&
            requestId === activeRequestIdRef.current
          ) {
            setStreamingText('');
            await new Promise((r) => setTimeout(r, 350));
            continue;
          }
          throw attemptErr;
        }
      }

      if (requestId !== activeRequestIdRef.current) return;

      if (!finalResult) {
        throw new Error('No corrected text was returned.');
      }

      setLastProcessedInput(inputText);
      setCorrectedText(finalResult);
      setStreamingText('');

      const newEntry: CorrectionHistoryItem = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        input: inputText,
        output: finalResult,
        presetLabel: activePresetLabel,
      };
      setHistory((prev) => [newEntry, ...prev].slice(0, MAX_HISTORY_ITEMS));
    } catch (err) {
      if (requestId !== activeRequestIdRef.current) {
        return;
      }
      setStreamingText('');
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (timedOut) {
          setErrorMsg(
            'Request timed out while waiting for the server. Please try again.'
          );
        }
      } else {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Failed to process text. Please try again.'
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (requestId === activeRequestIdRef.current) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsLoading(false);
      }
    }
  }, [inputText, instructions, activePresetLabel]);

  const handleLoadSample = useCallback(() => {
    const sample = SAMPLE_DRAFTS[sampleIndex % SAMPLE_DRAFTS.length];
    setSampleIndex((prev) => (prev + 1) % SAMPLE_DRAFTS.length);
    setInputText(sample.text);
    setCorrectedText('');
    setLastProcessedInput('');
    setErrorMsg(null);
    textareaRef.current?.focus();
  }, [sampleIndex]);

  const handleClear = useCallback(() => {
    setInputText('');
    setCorrectedText('');
    setLastProcessedInput('');
    setErrorMsg(null);
    textareaRef.current?.focus();
  }, []);

  const handleCopy = useCallback(async () => {
    if (!correctedText) return;
    try {
      await navigator.clipboard.writeText(correctedText);
    } catch {
      const el = document.createElement('textarea');
      el.value = correctedText;
      el.setAttribute('readonly', '');
      el.style.position = 'absolute';
      el.style.left = '-9999px';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [correctedText]);

  const handleApplyToDraft = useCallback(() => {
    if (!correctedText) return;
    setInputText(correctedText);
    setCorrectedText('');
    setLastProcessedInput('');
    textareaRef.current?.focus();
  }, [correctedText]);

  const handleRestoreHistory = useCallback((item: CorrectionHistoryItem) => {
    setInputText(item.input);
    setLastProcessedInput(item.input);
    setCorrectedText(item.output);
    setErrorMsg(null);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleProcessCorrection();
      }
    },
    [handleProcessCorrection]
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] dark:bg-[#0D0F12] text-[#18181B] dark:text-[#F4F4F5] transition-colors">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="bg-white dark:bg-[#14171C] border-b border-[#E5E2DA] dark:border-[#272B36]">
        <div className="max-w-[1320px] mx-auto px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <a
            href="#workbench"
            onClick={(e) => {
              e.preventDefault();
              textareaRef.current?.focus();
            }}
            className="font-display text-lg font-semibold tracking-tight text-[#18181B] dark:text-[#F4F4F5] whitespace-nowrap shrink-0"
          >
            Master Text Correction
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#52525B] dark:text-[#A1A1AA]"
          >
            <a
              href="#workbench"
              onClick={(e) => {
                e.preventDefault();
                textareaRef.current?.focus();
              }}
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Workbench
            </a>
            <a
              href="#rules"
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Editorial Rules
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="px-4 py-2 text-[13px] font-medium text-[#18181B] dark:text-[#F4F4F5] bg-[#F3F1EC] dark:bg-[#1D2129] hover:bg-[#EAE7DF] dark:hover:bg-[#262B35] border border-[#E5E2DA] dark:border-[#272B36] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:focus-visible:ring-[#3B82F6]"
            >
              History ({history.length})
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-6 lg:px-10 py-8 space-y-8">
        {/* Editorial Intro */}
        <section className="space-y-1.5">
          <h1 className="font-display text-[clamp(1.75rem,2.8vw,2.35rem)] font-semibold tracking-tight text-[#18181B] dark:text-[#F4F4F5] leading-[1.15] text-balance max-w-2xl">
            Fix spelling, grammar, and punctuation cleanly.
          </h1>
          <p className="text-[15px] text-[#52525B] dark:text-[#A1A1AA] max-w-2xl leading-relaxed">
            Professional text correction that keeps your natural voice,
            contractions, and intent.
          </p>
        </section>

        {/* Dual-Pane Workbench */}
        <section
          id="workbench"
          aria-label="Text correction workbench"
          className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch"
        >
          {/* Left Pane: Input Draft */}
          <div className="bg-white dark:bg-[#14171C] border border-[#E5E2DA] dark:border-[#272B36] rounded-xl flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#E5E2DA] dark:border-[#272B36] flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <label
                  htmlFor="inputText"
                  className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5] whitespace-nowrap shrink-0"
                >
                  Original Draft
                </label>
                <span className="text-xs font-mono tabular-nums text-[#71717A] dark:text-[#A1A1AA] truncate">
                  {inputWords} {inputWords === 1 ? 'word' : 'words'} ·{' '}
                  {inputText.length.toLocaleString()} chars
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {inputText.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F3F1EC] dark:hover:bg-[#1D2129] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Eraser className="w-3.5 h-3.5" aria-hidden="true" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              <textarea
                ref={textareaRef}
                id="inputText"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Paste or type your draft here..."
                className="w-full flex-1 min-h-[340px] lg:min-h-[420px] p-5 bg-transparent text-[15.5px] leading-[1.75] text-[#18181B] dark:text-[#F4F4F5] placeholder:text-[#A1A1AA] dark:placeholder:text-[#52525B] resize-none focus:outline-none"
              />
            </div>

            <div className="px-5 py-3.5 border-t border-[#E5E2DA] dark:border-[#272B36] bg-[#FAF9F6]/60 dark:bg-[#0F1216] rounded-b-xl flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs text-[#71717A] dark:text-[#A1A1AA]">
                <span className="font-medium text-[#52525B] dark:text-[#D4D4D8]">
                  {activePresetLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span className="hidden sm:inline font-mono">⌘ + Enter</span>
              </div>

              <button
                type="button"
                onClick={handleProcessCorrection}
                disabled={!inputText.trim()}
                title={
                  isLoading
                    ? 'Click to cancel the current request and run again'
                    : undefined
                }
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] dark:bg-[#2563EB] hover:bg-[#1E40AF] dark:hover:bg-[#1D4ED8] disabled:bg-[#93C5FD] dark:disabled:bg-[#1E3A8A]/60 dark:disabled:text-[#93C5FD]/60 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:focus-visible:ring-[#3B82F6] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#14171C]"
              >
                {isLoading ? (
                  <>
                    <Loader2
                      className="w-4 h-4 animate-spin"
                      aria-hidden="true"
                    />
                    Correcting · Click to retry
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" aria-hidden="true" />
                    Process Correction
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Right Pane: Corrected Output */}
          <div className="bg-white dark:bg-[#14171C] border border-[#E5E2DA] dark:border-[#272B36] rounded-xl flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#E5E2DA] dark:border-[#272B36] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-sm font-semibold text-[#18181B] dark:text-[#F4F4F5] whitespace-nowrap shrink-0">
                  Corrected Output
                </h2>
                {correctedText && (
                  <span className="text-xs font-mono tabular-nums text-[#71717A] dark:text-[#A1A1AA] truncate">
                    {outputWords} {outputWords === 1 ? 'word' : 'words'} ·{' '}
                    {correctedText.length.toLocaleString()} chars
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div
                  role="tablist"
                  aria-label="Output view mode"
                  className="inline-flex items-center p-0.5 bg-[#F3F1EC] dark:bg-[#1D2129] rounded-lg border border-[#E5E2DA] dark:border-[#272B36]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'clean'}
                    onClick={() => setViewMode('clean')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      viewMode === 'clean'
                        ? 'bg-white dark:bg-[#2A303C] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    Clean
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'diff'}
                    onClick={() => setViewMode('diff')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      viewMode === 'diff'
                        ? 'bg-white dark:bg-[#2A303C] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                        : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                    }`}
                  >
                    Track Changes
                  </button>
                </div>

                {correctedText && (
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] dark:text-[#F4F4F5] bg-white dark:bg-[#1D2129] hover:bg-[#F3F1EC] dark:hover:bg-[#262B35] border border-[#E5E2DA] dark:border-[#272B36] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check
                          className="w-3.5 h-3.5 text-[#065F46] dark:text-[#34D399]"
                          aria-hidden="true"
                        />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 p-5 min-h-[340px] lg:min-h-[420px] flex flex-col">
              {errorMsg ? (
                <div
                  role="alert"
                  className="p-4 rounded-lg bg-[#FEF2F2] dark:bg-[#450A0A]/45 border border-[#FECACA] dark:border-[#991B1B] text-[#991B1B] dark:text-[#FCA5A5] flex items-start gap-3"
                >
                  <AlertCircle
                    className="w-4 h-4 mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <div className="flex-1 space-y-2 text-sm">
                    <p className="font-medium">Correction failed</p>
                    <p className="text-[13px] leading-relaxed">{errorMsg}</p>
                    <button
                      type="button"
                      onClick={handleProcessCorrection}
                      className="text-xs font-semibold underline underline-offset-4 cursor-pointer"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              ) : isLoading ? (
                streamingText ? (
                  <div
                    aria-busy="true"
                    className="text-[15.5px] leading-[1.75] text-[#18181B] dark:text-[#F4F4F5] whitespace-pre-wrap break-words"
                  >
                    {streamingText}
                  </div>
                ) : (
                  <div className="space-y-3.5 pt-1" aria-busy="true">
                    <div className="h-4 bg-[#F3F1EC] dark:bg-[#1D2129] rounded w-11/12 animate-pulse" />
                    <div className="h-4 bg-[#F3F1EC] dark:bg-[#1D2129] rounded w-full animate-pulse" />
                    <div className="h-4 bg-[#F3F1EC] dark:bg-[#1D2129] rounded w-4/5 animate-pulse" />
                    <div className="h-4 bg-[#F3F1EC] dark:bg-[#1D2129] rounded w-9/12 animate-pulse" />
                  </div>
                )
              ) : correctedText ? (
                viewMode === 'diff' ? (
                  <DiffViewer
                    original={lastProcessedInput}
                    corrected={correctedText}
                  />
                ) : (
                  <div className="text-[15.5px] leading-[1.75] text-[#18181B] dark:text-[#F4F4F5] whitespace-pre-wrap break-words">
                    {correctedText}
                  </div>
                )
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 space-y-3">
                  <div className="w-10 h-10 rounded-full bg-[#F3F1EC] dark:bg-[#1D2129] flex items-center justify-center text-[#52525B] dark:text-[#A1A1AA]">
                    <FileText className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1 max-w-sm">
                    <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                      Corrected prose will appear here
                    </p>
                    <p className="text-[13px] text-[#71717A] dark:text-[#A1A1AA] leading-relaxed">
                      Enter your text on the left and run correction to inspect
                      word-level track changes or clean output.
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-[#E5E2DA] dark:border-[#272B36] bg-[#FAF9F6]/60 dark:bg-[#0F1216] rounded-b-xl flex flex-wrap items-center justify-between gap-4 min-h-[54px]">
              {correctedText ? (
                <>
                  <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-[#71717A] dark:text-[#A1A1AA]">
                    <span className="text-[#065F46] dark:text-[#34D399]">
                      +{diffCounts.additions} additions
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#991B1B] dark:text-[#F87171]">
                      -{diffCounts.removals} removals
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleApplyToDraft}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#18181B] dark:text-[#F4F4F5] hover:text-[#1D4ED8] dark:hover:text-[#60A5FA] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowLeftRight
                      className="w-3.5 h-3.5"
                      aria-hidden="true"
                    />
                    Apply to Draft
                  </button>
                </>
              ) : (
                <span className="text-xs text-[#71717A] dark:text-[#A1A1AA]">
                  Ready for proofreading
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Rules Configuration */}
        <RulesPanel
          instructions={instructions}
          activePresetId={activePresetId}
          onSelectPreset={handleSelectPreset}
          onChangeInstruction={handleChangeInstruction}
          onReset={handleResetRules}
        />
      </main>

      <footer className="border-t border-[#E5E2DA] dark:border-[#272B36] bg-white dark:bg-[#14171C] mt-auto">
        <div className="max-w-[1320px] mx-auto px-6 lg:px-10 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-[#71717A] dark:text-[#A1A1AA]">
          <span>Master Text Correction</span>
          <div className="flex flex-wrap items-center gap-3">
            <span>Spelling, grammar, and punctuation workbench</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={handleLoadSample}
              className="hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:underline underline-offset-4 transition-colors whitespace-nowrap cursor-pointer"
            >
              Load sample
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
              }
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="inline-flex items-center gap-1.5 hover:text-[#18181B] dark:hover:text-[#F4F4F5] transition-colors whitespace-nowrap cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-[#FBBF24]" aria-hidden="true" />
                  Light mode
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-[#52525B]" aria-hidden="true" />
                  Dark mode
                </>
              )}
            </button>
          </div>
        </div>
      </footer>

      <HistoryDrawer
        open={historyOpen}
        items={history}
        onClose={() => setHistoryOpen(false)}
        onRestore={handleRestoreHistory}
        onClearAll={() => setHistory([])}
      />
    </div>
  );
}
