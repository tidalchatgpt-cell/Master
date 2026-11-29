import { Clock, Trash2, X, ArrowUpRight } from 'lucide-react';
import type { CorrectionHistoryItem } from '../types/correction';

interface HistoryDrawerProps {
  open: boolean;
  items: CorrectionHistoryItem[];
  onClose: () => void;
  onRestore: (item: CorrectionHistoryItem) => void;
  onClearAll: () => void;
}

function formatTime(ts: number): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  }).format(new Date(ts));
}

export function HistoryDrawer({
  open,
  items,
  onClose,
  onRestore,
  onClearAll,
}: HistoryDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-drawer-title"
    >
      <div
        className="fixed inset-0 bg-black/25 dark:bg-black/60 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="relative z-10 w-full max-w-md bg-[#FAF9F6] dark:bg-[#0D0F12] border-l border-[#E5E2DA] dark:border-[#272B36] h-full flex flex-col shadow-xl">
        <div className="px-6 py-4 bg-white dark:bg-[#14171C] border-b border-[#E5E2DA] dark:border-[#272B36] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Clock className="w-4 h-4 text-[#52525B] dark:text-[#A1A1AA]" aria-hidden="true" />
            <h2
              id="history-drawer-title"
              className="text-base font-semibold text-[#18181B] dark:text-[#F4F4F5]"
            >
              Revision History
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {items.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] dark:hover:bg-[#7F1D1D]/40 rounded-md transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Clear all
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close history"
              className="p-1.5 text-[#52525B] dark:text-[#A1A1AA] hover:text-[#18181B] dark:hover:text-[#F4F4F5] hover:bg-[#F3F1EC] dark:hover:bg-[#1D2129] rounded-md transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {items.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <p className="text-sm font-medium text-[#18181B] dark:text-[#F4F4F5]">
                No revisions saved yet
              </p>
              <p className="text-[13px] text-[#71717A] dark:text-[#A1A1AA] max-w-xs mx-auto leading-relaxed">
                Completed text corrections appear here so you can compare or
                restore previous drafts.
              </p>
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                className="bg-white dark:bg-[#14171C] border border-[#E5E2DA] dark:border-[#272B36] rounded-xl p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-3 text-xs text-[#71717A] dark:text-[#A1A1AA]">
                  <div className="flex items-center gap-2 font-mono tabular-nums truncate">
                    <span>{formatTime(item.timestamp)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.presetLabel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onRestore(item);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] dark:text-[#60A5FA] hover:text-[#1E40AF] dark:hover:text-[#93C5FD] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Restore
                    <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                <p className="text-[13.5px] text-[#18181B] dark:text-[#E4E4E7] leading-relaxed line-clamp-3">
                  {item.output}
                </p>
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
