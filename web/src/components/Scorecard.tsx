import { formatOvers, runRate, type Innings } from '../../../shared/cricket.ts';

export function Scorecard({ innings }: { innings: Innings[] }) {
  return innings.toReversed().map((one) => (
    <section key={one.number} className="innings">
      <h3>
        {one.battingTeam}{' '}
        <span>
          {one.runs}/{one.wickets} ({formatOvers(one.legalBalls)})
        </span>
      </h3>
      <div className="table-scroll">
        <table>
          <caption className="visually-hidden">{one.battingTeam} batting</caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col">Runs</th>
              <th scope="col">Balls</th>
              <th scope="col">4s</th>
              <th scope="col">6s</th>
              <th scope="col">
                <abbr title="Strike rate">SR</abbr>
              </th>
            </tr>
          </thead>
          <tbody>
            {one.batters.map((line) => (
              <tr key={line.name}>
                <th scope="row">
                  {line.name} <small>{line.out ?? 'not out'}</small>
                </th>
                <td>
                  <strong>{line.runs}</strong>
                </td>
                <td>{line.balls}</td>
                <td>{line.fours}</td>
                <td>{line.sixes}</td>
                <td>{line.balls ? ((line.runs * 100) / line.balls).toFixed(0) : 0}</td>
              </tr>
            ))}
            <tr>
              <th scope="row">Extras</th>
              <td>{one.extras}</td>
              <td colSpan={4} />
            </tr>
          </tbody>
        </table>
      </div>
      <div className="table-scroll">
        <table>
          <caption className="visually-hidden">{one.bowlingTeam} bowling</caption>
          <thead>
            <tr>
              <th scope="col">Bowler</th>
              <th scope="col">Overs</th>
              <th scope="col">Runs</th>
              <th scope="col">Wickets</th>
              <th scope="col">
                <abbr title="Runs per over">Econ</abbr>
              </th>
            </tr>
          </thead>
          <tbody>
            {one.bowlers.map((line) => (
              <tr key={line.name}>
                <th scope="row">{line.name}</th>
                <td>{formatOvers(line.legalBalls)}</td>
                <td>{line.runs}</td>
                <td>
                  <strong>{line.wickets}</strong>
                </td>
                <td>{runRate(line.runs, line.legalBalls).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  ));
}
