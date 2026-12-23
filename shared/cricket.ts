// Cricket rules shared by the server, the page and the tests. Everything here is a pure function.
// The page adds up its score with buildScorecard. The server keeps its own running totals in
// matchScript.ts, and the tests check that the two agree.

export type ExtraType = 'wide' | 'no-ball' | 'bye' | 'leg-bye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run out' | 'stumped';

/** What happened on one ball, before the server gives it a sequence number. */
export interface Delivery {
  innings: 1 | 2;
  /** Zero-based: the first over is 0, as in "0.4 overs". */
  over: number;
  /** Which legal ball of the over this is, 1 to 6. A wide shares its number with the ball that replaces it. */
  ball: number;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  batRuns: number;
  extras: number;
  extraType: ExtraType | null;
  /** batRuns + extras. */
  runs: number;
  isLegal: boolean;
  wicket: { kind: WicketKind; player: string; fielder: string | null } | null;
  /** Innings totals once this ball is counted. runRate is runs per over, to 2 decimal places. */
  score: { runs: number; wickets: number; legalBalls: number; overs: string; runRate: number };
  /** Runs needed to win. Null in the first innings. */
  target: number | null;
}

/** A stored delivery, exactly as it goes out over the WebSocket and the API. */
export interface Ball extends Delivery {
  type: 'ball';
  matchId: string;
  seq: number;
  /** The demo match repeats forever. This counts which playing it is. */
  loop: number;
  /** When the server bowled it (ISO time). */
  at: string;
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: string | null;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
}

export interface Innings {
  number: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  target: number | null;
  batters: BatterLine[];
  bowlers: BowlerLine[];
}

export const BALLS_PER_OVER = 6;
export const OVERS_PER_INNINGS = 20;

/** 27 legal balls is "4.3" overs. */
export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

