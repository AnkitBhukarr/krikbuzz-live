import { useEffect, useState } from 'react';
import { inningsFinished, type Ball } from '../../../shared/cricket.ts';
import { BUCKETS, nextOver, type Bucket } from '../../../shared/predictions.ts';
import { call, type Session } from '../api.ts';
import type { Leader } from '../extras.ts';
import type { Connection } from '../liveFeed.ts';

interface Prediction {
  id: number;
  loop: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: 'pending' | 'scored' | 'void';
  overRuns: number | null;
  points: number | null;
}

interface Props {
  balls: Ball[];
  leaders: Leader[];
  /** Whether the leaderboard has arrived. It comes with the live connection. */
  joined: boolean;
  connection: Connection;
  session: Session | null;
  onSignIn: () => void;
  onSignedOut: () => void;
}

/** Pick the runs for the next over, see how your picks did, and the leaderboard. */
export function Predict({ balls, leaders, joined, connection, session, onSignIn, onSignedOut }: Props) {
  const last = balls.at(-1);
  const next = nextOver(last);
  const [mine, setMine] = useState<Prediction[]>([]);
  // From the server: the list holds only the newest 50, the total counts every prediction.
  const [total, setTotal] = useState<number | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // An over that has just finished is scored a moment later, so fetch our picks again then. An
  // innings can also end part-way through an over, when the target is reached or all are out.
  const overDone = last ? `${last.seq}` : '';
  const scoringDue = last ? (last.isLegal && last.ball === 6) || inningsFinished(last) : false;
  useEffect(() => {
    if (!session) {
      setMine([]);
      return setTotal(null);
    }
    let current = true;
    const timer = setTimeout(
      () =>
        void call<{ predictions: Prediction[]; points: number }>('/api/matches/demo/predictions', { token: session.token }).then((answer) => {
          if (!current || !answer.ok) return;
          setMine(answer.body.predictions ?? []);
          setTotal(answer.body.points ?? null);
        }),
      scoringDue ? 1_500 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // Only when signing in, and after the last ball of each over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, scoringDue ? overDone : '']);

  // The note about the last pick goes once the next over is open.
  const nextKey = `${next.loop}-${next.innings}-${next.over}`;
  useEffect(() => setResult(null), [nextKey]);

  const picked = mine.find((one) => one.loop === next.loop && one.innings === next.innings && one.over === next.over);
  const battingNext = !last || next.loop !== last.loop ? null : next.innings === last.innings ? last.battingTeam : last.bowlingTeam;

  async function pick(bucket: Bucket) {
    if (!session) return onSignIn();
    if (busy || picked) return;
    setBusy(true);
    const answer = await call<{ prediction: Prediction; next: unknown }>('/api/matches/demo/predictions', {
      method: 'POST',
      token: session.token,
      body: { loop: next.loop, innings: next.innings, over: next.over, bucket },
    });
    setBusy(false);
    if (answer.status === 401) return onSignedOut();
    const saved = answer.body.prediction;
    if (saved) setMine((before) => [saved, ...before.filter((one) => one.id !== saved.id)]);
    if (answer.status === 201) setResult(`Locked in: ${bucket} runs in over ${next.over + 1}.`);
    else setResult(answer.body.error ?? 'Your prediction was not saved. Please try again.');
  }

  const points = total ?? mine.reduce((sum, one) => sum + (one.points ?? 0), 0);
  return (
    <>
      <div className="predict">
        <h3>Predict the next over</h3>
        <p className="predict-over">
          {battingNext ? `Over ${next.over + 1} of ${battingNext}'s innings` : 'The first over of the next match'}
          <span>Locks when its first ball is bowled. 10 points for the right bucket, 3 for the one next to it.</span>
        </p>
        <div className="buckets" role="group" aria-label="Runs in the next over">
          {BUCKETS.map((bucket) => (
            <button
              key={bucket}
              type="button"
              aria-pressed={picked?.bucket === bucket}
              // The pressed bucket never disables itself, so keyboard focus stays on it.
              aria-disabled={busy}
              disabled={picked !== undefined && picked.bucket !== bucket}
              onClick={() => void pick(bucket)}
            >
              {bucket}
              <span>runs</span>
            </button>
          ))}
        </div>
        <p className="predict-result" aria-live="polite">
          {result ?? (session ? '' : 'Log in to make a prediction.')}
        </p>
        {mine.length > 0 && (
          <>
            <h4>
              Your predictions <span>{points} points</span>
            </h4>
            <ol className="mine">
              {mine.slice(0, 6).map((one) => (
                <li key={one.id}>
                  <span>
                    Over {one.over + 1}, innings {one.innings}: {one.bucket}
                  </span>
                  <span>
                    {one.status === 'pending'
                      ? 'waiting'
                      : one.status === 'void'
                        ? 'not bowled'
                        : `${one.overRuns} runs, +${one.points}`}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      <div className="leaders">
        <h3>Leaderboard</h3>
        {leaders.length === 0 ? (
          <p className="empty">
            {joined
              ? 'No predictions yet. Be the first!'
              : connection === 'reconnecting'
                ? 'The leaderboard loads when the live connection is back.'
                : 'Loading the leaderboard…'}
          </p>
        ) : (
          <table>
            <caption className="visually-hidden">Top fans by points</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Fan</th>
                <th scope="col">Points</th>
              </tr>
            </thead>
            <tbody>
              {leaders.map((row) => (
                <tr key={row.userId} data-me={row.userId === session?.user.id}>
                  <td>{row.rank}</td>
                  <th scope="row">{row.name}</th>
                  <td>{row.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
