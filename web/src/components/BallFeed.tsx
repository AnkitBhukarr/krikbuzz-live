import { memo } from 'react';
import { describeBall, plural, type Ball } from '../../../shared/cricket.ts';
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

export function BallFeed({ balls }: { balls: Ball[] }) {
  return groupByOver(balls)
    .reverse()
    .map((over) => <Over key={over[0]!.seq} balls={over} />);
}

const Over = memo(
  function Over({ balls }: { balls: Ball[] }) {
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
              </p>
            </li>
          ))}
        </ol>
      </section>
    );
  },
  // Finished overs never change, so only the newest over is drawn again when a ball arrives.
  (before, after) => before.balls.length === after.balls.length,
);
