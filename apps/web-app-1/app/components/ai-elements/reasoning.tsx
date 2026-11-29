/**
 * Reasoning — AI Elements' dedicated thinking-token disclosure
 * (https://elements.ai-sdk.dev/components/reasoning), adapted for this
 * app's stack (React 18, Tailwind 3, no shadcn base layer, inline SVGs)
 * like ./task.tsx. Same composition API as the upstream registry
 * component — Reasoning > ReasoningTrigger + ReasoningContent — collapsed
 * by default, expandable per item.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';

const ReasoningOpenContext = createContext<{ open: boolean; toggle: () => void }>({
  open: false,
  toggle: () => {},
});

export function Reasoning({
  children,
  defaultOpen = false,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <ReasoningOpenContext.Provider value={{ open, toggle: () => setOpen((o) => !o) }}>
      <div className="w-full">{children}</div>
    </ReasoningOpenContext.Provider>
  );
}

export function ReasoningTrigger({
  children,
  streaming = false,
}: {
  children?: ReactNode;
  streaming?: boolean;
}) {
  const { open, toggle } = useContext(ReasoningOpenContext);
  return (
    <button
      type="button"
      onClick={toggle}
      className="flex items-center gap-1.5 text-xs italic text-gray-400 hover:text-gray-600"
      aria-expanded={open}
    >
      {/* brain-circuit-ish glyph */}
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 4a3 3 0 00-3 3v1a3 3 0 00-2 5 3 3 0 001 5.8V19a2 2 0 004 0V7a3 3 0 000 0zm0 0a3 3 0 013 3v1a3 3 0 012 5 3 3 0 01-1 5.8V19a2 2 0 01-4 0"
        />
      </svg>
      <span>{children ?? (streaming ? 'Thinking…' : 'Thought process')}</span>
      <svg
        className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );
}

export function ReasoningContent({ children }: { children: ReactNode }) {
  const { open } = useContext(ReasoningOpenContext);
  if (!open) return null;
  return (
    <div className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-neutral-100 bg-neutral-50 p-2 text-xs italic leading-relaxed text-gray-500">
      {children}
    </div>
  );
}
