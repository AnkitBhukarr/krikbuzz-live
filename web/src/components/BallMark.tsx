import { ballMark, describeBall, type Ball } from '../../../shared/cricket.ts';

function kindOf(ball: Ball): string {
  if (ball.wicket) return 'wicket';
  if (ball.batRuns === 6) return 'six';
  if (ball.batRuns === 4) return 'four';
  return 'plain';
}

export function BallMark({ ball }: { ball: Ball }) {
  return (
    <span className="mark" data-kind={kindOf(ball)}>
      <span aria-hidden="true">{ballMark(ball)}</span>
      <span className="visually-hidden">{describeBall(ball)}</span>
    </span>
  );
}
