import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dials } from './pages/Dials';
import { RunDetail } from './pages/RunDetail';
import { Sessions } from './pages/Sessions';

type View = { name: 'dials' } | { name: 'run'; runId: string } | { name: 'sessions' };

export function App() {
  const [view, setView] = useState<View>({ name: 'dials' });

  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Evals Console</h1>
        <nav className="flex gap-2">
          <Button
            variant={view.name === 'dials' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setView({ name: 'dials' })}
          >
            Dials
          </Button>
          <Button
            variant={view.name === 'sessions' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setView({ name: 'sessions' })}
          >
            Sessions
          </Button>
        </nav>
      </header>

      <main>
        {view.name === 'dials' && <Dials onOpenRun={(runId) => setView({ name: 'run', runId })} />}
        {view.name === 'run' && <RunDetail runId={view.runId} onBack={() => setView({ name: 'dials' })} />}
        {view.name === 'sessions' && <Sessions />}
      </main>
    </div>
  );
}
