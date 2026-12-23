import { useRef, useState, type FormEvent } from 'react';
import { call, type Session } from '../api.ts';

const SUGGESTIONS = ['Who is the top scorer?', "What's the score?", 'Who is bowling?', 'How many runs are needed?'];

interface SpeechResult {
  results: { 0: { 0: { transcript: string } } };
}
interface Recognition {
  lang: string;
  onresult: (event: SpeechResult) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
  abort(): void;
}
type RecognitionClass = new () => Recognition;
const speech = globalThis as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
const Recognizer = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;

/** Ask a question about the match. Answers come from the match's stored data. */
export function Ask({ session }: { session: Session | null }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<{ question: string; answer: string; refused: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The same, for the voice callback below: it was made in an earlier render, so its `busy`
  // could be out of date.
  const busyNow = useRef(false);
  const [listening, setListening] = useState(false);
  // The microphone, while it listens. A question typed or picked meanwhile stops it, and anything
  // it hears or fails to hear after that belongs to nothing on screen.
  const microphone = useRef<Recognition | null>(null);

  async function ask(asked: string) {
    const trimmed = asked.trim();
    if (!trimmed || busyNow.current) return;
    busyNow.current = true;
    const listeningNow = microphone.current;
    microphone.current = null;
    try {
      listeningNow?.abort();
    } catch {
      // It had stopped already. Nothing must keep the question from being asked.
    }
    setBusy(true);
    setError(null);
    const result = await call<{ answer: string; refused: boolean }>('/api/matches/demo/ask', {
      method: 'POST',
      token: session?.token,
      body: { question: trimmed },
    });
    busyNow.current = false;
    setBusy(false);
    if (result.ok && result.body.answer) setAnswer({ question: trimmed, answer: result.body.answer, refused: result.body.refused === true });
    else if (result.status === 429) setError(`Too many questions. Try again in ${result.body.retryAfter ?? 'a few'} s.`);
    else setError(result.body.error ?? 'No answer this time. Please try again.');
  }

  // Voice: the browser's own speech recognition, where it has one (Chrome, Edge, Safari).
  function listen() {
    if (!Recognizer || busy || listening) return;
    const recognizer = new Recognizer();
    recognizer.lang = 'en-IN';
    const current = () => microphone.current === recognizer;
    recognizer.onresult = (event) => {
      if (!current() || busyNow.current) return;
      const said = event.results[0][0].transcript;
      setQuestion(said);
      void ask(said);
    };
    recognizer.onerror = () => current() && setError("We couldn't hear that. Try again, or type your question.");
    recognizer.onend = () => {
      if (current()) microphone.current = null;
      setListening(false);
    };
    microphone.current = recognizer;
    setListening(true);
    recognizer.start();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void ask(question);
  }

  return (
    <div className="ask">
      <form onSubmit={submit}>
        <label htmlFor="ask-question">Ask about this match</label>
        <div className="ask-row">
          <input id="ask-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={300} placeholder="Who is the top scorer?" autoComplete="off" />
          {/* Not disabled: a button that disables itself when pressed loses keyboard focus. */}
          <button type="submit" className="primary" aria-disabled={busy || question.trim() === ''}>
            Ask
          </button>
          {Recognizer && (
            <button type="button" onClick={listen} aria-disabled={busy || listening} aria-pressed={listening}>
              {listening ? 'Listening…' : 'Speak'}
            </button>
          )}
        </div>
      </form>
      <div className="suggestions">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            // Not disabled while busy: a button that disables itself loses keyboard focus.
            aria-disabled={busy}
            onClick={() => {
              if (busyNow.current) return;
              setQuestion(suggestion);
              void ask(suggestion);
            }}
          >
            {suggestion}
          </button>
        ))}
      </div>
      <div className="ask-answer" aria-live="polite">
        {busy && <p>Looking it up…</p>}
        {!busy && error && <p className="form-error">{error}</p>}
        {!busy && !error && answer && (
          <>
            <p className="asked">{answer.question}</p>
            <p data-refused={answer.refused}>{answer.answer}</p>
          </>
        )}
      </div>
      <p className="ask-note">Answers come from this match's ball-by-ball data. Questions it can't answer get a polite no.</p>
    </div>
  );
}
