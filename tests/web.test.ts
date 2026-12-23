import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NO_EXTRAS, summariesFor, withExtra, type Summary } from '../web/src/extras.ts';

test('the page never puts fans\' text into the page as HTML', () => {
  // React shows text as text. Only dangerouslySetInnerHTML could let a chat message run as code.
  const folder = new URL('../web/src/', import.meta.url);
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name));
  assert.ok(files.length > 5);
  for (const name of files) assert.doesNotMatch(readFileSync(new URL(name, folder), 'utf8'), /dangerouslySetInnerHTML|innerHTML\s*=/, name);
});

test('extras sent again after a reconnect are added only once', () => {
  const chat = { type: 'chat', id: 7, matchId: 'demo', user: { id: 1, name: 'Asha' }, text: 'hi', createdAt: '' };
  let extras = withExtra(NO_EXTRAS, chat);
  extras = withExtra(extras, chat);
  assert.equal(extras.chat.length, 1);
  assert.equal(withExtra(extras, { type: 'chat-removed', matchId: 'demo', id: 7 }).chat.length, 0);

  const line = { seq: 3, text: 'Four!', source: 'ai' };
  extras = withExtra(withExtra(extras, { type: 'commentary', lines: [line] }), { type: 'commentary', lines: [line, { ...line, seq: 4 }] });
  assert.deepEqual(Object.keys(extras.lines), ['3', '4']);

  const summary = { type: 'summary', matchId: 'demo', loop: 0, innings: 1, headline: 'A', highlights: [], source: 'plain' };
  extras = withExtra(withExtra(extras, summary), { ...summary, headline: 'B' });
  assert.deepEqual(extras.summaries.map((one) => one.headline), ['B']);
});

test('a message taken down stays down, even if a copy of it arrives afterwards', () => {
  const chat = { type: 'chat', id: 9, matchId: 'demo', user: { id: 1, name: 'Asha' }, text: 'something subtle', createdAt: '' };
  let extras = withExtra(NO_EXTRAS, chat);
  extras = withExtra(extras, { type: 'chat-removed', matchId: 'demo', id: 9 });
  // The sender's page can get the server's answer to "send" after the take-down.
  extras = withExtra(extras, chat);
  assert.deepEqual(extras.chat, []);
});

test('chat and the leaderboard say "loading" until the socket has sent what a joining page gets', () => {
  assert.equal(NO_EXTRAS.joined, false);
  const chat = { type: 'chat', id: 7, matchId: 'demo', user: { id: 1, name: 'Asha' }, text: 'hi', createdAt: '' };
  assert.equal(withExtra(NO_EXTRAS, chat).joined, false, 'a message the fan sent is not the snapshot');
  assert.equal(withExtra(NO_EXTRAS, { type: 'leaderboard', matchId: 'demo', top: [] }).joined, true);
});

test("the last match's summaries stay up until this match has one", () => {
  const summary = (loop: number, innings: number): Summary => ({ loop, innings, headline: `${loop}.${innings}`, highlights: [], source: 'plain' });
  const shown = (summaries: Summary[], loop: number) => {
    const result = summariesFor(summaries, loop);
    return [result.summaries.map((one) => one.headline), result.lastMatch];
  };
  assert.deepEqual(shown([summary(3, 1), summary(3, 2)], 4), [['3.1', '3.2'], true], 'the match just ended');
  assert.deepEqual(shown([summary(3, 1), summary(3, 2), summary(4, 1)], 4), [['4.1'], false]);
  assert.deepEqual(shown([summary(2, 2)], 4), [[], true], 'nothing older than the last match');
});
