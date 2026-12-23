import type { ModerationCategory } from './ai/types.ts';

// Our own rules for chat, checked before the AI is asked. They are free and instant, they work
// when the AI is down, and they catch the obvious abuse at once. The AI then judges everything
// else, such as insults without swear words. Criticising the cricket ("stupid shot") is fine;
// only abuse aimed at people is blocked.

const LOOKALIKES: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', $: 's', '7': 't', '!': 'i' };

/** Lower case, look-alike characters as letters, everything else that isn't a letter as a space. */
export function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[0134@5$7!]/g, (character) => LOOKALIKES[character]!)
    .replace(/[^\p{L}]+/gu, ' ')
    .trim();
}

// Each letter may repeat ("fuuuck"), so the words are written with +.
const RULES: [RegExp, ModerationCategory][] = [
  [/\bf+u*c+k+/, 'harassment'],
  [/\bs+h+i+t+\b/, 'harassment'],
  [/\bb+i+t+c+h+/, 'harassment'],
  [/\bb+a+s+t+a+r+d+/, 'harassment'],
  [/\ba+s+s+h+o+l+e+/, 'harassment'],
  [/\bd+i+c+k+h+e+a+d+/, 'harassment'],
  [/\bc+u+n+t+/, 'harassment'],
  [/\bs+l+u+t+/, 'harassment'],
  [/\bw+h+o+r+e+/, 'harassment'],
  [/\br+e+t+a+r+d+/, 'hate'],
  [/\bf+a+g+o*t*s?\b/, 'hate'],
  [/\bn+i+g+(a+|e+r+)s?\b/, 'hate'],
  // Hindi and Hinglish abuse, as it is usually typed in English letters
  [/\bm+a+d+a+r+c+h+o+d+/, 'harassment'],
  [/\bb+h?e+n+c+h+o+d+/, 'harassment'],
  [/\bc+h+u+t+i+y+a+/, 'harassment'],
  [/\bg+a+a*n+d+u+/, 'harassment'],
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

// Checked on the text as typed, because they need the dots and digits.
// Not .in or .co: people type "over.In the next" without a space.
const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|ly|app|link|gg)\b/i;
const PHONE = /(?:\+?\d[\s-]?){10,}/;
const EMAIL = /\S+@\S+\.\S+/;

/** Why a message breaks our own rules, or null if it doesn't. */
export function breaksRules(text: string): ModerationCategory | null {
  if (LINK.test(text)) return 'spam';
  if (PHONE.test(text) || EMAIL.test(text)) return 'personal_info';
  const words = normalise(text);
  for (const [rule, category] of RULES) if (rule.test(words)) return category;
  return null;
}