/** Runs per over. "4.3" overs is 4.5 overs of time, so this divides by balls, not by the display value. */
export function runRate(runs: number, legalBalls: number): number {
  return legalBalls === 0 ? 0 : (runs * BALLS_PER_OVER) / legalBalls;
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Whether this ball ended its innings: all out, 20 overs bowled, or the target reached. */
export function inningsFinished(ball: Delivery): boolean {
  const { runs, wickets, legalBalls } = ball.score;
  return wickets === 10 || legalBalls === OVERS_PER_INNINGS * BALLS_PER_OVER || (ball.target !== null && runs >= ball.target);
}

/** Who won, or null if this ball didn't finish the match. */
export function matchResult(last: Delivery): string | null {
  if (last.innings === 1 || last.target === null) return null;
  const { runs, wickets, legalBalls } = last.score;
  if (runs >= last.target) return `${last.battingTeam} won by ${plural(10 - wickets, 'wicket')}`;
  if (wickets < 10 && legalBalls < OVERS_PER_INNINGS * BALLS_PER_OVER) return null;
  const margin = last.target - 1 - runs;
  return margin === 0 ? 'Match tied' : `${last.bowlingTeam} won by ${plural(margin, 'run')}`;
}

/**
 * Who faces the next ball. Null after a wicket in the middle of an over, because the new
 * batter isn't known yet, and after a run out, because it depends on which end it was at.
 */
export function nextStriker(last: Delivery): string | null {
  const overDone = last.isLegal && last.ball === BALLS_PER_OVER;
  if (last.wicket) {
    // The new batter comes in at the striker's end, and the next over starts from the other end.
    return overDone && last.wicket.kind !== 'run out' ? last.nonStriker : null;
  }
  let [striker, other] = [last.striker, last.nonStriker];
  // The run for a wide or a no-ball is a penalty, so the batters don't change ends for it.
  const ran = last.isLegal ? last.runs : last.batRuns;
  if (ran % 2 === 1) [striker, other] = [other, striker];
  // The next over is bowled from the other end.
  if (overDone) [striker, other] = [other, striker];
  return striker;
}

function dismissalText(ball: Delivery): string {
  const wicket = ball.wicket!;
  switch (wicket.kind) {
    case 'bowled':
      return `b ${ball.bowler}`;
    case 'lbw':
      return `lbw b ${ball.bowler}`;
    case 'caught':
      return wicket.fielder === ball.bowler ? `c & b ${ball.bowler}` : `c ${wicket.fielder} b ${ball.bowler}`;
    case 'stumped':
      return `st ${wicket.fielder} b ${ball.bowler}`;
    case 'run out':
      return `run out (${wicket.fielder})`;
  }
}

/**
 * Rebuild the scorecard by adding up deliveries. It never reads `ball.score`,
 * so the tests can use it as an independent check of the simulator's totals.
 */
export function buildScorecard(balls: readonly Delivery[]): Innings[] {
  const innings: Innings[] = [];

  for (const ball of balls) {
    let current = innings.find((i) => i.number === ball.innings);
    if (!current) {
      current = {
        number: ball.innings,
        battingTeam: ball.battingTeam,
        bowlingTeam: ball.bowlingTeam,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        extras: 0,
        target: ball.target,
        batters: [],
        bowlers: [],
      };
      innings.push(current);
    }

    current.runs += ball.batRuns + ball.extras;
    current.extras += ball.extras;
    if (ball.isLegal) current.legalBalls += 1;

    const striker = batterLine(current, ball.striker);
    batterLine(current, ball.nonStriker);
    striker.runs += ball.batRuns;
    // A wide is not a ball faced. A no-ball is.
    if (ball.extraType !== 'wide') striker.balls += 1;
    if (ball.batRuns === 4) striker.fours += 1;
    if (ball.batRuns === 6) striker.sixes += 1;

    const bowler = bowlerLine(current, ball.bowler);
    if (ball.isLegal) bowler.legalBalls += 1;
    // Byes and leg byes are not the bowler's fault.
    const chargedExtras = ball.extraType === 'wide' || ball.extraType === 'no-ball' ? ball.extras : 0;
    bowler.runs += ball.batRuns + chargedExtras;

    if (ball.wicket) {
      current.wickets += 1;
      batterLine(current, ball.wicket.player).out = dismissalText(ball);
      if (ball.wicket.kind !== 'run out') bowler.wickets += 1;
    }
  }

  return innings;
}

function batterLine(innings: Innings, name: string): BatterLine {
  let line = innings.batters.find((b) => b.name === name);
  if (!line) {
    line = { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null };
    innings.batters.push(line);
  }
  return line;
}

function bowlerLine(innings: Innings, name: string): BowlerLine {
  let line = innings.bowlers.find((b) => b.name === name);
  if (!line) {
    line = { name, legalBalls: 0, runs: 0, wickets: 0 };
    innings.bowlers.push(line);
  }
  return line;
}

/** A plain factual line for each ball in the feed. */
export function describeBall(ball: Delivery): string {
  if (ball.wicket) return `Out! ${ball.wicket.player}, ${dismissalText(ball)}`;
  const bat = ball.batRuns === 4 ? 'four' : ball.batRuns === 6 ? 'six' : plural(ball.batRuns, 'run');
  switch (ball.extraType) {
    case 'wide':
      return ball.extras === 1 ? 'Wide' : `Wide, ${ball.extras} runs in all`;
    case 'no-ball':
      return ball.batRuns > 0 ? `No-ball, and ${bat} off the bat` : 'No-ball';
    case 'bye':
      return plural(ball.extras, 'bye');
    case 'leg-bye':
      return plural(ball.extras, 'leg bye');
    default:
      return ball.batRuns === 0 ? 'No run' : ball.batRuns === 4 ? 'Four' : ball.batRuns === 6 ? 'Six' : bat;
  }
}

/** The short mark on the over strip: 4, W, wd, nb, 1b, 2lb, or a dot. 5nb is a no-ball hit for four. */
export function ballMark(ball: Delivery): string {
  if (ball.wicket) return 'W';
  switch (ball.extraType) {
    case 'wide':
      return ball.extras === 1 ? 'wd' : `${ball.extras}wd`;
    case 'no-ball':
      return ball.batRuns === 0 ? 'nb' : `${ball.runs}nb`;
    case 'bye':
      return `${ball.extras}b`;
    case 'leg-bye':
      return `${ball.extras}lb`;
    default:
      return ball.batRuns === 0 ? '•' : String(ball.batRuns);
  }
}
