import type { Summary } from '../extras.ts';

/** The headline and three highlights of each finished innings of this match, or of the last one. */
export function Summaries({ summaries, lastMatch }: { summaries: Summary[]; lastMatch: boolean }) {
  if (summaries.length === 0) return null;
  return summaries.toReversed().map((summary) => (
    <section key={`${summary.loop}-${summary.innings}`} className="summary">
      <h3>
        <span>{lastMatch ? `Last match, innings ${summary.innings}` : `Innings ${summary.innings} summary`}</span>
        {summary.headline}
      </h3>
      <ul>
        {summary.highlights.map((highlight) => (
          <li key={highlight}>{highlight}</li>
        ))}
      </ul>
    </section>
  ));
}
