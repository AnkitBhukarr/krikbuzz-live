import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SCRIPT_COUNT, scriptFor, TEAMS } from '../server/matchScript.ts';
import {
  ballMark,
  buildScorecard,
  describeBall,
  formatOvers,
  matchResult,
  nextStriker,
  OVERS_PER_INNINGS,
  runRate,
  type Delivery,
} from '../shared/cricket.ts';

/** A ball for a test. `runs` and `isLegal` are worked out from the rest, so they always agree. */
function delivery(change: Partial<Delivery> = {}): Delivery {
  const base: Delivery = {
    innings: 1, over: 0, ball: 1, battingTeam: 'A', bowlingTeam: 'B',
    striker: 'Asha', nonStriker: 'Bela', bowler: 'Chitra',
    batRuns: 0, extras: 0, extraType: null, runs: 0, isLegal: true, wicket: null,
    score: { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 }, target: null,
  };
  const ball = { ...base, ...change };
  return { ...ball, runs: ball.batRuns + ball.extras, isLegal: ball.extraType !== 'wide' && ball.extraType !== 'no-ball' };
}

const out = (kind: NonNullable<Delivery['wicket']>['kind'], fielder: string | null = null, change: Partial<Delivery> = {}) =>
  delivery({ ...change, wicket: { kind, player: 'Asha', fielder } });

const only = (...balls: Delivery[]) => buildScorecard(balls)[0]!;

describe('overs and run rate', () => {
  it('counts six legal balls to an over', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(27), '4.3');
  });

  it('treats 4.3 overs as four and a half', () => {
    assert.equal(runRate(27, 27), 6);
    assert.equal(runRate(5, 0), 0);
  });
});

describe('who gets charged for what', () => {
  it('a wide is a run to the team and the bowler, but not a ball', () => {
    const card = only(delivery({ extras: 1, extraType: 'wide' }));
    assert.equal(card.runs, 1);
    assert.equal(card.legalBalls, 0);
    assert.equal(card.batters[0]!.balls, 0);
    assert.equal(card.bowlers[0]!.runs, 1);
  });

  it('a no-ball hit for four is five runs, a ball faced, and still a four', () => {
    const card = only(delivery({ batRuns: 4, extras: 1, extraType: 'no-ball' }));
    assert.equal(card.runs, 5);
    assert.equal(card.legalBalls, 0);
    assert.deepEqual([card.batters[0]!.runs, card.batters[0]!.balls, card.batters[0]!.fours], [4, 1, 1]);
    assert.equal(card.bowlers[0]!.runs, 5);
  });

  it('a leg bye is not charged to the bowler or credited to the batter', () => {
    const card = only(delivery({ extras: 1, extraType: 'leg-bye' }));
    assert.equal(card.runs, 1);
    assert.equal(card.legalBalls, 1);
    assert.equal(card.batters[0]!.runs, 0);
    assert.equal(card.bowlers[0]!.runs, 0);
  });

  it('a run out is a team wicket but not a bowler wicket', () => {
    const card = only(out('run out', 'Devi'));
    assert.equal(card.wickets, 1);
    assert.equal(card.bowlers[0]!.wickets, 0);
    assert.equal(card.batters[0]!.out, 'run out (Devi)');
  });

  it('the chasing side knows its target', () => {
    assert.equal(only(delivery({ innings: 2, target: 150 })).target, 150);
  });
});

describe('one over scored by hand', () => {
  const over = [
    delivery({ batRuns: 4 }),
    delivery({ batRuns: 6 }),
    delivery({ extras: 1, extraType: 'bye' }),
    delivery({ extras: 2, extraType: 'leg-bye' }),
    delivery({ extras: 5, extraType: 'wide' }),
    delivery({ batRuns: 1, extras: 1, extraType: 'no-ball' }),
    out('stumped', 'Devi'),
    delivery({ striker: 'Esha', wicket: { kind: 'caught', player: 'Esha', fielder: 'Farah' } }),
  ];

  it('gives every batter and bowler the right figures', () => {
    const card = only(...over);
    assert.deepEqual([card.runs, card.wickets, card.legalBalls, card.extras], [20, 2, 6, 9]);
    assert.deepEqual(card.batters, [
      { name: 'Asha', runs: 11, balls: 6, fours: 1, sixes: 1, out: 'st Devi b Chitra' },
      { name: 'Bela', runs: 0, balls: 0, fours: 0, sixes: 0, out: null },
      { name: 'Esha', runs: 0, balls: 1, fours: 0, sixes: 0, out: 'c Farah b Chitra' },
    ]);
    assert.deepEqual(card.bowlers, [{ name: 'Chitra', legalBalls: 6, runs: 17, wickets: 2 }]);
  });
});

