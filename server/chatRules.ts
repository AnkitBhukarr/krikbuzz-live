import type { ModerationCategory } from './ai/types.ts';

// Our own rules for chat, checked before the AI is asked. They are free and instant, they work
// when the AI is down, and they catch the obvious abuse at once. The AI then judges everything
// else, such as insults without swear words. Criticising the cricket ("stupid shot") is fine;
// only abuse aimed at people is blocked.

const LOOKALIKES: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', $: 's', '7': 't', '!': 'i' };

/**
 * Lower case, look-alike characters as letters, everything else that isn't a letter as a space.
 * Stars and invisible characters are dropped first, so "f*ck" and "fu\u200Bck" become one word.
 */
export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[*\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/[0134@5$7!]/g, (character) => LOOKALIKES[character]!)
    .replace(/[^\p{L}]+/gu, ' ')
    .trim();
}

// Each letter may repeat ("fuuuck"), so the words are written with +. A letter that people
// usually hide may be missing, as in "fuk", or "b*tch" once the star is dropped. Not more than
// that: "fukat" (free) and "Fukrey" are ordinary Hinglish.
const RULES: [RegExp, ModerationCategory][] = [
  [/\bf+u*c+k+|\bf+u*k+(ing|in|n|er|ed|s)?\b/, 'harassment'],
  [/\bs+h+i*t+\b/, 'harassment'],
  [/\bb+i*t+c+h+/, 'harassment'],
  [/\bb+a+s+t+a+r+d+/, 'harassment'],
  [/\ba+s*h+o+l+e+/, 'harassment'],
  [/\bd+i+c+k+h+e+a+d+/, 'harassment'],
  [/\bc+u*n+t+/, 'harassment'],
  [/\bs+l+u+t+/, 'harassment'],
  [/\bw+h+o+r+e+/, 'harassment'],
  [/\br+e+t+a+r+d+/, 'hate'],
  [/\bf+a+g+o*t*s?\b/, 'hate'],
  [/\bn+i+g+(a+|e+r+)s?\b/, 'hate'],
  // Hindi and Hinglish abuse, as it is usually typed in English letters
  [/\bm+a+d+a+r+c+h+o*d+/, 'harassment'],
  [/\bb+h?e*n+c+h+o*d+/, 'harassment'],
  [/\bc+h+u*t+i+y+a+/, 'harassment'],
  [/\bg+a*n+d+u+/, 'harassment'],
  [/\bh+a+r+a+m+i+/, 'harassment'],
  [/\bb+h+o+s+d+i+k+e+/, 'harassment'],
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
// Not .in or .co: people type "over.In the next" without a space.
const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|ly|app|link|gg)\b/i;
const EMAIL = /\S+@\S+\.\S+/;
// "f***", with the letters hidden.
const MASKED = /\bf\*{2,}/i;
// Characters put inside a word to hide it: "f.ck", "f#ck", "b*tch".
const MASKS = /(?<=\p{L})[*#@.]+(?=\p{L})/gu;

// A run of digits as people write phone numbers: "9876543210", "98765 43210", "987 654 3210",
// "98-76-54-32-10", "+44 7911 123456". Groups after a space have 3 or more digits, so a list of
// scores such as "98 76 54 32" or ball-by-ball runs such as "1 4 0 6" is not one run.
// Not straight after a digit or a dot, so the digits of a decimal are not read as a number.
const DIGIT_RUN = /(?<![\d.])(?:\+\d{1,4}[ .-]?)?\d{2,}(?: \d{3,}|[.-]\d{2,})*/g;

/** An Indian mobile number (10 digits starting 6 to 9, maybe after 91 or 0), or + and a number from any country. */
function isPhoneNumber(run: string): boolean {
  let digits = run.replace(/\D/g, '');
  if (run.startsWith('+') && !digits.startsWith('91')) return digits.length >= 8 && digits.length <= 15;
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits);
}

/** Why a message breaks our own rules, or null if it doesn't. */
export function breaksRules(text: string): ModerationCategory | null {
  // Checked without the characters that show nothing, which could hide a word or a number.
  const visible = text.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  if (LINK.test(visible)) return 'spam';
  if ((visible.match(DIGIT_RUN) ?? []).some(isPhoneNumber) || EMAIL.test(visible)) return 'personal_info';
  if (MASKED.test(visible)) return 'harassment';
  // The words as typed, and again with the characters hiding letters left out.
  for (const words of new Set([normalise(visible), normalise(visible.replace(MASKS, ''))])) {
    for (const [rule, category] of RULES) if (rule.test(words)) return category;
  }
  return null;
}
