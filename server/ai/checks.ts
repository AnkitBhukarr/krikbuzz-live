import { TEAMS } from '../matchScript.ts';

// The AI writes commentary and summaries from facts we give it. These checks throw out
// anything it says that the facts don't support, and the caller then uses a plain line
// written by our code instead. That is how we stop it inventing stats.

const PLAYERS = TEAMS.flatMap((team) => team.players);

/** Claims no single ball or innings can support, whatever the facts say. */
const NEVER = /\b(records?|career|debut|milestones?|hat[- ]?tricks?|personal best|world cup|ipl|tournament|season|rankings?|averages?|strike rate|economy|maidens?)\b/i;

/** Words that point back at earlier balls ("another six", "beaten again"): the facts never show those. */
const EARLIER = /\b(another|again|back[- ]to[- ]back|consecutive|successive|in a row|twice|thrice)\b/i;

/** Counting earlier events ("his second six", "his 1st four"): the facts never show those. */
const COUNTED = /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\s+(fours?|six(?:es)?|boundar\w*|wickets?|dots?|dot balls?|times?|maximums?)\b/gi;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/**
 * Numbers written as words, checked like digits: "out for eleven" needs 11 in the facts. Not
 * fifty or hundred, which are milestones, checked on their own below.
 */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, dozen: 12,
};
/** Tens and a unit make one number: "twenty-one" and "twenty one" are 21, not 20. */
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORD = new RegExp(
  `\\b(?:(${Object.keys(TENS).join('|')})[- ](one|two|three|four|five|six|seven|eight|nine)|${Object.keys(NUMBER_WORDS).join('|')})\\b`,
  'gi',
);

/**
 * Things that are counted. "One", "four" and "six" are numbers only just before one of these
 * ("four runs", "one ball"). Elsewhere they are a pronoun or a shot: "what a one", "goes for
 * six". Only "overs" in the plural: "six over long-on" is a shot.
 */
const COUNTED_THING = /^[\s-]+(balls?|overs|wickets?|runs?|fours?|six(es)?|boundar(y|ies)|extras?|wides?|(leg[\s-])?byes?|no[\s-]balls?|dots?|deliver(y|ies)|maidens?|catch(es)?)\b/i;

/**
 * A batter's own score, which one ball's facts never show: "out for 12", "departs for a duck",
 * "single figures". A shot is not a score: "steps out for a big hit", "gone for four".
 */
const BATTER_SCORE = new RegExp(
  `\\b(?:(?:a|golden|diamond|first[- ]ball) duck|single figures|(?:out|departs|dismissed|falls|walks back) for (\\d+|zero|nought|nothing|fifty|${Object.keys(NUMBER_WORDS).join('|')}))\\b`,
  'gi',
);

/** Milestones: allowed only when the caller says the facts show one. "His 50" is a fifty too. */
const MILESTONES: [RegExp, string][] = [
  [/\b(fifty|fifties|half[- ]centur(y|ies)|(his|her|their) 50)\b/i, 'fifty'],
  [/\b(centur(y|ies)|hundreds?|tons?|(his|her|their) 100)\b/i, 'hundred'],
  [/\b(five[- ]fors?|fifers?|five[- ]wicket)\b/i, 'five-for'],
];

/** Words a commentator may shout in capitals: "SIX!", "WHAT A CATCH". */
const SHOUTS = new Set([
  'six', 'four', 'out', 'wicket', 'boundary', 'maximum', 'bowled', 'caught', 'catch', 'what', 'big',
  'huge', 'gone', 'dropped', 'howzat', 'wow', 'yes', 'no', 'oh', 'shot', 'beauty',
]);

/** Every number in the facts, as written: 4, 4.3, 120. Numbers inside text count too ("87/3"). */
export function numbersIn(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'number') into.add(String(value));
  else if (typeof value === 'string') for (const number of value.match(/\d+(?:\.\d+)?/g) ?? []) into.add(number);
  else if (Array.isArray(value)) for (const item of value) numbersIn(item, into);
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) numbersIn(item, into);
  return into;
}

function playersIn(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    for (const player of PLAYERS) if (value.includes(player)) into.add(player);
  } else if (Array.isArray(value)) for (const item of value) playersIn(item, into);
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) playersIn(item, into);
  return into;
}

/** Every word in the facts, in lower case: names, teams, "bowled", "wide". */
function wordsIn(facts: object): Set<string> {
  return new Set(JSON.stringify(facts).toLowerCase().match(/\p{L}+/gu) ?? []);
}