describe('each kind of ball', () => {
  it('is marked and described the way a scorer would', () => {
    const table: [Delivery, string, string][] = [
      [delivery(), '•', 'No run'],
      [delivery({ batRuns: 1 }), '1', '1 run'],
      [delivery({ batRuns: 2 }), '2', '2 runs'],
      [delivery({ batRuns: 4 }), '4', 'Four'],
      [delivery({ batRuns: 6 }), '6', 'Six'],
      [delivery({ extras: 1, extraType: 'wide' }), 'wd', 'Wide'],
      [delivery({ extras: 5, extraType: 'wide' }), '5wd', 'Wide, 5 runs in all'],
      [delivery({ extras: 1, extraType: 'no-ball' }), 'nb', 'No-ball'],
      [delivery({ extras: 1, batRuns: 4, extraType: 'no-ball' }), '5nb', 'No-ball, and four off the bat'],
      [delivery({ extras: 1, batRuns: 1, extraType: 'no-ball' }), '2nb', 'No-ball, and 1 run off the bat'],
      [delivery({ extras: 1, extraType: 'bye' }), '1b', '1 bye'],
      [delivery({ extras: 2, extraType: 'leg-bye' }), '2lb', '2 leg byes'],
      [out('bowled'), 'W', 'Out! Asha, b Chitra'],
      [out('lbw'), 'W', 'Out! Asha, lbw b Chitra'],
      [out('caught', 'Devi'), 'W', 'Out! Asha, c Devi b Chitra'],
      [out('caught', 'Chitra'), 'W', 'Out! Asha, c & b Chitra'],
      [out('stumped', 'Devi'), 'W', 'Out! Asha, st Devi b Chitra'],
      [out('run out', 'Devi'), 'W', 'Out! Asha, run out (Devi)'],
    ];
    assert.deepEqual(table.map(([ball]) => [ballMark(ball), describeBall(ball)]), table.map(([, mark, text]) => [mark, text]));
  });
});

describe('who faces the next ball', () => {
  it('the batters cross for an odd number of runs, but not for the penalty run of a wide', () => {
    assert.equal(nextStriker(delivery({ batRuns: 1 })), 'Bela');
    assert.equal(nextStriker(delivery({ batRuns: 2 })), 'Asha');
    assert.equal(nextStriker(delivery({ extras: 3, extraType: 'leg-bye' })), 'Bela');
    assert.equal(nextStriker(delivery({ extras: 1, extraType: 'wide' })), 'Asha');
  });

  it('the next over is bowled from the other end', () => {
    assert.equal(nextStriker(delivery({ ball: 6 })), 'Bela');
    assert.equal(nextStriker(delivery({ ball: 6, batRuns: 1 })), 'Asha');
  });

  it("after a wicket in the middle of an over it's the new batter, who isn't known yet", () => {
    assert.equal(nextStriker(out('bowled', null, { ball: 3 })), null);
  });

  it('after a wicket on the last ball, the batter at the other end faces the next over', () => {
    assert.equal(nextStriker(out('caught', 'Devi', { ball: 6 })), 'Bela');
    assert.equal(nextStriker(out('run out', 'Devi', { ball: 6 })), null); // depends on which end it was at
  });
});

describe('match result', () => {
  const chase = (runs: number, wickets: number, legalBalls: number) =>
    matchResult(delivery({ innings: 2, target: 150, score: { runs, wickets, legalBalls, overs: '', runRate: 0 } }));

  it('knows a win, a loss, a tie and a match still going', () => {
    assert.equal(chase(150, 4, 90), 'A won by 6 wickets');
    assert.equal(chase(152, 9, 120), 'A won by 1 wicket');
    assert.equal(chase(140, 5, 120), 'B won by 9 runs');
    assert.equal(chase(100, 10, 80), 'B won by 49 runs');
    assert.equal(chase(149, 5, 120), 'Match tied');
    assert.equal(chase(149, 5, 119), null);
  });
});

/** Written down by hand, so a change to the scripts can't go unnoticed. */
const RESULTS = [
  'Kochi Kingfishers won by 4 wickets',
  'Shimla Snowcaps won by 6 wickets',
  'Shimla Snowcaps won by 43 runs',
  'Shimla Snowcaps won by 9 wickets',
  'Shimla Snowcaps won by 15 runs',
];

