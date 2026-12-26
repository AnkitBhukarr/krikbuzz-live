import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numbersIn, problemWith, withCapitals } from '../server/ai/checks.ts';
import { factsOf } from '../server/commentary.ts';
import { SCRIPT_COUNT, scriptFor } from '../server/matchScript.ts';
import { checkedSummary, inningsFacts, plainSummary } from '../server/summaries.ts';
import type { Delivery } from '../shared/cricket.ts';

// What our checks accept and refuse, tried on real balls from the five scripts. No database.

const ALL = Array.from({ length: SCRIPT_COUNT }, (_, loop) => scriptFor(loop).deliveries).flat();
const factsOfFirst = (fits: (ball: Delivery) => boolean) => factsOf(ALL.find(fits)!);
const SIX = factsOfFirst((ball) => ball.innings === 2 && ball.batRuns === 6 && ball.extraType === null);
const FOUR = factsOfFirst((ball) => ball.batRuns === 4 && ball.extraType === null);
const CAUGHT = factsOfFirst((ball) => ball.wicket?.kind === 'caught' && ball.wicket.fielder !== ball.bowler);
const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const SUFFIXES = ['', 'st', 'nd', 'rd', 'th', 'th', 'th', 'th', 'th', 'th', 'th'];

/** The facts of one finished innings, as its summary is given them. */
function inningsOf(loop: number, innings: number) {
  const balls = scriptFor(loop).deliveries.map((delivery, index) => ({ type: 'ball' as const, matchId: 'demo', seq: index + 1, loop, at: '', ...delivery }));
  return inningsFacts(balls.filter((ball) => ball.innings === innings));
}

test('ordinary good lines pass, on every ball of each kind in all five scripts', () => {
  type Facts = ReturnType<typeof factsOf>;
  const out = (facts: Facts) => facts.wicket!.player;
  const fielder = (facts: Facts) => facts.wicket!.fielder!;
  const caught = (ball: Delivery) => ball.wicket?.kind === 'caught' && ball.wicket.fielder !== ball.bowler;
  const hit = (runs: number) => (ball: Delivery) => ball.batRuns === runs && ball.extraType === null && ball.wicket === null;
  const dot = (ball: Delivery) => ball.runs === 0 && ball.wicket === null;
  const lines: [(ball: Delivery) => boolean, (facts: Facts) => string][] = [
    [caught, (f) => `${f.bowler} strikes! ${out(f)} miscues it and ${fielder(f)} takes a fine catch.`],
    [caught, (f) => `Gone! ${out(f)} goes for a big hit but only finds ${fielder(f)}, ${f.battingTeam} now ${f.score}.`],
    [caught, (f) => `${out(f)} goes for a six but finds ${fielder(f)} in the deep.`],
    [caught, (f) => `${out(f)} holes out, WHAT A CATCH by ${fielder(f)}!`],
    [(ball) => ball.wicket !== null, (f) => `OUT! ${f.bowler} removes ${out(f)}, and ${f.battingTeam} lose their ${ORDINALS[Number(f.score.split('/')[1])]} wicket at ${f.score}.`],
    [(ball) => ball.wicket?.kind === 'bowled', (f) => `Clean bowled! ${f.bowler} beats ${out(f)} all ends up.`],
    [(ball) => ball.wicket?.kind === 'lbw', (f) => `${f.bowler} traps ${out(f)} in front, and the finger goes up.`],
    [(ball) => ball.wicket?.kind === 'run out', (f) => `Disaster for ${f.battingTeam}: ${out(f)} is run out by a sharp throw from ${fielder(f)}.`],
    [hit(6), (f) => `${f.striker} launches ${f.bowler} high over long-on for a huge six!`],
    [hit(6), (f) => `SIX! ${f.striker} clears the ropes with ease, ${f.battingTeam} move to ${f.score}.`],
    [hit(6), (f) => `${f.striker} steps out and deposits it into the crowd, MAXIMUM!`],
    [hit(6), (f) => `What a strike from ${f.striker}, that one has sailed all the way!`],
    [hit(4), (f) => `${f.striker} drives ${f.bowler} through the covers for four.`],
    [hit(4), (f) => `FOUR! ${f.striker} pulls it away to the boundary, ${f.battingTeam} ${f.score}.`],
    [hit(4), (f) => `Glorious from ${f.striker}, that's gone for four.`],
    [hit(4), (f) => `${f.striker} cuts hard past point, BOUNDARY!`],
    [dot, (f) => `${f.bowler} beats ${f.striker} outside off, no run.`],
    [dot, (f) => `${f.striker} looks for four but finds the fielder.`],
    [dot, (f) => `Good length from ${f.bowler}, and ${f.striker} defends it back down the pitch.`],
    [dot, (f) => `${f.striker} ducks under a sharp bouncer from ${f.bowler}.`],
    [(ball) => ball.extraType === 'wide', (f) => `${f.bowler} strays down the leg side and the umpire signals a wide.`],
    [(ball) => ball.extraType === 'wide', (f) => `Too wide from ${f.bowler}, a free run for ${f.battingTeam}.`],
    [hit(1), (f) => `${f.striker} works ${f.bowler} into the leg side for a quick single.`],
    [hit(1), (f) => `${f.striker} dabs it to third man, just the one run.`],
    [(ball) => hit(1)(ball) && ball.target !== null, (f) => `${f.striker} keeps the chase ticking, ${f.battingTeam} need ${f.runsNeeded} from ${f.ballsLeft} balls.`],
  ];
  for (const [fits, write] of lines) {
    const balls = ALL.filter(fits);
    assert.ok(balls.length > 0, write.toString());
    for (const ball of balls) {
      const facts = factsOf(ball);
      assert.equal(problemWith(write(facts), facts), null, write(facts));
    }
  }
});

