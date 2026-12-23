import { memo } from 'react';
import { describeBall, plural, type Ball } from '../../../shared/cricket.ts';
import type { Line } from '../extras.ts';
import { BallMark } from './BallMark.tsx';

function groupByOver(balls: Ball[]): Ball[][] {
  const overs: Ball[][] = [];
  for (const ball of balls) {
    const current = overs.at(-1);
    if (current && current[0]!.innings === ball.innings && current[0]!.over === ball.over) current.push(ball);
    else overs.push([ball]);
  }
  return overs;
}

export function BallFeed({ balls, lines }: { balls: Ball[]; lines: Record<number, Line> }) {
  return groupByOver(balls)
    .reverse()
    .map((over) => <Over key={over[0]!.seq} balls={over} lines={lines} />);
}

const Over = memo(
  function Over({ balls, lines }: { balls: Ball[]; lines: Record<number, Line> }) {
    const first = balls[0]!;
    const runs = balls.reduce((sum, ball) => sum + ball.runs, 0);
    return (
      <section className="over">
        <h3>
          Over {first.over + 1}{' '}
          <span>
            {first.bowler}, {plural(runs, 'run')}
          </span>{' '}
          {first.over === 0 && <em>{first.battingTeam} innings</em>}
        </h3>
        <ol reversed>
          {balls.toReversed().map((ball) => (
            <li key={ball.seq} data-wicket={ball.wicket !== null}>
              <span className="ball-number">
                {ball.over}.{ball.ball}
              </span>
              <BallMark ball={ball} />
              <p>
                <strong aria-hidden="true">{describeBall(ball)}</strong>
                <span>
                  {ball.bowler} to {ball.striker}
                </span>
                {/* A plain line only repeats what is shown above it, so only the AI's lines are shown. */}
                {lines[ball.seq]?.source === 'ai' && <em className="commentary">{lines[ball.seq]!.text}</em>}
              </p>
            </li>
          ))}
        </ol>
      </section>
    );
  },
  // Finished overs only change when a line of commentary arrives, so the other overs aren't drawn again.
  (before, after) =>
    before.balls.length === after.balls.length && before.balls.every((ball) => before.lines[ball.seq]?.text === after.lines[ball.seq]?.text),
);
