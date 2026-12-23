import {
  ballMark,
  buildScorecard,
  formatOvers,
  inningsFinished,
  matchResult,
  OVERS_PER_INNINGS,
  BALLS_PER_OVER,
  plural,
  runRate,
  type Ball,
  type BatterLine,
  type Innings,
} from '../shared/cricket.ts';
import type { QuestionReading } from './ai/types.ts';
import type { LiveMatch } from './liveMatch.ts';

// "Ask the match": every answer is written here, by code, from the balls we stored. The AI only
// says which kind of question it was (and which player or team it names), so no number in an
// answer can come from the AI.

export const REFUSAL =
  "Sorry, I can't answer that from this match's data. I can tell you about the score, the chase, batters, bowlers, wickets, boundaries, extras and the last over of the match being played.";

export interface Answer {
  answer: string;
  refused: boolean;
  /** The ball the answer is correct for. */
  asOf: { seq: number; innings: number; overs: string } | null;
}

const MAX_BALLS = OVERS_PER_INNINGS * BALLS_PER_OVER;

export function answerFor(reading: QuestionReading, match: LiveMatch): Answer {
  const balls = match.current;
  const last = balls.at(-1);
  const asOf = last ? { seq: last.seq, innings: last.innings, overs: last.score.overs } : null;
  const say = (answer: string): Answer => ({ answer, refused: false, asOf });
  if (reading.intent === 'unanswerable') return { answer: REFUSAL, refused: true, asOf };

  if (!last) {
    const before = match.previousResult ? ` The previous match: ${match.previousResult}.` : '';
    return say(`The match hasn't started yet.${before}`);
  }
  const card = buildScorecard(balls);
  const now = card.at(-1)!;
  const result = matchResult(last);

  switch (reading.intent) {
    case 'score':
      return say(scoreLine(card, last));

    case 'chase': {
      if (result) return say(scoreLine(card, last));
      if (last.innings === 1) {
        if (inningsFinished(last)) return say(`${now.bowlingTeam} need ${now.runs + 1} to win, from ${MAX_BALLS} balls.`);
        return say(`There's no target yet: ${now.battingTeam} are batting first, ${now.runs}/${now.wickets} after ${formatOvers(now.legalBalls)} overs.`);
      }
      const need = now.target! - now.runs;
      const left = MAX_BALLS - now.legalBalls;
      return say(
        `${now.battingTeam} need ${plural(need, 'run')} from ${plural(left, 'ball')} (required rate ${rate(need, left)}), chasing ${now.target}.`,
      );
    }

    case 'top_batters': {
      const lines = card.flatMap((innings) => innings.batters.map((line) => ({ line, team: innings.battingTeam })));
      const mine = reading.team ? lines.filter(({ team }) => team === reading.team) : lines;
      const best = Math.max(0, ...mine.map(({ line }) => line.runs));
      if (best === 0) return say(`Nobody${reading.team ? ` from ${reading.team}` : ''} has scored a run off the bat yet.`);
      const top = mine.filter(({ line }) => line.runs === best);
      return say(
        `Top scorer so far in this match${reading.team ? ` for ${reading.team}` : ''}: ${top.map(({ line, team }) => `${line.name} (${team}), ${battingFigures(line)}`).join('; ')}.`,
      );
    }

    case 'top_bowlers': {
      const lines = card.flatMap((innings) => innings.bowlers.map((line) => ({ line, team: innings.bowlingTeam })));
      const mine = reading.team ? lines.filter(({ team }) => team === reading.team) : lines;
      if (mine.length === 0) return say(`Nobody${reading.team ? ` from ${reading.team}` : ''} has bowled yet.`);
      mine.sort((a, b) => b.line.wickets - a.line.wickets || a.line.runs - b.line.runs);
      const first = mine[0]!.line;
      const top = mine.filter(({ line }) => line.wickets === first.wickets && line.runs === first.runs);
      return say(
        `Best bowling so far in this match${reading.team ? ` for ${reading.team}` : ''}: ${top.map(({ line, team }) => `${line.name} (${team}), ${line.wickets} for ${line.runs} in ${formatOvers(line.legalBalls)} overs`).join('; ')}.`,
      );
    }

    case 'player': {
      const name = reading.player!;
      const parts: string[] = [];
      for (const innings of card) {
        const batting = innings.batters.find((line) => line.name === name);
        if (batting) parts.push(`batting for ${innings.battingTeam}: ${battingFigures(batting)}, ${batting.out ? `out ${batting.out}` : 'not out'}`);
        const bowling = innings.bowlers.find((line) => line.name === name);
        if (bowling) parts.push(`bowling: ${bowling.wickets} for ${bowling.runs} in ${formatOvers(bowling.legalBalls)} overs`);
      }
      if (parts.length === 0) return say(`${name} hasn't batted or bowled in this match yet.`);
      return say(`${name} so far in this match, ${parts.join('; ')}.`);
    }

    case 'wickets': {
      const lines = card.map((innings) => {
        const outs = innings.batters.filter((line) => line.out);
        if (outs.length === 0) return `${innings.battingTeam} haven't lost a wicket`;
        return `${innings.battingTeam} have lost ${plural(outs.length, 'wicket')}: ${outs.map((line) => `${line.name} ${line.runs} (${line.out})`).join(', ')}`;
      });
      return say(`${lines.join('. ')}.`);
    }

    case 'boundaries': {
      const lines = card.map((innings) => {
        const fours = innings.batters.reduce((sum, line) => sum + line.fours, 0);
        const sixes = innings.batters.reduce((sum, line) => sum + line.sixes, 0);
        return `${innings.battingTeam}: ${plural(fours, 'four')} and ${sixCount(sixes)}`;
      });
      return say(`Boundaries so far in this match. ${lines.join('. ')}.`);
    }

    case 'extras': {
      const lines = card.map((innings) => {
        const of = balls.filter((ball) => ball.innings === innings.number);
        const sum = (type: Ball['extraType']) => of.filter((ball) => ball.extraType === type).reduce((total, ball) => total + ball.extras, 0);
        return `${innings.battingTeam} got ${plural(innings.extras, 'extra')} (wides ${sum('wide')}, no-balls ${sum('no-ball')}, byes ${sum('bye')}, leg byes ${sum('leg-bye')})`;
      });
      return say(`${lines.join('. ')}.`);
    }

    case 'current_players':
      return say(`Last ball: ${last.bowler} to ${last.striker}, with ${last.nonStriker} at the other end. ${scoreLine(card, last)}`);

    case 'last_over': {
      const over = balls.filter((ball) => ball.innings === last.innings && ball.over === last.over);
      const runs = over.reduce((sum, ball) => sum + ball.runs, 0);
      const done = (last.isLegal && last.ball === BALLS_PER_OVER) || inningsFinished(last);
      return say(
        `Over ${last.over + 1} of ${last.battingTeam}'s innings, bowled by ${last.bowler}${done ? '' : ' (still going)'}: ${over.map(ballMark).join(' ')}, ${plural(runs, 'run')}.`,
      );
    }

    case 'result': {
      const before = match.previousResult ? ` The match before: ${match.previousResult}.` : '';
      if (result) return say(`${result}.${before}`);
      return say(`This match is still being played. ${scoreLine(card, last)}${before}`);
    }
  }
}

