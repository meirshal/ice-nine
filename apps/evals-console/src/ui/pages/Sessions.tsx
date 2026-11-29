import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Streamdown } from 'streamdown';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { CodeBlock, CodeBlockCopyButton } from '@/components/ai-elements/code-block';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '@/components/ai-elements/tool';
import {
  Context,
  ContextCacheUsage,
  ContextContent,
  ContextContentBody,
  ContextContentFooter,
  ContextContentHeader,
  ContextInputUsage,
  ContextOutputUsage,
  ContextTrigger,
} from '@/components/ai-elements/context';
import { ArrowLeftIcon, CheckIcon, PencilIcon, SparklesIcon, XIcon } from 'lucide-react';
import { fetchJson, postJson } from '../client';
import { parseTrace, toJson } from '../lib/messages';
import type { AgentTraceRow, AgentSessionRow, ScoreRow, SessionDetail } from '../types';

/** Assumed window for the context dial — display-only. */
const CONTEXT_WINDOW_TOKENS = 200_000;

function tryParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function RawEnvelopes({ trace }: { trace: AgentTraceRow }) {
  return (
    <details className="group">
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
        Raw envelopes
      </summary>
      <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
        {(['inputMessages', 'outputMessages'] as const).map((key) => (
          <div key={key} className="min-w-0">
            <p className="mb-1 text-xs font-semibold uppercase text-muted-foreground">
              {key === 'inputMessages' ? 'Input' : 'Output'}
            </p>
            <div className="max-h-64 overflow-auto rounded-md">
              <CodeBlock code={toJson(trace[key])} language="json">
                <CodeBlockCopyButton />
              </CodeBlock>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function TraceView({ trace, annotations, sessionId }: { trace: AgentTraceRow; annotations: ScoreRow[]; sessionId: string }) {
  const [editing, setEditing] = useState(false);
  const [correction, setCorrection] = useState('');
  const [decidedBy, setDecidedBy] = useState('console-user');
  const [promoting, setPromoting] = useState(false);
  const [datasetName, setDatasetName] = useState('chat-prod');
  const [status, setStatus] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const parsed = parseTrace(trace.inputMessages, trace.outputMessages);
  const traceAnnotations = annotations.filter((a) => a.targetId === trace.id);

  const annotateMutation = useMutation({
    mutationFn: (action: 'approved' | 'edited' | 'rejected') => {
      let parsedCorrection: unknown;
      if (action === 'edited') {
        parsedCorrection = correction.trim() ? tryParseJson(correction) : trace.outputMessages;
      }
      return postJson(`/api/traces/${trace.id}/annotate`, {
        action,
        ...(action === 'edited' ? { correction: parsedCorrection } : {}),
        decidedBy,
      });
    },
    onSuccess: (_data, action) => {
      setEditing(false);
      setStatus(`${action} recorded`);
      void queryClient.invalidateQueries({ queryKey: ['session', sessionId] });
    },
    onError: (e) => setStatus(`error: ${String(e)}`),
  });

  const promoteMutation = useMutation({
    mutationFn: () =>
      postJson<{ itemId: string; warnings: string[] }>(`/api/traces/${trace.id}/promote`, { datasetName }),
    onSuccess: (result) => {
      const warningText = result.warnings.length > 0 ? ` — warnings: ${result.warnings.join('; ')}` : '';
      setStatus(`promoted to "${datasetName}" as dataset item ${result.itemId}${warningText}`);
      setPromoting(false);
    },
    onError: (e) => setStatus(`error: ${String(e)}`),
  });

  const busy = annotateMutation.isPending || promoteMutation.isPending;
  const annotate = (action: 'approved' | 'edited' | 'rejected') => {
    setStatus(null);
    annotateMutation.mutate(action);
  };
  const promote = () => {
    setStatus(null);
    promoteMutation.mutate();
  };

  return (
    <div className="flex flex-col gap-3 border-b pb-6 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          turn {trace.index} · <span className="font-mono">{trace.turnId}</span> ·{' '}
          {new Date(trace.createdAt).toLocaleString()}
        </span>
        <span className="flex items-center gap-2">
          <Badge variant="outline">{trace.model}</Badge>
          {parsed.usage && (
            <Context
              usedTokens={parsed.usage.totalTokens}
              maxTokens={CONTEXT_WINDOW_TOKENS}
              usage={{
                inputTokens: parsed.usage.inputTokens,
                inputTokenDetails: {
                  noCacheTokens: undefined,
                  cacheReadTokens: parsed.usage.cacheReadTokens,
                  cacheWriteTokens: parsed.usage.cacheWriteTokens,
                },
                outputTokens: parsed.usage.outputTokens,
                outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
                totalTokens: parsed.usage.totalTokens,
              }}
              modelId={trace.model}
            >
              <ContextTrigger />
              <ContextContent>
                <ContextContentHeader />
                <ContextContentBody className="space-y-2">
                  <ContextInputUsage />
                  <ContextOutputUsage />
                  <ContextCacheUsage />
                </ContextContentBody>
                <ContextContentFooter>
                  <span className="text-muted-foreground">Total cost</span>
                  <span>
                    {parsed.usage.costTotalUSD !== undefined
                      ? `$${parsed.usage.costTotalUSD.toFixed(4)}`
                      : '—'}
                  </span>
                </ContextContentFooter>
              </ContextContent>
            </Context>
          )}
        </span>
      </div>

      {parsed.userText && (
        <Message from="user">
          <MessageContent>
            <Streamdown>{parsed.userText}</Streamdown>
          </MessageContent>
        </Message>
      )}

      {parsed.thinkingText && (
        <details>
          <summary className="cursor-pointer text-xs italic text-muted-foreground hover:text-foreground">
            Thinking
          </summary>
          <p className="mt-1 whitespace-pre-wrap border-l-2 pl-3 text-xs italic text-muted-foreground">
            {parsed.thinkingText}
          </p>
        </details>
      )}

      {parsed.toolCalls.map((call) => (
        <Tool key={call.id}>
          <ToolHeader
            type="dynamic-tool"
            toolName={call.name}
            state={call.result ? (call.result.isError ? 'output-error' : 'output-available') : 'input-available'}
          />
          <ToolContent>
            <div className="space-y-2 p-4">
              <ToolInput input={call.args} />
              {call.result && (
                <ToolOutput
                  output={call.result.isError ? undefined : call.result.text}
                  errorText={call.result.isError ? call.result.text : undefined}
                />
              )}
            </div>
          </ToolContent>
        </Tool>
      ))}

      {parsed.assistantText && (
        <Message from="assistant">
          <MessageContent>
            <Streamdown>{parsed.assistantText}</Streamdown>
          </MessageContent>
        </Message>
      )}

      {!parsed.userText && !parsed.assistantText && parsed.toolCalls.length === 0 && (
        <p className="text-xs text-muted-foreground">
          No renderable content in this turn{parsed.stopReason ? ` (stopReason: ${parsed.stopReason})` : ''} — see raw
          envelopes.
        </p>
      )}

      <RawEnvelopes trace={trace} />

      {traceAnnotations.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {traceAnnotations.map((a) => (
            <li key={a.id} className="flex items-center gap-2">
              <Badge variant="secondary">
                {a.name}={a.value}
              </Badge>
              by {a.createdBy} {a.comment ? `— ${a.comment}` : ''}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => annotate('approved')}>
          <CheckIcon className="size-4" /> Approve
        </Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => annotate('rejected')}>
          <XIcon className="size-4" /> Reject
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setEditing((v) => !v)}>
          <PencilIcon className="size-4" /> Edit
        </Button>
        <Button size="sm" disabled={busy} onClick={() => setPromoting((v) => !v)}>
          <SparklesIcon className="size-4" /> Promote
        </Button>
      </div>

      {editing && (
        <div className="flex flex-col gap-2">
          <Textarea
            rows={4}
            placeholder="Corrected output (JSON message array). Leave blank to reuse the recorded output."
            value={correction}
            onChange={(e) => setCorrection(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <Input
              className="max-w-48"
              value={decidedBy}
              onChange={(e) => setDecidedBy(e.target.value)}
              placeholder="decided by"
            />
            <Button size="sm" disabled={busy} onClick={() => annotate('edited')}>
              Submit correction
            </Button>
          </div>
        </div>
      )}

      {promoting && (
        <div className="flex items-center gap-2">
          <Input
            className="max-w-48"
            value={datasetName}
            onChange={(e) => setDatasetName(e.target.value)}
            placeholder="dataset name"
          />
          <Button size="sm" disabled={busy} onClick={promote}>
            Confirm promote
          </Button>
        </div>
      )}

      {status && <p className="text-xs text-muted-foreground">{status}</p>}
    </div>
  );
}

function SessionDetailView({ sessionId, onBack }: { sessionId: string; onBack: () => void }) {
  const { data: session, error } = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => fetchJson<SessionDetail>(`/api/sessions/${sessionId}`),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeftIcon className="size-4" /> Back to Sessions
        </Button>
        <h2 className="truncate text-lg font-semibold">Session {sessionId}</h2>
      </div>
      {error != null && <p className="text-destructive">Failed to load session: {String(error)}</p>}
      {!session && !error && <p className="text-muted-foreground">Loading…</p>}
      {session && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="outline">{session.agentName}</Badge>
            <Badge variant="outline">{session.kind}</Badge>
            <Badge variant="secondary">{session.status}</Badge>
            <span>started {new Date(session.startedAt).toLocaleString()}</span>
          </div>
          <Conversation className="h-[70vh] rounded-lg border" initial="instant">
            <ConversationContent className="gap-6">
              {session.traces.map((trace) => (
                <TraceView key={trace.id} trace={trace} annotations={session.annotations} sessionId={sessionId} />
              ))}
              {session.traces.length === 0 && (
                <p className="text-muted-foreground">No turns recorded for this session.</p>
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>
        </>
      )}
    </div>
  );
}

export function Sessions({ initialSessionId }: { initialSessionId?: string | null }) {
  const [agentFilter, setAgentFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(initialSessionId ?? null);

  const { data, error } = useQuery({
    queryKey: ['sessions', agentFilter],
    queryFn: () => {
      const qs = agentFilter ? `?agent=${encodeURIComponent(agentFilter)}` : '';
      return fetchJson<{ sessions: AgentSessionRow[] }>(`/api/sessions${qs}`);
    },
    // While a new filter's results load, keep showing the previous list
    // instead of flashing the Loading state.
    placeholderData: keepPreviousData,
  });
  const sessions = data?.sessions ?? null;

  if (selected) return <SessionDetailView sessionId={selected} onBack={() => setSelected(null)} />;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Sessions</CardTitle>
          <CardDescription>Archive browsing — every chat/workflow turn recorded to Postgres.</CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            className="max-w-xs"
            placeholder="filter by agent name…"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
          />
        </CardContent>
      </Card>

      {error != null && <p className="text-destructive">Failed to load sessions: {String(error)}</p>}
      {!sessions && !error && <p className="text-muted-foreground">Loading…</p>}

      {sessions && (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Session</TableHead>
                <TableHead>Agent</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last event</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((s) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => setSelected(s.id)}>
                  <TableCell className="font-mono text-xs">{s.id}</TableCell>
                  <TableCell>{s.agentName}</TableCell>
                  <TableCell>{s.kind}</TableCell>
                  <TableCell>{s.status}</TableCell>
                  <TableCell>{new Date(s.lastEventAt).toLocaleString()}</TableCell>
                </TableRow>
              ))}
              {sessions.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                    No sessions recorded yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