/** Whether a word, in any capitals, or its singular or plural ("Kingfisher"), is in the facts. */
function inFacts(word: string, known: Set<string>): boolean {
  const lower = word.toLowerCase();
  return known.has(lower) || known.has(`${lower}s`) || known.has(lower.replace(/s$/, ''));
}

/** The runs and wickets of the score in the facts ("87/3"), if they have one. */
function scoreIn(facts: object): { runs: number; wickets: number } | null {
  const score = (facts as { score?: unknown }).score;
  const parts = typeof score === 'string' ? /^(\d+)\/(\d+)$/.exec(score) : null;
  return parts ? { runs: Number(parts[1]), wickets: Number(parts[2]) } : null;
}

/**
 * What is wrong with an AI text, or null if it only says what the facts support: every number
 * in it is in the facts, every capitalised word inside a sentence (a name) is in the facts, and
 * it claims no milestones, records, counts of earlier balls or batter's score. `allowed` names
 * the milestones the facts do show, such as 'fifty'.
 */
export function problemWith(text: string, facts: object, allowed: string[] = []): string | null {
  const numbers = numbersIn(facts);
  const said = text.replace(/\bT20s?\b/gi, ''); // the format's name, not a number
  for (const number of said.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!numbers.has(number)) return `the number ${number} is not in the facts`;
  }
  for (const match of said.matchAll(NUMBER_WORD)) {
    const [words, tens, unit] = match;
    const word = words.toLowerCase();
    if (['one', 'four', 'six'].includes(word) && !COUNTED_THING.test(said.slice(match.index + words.length))) continue;
    const value = tens ? TENS[tens.toLowerCase()]! + NUMBER_WORDS[unit!.toLowerCase()]! : NUMBER_WORDS[word]!;
    if (!numbers.has(String(value))) return `the number ${words} is not in the facts`;
  }
  // A capitalised word inside a sentence is a name, and names must come from the facts. This
  // also catches players from outside this match ("shades of Dhoni there"). The first word of
  // a sentence is capitalised anyway, so it is checked only in a comparison ("Dhoni-like calm").
  // A word all in capitals is a shout ("WHAT A CATCH"): fine if it is in the facts or in SHOUTS.
  const known = wordsIn(facts);
  for (const match of text.matchAll(/\p{Lu}\p{L}+/gu)) {
    const word = match[0];
    const before = text.slice(0, match.index).trimEnd();
    const comparison = /^-(like|esque|style)\b/i.test(text.slice(match.index + word.length));
    if ((before === '' || /[.!?:;]$/.test(before)) && !comparison) continue;
    if (word === word.toUpperCase() && SHOUTS.has(word.toLowerCase())) continue;
    if (!inFacts(word, known)) return `"${word}" is not in the facts`;
  }
  const named = playersIn(facts);
  for (const player of PLAYERS) {
    if (named.has(player)) continue;
    for (const part of player.split(' ')) {
      if (new RegExp(`\\b${part}\\b`, 'i').test(text)) return `${player} is not in the facts`;
    }
  }
  const never = NEVER.exec(text) ?? EARLIER.exec(text);
  if (never) return `"${never[0]}" is not something the facts can show`;
  const score = scoreIn(facts);
  for (const match of text.matchAll(COUNTED)) {
    const [counted, nth, thing] = match;
    const n = ORDINALS.includes(nth!.toLowerCase()) ? ORDINALS.indexOf(nth!.toLowerCase()) + 1 : parseInt(nth!, 10);
    // "Their third wicket" is right when the score shows 3 down. "His third wicket" is a bowler's count.
    const teamWicket = thing!.toLowerCase().startsWith('wicket') && n === score?.wickets && !/\b(his|her)\s+$/i.test(text.slice(0, match.index));
    if (!teamWicket) return `"${counted}" is not something the facts can show`;
  }
  for (const match of text.matchAll(BATTER_SCORE)) {
    // "All out for 140" is the team's total, which the facts do show once all 10 are out.
    if (score?.wickets === 10 && match[1] === String(score.runs)) continue;
    return `"${match[0]}" is a batter's score, which the facts don't show`;
  }
  for (const [pattern, name] of MILESTONES) {
    if (!allowed.includes(name) && pattern.test(text)) return `it claims a ${name} the facts don't show`;
  }
  return null;
}

/** One line of plain text: no line breaks, quotes around it, emoji or markup. Null if too short or long. */
export function oneLine(text: string, maxLength: number): string | null {
  const line = text
    .replace(/[\r\n]+/g, ' ')
    .replace(/[*_#`]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'\u201c\u2018](.*)["'\u201d\u2019]$/, '$1')
    .trim();
  return line.length >= 3 && line.length <= maxLength ? line : null;
}