for (let index = 0; index < SCRIPT_COUNT; index += 1) {
  describe(`match script ${index}`, () => {
    const { deliveries } = scriptFor(index);

    it('has totals that match a scorecard added up separately', () => {
      for (const innings of [1, 2] as const) {
        const balls = deliveries.filter((ball) => ball.innings === innings);
        for (let count = 1; count <= balls.length; count += 1) {
          const card = only(...balls.slice(0, count));
          const { runs, wickets, legalBalls, runRate: rate } = balls[count - 1]!.score;
          assert.deepEqual([card.runs, card.wickets, card.legalBalls], [runs, wickets, legalBalls]);
          assert.equal(rate, Number(runRate(card.runs, card.legalBalls).toFixed(2)));
        }
        const card = only(...balls);
        const batted = card.batters.reduce((sum, line) => sum + line.runs, 0);
        assert.equal(batted + card.extras, card.runs);
      }
    });

    it('obeys the laws', () => {
      const bowlerOf = new Map<string, string>();
      const oversBy = new Map<string, number>();
      let freeHit = false;
      let previous: Delivery | undefined;
      for (const ball of deliveries) {
        if (previous?.innings !== ball.innings) freeHit = false;
        const key = `${ball.innings}-${ball.over}`;
        if (!bowlerOf.has(key)) {
          bowlerOf.set(key, ball.bowler);
          const bowlerKey = `${ball.innings}-${ball.bowler}`;
          oversBy.set(bowlerKey, (oversBy.get(bowlerKey) ?? 0) + 1);
          assert.notEqual(ball.bowler, bowlerOf.get(`${ball.innings}-${ball.over - 1}`), 'two overs in a row');
        }
        assert.equal(ball.bowler, bowlerOf.get(key), 'one bowler per over');
        assert.notEqual(ball.striker, ball.nonStriker);
        assert.ok(ball.ball >= 1 && ball.ball <= 6);
        if (freeHit && ball.wicket) assert.equal(ball.wicket.kind, 'run out');
        freeHit = ball.extraType === 'no-ball' || (freeHit && ball.extraType === 'wide');

        // Player 6 keeps wicket: never bowls, and makes every stumping.
        const keeper = TEAMS.find((team) => team.name === ball.bowlingTeam)!.players[5];
        assert.notEqual(ball.bowler, keeper);
        if (ball.wicket?.kind === 'stumped') assert.equal(ball.wicket.fielder, keeper);
        previous = ball;
      }
      for (const overs of oversBy.values()) assert.ok(overs <= 4, 'four overs each at most');
    });

    it('ends each innings when ten wickets fall, the overs run out or the target is reached, and not before', () => {
      for (const innings of [1, 2]) {
        const balls = deliveries.filter((ball) => ball.innings === innings);
        const isOver = (ball: Delivery) =>
          ball.score.wickets === 10 || ball.score.legalBalls === OVERS_PER_INNINGS * 6 || (ball.target !== null && ball.score.runs >= ball.target);
        assert.deepEqual(balls.map(isOver), balls.map((_, i) => i === balls.length - 1));
      }
    });

    it('has the right batters at the right ends, and numbers every ball', () => {
      let order: string[] = [];
      let [striker, nonStriker] = ['', ''];
      let [legalBalls, nextBatter, firstInnings] = [0, 0, 0];
      deliveries.forEach((ball, position) => {
        const before = deliveries[position - 1];
        if (before?.innings !== ball.innings) {
          order = TEAMS.find((team) => team.name === ball.battingTeam)!.players;
          [striker, nonStriker] = [order[0]!, order[1]!];
          [legalBalls, nextBatter] = [0, 2];
        }
        if (ball.innings === 1) firstInnings += ball.batRuns + ball.extras;

        const isLegal = ball.extraType !== 'wide' && ball.extraType !== 'no-ball';
        assert.deepEqual([ball.striker, ball.nonStriker], [striker, nonStriker]);
        assert.deepEqual([ball.over, ball.ball, ball.isLegal], [Math.floor(legalBalls / 6), (legalBalls % 6) + 1, isLegal]);
        assert.deepEqual([ball.runs, ball.target], [ball.batRuns + ball.extras, ball.innings === 1 ? null : firstInnings + 1]);
        if (isLegal) legalBalls += 1;
        assert.equal(ball.score.overs, formatOvers(legalBalls));

        if (ball.wicket) striker = order[nextBatter++]!;
        const ran = ball.extraType === 'bye' || ball.extraType === 'leg-bye' ? ball.extras : ball.batRuns;
        if (ran % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
        if (isLegal && legalBalls % 6 === 0) [striker, nonStriker] = [nonStriker, striker];

        // The on-strike marker may only say "don't know" straight after a wicket, and is otherwise right.
        const marked = nextStriker(ball);
        if (marked === null) assert.ok(ball.wicket, 'no striker marked after an ordinary ball');
        else if (deliveries[position + 1]?.innings === ball.innings) assert.equal(marked, striker);
      });
    });

    it('stops as soon as it is decided, with the right result', () => {
      const finishedAt = deliveries.findIndex((ball) => matchResult(ball) !== null);
      assert.equal(finishedAt, deliveries.length - 1);
      assert.equal(matchResult(deliveries.at(-1)!), RESULTS[index]);
    });
  });
}
