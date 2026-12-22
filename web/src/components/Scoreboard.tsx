import {
  BALLS_PER_OVER,
  describeBall,
  formatOvers,
  matchResult,
  nextStriker,
  OVERS_PER_INNINGS,
  plural,
  runRate,
  type Ball,
  type Innings,
} from '../../../shared/cricket.ts';
import { BallMark } from './BallMark.tsx';

interface Props {
  balls: Ball[];
  innings: Innings[];
  previousResult: string | null;
}

export function Scoreboard({ balls, innings, previousResult }: Props) {
  const last = balls.at(-1)!;
  const current = innings.at(-1)!;
  const thisOver = balls.filter((ball) => ball.innings === last.innings && ball.over === last.over);
  const batters = current.batters.filter((line) => line.name === last.striker || line.name === last.nonStriker);
  const bowler = current.bowlers.find((line) => line.name === last.bowler)!;

  return (
    <section className="board" aria-label="Score">
      <p className="board-team">
        <strong>{current.battingTeam}</strong>
        <span>{current.number === 1 ? 'First innings' : 'Chasing'}</span>
      </p>

      <div className="board-score">
        <p className="plates">
          <span className="visually-hidden">
            {current.runs} for {current.wickets}
          </span>
          <Plates value={current.runs} />
          <span className="slash" aria-hidden="true">
            /
          </span>
          <Plates value={current.wickets} />
        </p>
        <p className="board-overs">
          <strong>{formatOvers(current.legalBalls)}</strong>
          <span>of {OVERS_PER_INNINGS} overs</span>
        </p>
      </div>

      <p className="board-state">
        <Situation last={last} innings={current} />
      </p>

      <ol className="over-strip" aria-label="This over">
        {thisOver.map((ball) => (
          <li key={ball.seq}>
            <BallMark ball={ball} />
          </li>
        ))}
      </ol>

      <dl className="board-players">
        {batters.map((line) => (
          <div key={line.name} data-out={line.out !== null}>
            <dt>
              {line.name}
              {line.name === nextStriker(last) && (
                <>
                  <span aria-hidden="true">*</span>
                  <span className="visually-hidden">, on strike</span>
                </>
              )}
            </dt>
            <dd>
              <strong>{line.runs}</strong> ({line.balls})
            </dd>
          </div>
        ))}
        <div className="board-bowler">
          <dt>{bowler.name}</dt>
          <dd>
            <strong>
              {bowler.wickets}/{bowler.runs}
            </strong>{' '}
            ({formatOvers(bowler.legalBalls)})
          </dd>
        </div>
      </dl>

      {previousResult && <p className="board-previous">Last match: {previousResult}</p>}
      <Announcer last={last} />
    </section>
  );
}

/** Each digit hangs on its own plate, like a ground's manual scoreboard, and turns over when it changes. */
function Plates({ value }: { value: number }) {
  const digits = String(value).split('');
  return (
    <span className="plate-row" aria-hidden="true">
      {digits.map((digit, index) => (
        // The digit is part of the key, so a changed digit is a new plate and plays the turn.
        <span key={`${digits.length - index}-${digit}`} className="plate">
          {digit}
        </span>
      ))}
    </span>
  );
}

function Situation({ last, innings }: { last: Ball; innings: Innings }) {
  const result = matchResult(last);
  if (result) return <strong>{result}</strong>;

  const rate = `Run rate ${runRate(innings.runs, innings.legalBalls).toFixed(2)}`;
  if (innings.target === null) return rate;

  const needed = innings.target - innings.runs;
  const ballsLeft = OVERS_PER_INNINGS * BALLS_PER_OVER - innings.legalBalls;
  return (
    <>
      <strong>
        Need {plural(needed, 'run')} from {plural(ballsLeft, 'ball')}
      </strong>
      <span>
        {rate}, required {runRate(needed, ballsLeft).toFixed(2)}
      </span>
    </>
  );
}

/**
 * Tells screen readers about wickets, finished overs and the result only. Reading out
 * every ball would mean talking non-stop.
 */
function Announcer({ last }: { last: Ball }) {
  const { runs, wickets, overs } = last.score;
  const overDone = last.isLegal && last.ball === BALLS_PER_OVER;
  const event = last.wicket ? `${describeBall(last)}.` : overDone ? 'End of over.' : '';
  const result = matchResult(last) ?? '';
  const news = event || result ? `${event} ${last.battingTeam} ${runs} for ${wickets} after ${overs} overs. ${result}` : '';
  return (
    <p className="visually-hidden" aria-live="polite">
      {news}
    </p>
  );
}
