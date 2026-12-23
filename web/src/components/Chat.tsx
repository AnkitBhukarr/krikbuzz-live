import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { call, type Session } from '../api.ts';
import type { ChatMessage } from '../extras.ts';
import type { Connection } from '../liveFeed.ts';

interface Props {
  messages: ChatMessage[];
  /** Whether recent chat has arrived. It comes with the live connection. */
  joined: boolean;
  connection: Connection;
  /** Whether the Chat tab is the one showing, on phones. */
  shown: boolean;
  session: Session | null;
  onSignIn: () => void;
  onSignedOut: () => void;
  onSent: (message: ChatMessage) => void;
}

export function Chat({ messages, joined, connection, shown, session, onSignIn, onSignedOut, onSent }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);

  // Keep the newest message in view, unless the fan has scrolled up to read. A hidden tab can't
  // be scrolled, so this happens again when the tab is shown.
  useLayoutEffect(() => {
    if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, shown]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!session) return onSignIn();
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    const answer = await call<{ message: ChatMessage }>('/api/matches/demo/chat', { method: 'POST', token: session.token, body: { text: trimmed } });
    setBusy(false);
    if (answer.status === 201 && answer.body.message) {
      setText('');
      atBottom.current = true;
      onSent(answer.body.message);
    } else if (answer.status === 422) setError("Not sent: it breaks the chat rules. No abuse, links or phone numbers, please.");
    // The server says which limit it was: 5 messages every 10 seconds, or the day's share.
    else if (answer.status === 429) setError(answer.body.error ?? `Slow down. Try again in ${answer.body.retryAfter ?? 'a few'} s.`);
    else if (answer.status === 401) onSignedOut();
    else setError(answer.body.error ?? 'Not sent. Please try again.');
  }

  // Until recent chat arrives, say so, even above the fan's own messages: they can be sent while
  // the live connection is down, but nobody else's arrive.
  const waiting = joined ? null : connection === 'reconnecting' ? 'Chat loads when the live connection is back.' : 'Loading chat…';

  return (
    <div className="chat">
      {waiting && messages.length > 0 && <p className="empty">{waiting}</p>}
      {messages.length === 0 ? (
        <p className="empty">{waiting ?? 'No messages yet. Say hello!'}</p>
      ) : (
        <ol
          className="chat-list"
          ref={list}
          aria-label="Chat messages"
          tabIndex={0}
          onScroll={(event) => {
            const element = event.currentTarget;
            atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
          }}
        >
          {messages.map((message) => (
            <li key={message.id} data-me={message.user.id === session?.user.id}>
              <strong>{message.user.name}</strong> {message.text}
            </li>
          ))}
        </ol>
      )}
      <form className="chat-form" onSubmit={send}>
        <label htmlFor="chat-text" className="visually-hidden">
          Your message
        </label>
        <input
          id="chat-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={280}
          autoComplete="off"
          placeholder={session ? 'Say something…' : 'Log in to chat'}
          disabled={!session}
        />
        {/* Not disabled: a button that disables itself after sending loses keyboard focus. */}
        <button type="submit" className="primary" aria-disabled={busy || (session !== null && text.trim() === '')}>
          {session ? 'Send' : 'Log in'}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
