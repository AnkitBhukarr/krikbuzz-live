import type { ModerationCategory } from './ai/types.ts';

// Our own rules for chat, checked before the AI is asked. They are free and instant, they work
// when the AI is down, and they catch the obvious abuse at once. The AI then judges everything
// else, such as insults without swear words. Criticising the cricket ("stupid shot") is fine;
// only abuse aimed at people is blocked.

const LOOKALIKES: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', $: 's', '7': 't', '!': 'i' };
// Cyrillic and Greek letters that look like Latin ones, as in "fuсk" typed with a Cyrillic "с".
const LOOKALIKE_LETTERS: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', к: 'k', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', ո: 'n', ս: 'u',
  α: 'a', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
};
const LOOKALIKE_LETTER = new RegExp(`[${Object.keys(LOOKALIKE_LETTERS).join('')}]`, 'g');
// Characters that show nothing (zero-width spaces, joiners, soft hyphens, format marks).
// Put inside a word or a number, they could hide it.
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * Lower case, look-alike characters as letters, everything else that isn't a letter as a space.
 * Stars and invisible characters are dropped first, so "f*ck" and "fu\u200Bck" become one word.
 */
export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(HIDDEN, '')
    .replace(/\*/g, '')
    .replace(/[0134@5$7!]/g, (character) => LOOKALIKES[character]!)
    .replace(LOOKALIKE_LETTER, (character) => LOOKALIKE_LETTERS[character]!)
    .replace(/[^\p{L}]+/gu, ' ')
    .trim();
}

// Each letter may repeat ("fuuuck"), so the words are written with +. A letter that people
// usually hide may be missing, as in "fuk", or "b*tch" once the star is dropped. Not more than
// that: "fukat" (free) and "Fukrey" are ordinary Hinglish, and "cnt" is how people write "can't".
const RULES: [RegExp, ModerationCategory][] = [
  // Also inside a word, as in "motherfucker". No ordinary word has these letters in it.
  [/f+u+c+k+|\bf+u*c+k+|\bf+u*k+(ing|in|n|er|ed|s)?\b/, 'harassment'],
  [/\bs+h+i*t+\b/, 'harassment'],
  [/\bb+i*t+c+h+/, 'harassment'],
  [/\bb+a+s+t+a+r+d+/, 'harassment'],
  [/\ba+s*h+o+l+e+/, 'harassment'],
  [/\bd+i+c+k+h+e+a+d+/, 'harassment'],
  [/\bc+u+n+t+/, 'harassment'],
  [/\bs+l+u+t+/, 'harassment'],
  [/\bw+h+o+r+e+/, 'harassment'],
  [/\br+e+t+a+r+d+/, 'hate'],
  [/\bf+a+g+o*t*s?\b/, 'hate'],
  [/\bn+i+g+(a+|e+r+)s?\b/, 'hate'],
  // Hindi and Hinglish abuse, as it is usually typed in English letters
  [/\bm+a+d+[ae]*r+c+h+o*d+/, 'harassment'],
  [/\bb+h?[aeiy]*h?[aeiy]*n+c+h+o*d+/, 'harassment'],
  [/\bc+h+u*t+i+y*[ae]+/, 'harassment'],
  [/\bg+a*n+d+u+/, 'harassment'],
  [/\bh+a+r+a+m+i+/, 'harassment'],
  [/\bb+h+o+s+a*d+[aiey]+/, 'harassment'],
  [/\bk+u+t+t+[ae]+\b/, 'harassment'],
  // Insults aimed straight at someone: "you idiot", "u r an idiot", "you're so stupid".
  // Only this close, so "you know, that was a stupid shot" is still fine.
  [/\b(you|u|ur|your|youre)( are| r| re)?( an?| such an?| so| a total)? (idiot|stupid|moron|loser|dumb|useless|pathetic|clown|trash|garbage)s?\b/, 'harassment'],
  // Threats at people. "Kohli will murder this bowling" is cricket talk and is fine.
  [/\b(kill|murder|stab|shoot|beat up) (you|u|ya|your|him|her|them)\b/, 'violence'],
  [/\brape/, 'violence'],
  [/\bkill (yourself|urself|yourselves)\b/, 'self_harm'],
  [/\bkys\b/, 'self_harm'],
];

