import { useMemo } from 'react';
import { diffWordsWithSpace } from 'diff';

interface DiffViewerProps {
  original: string;
  corrected: string;
}

export function DiffStats(original: string, corrected: string) {
  const parts = diffWordsWithSpace(original, corrected);
  let additions = 0;
  let removals = 0;
  for (const part of parts) {
    const words = part.value.trim().split(/\s+/).filter(Boolean).length;
    if (part.added) additions += words || 1;
    if (part.removed) removals += words || 1;
  }
  return { additions, removals };
}

export function DiffViewer({ original, corrected }: DiffViewerProps) {
  const parts = useMemo(
    () => diffWordsWithSpace(original, corrected),
    [original, corrected]
  );

  return (
    <div className="text-[15.5px] leading-[1.75] text-[#18181B] dark:text-[#F4F4F5] whitespace-pre-wrap break-words font-normal">
      {parts.map((part, idx) => {
        if (part.added) {
          return (
            <ins
              key={idx}
              className="bg-[#ECFDF5] dark:bg-[#064E3B]/55 text-[#065F46] dark:text-[#6EE7B7] underline decoration-[#10B981] decoration-2 underline-offset-4 px-0.5 rounded-[3px] no-underline-skip-ink"
            >
              {part.value}
            </ins>
          );
        }
        if (part.removed) {
          return (
            <del
              key={idx}
              className="bg-[#FEF2F2] dark:bg-[#7F1D1D]/50 text-[#991B1B] dark:text-[#FCA5A5] line-through decoration-[#EF4444] px-0.5 rounded-[3px]"
            >
              {part.value}
            </del>
          );
        }
        return <span key={idx}>{part.value}</span>;
      })}
    </div>
  );
}
