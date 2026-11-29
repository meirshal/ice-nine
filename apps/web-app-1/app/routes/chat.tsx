import { useEffect, useRef, useState } from 'react';
import { useLoaderData, type LoaderFunctionArgs } from 'react-router';
import {
  createFlueClient,
  type AgentSocket,
  type AttachedAgentEvent,
} from '@flue/sdk';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@ice-nine/design-system';
import { requireAccess } from '../lib/auth.server';
import { parseAskUserQuestions, type AskQuestion } from '../lib/agent-events';

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env;
  const identity = await requireAccess(request, env); // any authenticated user
  const url = new URL(request.url);
  // The conversationId is used as the Flue agent *instanceId*, which travels in
  // the WebSocket URL path. It MUST be URL-safe ([A-Za-z0-9_-]): characters like
  // ':' get percent-encoded in the path, and the agents SDK echoes the encoded
  // form back as `instanceId`, which then fails Flue's client-side
  // `instanceId === id` readiness check ("Flue WebSocket received an invalid
  // protocol message"). So sanitize both parts and use an underscore separator.
  const safe = (s: string) => s.replace(/[^a-z0-9]/gi, '_');
  const slug = safe(url.searchParams.get('conversation') ?? 'main');
  // Bind the conversation to the authenticated principal. agent-1's
  // chat gate verifies the CF Access JWT and requires the instance id's
  // principal component to equal `principalKeyFromSub(sub)`, so we MUST derive
  // it from `identity.sub` (the stable CF Access subject) — NOT the email,
  // which is spoofable relative to the verified `sub` and can be absent. Keep
  // this in lockstep with `apps/agent-1/src/lib/access.ts#principalKeyFromSub`.
  const rawSub = (identity.sub ?? '').trim();
  const principalKey = rawSub === '' ? 'anonymous' : safe(rawSub);
  const conversationId = `${principalKey}__${slug}`;
  return { conversationId, email: identity.email ?? null };
}

interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function AskUserQuestionPanel({
  questions,
  onAnswer,
}: {
  questions: AskQuestion[];
  onAnswer: (answers: Record<string, string>) => void;
}) {
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const submit = () => {
    const final: Record<string, string> = {};
    for (const q of questions) {
      const chosen = picks[q.question] ?? [];
      const otherText = other[q.question]?.trim();
      if (otherText) final[q.question] = otherText;
      else if (chosen.length > 0) final[q.question] = chosen.join(', ');
      else return; // not all questions answered yet
    }
    onAnswer(final);
  };

  return (
    <div
      style={{
        padding: 12,
        border: '1px solid #ccc',
        borderRadius: 6,
        marginTop: 12,
      }}
    >
      {questions.map((q) => (
        <div key={q.question} style={{ marginBottom: 12 }}>
          <p style={{ fontWeight: 600 }}>{q.question}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {q.options.map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() =>
                  setPicks((cur) => ({
                    ...cur,
                    [q.question]: q.multiSelect
                      ? (cur[q.question] ?? []).includes(opt.label)
                        ? (cur[q.question] ?? []).filter((l) => l !== opt.label)
                        : [...(cur[q.question] ?? []), opt.label]
                      : [opt.label],
                  }))
                }
                style={{
                  textAlign: 'left',
                  padding: 8,
                  background: (picks[q.question] ?? []).includes(opt.label)
                    ? '#eef'
                    : 'white',
                  border: '1px solid #ddd',
                  borderRadius: 4,
                }}
              >
                <strong>{opt.label}</strong> — {opt.description}
              </button>
            ))}
            <input
              type="text"
              placeholder="Other (type your own answer)…"
              value={other[q.question] ?? ''}
              onChange={(e) =>
                setOther({ ...other, [q.question]: e.target.value })
              }
              style={{ padding: 6, marginTop: 4 }}
            />
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={submit}
        style={{ padding: '8px 16px', marginTop: 8 }}
      >
        Submit
      </button>
    </div>
  );
}

/**
 * Extracts plain text from a Flue prompt result. In 0.9.x the terminal `result`
 * from `AgentSocket.prompt` is the agent's runtime-emitted final value — for
 * chat agents this is typically the assistant `LlmMessage`. We accept a few
 * shapes defensively and fall back to JSON for unknown ones.
 */
function extractResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    if (typeof r.text === 'string') return r.text;
    if (Array.isArray(r.content)) {
      const parts = r.content
        .map((p) => {
          if (p && typeof p === 'object' && 'text' in p) {
            const t = (p as { text?: unknown }).text;
            return typeof t === 'string' ? t : '';
          }
          return '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join('');
    }
  }
  return JSON.stringify(result);
}

export default function AgentRoute() {
  const { conversationId, email } = useLoaderData<typeof loader>();
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [pendingQuestions, setPendingQuestions] = useState<
    AskQuestion[] | null
  >(null);
  const chatRef = useRef<AgentSocket | null>(null);
  const counterRef = useRef(0);
  const assistantIdRef = useRef<string | null>(null);

  useEffect(() => {
    // Flue is mounted at `/agent` inside the agent-1 worker; web-app-1's
    // /agent proxy preserves the prefix. The SDK appends its own route paths
    // (e.g. `/agents/chat/<id>`), so the resulting URL is
    // `/agent/agents/chat/<id>` — which is what the worker expects.
    const client = createFlueClient({
      baseUrl: `${window.location.origin}/agent`,
    });
    const chat = client.agents.connect('chat', conversationId);
    chatRef.current = chat;

    // Stream tokens into the in-progress assistant message via text_delta
    // events. Falls back to the terminal `prompt()` result otherwise.
    //
    // Also intercept `tool_start` events for `AskUserQuestion`: instead of
    // letting the tool's JSON echo through as plain text, we render a
    // structured option panel and route the user's selection back as a
    // normal user message (see `submitAnswers` below). The tool itself just
    // echoes the questions to the LLM, which then stops and waits for our
    // follow-up message.
    const unsubscribe = chat.onEvent((event: AttachedAgentEvent) => {
      if (event.type === 'text_delta' && typeof event.text === 'string') {
        const id = assistantIdRef.current;
        if (!id) return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === id ? { ...m, text: m.text + event.text } : m,
          ),
        );
        return;
      }
      const questions = parseAskUserQuestions(event);
      if (questions) {
        setPendingQuestions(questions);
      }
    });

    return () => {
      unsubscribe();
      chat.close();
      chatRef.current = null;
    };
  }, [conversationId]);

  async function sendPrompt(text: string) {
    const chat = chatRef.current;
    if (!text || !chat) return;

    counterRef.current += 1;
    const userId = `u-${counterRef.current}`;
    counterRef.current += 1;
    const assistantId = `a-${counterRef.current}`;

    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text },
      { id: assistantId, role: 'assistant', text: '' },
    ]);
    assistantIdRef.current = assistantId;
    setIsBusy(true);

    try {
      await chat.ready;
      const { result } = await chat.prompt(text, { session: 'main' });
      // If no text_delta events arrived (e.g. provider doesn't stream), fall
      // back to the terminal result to populate the assistant bubble.
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== assistantId) return m;
          if (m.text.length > 0) return m;
          return { ...m, text: extractResultText(result) };
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, text: `Error: ${message}` } : m,
        ),
      );
    } finally {
      assistantIdRef.current = null;
      setIsBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;
    setInput('');
    await sendPrompt(text);
  }

  function submitAnswers(answers: Record<string, string>) {
    setPendingQuestions(null);
    const text = Object.entries(answers)
      .map(([q, a]) => `Q: ${q}\nA: ${a}`)
      .join('\n\n');
    void sendPrompt(text);
  }

  return (
    <main className="mx-auto max-w-2xl py-8 px-4">
      <h1 className="mb-2 text-2xl font-bold">Agent One</h1>
      <p className="mb-6 text-sm text-neutral-500">
        Conversation: {conversationId}
        {email ? ` (${email})` : null}
      </p>

      <Card className="mb-4 max-h-[60vh] overflow-y-auto">
        <CardHeader>
          <CardTitle>Conversation</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {messages.length === 0 && (
            <p className="text-neutral-400">Say hello...</p>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              className={
                m.role === 'user' ? 'text-blue-600' : 'text-neutral-800'
              }
            >
              <strong className="capitalize">{m.role}:</strong>{' '}
              <span className="whitespace-pre-wrap">{m.text}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      {pendingQuestions ? (
        <AskUserQuestionPanel
          questions={pendingQuestions}
          onAnswer={submitAnswers}
        />
      ) : null}

      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask the agent..."
          className="flex-1 rounded border px-3 py-2"
          disabled={isBusy}
        />
        <Button type="submit" disabled={isBusy || !input.trim()}>
          {isBusy ? '...' : 'Send'}
        </Button>
      </form>
    </main>
  );
}
