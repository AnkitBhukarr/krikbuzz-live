import { useLayoutEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { buildScorecard } from '../../shared/cricket.ts';
import { BallFeed } from './components/BallFeed.tsx';
import { Scoreboard } from './components/Scoreboard.tsx';
import { Scorecard } from './components/Scorecard.tsx';
import type { Connection } from './liveFeed.ts';
import { useLiveFeed } from './useLiveFeed.ts';

const TABS = [
  { id: 'balls', label: 'Ball by ball' },
  { id: 'scorecard', label: 'Scorecard' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

export function App() {
  const { phase, connection, balls, previousResult, retry } = useLiveFeed('demo');
  const innings = useMemo(() => buildScorecard(balls), [balls]);
  const [tab, setTab] = useState<TabId>('balls');

  // A fan who has scrolled down and changes tab should see the top of the new tab, not its middle.
  // On phones the tabs stay stuck to the top of the screen, so the top of a tab is just below them.
  useLayoutEffect(() => {
    const panel = document.getElementById(`panel-${tab}`);
    if (!panel) return;
    const tabsBottom = document.querySelector('.tabs')?.getBoundingClientRect().bottom ?? 0;
    const hidden = tabsBottom - panel.getBoundingClientRect().top;
    if (hidden > 0) window.scrollBy(0, -hidden);
  }, [tab]);

  return (
    <>
      <header className="masthead">
        <h1>
          <img src="/ball.svg" alt="" width="22" height="22" /> Krikbuzz Live
        </h1>
        {phase !== 'error' && (
          <p className="connection" data-state={connection} role="status">
            {CONNECTION_TEXT[connection]}
          </p>
        )}
      </header>

      <main>
        {phase === 'loading' && (
          <div className="skeleton" role="status">
            <span className="visually-hidden">Loading the match</span>
          </div>
        )}
        {phase === 'error' && (
          <section className="notice" role="alert">
            <h2>We can't reach the match</h2>
            <p>Check your internet connection. We'll keep trying in the background.</p>
            {/* Pressing it replaces this notice, so focus would be lost if the next try fails too. */}
            <button type="button" onClick={retry} autoFocus>
              Try now
            </button>
          </section>
        )}
        {phase === 'ready' && balls.length === 0 && (
          <section className="notice">
            <h2>The first ball is coming up</h2>
            <p>The score will appear here as soon as it's bowled.</p>
          </section>
        )}
        {phase === 'ready' && balls.length > 0 && (
          <div className="match">
            <Scoreboard balls={balls} innings={innings} previousResult={previousResult} />
            <Tabs selected={tab} onSelect={setTab} />
            <section
              id="panel-balls"
              className="panel feed"
              role="tabpanel"
              aria-labelledby="heading-balls"
              tabIndex={0}
              data-selected={tab === 'balls'}
            >
              <h2 id="heading-balls" className="visually-hidden">
                Ball by ball
              </h2>
              <BallFeed balls={balls} />
            </section>
            <section
              id="panel-scorecard"
              className="panel card"
              role="tabpanel"
              aria-labelledby="heading-scorecard"
              tabIndex={0}
              data-selected={tab === 'scorecard'}
            >
              <h2 id="heading-scorecard" className="visually-hidden">
                Scorecard
              </h2>
              <Scorecard innings={innings} />
            </section>
          </div>
        )}
      </main>
    </>
  );
}

function Tabs({ selected, onSelect }: { selected: TabId; onSelect: (tab: TabId) => void }) {
  // Arrow keys move between tabs, which is how keyboard and screen-reader users expect tabs to work.
  function onKeyDown(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    const index = TABS.findIndex((tab) => tab.id === selected);
    const next = TABS[(index + step + TABS.length) % TABS.length]!;
    onSelect(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label="Match details" onKeyDown={onKeyDown}>
      {TABS.map((tab) => (
        <button
          key={tab.id}
          id={`tab-${tab.id}`}
          type="button"
          role="tab"
          aria-selected={tab.id === selected}
          aria-controls={`panel-${tab.id}`}
          tabIndex={tab.id === selected ? 0 : -1}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
