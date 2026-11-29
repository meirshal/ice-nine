/**
 * Task + Loader — AI Elements-style agent-progress primitives
 * (https://elements.ai-sdk.dev/components/task), adapted for this app's
 * stack: React 18, Tailwind 3, no shadcn base layer, no icon dependency
 * (inline SVGs). Same composition API as the upstream registry component —
 * Task > TaskTrigger + TaskContent > TaskItem — so a future move to the
 * real registry is a drop-in.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';

const TaskOpenContext = createContext<{ open: boolean; toggle: () => void }>({
  open: true,
  toggle: () => {},
});

export function Loader({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`inline-block h-4 w-4 animate-spin text-blue-600 ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      aria-label="loading"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export function TaskStatusIcon({ status }: { status: 'running' | 'completed' | 'error' }) {
  if (status === 'running') return <Loader />;
  if (status === 'completed') {
    return (
      <svg className="h-4 w-4 text-green-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-label="completed">
        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
      </svg>
    );
  }
  return (
    <svg className="h-4 w-4 text-red-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-label="error">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function Task({ children, defaultOpen = true }: { children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <TaskOpenContext.Provider value={{ open, toggle: () => setOpen((o) => !o) }}>
      <div className="rounded-lg border border-neutral-200 bg-white">{children}</div>
    </TaskOpenContext.Provider>
  );
}

export function TaskTrigger({ children }: { children: ReactNode }) {
  const { open, toggle } = useContext(TaskOpenContext);
  return (
    <button
      type="button"
      onClick={toggle}
      className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium"
      aria-expanded={open}
    >
      <svg
        className={`h-3 w-3 shrink-0 text-neutral-400 transition-transform ${open ? 'rotate-90' : ''}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      </svg>
      {children}
    </button>
  );
}

export function TaskContent({ children }: { children: ReactNode }) {
  const { open } = useContext(TaskOpenContext);
  if (!open) return null;
  return (
    <div className="max-h-72 space-y-1 overflow-y-auto border-t border-neutral-100 px-4 py-3">
      {children}
    </div>
  );
}

export function TaskItem({ children }: { children: ReactNode }) {
  return <div className="flex items-start gap-2 text-xs text-neutral-600">{children}</div>;
}
