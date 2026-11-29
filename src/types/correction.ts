export type EmojiHandling = 'preserve' | 'remove';

export interface CorrectionInstructions {
  correct_spelling: boolean;
  correct_grammar: boolean;
  correct_punctuation: boolean;
  use_contractions: boolean;
  expand_abbreviations: boolean;
  keep_text_concise: boolean;
  convert_slang_to_standard_english: boolean;
  preserve_tone: boolean;
  normalize_capitalization: boolean;
  avoid_overpolishing: boolean;
  emoji_handling: EmojiHandling;
}

export const DEFAULT_INSTRUCTIONS: CorrectionInstructions = {
  correct_spelling: true,
  correct_grammar: true,
  correct_punctuation: true,
  use_contractions: true,
  expand_abbreviations: false,
  keep_text_concise: true,
  convert_slang_to_standard_english: false,
  preserve_tone: true,
  normalize_capitalization: true,
  avoid_overpolishing: true,
  emoji_handling: 'preserve',
};

export interface CorrectionPreset {
  id: string;
  label: string;
  description: string;
  instructions: CorrectionInstructions;
}

export const CORRECTION_PRESETS: CorrectionPreset[] = [
  {
    id: 'natural',
    label: 'Natural Polish',
    description: 'Fixes errors while keeping your voice, contractions, and emojis intact.',
    instructions: { ...DEFAULT_INSTRUCTIONS },
  },
  {
    id: 'formal',
    label: 'Formal Editorial',
    description: 'Expands contractions and abbreviations, standardizes slang, removes emojis.',
    instructions: {
      correct_spelling: true,
      correct_grammar: true,
      correct_punctuation: true,
      use_contractions: false,
      expand_abbreviations: true,
      keep_text_concise: true,
      convert_slang_to_standard_english: true,
      preserve_tone: false,
      normalize_capitalization: true,
      avoid_overpolishing: false,
      emoji_handling: 'remove',
    },
  },
  {
    id: 'light',
    label: 'Light Proofread',
    description: 'Strictly fixes spelling, grammar, punctuation, and capitalization only.',
    instructions: {
      correct_spelling: true,
      correct_grammar: true,
      correct_punctuation: true,
      use_contractions: true,
      expand_abbreviations: false,
      keep_text_concise: false,
      convert_slang_to_standard_english: false,
      preserve_tone: true,
      normalize_capitalization: true,
      avoid_overpolishing: true,
      emoji_handling: 'preserve',
    },
  },
];

export interface CorrectionHistoryItem {
  id: string;
  timestamp: number;
  input: string;
  output: string;
  presetLabel: string;
}

export interface SampleDraft {
  id: string;
  label: string;
  text: string;
}

export const SAMPLE_DRAFTS: SampleDraft[] = [
  {
    id: 'client-email',
    label: 'Client Update',
    text: `hey team, just wanted to follow up on the q3 product launch timeline!! we've ran into a few minor bugs with the checkout flow, however our engineers is already working on a fix. btw we still plan to ship next tuesday as long as QA sign off on Friday 👍 let me know if theres any questions or blockers on ur end.`,
  },
  {
    id: 'product-note',
    label: 'Release Note',
    text: `In this release we made the search bar alot faster and fixed an issue where filters wasnt resetting properly when switching tabs. Users can now export their monthly reports in CSV format, which have been one of our most requested features since january. please reach out to support if you notice anything unexpected!`,
  },
  {
    id: 'essay-excerpt',
    label: 'Editorial Paragraph',
    text: `Good writing is rarely about using the most complicated words available, instead its about clarity and rhythm. When an editor removes unnecessary clutter from a sentence the core argument becomes immediately visible to the reader. Even small adjustments to punctuation can dramatically shift how naturally a paragraph reads aloud.`,
  },
];