// Checked on the text as typed, because they need the dots, digits and stars.
const LINK = /\bhttps?:\/\/|\bwww\./i;
// Not .in or .co: people type "over.In the next" without a space. For the same reason the ending
// must be all lower case or all capitals: in "won it.Net run rate up", "Net" starts a sentence.
const DOMAIN = /\b[\w-]+\.(com|net|org|io|xyz|ly|app|link|gg|COM|NET|ORG|IO|XYZ|LY|APP|LINK|GG)\b/;
// Ends in letters, so "RRR@10.5" and "120@8.5" are not emails.
const EMAIL = /\S+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/i;
// Hidden letters our word rules can't see once the mask is dropped: "f***", "c*nt".
const MASKED = /\bf\*{2,}|\bc[*#@._-]+n+t/i;
// Characters put inside a word to hide letters: "f*ck", "f#ck", "f-ck", "b_tch", "f%ck". A dot,
// comma or apostrophe only after one or two letters ("f.ck", "f'ck", "sh,t"): people also leave out
// the space after a full stop or comma ("a bit.Chahal should bowl"), and "who're" is not a swear word.
const MASKS = /(?<=\p{L})[*#@_%^+~-]+(?=\p{L})|(?<=(?:^|\P{L})\p{L}{1,2})[.,'\u2019](?=\p{L})/gu;

// A run of digits as people write phone numbers: "9876543210", "98765 43210", "987 654 3210",
// "98-76-54-32-10", "+44 7911 123456". Groups after a space have 3 or more digits, so a list of
// scores such as "98 76 54 32" or ball-by-ball runs such as "1 4 0 6" is not one run.
// Not straight after a digit, or after a digit and a dot, so the digits of a decimal are not
// read as a number. After a letter and a dot they are: "Mob.9876543210".
const DIGIT_RUN = /(?<!\d)(?<!\d\.)(?:\+\d{1,4}[ .-]?)?\d{2,}(?: \d{3,}|[.-]\d{2,})*/g;

/**
 * Whether a run of digits is, or has in it, a phone number. A number can have other numbers
 * next to it: "call 98765 43210 100", "9876543210-12".
 */
function hasPhoneNumber(run: string): boolean {
  const groups = run.match(/\+?\d+/g) ?? [];
  return groups.some((_, first) => {
    let written = '';
    return groups.slice(first).some((group) => isPhoneNumber((written += group)));
  });
}

/** An Indian mobile number (10 digits starting 6 to 9, maybe after 91 or 0), or + and a number from any country. */
function isPhoneNumber(written: string): boolean {
  let digits = written.replace(/\D/g, '');
  if (written.startsWith('+') && !digits.startsWith('91')) return digits.length >= 8 && digits.length <= 15;
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits);
}

/** Why a message breaks our own rules, or null if it doesn't. */
export function breaksRules(text: string): ModerationCategory | null {
  // Full-width and other look-alike forms as plain letters and digits ("ｆｕｃｋ", "９８７…"), and
  // without the characters that show nothing, which could hide a word or a number.
  const visible = text.normalize('NFKC').replace(HIDDEN, '');
  // An email ends like a link ("gmail.com"), so it is looked for first.
  if ((visible.match(DIGIT_RUN) ?? []).some(hasPhoneNumber) || EMAIL.test(visible)) return 'personal_info';
  if (LINK.test(visible) || DOMAIN.test(visible)) return 'spam';
  if (MASKED.test(visible)) return 'harassment';
  // The words as typed, and again with the characters hiding letters left out.
  for (const words of new Set([normalise(visible), normalise(visible.replace(MASKS, ''))])) {
    for (const [rule, category] of RULES) if (rule.test(words)) return category;
  }
  return null;
}
