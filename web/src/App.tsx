import { useLayoutEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { buildScorecard } from '../../shared/cricket.ts';
import { call, useSession } from './api.ts';
import { Ask } from './components/Ask.tsx';
import { BallFeed } from './components/BallFeed.tsx';
import { Chat } from './components/Chat.tsx';
import { Predict } from './components/Predict.tsx';
import { Scoreboard } from './components/Scoreboard.tsx';
import { Scorecard } from './components/Scorecard.tsx';
import { SignIn } from './components/SignIn.tsx';
import { Summaries } from './components/Summaries.tsx';
import { summariesFor } from './extras.ts';
import type { Connection } from './liveFeed.ts';
import { useLiveFeed } from './useLiveFeed.ts';

const TABS = [
  { id: 'balls', label: 'Balls' },
  { id: 'scorecard', label: 'Card' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

export function App() {
  const { phase, connection, balls, previousResult, savedAt, extras, addExtra, retry } = useLiveFeed('demo');
  const { session, setSession } = useSession();
  const innings = useMemo(() => buildScorecard(balls), [balls]);
  const [tab, setTab] = useState<TabId>('balls');
  const [signingIn, setSigningIn] = useState(false);
  const summaries = summariesFor(extras.summaries, balls.at(-1)?.loop ?? 0);

  // A fan who has scrolled down and changes tab should see the top of the new tab, not its middle.
  // On phones the tabs stay stuck to the top of the screen, so the top of a tab is just below them.
  useLayoutEffect(() => {
    const panel = document.getElementById(`panel-${tab}`);
    if (!panel) return;
    const tabsBottom = document.querySelector('.tabs')?.getBoundingClientRect().bottom ?? 0;
    const hidden = tabsBottom - panel.getBoundingClientRect().top;
    if (hidden > 0) window.scrollBy(0, -hidden);
  }, [tab]);

  const signIn = () => setSigningIn(true);
  const signedOut = () => {
    setSession(null);
    setSigningIn(true);
  };

  return (
    <>
      <header className="masthead">
        <h1>
          <img src="/ball.svg" alt="" width="22" height="22" /> Krikbuzz Live
        </h1>
        <div className="masthead-end">
          {phase !== 'error' && (
            <p className="connection" data-state={connection} role="status">
              {CONNECTION_TEXT[connection]}
            </p>
          )}
          {session ? (
            <>
              {session.user.role === 'admin' && (
                <button type="button" onClick={() => void call('/api/matches/demo/simulate', { method: 'POST', token: session.token, body: { balls: 6 } })}>
                  Bowl 6 balls
                </button>
              )}
              <span className="who" title={session.user.name}>
                {session.user.name}
              </span>
              <button type="button" onClick={() => setSession(null)}>
                Log out
              </button>
            </>
          ) : (
            <button type="button" onClick={signIn}>
              Log in
            </button>
          )}
        </div>
      </header>
      <SignIn
        open={signingIn}
        onClose={() => setSigningIn(false)}
        onSignedIn={(next) => {
          setSession(next);
          setSigningIn(false);
        }}
      />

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
        {phase === 'ready' && savedAt !== null && (
          <p className="offline-note" role="status">
            You're offline. This is the match as it was at {new Date(savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })},
            saved on this device. It updates by itself when the connection is back.
          </p>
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
            <Panel id="balls" title="Ball by ball" className="feed" selected={tab}>
              <BallFeed balls={balls} lines={extras.lines} />
            </Panel>
            <Panel id="predict" title="Predictions" className="play" selected={tab} showTitle>
              <Predict
                balls={balls}
                leaders={extras.leaders}
                joined={extras.joined}
                connection={connection}
                session={session}
                onSignIn={signIn}
                onSignedOut={signedOut}
              />
            </Panel>
            <Panel id="chat" title="Chat" className="chat-panel" selected={tab} showTitle>
              <Chat
                messages={extras.chat}
                joined={extras.joined}
                connection={connection}
                shown={tab === 'chat'}
                session={session}
                onSignIn={signIn}
                onSignedOut={signedOut}
                onSent={(message) => addExtra({ type: 'chat', ...message })}
              />
            </Panel>
            <Panel id="ask" title="Ask the match" className="ask-panel" selected={tab} showTitle>
              <Ask session={session} />
            </Panel>
            <Panel id="scorecard" title="Scorecard" className="card" selected={tab}>
              <Summaries summaries={summaries.summaries} lastMatch={summaries.lastMatch} />
              <Scorecard innings={innings} />
            </Panel>
          </div>
        )}
      </main>
    </>
  );
}

function Panel(props: { id: TabId; title: string; className: string; selected: TabId; showTitle?: boolean; children: ReactNode }) {
  const { id, title, className, selected, showTitle = false, children } = props;
  return (
    <section id={`panel-${id}`} className={`panel ${className}`} role="tabpanel" aria-labelledby={`heading-${id}`} tabIndex={0} data-selected={selected === id}>
      {/* On phones the tab names the panel. On wide screens there are no tabs, so some panels show their name. */}
      <h2 id={`heading-${id}`} className={showTitle ? 'panel-title' : 'visually-hidden'}>
        {title}
      </h2>
      {children}
    </section>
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
