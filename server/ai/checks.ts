import { TEAMS } from '../matchScript.ts';

// The AI writes commentary and summaries from facts we give it. These checks throw out
// anything it says that the facts don't support, and the caller then uses a plain line
// written by our code instead. That is how we stop it inventing stats.

const PLAYERS = TEAMS.flatMap((team) => team.players);

/** Claims no single ball or innings can support, whatever the facts say. */
const NEVER = /\b(records?|career|debut|milestones?|hat[- ]?tricks?|personal best|world cup|ipl|tournament|season|rankings?|averages?|strike rate|economy|maidens?|twice|thrice)\b/i;

/** Counting earlier events ("his second six", "their third wicket"): the facts never show those. */
const COUNTED = /\b(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(fours?|six(es)?|boundar\w*|wickets?|dots?|dot balls?|times?|maximums?)\b/i;

/**
 * Numbers written as words, checked like digits: "out for eleven" needs 11 in the facts.
 * Not "one", which is mostly a pronoun ("what a one"), nor fifty or hundred, which are
 * milestones. "Four" and "six" are checked too: calling a single "a four" is a wrong number.
 */
const NUMBER_WORDS: Record<string, string> = {
  two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16',
  seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20', thirty: '30', forty: '40',
  sixty: '60', seventy: '70', eighty: '80', ninety: '90', dozen: '12',
};
const NUMBER_WORD = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b`, 'gi');

/** Milestones: allowed only when the caller says the facts show one. */
const MILESTONES: [RegExp, string][] = [
  [/\b(fifty|fifties|half[- ]centur(y|ies))\b/i, 'fifty'],
  [/\b(centur(y|ies)|hundreds?|tons?)\b/i, 'hundred'],
  [/\b(five[- ]fors?|fifers?|five[- ]wicket)\b/i, 'five-for'],
];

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

/**
 * What is wrong with an AI text, or null if it only says what the facts support: every number
 * in it is in the facts, every name in it is in the facts, and it claims no milestones,
 * records or history. `allowed` names the milestones the facts do show, such as 'fifty'.
 */
export function problemWith(text: string, facts: object, allowed: string[] = []): string | null {
  const numbers = numbersIn(facts);
  const said = text.replace(/\bT20s?\b/gi, ''); // the format's name, not a number
  for (const number of said.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!numbers.has(number)) return `the number ${number} is not in the facts`;
  }
  for (const [word] of said.matchAll(NUMBER_WORD)) {
    if (!numbers.has(NUMBER_WORDS[word.toLowerCase()]!)) return `the number ${word} is not in the facts`;
  }
  // A capitalised word inside a sentence is a name, and names must come from the facts. This
  // also catches players from outside this match ("shades of Dhoni there"). The first word of
  // a sentence is skipped: it is capitalised anyway.
  const known = wordsIn(facts);
  for (const match of text.matchAll(/\p{Lu}\p{L}+/gu)) {
    const before = text.slice(0, match.index).trimEnd();
    if (before === '' || /[.!?:;]$/.test(before)) continue;
    if (!known.has(match[0].toLowerCase())) return `"${match[0]}" is not in the facts`;
  }
  const named = playersIn(facts);
  for (const player of PLAYERS) {
    if (named.has(player)) continue;
    for (const part of player.split(' ')) {
      if (new RegExp(`\\b${part}\\b`, 'i').test(text)) return `${player} is not in the facts`;
    }
  }
  const never = NEVER.exec(text) ?? COUNTED.exec(text);
  if (never) return `"${never[0]}" is not something the facts can show`;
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
