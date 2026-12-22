// Checks what the brief asks of the live feed: many fans at once, every ball to every fan
// within a second, and a full replay for anyone who drops out and comes back.
//
//   npm run loadtest                                  the local server
//   npm run loadtest -- https://your-site.example     the live site
//   npm run loadtest -- http://localhost:8080 200 60  200 fans for 60 seconds
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

const [site = 'http://localhost:8080', fanCount = '50', seconds = '30'] = process.argv.slice(2);
const socketUrl = `${site.replace(/^http/, 'ws').replace(/\/$/, '')}/ws?matchId=demo`;

/** For each seq, when it reached each fan. Replayed balls are left out, because those are meant to be late. */
const arrivals = new Map<number, number[]>();
/** For each seq, when the server bowled it (the ball's `at`). */
const bowledAt = new Map<number, number>();
const newestSeq = () => Math.max(0, ...arrivals.keys());

function connectionFailed(error: Error & { code?: string }): never {
  console.log(`FAIL: the connection to ${site} failed (${error.message || error.code})`);
  process.exit(1);
}

class Fan {
  readonly seqs: number[] = [];
  #socket: WebSocket | undefined;

  async connect(): Promise<void> {
    const last = this.seqs.at(-1);
    const replayUntil = last === undefined ? 0 : newestSeq();
    const socket = new WebSocket(last === undefined ? socketUrl : `${socketUrl}&since=${last}`);
    this.#socket = socket;
    socket.on('message', (data) => {
      const { type, seq, at } = JSON.parse(String(data));
      if (type !== 'ball') return;
      this.seqs.push(seq);
      bowledAt.set(seq, Date.parse(at));
      if (seq <= replayUntil) return;
      const times = arrivals.get(seq);
      if (times) times.push(Date.now());
      else arrivals.set(seq, [Date.now()]);
    });
    await new Promise((resolve) => socket.once('open', resolve).once('error', connectionFailed));
  }

  leave(): void {
    this.#socket?.terminate();
  }
}

const fans = Array.from({ length: Number(fanCount) }, () => new Fan());
const startedAt = Date.now();
// Fifty at a time. Windows is slow to accept hundreds of connections opened in the same instant.
for (let i = 0; i < fans.length; i += 50) {
  await Promise.all(fans.slice(i, i + 50).map((fan) => fan.connect()));
}
console.log(`${fans.length} fans connected to ${site} in ${Date.now() - startedAt} ms. Watching for ${seconds} seconds.`);

// One fan in five loses signal for six seconds.
const endsAt = Date.now() + Number(seconds) * 1000;
await sleep(Number(seconds) * 200);
const dropouts = fans.filter((_, index) => index % 5 === 4);
for (const fan of dropouts) fan.leave();
await sleep(6_000);
for (const fan of dropouts) await fan.connect();
await sleep(endsAt - Date.now());
const endedAt = Date.now();
for (const fan of fans) fan.leave();

const firstArrivals = [...arrivals].map(([seq, times]) => ({ seq, at: Math.min(...times) }));
// From when the ball was bowled, so a delay that holds up every fan counts too. This trusts
// the two clocks to agree, as they do when both are set from the internet.
const slowest = Math.max(...[...arrivals].map(([seq, times]) => Math.max(...times) - bowledAt.get(seq)!));
const moments = [...firstArrivals.map(({ at }) => at), endedAt].sort((a, b) => a - b);
const longestWait = Math.max(...moments.slice(1).map((time, index) => time - moments[index]!));
const withGaps = fans.filter((fan) => fan.seqs.some((seq, index) => index > 0 && seq !== fan.seqs[index - 1]! + 1));
// By the end, everyone should have every ball that was out for at least a second.
const due = Math.max(0, ...firstArrivals.filter(({ at }) => at < endedAt - 1_000).map(({ seq }) => seq));
const leftBehind = fans.filter((fan) => (fan.seqs.at(-1) ?? 0) < due);

console.log(`Balls seen: ${arrivals.size}`);
console.log(`Slowest ball, from being bowled to reaching the last fan: ${slowest} ms`);
console.log(`Longest wait for a ball: ${longestWait} ms`);
console.log(`Fans who dropped out and came back: ${dropouts.length}`);
console.log(`Fans with a missing or repeated ball: ${withGaps.length}`);
console.log(`Fans who stopped getting balls: ${leftBehind.length}`);

const passed = due > 0 && slowest < 1_000 && longestWait <= 3_000 && withGaps.length === 0 && leftBehind.length === 0;
console.log(passed ? 'PASS' : 'FAIL');
process.exitCode = passed ? 0 : 1;
