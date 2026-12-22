import {
  BALLS_PER_OVER,
  formatOvers,
  OVERS_PER_INNINGS,
  runRate,
  type Delivery,
  type ExtraType,
  type WicketKind,
} from '../shared/cricket.ts';

// The demo match is one of a few scripts, played in turn forever. A script is
// built from a fixed seed, so script 2 is the same match every time. That gives us:
//   1. A restarted server can carry on from the exact next ball.
//   2. AI commentary can be written once per scripted ball and reused, instead of
//      calling an LLM 35,000 times a day.
// The cost: the scripts repeat every 48 minutes, so a regular could learn what comes next.

export const SCRIPT_COUNT = 5;
const MAX_OVERS_PER_BOWLER = 4;

export interface Team {
  name: string;
  /** Batting order. Player 6 keeps wicket, and the last five bowl. */
  players: string[];
}

export const TEAMS: [Team, Team] = [
  {
    name: 'Shimla Snowcaps',
    players: [
      'Arjun Thakur', 'Kabir Negi', 'Rohan Verma', 'Dev Rana', 'Ishaan Kapoor', 'Nikhil Sood',
      'Vivaan Chauhan', 'Yash Pathania', 'Aarav Katoch', 'Manav Dhiman', 'Tenzin Dorje',
    ],
  },
  {
    name: 'Kochi Kingfishers',
    players: [
      'Adil Rahman', 'Vishnu Nair', 'Joel Mathew', 'Sandeep Menon', 'Harish Pillai', 'Rahul Kurian',
      'Basil Varghese', 'Akhil Das', 'Midhun Raj', 'Farhan Ali', 'Sreejith Kumar',
    ],
  },
];

export interface MatchScript {
  deliveries: Delivery[];
}

/**
 * A seeded random number generator: Park and Miller's "minimal standard" from 1988. Each
 * number is the last one times 48,271, divided by 2^31 - 1, keeping the remainder. The same
 * seed always gives the same numbers. The seed must be between 1 and MODULUS - 1.
 */
function seededRandom(seed: number): () => number {
  const MODULUS = 2_147_483_647; // 2^31 - 1, a prime
  let state = seed;
  return () => {
    state = (state * 48_271) % MODULUS; // always below 2^53, so plain numbers stay exact
    return (state - 1) / (MODULUS - 1); // from 0 up to, but not including, 1
  };
}

function pickWeighted<T>(random: () => number, options: readonly (readonly [T, number])[]): T {
  const total = options.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [value, weight] of options) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return options.at(-1)![0];
}

type Outcome =
  | { kind: 'runs'; runs: number }
  | { kind: 'extra'; type: ExtraType }
  | { kind: 'wicket' };

function rollOutcome(random: () => number, over: number): Outcome {
  // Fielding limits early on and slogging at the end both raise the boundary rate.
  const powerplay = over < 6;
  const death = over >= 16;
  return pickWeighted<Outcome>(random, [
    [{ kind: 'runs', runs: 0 }, death ? 24 : 34],
    [{ kind: 'runs', runs: 1 }, 36],
    [{ kind: 'runs', runs: 2 }, 7],
    [{ kind: 'runs', runs: 3 }, 0.6],
    [{ kind: 'runs', runs: 4 }, powerplay ? 14 : 10],
    [{ kind: 'runs', runs: 6 }, death ? 9 : 4.5],
    [{ kind: 'extra', type: 'wide' }, 3.5],
    [{ kind: 'extra', type: 'no-ball' }, 0.8],
    [{ kind: 'extra', type: 'leg-bye' }, 1.4],
    [{ kind: 'extra', type: 'bye' }, 0.6],
    [{ kind: 'wicket' }, death ? 8 : 4.8],
  ]);
}

function pickBowler(random: () => number, attack: string[], oversBowled: Map<string, number>, last: string | null) {
  const remaining = (name: string) => MAX_OVERS_PER_BOWLER - (oversBowled.get(name) ?? 0);
  const eligible = attack.filter((name) => name !== last && remaining(name) > 0);
  // Five bowlers times four overs is exactly 20, so nobody can be left with two overs
  // in a row. Using whoever has most overs left keeps the last over legal.
  const most = Math.max(...eligible.map(remaining));
  const choices = eligible.filter((name) => remaining(name) === most);
  return choices[Math.floor(random() * choices.length)]!;
}

