import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, type Session } from '../api.ts';

/** Log in or create an account, in a dialog the browser keeps keyboard focus inside. */
export function SignIn({ open, onClose, onSignedIn }: { open: boolean; onClose: () => void; onSignedIn: (session: Session) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts the times the dialog was closed. An answer that comes after the dialog was closed
  // belongs to an earlier person, so it must not sign anyone in or show an old error.
  const closings = useRef(0);

  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    if (!open) {
      if (element?.open) element.close();
      closings.current += 1;
      // On a shared phone, the next person must not find the last person's email and password.
      form.current?.reset();
      setMode('login');
      setError(null);
      setBusy(false);
    }
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const closedBefore = closings.current;
    setBusy(true);
    setError(null);
    const answer = await call<Session>(`/api/auth/${mode}`, { method: 'POST', body: Object.fromEntries(new FormData(event.currentTarget)) });
    if (closings.current !== closedBefore) return;
    setBusy(false);
    if (answer.ok && answer.body.token && answer.body.user) onSignedIn({ token: answer.body.token, user: answer.body.user });
    else setError(answer.body.error ?? 'Something went wrong. Please try again.');
  }

  function switchTo(next: 'login' | 'signup') {
    setMode(next);
    setError(null);
  }

  return (
    <dialog ref={dialog} className="sign-in" aria-labelledby="sign-in-title" onClose={onClose}>
      <form ref={form} onSubmit={submit}>
        <h2 id="sign-in-title">{mode === 'login' ? 'Log in' : 'Create an account'}</h2>
        {mode === 'signup' && (
          <label>
            Name
            <input name="name" autoComplete="nickname" maxLength={40} required />
          </label>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={6} maxLength={200} required />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {/* Not disabled while busy: a button that disables itself loses keyboard focus. */}
        <button type="submit" className="primary" aria-disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}
        </button>
        <p className="switch">
          {mode === 'login' ? 'New here? ' : 'Already have an account? '}
          <button type="button" className="link" onClick={() => switchTo(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
        <button type="button" className="close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </form>
    </dialog>
  );
}