test('a name from outside the match is caught in a comparison, even at the start of a sentence', () => {
  const { striker } = SIX;
  for (const text of [`Kohli-esque from ${striker}!`, `Dhoni-like calm from ${striker}.`, `What a hit. Gayle-style power from ${striker}.`, `A Dhoni-style finish from ${striker}`, `Shades of Dhoni-esque calm from ${striker}.`]) {
    assert.match(problemWith(text, SIX) ?? 'accepted', /"(Kohli|Dhoni|Gayle)" is not in the facts/, text);
  }
  // Otherwise the first word of a sentence is capitalised anyway, so it isn't checked.
  assert.equal(problemWith(`That's huge from ${striker}! It's gone all the way.`, SIX), null);
  // An everyday word in a comparison is not a name.
  for (const ball of ALL.filter((ball) => ball.wicket?.kind === 'caught' && ball.wicket.fielder !== ball.bowler)) {
    const facts = factsOf(ball);
    assert.equal(problemWith(`Cat-like reflexes from ${facts.wicket!.fielder} to send back ${facts.wicket!.player}!`, facts), null);
    assert.equal(problemWith(`Laser-like accuracy from ${facts.bowler}, and ${facts.wicket!.player} has to go.`, facts), null);
  }
  // Summaries get the same check.
  const facts = inningsOf(0, 2);
  const plain = plainSummary(facts);
  const highlights = [`Dhoni-like calm from ${facts.topBatters[0]!.name} saw ${facts.battingTeam} home.`, plain.highlights[1]!, plain.highlights[2]!];
  assert.equal(checkedSummary({ headline: plain.headline, highlights }, facts), null);
});

