import { useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import {
  CORRECTION_PRESETS,
  DEFAULT_INSTRUCTIONS,
  type CorrectionInstructions,
} from '../types/correction';

interface RulesPanelProps {
  instructions: CorrectionInstructions;
  activePresetId: string;
  onSelectPreset: (presetId: string) => void;
  onChangeInstruction: <K extends keyof CorrectionInstructions>(
    key: K,
    value: CorrectionInstructions[K]
  ) => void;
  onReset: () => void;
}

interface ToggleItem {
  key: Exclude<keyof CorrectionInstructions, 'emoji_handling'>;
  label: string;
  hint: string;
}

const STYLE_RULES: ToggleItem[] = [
  {
    key: 'preserve_tone',
    label: 'Preserve original tone',
    hint: 'Keep your intended voice and warmth',
  },
  {
    key: 'avoid_overpolishing',
    label: 'Avoid over-polishing',
    hint: 'Make minimal necessary edits only',
  },
  {
    key: 'keep_text_concise',
    label: 'Keep text concise',
    hint: 'Trim redundant phrasing cleanly',
  },
  {
    key: 'use_contractions',
    label: 'Use contractions',
    hint: "Prefer natural forms like \"we've\" or \"it's\"",
  },
];

const CONVENTION_RULES: ToggleItem[] = [
  {
    key: 'expand_abbreviations',
    label: 'Expand abbreviations',
    hint: 'Spell out shorthand like "btw" or "ur"',
  },
  {
    key: 'convert_slang_to_standard_english',
    label: 'Standardize slang',
    hint: 'Replace casual slang with standard phrasing',
  },
];

export function RulesPanel({
  instructions,
  activePresetId,
  onSelectPreset,
  onChangeInstruction,
  onReset,
}: RulesPanelProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isDefault =
    JSON.stringify(instructions) === JSON.stringify(DEFAULT_INSTRUCTIONS);

  return (
    <section
      id="rules"
      aria-labelledby="rules-heading"
      className="bg-white dark:bg-[#14171C] border border-[#E5E2DA] dark:border-[#272B36] rounded-xl"
    >
      <div className="px-6 py-4 border-b border-[#E5E2DA] dark:border-[#272B36] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2
            id="rules-heading"
            className="text-base font-semibold text-[#18181B] dark:text-[#F4F4F5]"
          >
            Editorial Correction Rules
          </h2>
          <p className="text-[13px] text-[#71717A] dark:text-[#A1A1AA] mt-0.5">
            Choose a preset, adjust conventions, or expand voice options.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Correction presets"
            className="inline-flex items-center p-1 bg-[#F3F1EC] dark:bg-[#1D2129] rounded-lg border border-[#E5E2DA] dark:border-[#272B36]"
          >
            {CORRECTION_PRESETS.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectPreset(preset.id)}
                  className={`px-3 py-1.5 text-[12.5px] font-medium rounded-md transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:focus-visible:ring-[#3B82F6] ${
                    active
                      ? 'bg-white dark:bg-[#2A303C] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                      : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {!isDefault && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset defaults
            </button>
          )}

          <button
            type="button"
            aria-expanded={isExpanded}
            aria-controls="voice-rules-details"
            onClick={() => setIsExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#18181B] dark:text-[#F4F4F5] bg-[#F3F1EC] dark:bg-[#1D2129] hover:bg-[#EAE7DF] dark:hover:bg-[#262B35] border border-[#E5E2DA] dark:border-[#272B36] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:focus-visible:ring-[#3B82F6]"
          >
            Voice &amp; Conciseness
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Quick-access Conventions bar (always visible) */}
      <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-6">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          {CONVENTION_RULES.map((item) => {
            const checked = instructions[item.key];
            return (
              <label
                key={item.key}
                className="flex items-start gap-2.5 cursor-pointer group select-none"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) =>
                    onChangeInstruction(item.key, e.target.checked)
                  }
                  className="mt-0.5 h-4 w-4 rounded border-[#D4D0C7] dark:border-[#3F4451] text-[#1D4ED8] dark:text-[#3B82F6] focus:ring-2 focus:ring-[#1D4ED8]/30 focus:ring-offset-0 cursor-pointer accent-[#1D4ED8] dark:accent-[#3B82F6]"
                />
                <span className="leading-snug">
                  <span className="block text-[13.5px] font-medium text-[#18181B] dark:text-[#F4F4F5] group-hover:text-[#1D4ED8] dark:group-hover:text-[#60A5FA] transition-colors">
                    {item.label}
                  </span>
                  <span className="block text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                    {item.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-[13px] font-medium text-[#52525B] dark:text-[#A1A1AA] whitespace-nowrap">
            Emoji handling
          </span>
          <div className="inline-flex items-center p-1 bg-[#F3F1EC] dark:bg-[#1D2129] rounded-lg border border-[#E5E2DA] dark:border-[#272B36]">
            <button
              type="button"
              onClick={() => onChangeInstruction('emoji_handling', 'preserve')}
              className={`px-3 py-1 text-[12.5px] font-medium rounded-md transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                instructions.emoji_handling === 'preserve'
                  ? 'bg-white dark:bg-[#2A303C] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              Preserve
            </button>
            <button
              type="button"
              onClick={() => onChangeInstruction('emoji_handling', 'remove')}
              className={`px-3 py-1 text-[12.5px] font-medium rounded-md transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                instructions.emoji_handling === 'remove'
                  ? 'bg-white dark:bg-[#2A303C] text-[#18181B] dark:text-[#F4F4F5] shadow-xs'
                  : 'text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5]'
              }`}
            >
              Remove
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible Voice & Conciseness options */}
      {isExpanded && (
        <div
          id="voice-rules-details"
          className="px-6 py-5 border-t border-[#E5E2DA] dark:border-[#272B36] bg-[#FAF9F6]/50 dark:bg-[#0F1216] rounded-b-xl"
        >
          <h3 className="text-[13px] font-semibold text-[#52525B] dark:text-[#A1A1AA] tracking-tight mb-3.5">
            Voice &amp; Conciseness
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {STYLE_RULES.map((item) => {
              const checked = instructions[item.key];
              return (
                <label
                  key={item.key}
                  className="flex items-start gap-2.5 cursor-pointer group select-none"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      onChangeInstruction(item.key, e.target.checked)
                    }
                    className="mt-0.5 h-4 w-4 rounded border-[#D4D0C7] dark:border-[#3F4451] text-[#1D4ED8] dark:text-[#3B82F6] focus:ring-2 focus:ring-[#1D4ED8]/30 focus:ring-offset-0 cursor-pointer accent-[#1D4ED8] dark:accent-[#3B82F6]"
                  />
                  <span className="leading-snug">
                    <span className="block text-[13.5px] font-medium text-[#18181B] dark:text-[#F4F4F5] group-hover:text-[#1D4ED8] dark:group-hover:text-[#60A5FA] transition-colors">
                      {item.label}
                    </span>
                    <span className="block text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                      {item.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