/** "Kochi Kingfishers are 87/3 after 10.2 overs (run rate 8.41)", with the first innings and the chase if there is one. */
function scoreLine(card: Innings[], last: Ball): string {
  const now = card.at(-1)!;
  const done = inningsFinished(last);
  const parts: string[] = [];
  if (card.length === 2) parts.push(`${card[0]!.battingTeam} made ${card[0]!.runs}/${card[0]!.wickets}.`);
  parts.push(
    `${now.battingTeam} ${done ? 'made' : 'are'} ${now.runs}/${now.wickets} ${done ? 'in' : 'after'} ${formatOvers(now.legalBalls)} overs (run rate ${rate(now.runs, now.legalBalls)}).`,
  );
  const result = matchResult(last);
  if (result) parts.push(`${result}.`);
  else if (now.target !== null) parts.push(`They need ${plural(now.target - now.runs, 'run')} from ${plural(MAX_BALLS - now.legalBalls, 'ball')}.`);
  else if (done) parts.push(`${now.bowlingTeam} need ${now.runs + 1} to win.`);
  return parts.join(' ');
}

function battingFigures(line: BatterLine): string {
  return `${line.runs} off ${plural(line.balls, 'ball')} (${plural(line.fours, 'four')}, ${sixCount(line.sixes)})`;
}

function sixCount(sixes: number): string {
  return `${sixes} ${sixes === 1 ? 'six' : 'sixes'}`;
}

/** Runs per over, to 2 places. Balls are counted, so "4.3" overs is 4.5 overs. */
function rate(runs: number, balls: number): string {
  return runRate(runs, balls).toFixed(2);
}