test('counts of earlier events are refused in digits, as "first", and without a number', () => {
  const { striker } = SIX;
  for (const [text, why] of [
    [`${striker} launches his 2nd six of the over!`, /2nd six/],
    [`${striker} hits his first six of the innings.`, /first six/],
    [`Another six for ${striker}!`, /Another/],
    [`Back-to-back sixes from ${striker}!`, /Back-to-back/],
    [`${striker} makes it consecutive maximums.`, /consecutive/],
    [`Successive boundaries for ${striker}.`, /Successive/],
    [`Boundaries in a row for ${striker}.`, /in a row/],
    [`${striker} clears the rope again.`, /again/],
  ] as const) {
    assert.match(problemWith(text, SIX) ?? 'accepted', why, text);
  }
  // "His 50" is a fifty, and a fifty needs the facts to show one, even with 50 in them.
  const fifty = factsOfFirst((ball) => numbersIn(factsOf(ball)).has('50') && ball.wicket === null);
  assert.match(problemWith(`${fifty.striker} brings up his 50 in style.`, fifty) ?? 'accepted', /fifty/);
  assert.equal(problemWith(`${fifty.striker} brings up his 50 in style.`, fifty, ['fifty']), null);
  assert.match(problemWith('Kochi Kingfishers bring up their 100.', { team: 'Kochi Kingfishers', runs: 100 }) ?? 'accepted', /hundred/);
});

