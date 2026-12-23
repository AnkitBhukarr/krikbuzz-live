import { TEAMS } from '../matchScript.ts';

// The AI writes commentary and summaries from facts we give it. These checks throw out
// anything it says that the facts don't support, and the caller then uses a plain line
// written by our code instead. That is how we stop it inventing stats.

const PLAYERS = TEAMS.flatMap((team) => team.players);

/** Claims no single ball or innings can support, whatever the facts say. */
const NEVER = /\b(records?|career|debut|milestones?|hat[- ]?tricks?|personal best|world cup|ipl|tournament|season|rankings?|averages?|strike rate|economy|maidens?)\b/i;

/** Milestones: allowed only when the caller says the facts show one. */
const MILESTONES: [RegExp, string][] = [
  [/\b(fifty|fifties|half[- ]centur(y|ies))\b/i, 'fifty'],
  [/\b(centur(y|ies)|hundreds?|tons?)\b/i, 'hundred'],
  [/\b(five[- ]fors?|fifers?|five[- ]wicket)\b/i, 'five-for'],
  [/\b(twenty|thirty|forty|sixty|seventy|eighty|ninety)\b/i, 'number words'],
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

/**
 * What is wrong with an AI text, or null if it only says what the facts support: every number
 * in it is in the facts, every player it names is in the facts, and it claims no milestones,
 * records or history. `allowed` names the milestones the facts do show, such as 'fifty'.
 */
export function problemWith(text: string, facts: object, allowed: string[] = []): string | null {
  const numbers = numbersIn(facts);
  for (const number of text.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!numbers.has(number)) return `the number ${number} is not in the facts`;
  }
  const named = playersIn(facts);
  for (const player of PLAYERS) {
    if (named.has(player)) continue;
    for (const part of player.split(' ')) {
      if (new RegExp(`\\b${part}\\b`, 'i').test(text)) return `${player} is not in the facts`;
    }
  }
  const never = NEVER.exec(text);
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