function playInnings(
  random: () => number,
  innings: 1 | 2,
  batting: Team,
  bowling: Team,
  target: number | null,
): Delivery[] {
  const deliveries: Delivery[] = [];
  const oversBowled = new Map<string, number>();
  const keeper = bowling.players[5]!;
  const attack = bowling.players.slice(-5);
  let striker = batting.players[0]!;
  let nonStriker = batting.players[1]!;
  let nextBatter = 2;
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let lastBowler: string | null = null;
  let freeHit = false;

  const finished = () => wickets === 10 || legalBalls === OVERS_PER_INNINGS * BALLS_PER_OVER || (target !== null && runs >= target);

  while (!finished()) {
    const over = Math.floor(legalBalls / BALLS_PER_OVER);
    const bowler = pickBowler(random, attack, oversBowled, lastBowler);
    oversBowled.set(bowler, (oversBowled.get(bowler) ?? 0) + 1);
    lastBowler = bowler;

    let ballsThisOver = 0;
    while (ballsThisOver < BALLS_PER_OVER && !finished()) {
      const outcome = rollOutcome(random, over);
      let batRuns = 0;
      let extras = 0;
      let extraType: ExtraType | null = null;
      let wicket: Delivery['wicket'] = null;

      if (outcome.kind === 'runs') {
        batRuns = outcome.runs;
      } else if (outcome.kind === 'extra') {
        extraType = outcome.type;
        extras = 1;
        if (extraType === 'wide' && random() < 0.08) extras = 5; // beats the keeper and runs to the rope
        if (extraType === 'no-ball') batRuns = pickWeighted(random, [[0, 4], [1, 4], [4, 2], [6, 1]]);
      } else {
        const fielder = bowling.players[Math.floor(random() * bowling.players.length)]!;
        // On a free hit a batter can only be run out.
        const kind: WicketKind = freeHit
          ? 'run out'
          : pickWeighted<WicketKind>(random, [['caught', 58], ['bowled', 20], ['lbw', 11], ['run out', 7], ['stumped', 4]]);
        wicket = {
          kind,
          player: striker,
          fielder: kind === 'stumped' ? keeper : kind === 'caught' || kind === 'run out' ? fielder : null,
        };
      }

      const isLegal = extraType !== 'wide' && extraType !== 'no-ball';
      runs += batRuns + extras;
      if (wicket) wickets += 1;
      if (isLegal) legalBalls += 1;

      deliveries.push({
        innings,
        over,
        ball: ballsThisOver + 1,
        battingTeam: batting.name,
        bowlingTeam: bowling.name,
        striker,
        nonStriker,
        bowler,
        batRuns,
        extras,
        extraType,
        runs: batRuns + extras,
        isLegal,
        wicket,
        score: { runs, wickets, legalBalls, overs: formatOvers(legalBalls), runRate: Number(runRate(runs, legalBalls).toFixed(2)) },
        target,
      });

      if (isLegal) ballsThisOver += 1;
      // A free hit follows a no-ball, and carries over if that ball is a wide.
      freeHit = extraType === 'no-ball' || (freeHit && extraType === 'wide');

      if (wicket && wickets < 10) {
        striker = batting.players[nextBatter]!;
        nextBatter += 1;
      }
      // The batters swap ends when they run an odd number. The one run for a wide or
      // no-ball is a penalty, not a run between the wickets.
      const ran = extraType === 'bye' || extraType === 'leg-bye' ? extras : batRuns;
      if (ran % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
    }
    [striker, nonStriker] = [nonStriker, striker]; // the next over comes from the other end
  }
  return deliveries;
}

function buildScript(index: number): MatchScript {
  const random = seededRandom(2027 + index * 7919);
  const [batsFirst, batsSecond] = index % 2 === 0 ? TEAMS : [TEAMS[1], TEAMS[0]];
  const first = playInnings(random, 1, batsFirst, batsSecond, null);
  const target = first.at(-1)!.score.runs + 1;
  const second = playInnings(random, 2, batsSecond, batsFirst, target);
  return { deliveries: [...first, ...second] };
}

const scripts = Array.from({ length: SCRIPT_COUNT }, (_, index) => buildScript(index));

/** The script for the nth playing of the demo match, counting from 0. */
export function scriptFor(loop: number): MatchScript {
  return scripts[loop % SCRIPT_COUNT]!;
}