test('"their third wicket" passes when the score shows three down, and not otherwise', () => {
  const wickets = ALL.filter((ball) => ball.wicket !== null);
  for (const ball of wickets) {
    const facts = factsOf(ball);
    const down = ball.score.wickets;
    for (const nth of [ORDINALS[down], `${down}${SUFFIXES[down]}`]) {
      assert.equal(problemWith(`${facts.bowler} strikes, and ${facts.battingTeam} lose their ${nth} wicket at ${facts.score}.`, facts), null, `${nth} at ${facts.score}`);
      assert.equal(problemWith(`The ${nth} wicket falls, and ${facts.battingTeam} are ${facts.score}.`, facts), null, `${nth} at ${facts.score}`);
      assert.equal(problemWith(`${facts.battingTeam} lose their ${nth} wicket for ${facts.score.split('/')[0]}.`, facts), null, `${nth} at ${facts.score}`);
      // Other everyday ways of giving the team's wicket.
      const Nth = nth!.charAt(0).toUpperCase() + nth!.slice(1);
      assert.equal(problemWith(`${Nth} wicket down! ${facts.striker} has to go.`, facts), null, `${Nth} wicket down at ${facts.score}`);
      assert.equal(problemWith(`${facts.battingTeam} lose a ${nth} wicket as ${facts.striker} departs.`, facts), null, `lose a ${nth} at ${facts.score}`);
      // The bowler's own count, which the facts don't show, even when it is the same number.
      for (const text of [`A ${nth} wicket for ${facts.bowler}!`, `That is ${facts.bowler}'s ${nth} wicket.`, `The ${nth} wicket for ${facts.bowler}.`, `${facts.bowler} picks up his ${nth} wicket.`]) {
        assert.match(problemWith(text, facts) ?? 'accepted', /wicket" is not something the facts can show/, text);
      }
    }
  }
  const third = factsOf(wickets.find((ball) => ball.score.wickets === 3)!);
  assert.match(problemWith(`${third.battingTeam} lose their fourth wicket.`, third) ?? 'accepted', /fourth wicket/);
  // "His third wicket" is the bowler's own count, which the facts don't show.
  assert.match(problemWith(`${third.bowler} picks up his third wicket.`, third) ?? 'accepted', /third wicket/);
  // "Fell for one of the oldest tricks" is not a score; "falls for one." is.
  assert.equal(problemWith(`${third.striker} fell for one of the oldest tricks in the book.`, third), null);
  assert.match(problemWith(`${third.striker} falls for one.`, third) ?? 'accepted', /batter's score/);
  // Catches are counted too: one ball can't show the second catch of the day.
  assert.match(problemWith(`That is the second catch of the day for ${CAUGHT.bowlingTeam}.`, CAUGHT) ?? 'accepted', /second catch/);
});

test('"four" and "six" are shots, and checked as numbers only before something counted', () => {
  const dots = ALL.filter((ball) => ball.runs === 0 && ball.wicket === null);
  for (const ball of dots) assert.equal(problemWith(`${ball.striker} looks for four but finds the fielder.`, factsOf(ball)), null);
  for (const ball of ALL.filter((ball) => ball.wicket?.kind === 'caught' && ball.wicket.fielder !== ball.bowler)) {
    assert.equal(problemWith(`${ball.wicket!.player} goes for a six but finds ${ball.wicket!.fielder} in the deep.`, factsOf(ball)), null);
  }
  // A count is still a number: this dot ball has no 1, 4 or 6 anywhere in its facts.
  const dot = factsOf(dots.find((ball) => !['1', '4', '6'].some((number) => numbersIn(factsOf(ball)).has(number)))!);
  for (const text of [`${dot.bowler} has given away four runs`, `Six balls without a run for ${dot.striker}`, `${dot.striker} has hit six fours`]) {
    assert.match(problemWith(text, dot) ?? 'accepted', /the number (four|Six|six) is not in the facts/, text);
  }
  // So are runs to win, more runs, and runs an over: this chase ball has no 4 or 6 in its facts.
  const chase = factsOfFirst((ball) => ball.target !== null && ball.wicket === null && !['4', '6'].some((number) => numbersIn(factsOf(ball)).has(number)));
  for (const text of [`${chase.battingTeam} need four to win now.`, `${chase.battingTeam} need six more runs.`, `${chase.battingTeam} need six an over from here.`]) {
    assert.match(problemWith(text, chase) ?? 'accepted', /the number (four|six) is not in the facts/, text);
  }
  // "Out for six" is the shot on a ball hit for six, but a batter's score on a wicket ball, and so is "out for 4".
  for (const ball of ALL.filter((ball) => ball.batRuns === 6)) {
    assert.equal(problemWith(`${ball.striker} charges out for six over the bowler's head!`, factsOf(ball)), null);
  }
  assert.match(problemWith(`${CAUGHT.wicket!.player} is out for six.`, CAUGHT) ?? 'accepted', /"out for six" is a batter's score/);
  assert.match(problemWith(`${FOUR.striker} steps out for 4.`, FOUR) ?? 'accepted', /"out for 4" is a batter's score/);
});

test('a shout in capitals passes when it is a cricket word or in the facts, and a team may be singular', () => {
  assert.equal(problemWith(`${SIX.striker} sends it into the stands, MAXIMUM!`, SIX), null);
  assert.equal(problemWith(`${SIX.striker} dances down and goes BIG over long-on!`, SIX), null);
  assert.equal(problemWith(`${FOUR.striker} times it beautifully, BOUNDARY!`, FOUR), null);
  assert.equal(problemWith(`${CAUGHT.wicket!.player} holes out, WHAT A CATCH by ${CAUGHT.wicket!.fielder}!`, CAUGHT), null);
  assert.equal(problemWith(`What a hit from ${SIX.striker.toUpperCase()}!`, SIX), null);
  for (const ball of ALL.filter((ball) => ball.wicket?.kind === 'bowled')) {
    assert.equal(problemWith(`${ball.bowler} hits the stumps, BOWLED HIM!`, factsOf(ball)), null);
  }
  for (const ball of ALL.filter((ball) => ball.batRuns === 6)) {
    assert.equal(problemWith(`${ball.striker} has hit that a long way, WHAT A HIT!`, factsOf(ball)), null);
  }
  assert.equal(problemWith(`${CAUGHT.wicket!.player} picks out ${CAUGHT.wicket!.fielder}, THAT IS OUT!`, CAUGHT), null);
  // A name in capitals is still a name.
  assert.match(problemWith(`${SIX.striker} goes BAZBALL on this one`, SIX) ?? 'accepted', /BAZBALL/);
  assert.match(problemWith(`${SIX.striker} clears the rope, IT IS KOHLI ALL OVER!`, SIX) ?? 'accepted', /KOHLI/);
  // "Kingfishers" is in the facts, so "Kingfisher" is fine; a team from outside still isn't.
  const kochi = CAUGHT.bowlingTeam === 'Kochi Kingfishers' ? CAUGHT : SIX;
  assert.equal(problemWith(`The Kingfisher attack strikes as ${kochi.striker} edges it.`, kochi), null);
  assert.match(problemWith(`The Super King attack strikes as ${kochi.striker} edges it.`, kochi) ?? 'accepted', /Super/);
});

test("a batter's own score is refused: one ball's facts never show it", () => {
  const { player, fielder } = CAUGHT.wicket!;
  for (const [text, why] of [
    [`${player} departs for a duck!`, /duck/],
    [`${player} goes for a golden duck, caught by ${fielder}.`, /golden duck/],
    [`${player} is out for 0.`, /out for 0/],
    [`${player} walks back for nothing.`, /walks back for nothing/],
    [`${player} falls in single figures.`, /single figures/],
  ] as const) {
    assert.match(problemWith(text, CAUGHT) ?? 'accepted', why, text);
  }
  // Shots are not scores.
  assert.equal(problemWith(`${CAUGHT.striker} steps out for a big hit, and ${fielder} takes it.`, CAUGHT), null);
  assert.equal(problemWith(`${FOUR.striker} drives, and that's gone for four.`, FOUR), null);
  // A team that is all out may be out for its total, but before that the total isn't a batter's score.
  const allOut = factsOfFirst((ball) => ball.score.wickets === 10);
  assert.equal(problemWith(`${allOut.battingTeam} are all out for ${allOut.score.split('/')[0]}.`, allOut), null);
  const runs = CAUGHT.score.split('/')[0]!;
  for (const text of [`${player} falls for ${runs}.`, `${player} fell for ${runs}.`, `${player} departed for ${runs}.`, `${player} walked back for ${runs}.`]) {
    assert.match(problemWith(text, CAUGHT) ?? 'accepted', /batter's score/, text);
  }
});

test('"one" before something counted, and compound number words, are checked as numbers', () => {
  // A dot ball with no 1 anywhere in its facts.
  const dot = factsOfFirst((ball) => ball.runs === 0 && ball.wicket === null && !numbersIn(factsOf(ball)).has('1'));
  assert.match(problemWith(`${dot.bowler} gives away just one run there.`, dot) ?? 'accepted', /the number one/);
  // Elsewhere "one" is a pronoun, and before a verb such as "runs" too.
  assert.equal(problemWith(`What a one from ${dot.bowler}, that is one of the best balls today.`, dot), null);
  assert.equal(problemWith(`${CAUGHT.wicket!.fielder} takes a stunning one-handed catch!`, CAUGHT), null);
  for (const ball of ALL.filter((ball) => ball.batRuns === 4 && ball.extraType === null)) {
    assert.equal(problemWith('Edged, and that one runs away to the third man boundary for four.', factsOf(ball)), null);
  }
  // "Twenty-one" is 21, not 20.
  const twenty = factsOfFirst((ball) => numbersIn(factsOf(ball)).has('20') && !numbersIn(factsOf(ball)).has('21'));
  assert.match(problemWith(`${twenty.battingTeam} still need twenty-one.`, twenty) ?? 'accepted', /twenty-one/);
  assert.match(problemWith(`${twenty.battingTeam} still need twenty one.`, twenty) ?? 'accepted', /twenty one/);
});

test('a summary may give the innings\' or a bowler\'s overs, "20" for 20.0, and no other bare number', () => {
  const full = inningsOf(0, 1); // 20.0 overs, with neither 20 nor 4 anywhere else in its facts
  assert.equal(full.overs, '20.0');
  assert.ok(!numbersIn(full).has('20') && !numbersIn(full).has('4'));
  const plain = plainSummary(full);
  const third = (highlight: string) => ({ headline: plain.headline, highlights: [plain.highlights[0]!, plain.highlights[1]!, highlight] });
  const bowler = full.topBowlers[0]!; // 4.0 overs
  assert.notEqual(checkedSummary({ ...third(`${bowler.name} took ${bowler.wickets} for ${bowler.runs} in 4 overs.`), headline: `${full.battingTeam} made ${full.score} in 20 overs` }, full), null);
  assert.notEqual(checkedSummary({ ...third(`${bowler.name} went for ${bowler.runs} in his four overs.`), headline: `A 20-over total of ${full.score} for ${full.battingTeam}` }, full), null);
  for (const made of [`${full.battingTeam} hit 20 sixes in the innings.`, `${bowler.name} took 4 wickets.`, `${bowler.name} went for ${bowler.runs} in his three overs.`]) {
    assert.equal(checkedSummary(third(made), full), null, made);
  }
  // A chase won in 18.2 overs did not take 20.
  const chase = inningsOf(0, 2);
  assert.equal(chase.overs, '18.2');
  for (const headline of [`${chase.battingTeam} got there in 20 overs`, `A 20-over total of ${chase.score} for ${chase.battingTeam}`]) {
    assert.equal(checkedSummary({ headline, highlights: plainSummary(chase).highlights }, chase), null, headline);
  }
});

test('a summary may give the score of a top batter who was out, which its facts show, and no other', () => {
  for (let loop = 0; loop < SCRIPT_COUNT; loop += 1) {
    for (const innings of [1, 2]) {
      const facts = inningsOf(loop, innings);
      const plain = plainSummary(facts);
      const first = (highlight: string) => ({ headline: plain.headline, highlights: [highlight, plain.highlights[1]!, plain.highlights[2]!] });
      const out = facts.topBatters.filter((line) => line.out !== 'not out');
      for (const batter of out) {
        const runOut = batter.out.startsWith('run out') ? [`${batter.name} was run out for ${batter.runs}.`] : [];
        for (const made of [`${batter.name} was dismissed for ${batter.runs}.`, `${batter.name} fell for ${batter.runs}.`, ...runOut]) {
          assert.notEqual(checkedSummary(first(made), facts), null, made);
        }
      }
      // A score nobody was out for: 99, or the runs of a batter who is not out.
      const notOut = facts.topBatters.filter((line) => line.out === 'not out' && !out.some((batter) => batter.runs === line.runs));
      for (const made of [`${facts.topBatters[0]!.name} was dismissed for 99.`, ...notOut.map((batter) => `${batter.name} was dismissed for ${batter.runs}.`)]) {
        assert.equal(checkedSummary(first(made), facts), null, made);
      }
      // An out batter's score belongs to that batter: not to the team, nor to another batter.
      for (const batter of out) {
        const total = Number(facts.score.split('/')[0]);
        if (batter.runs === total) continue;
        const someoneElse = facts.topBatters.find((line) => line.name !== batter.name && line.runs !== batter.runs);
        const false_ = [`${facts.battingTeam} were all out for ${batter.runs}.`, ...(someoneElse ? [`${someoneElse.name} was dismissed for ${batter.runs}.`] : [])];
        for (const made of false_) assert.equal(checkedSummary(first(made), facts), null, made);
      }
    }
  }
});

test('names the AI wrote in small letters get their capitals back, and nothing else changes', () => {
  const [bowler, striker] = [SIX.bowler, SIX.striker];
  const line = `${bowler.toLowerCase()} to ${striker.split(' ')[1]!.toLowerCase()}, and it is a huge six.`;
  assert.equal(withCapitals(line, SIX), `${bowler} to ${striker.split(' ')[1]}, and it is a huge six.`);
  assert.equal(withCapitals(`Runs for the ${SIX.battingTeam.toLowerCase()}!`, SIX), `Runs for the ${SIX.battingTeam}!`);
  const right = `${striker} hits it hard. GONE, says ${bowler.toUpperCase()}!`;
  assert.equal(withCapitals(right, SIX), right);
});
