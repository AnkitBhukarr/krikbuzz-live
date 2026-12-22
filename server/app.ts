import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { authRoutes, refuse, requireAdmin, requireUser } from './auth.ts';
import type { LiveMatch } from './liveMatch.ts';
import { parseSince } from './parseSince.ts';
import type { Simulator } from './simulator.ts';
import type { Tokens } from './tokens.ts';
import type { UserStore } from './users.ts';

const webFolder = fileURLToPath(new URL('../dist', import.meta.url));

/** The most balls an admin can bowl with one request: ten overs. */
const MAX_SIMULATED_BALLS = 60;

export interface AppParts {
  matches: Map<string, LiveMatch>;
  simulators: Map<string, Simulator>;
  users: UserStore;
  tokens: Tokens;
  /** False once the match has stopped, so the host can restart us. */
  isHealthy: () => boolean;
}

/** The HTTP side of the server. */
export function createApp({ matches, simulators, users, tokens, isHealthy }: AppParts): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(compression());
  // Request bodies are read as JSON whatever their Content-Type says, so a client that
  // forgets the header still works. Nothing we accept is bigger than a few hundred bytes.
  app.use('/api', express.json({ limit: '16kb', type: () => true }));

  app.get('/api/health', (_req, res) => {
    if (isHealthy()) res.json({ status: 'ok' });
    else res.status(503).json({ status: 'stalled' });
  });

  app.use('/api/auth', authRoutes(users, tokens));

  app.get('/api/matches', (_req, res) => {
    res.json({ matches: [...matches.values()].map(({ id, name }) => ({ id, name })) });
  });

  app.get('/api/matches/:id', (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) return refuse(res, 404, 'Match not found');
    const { id, name, previousResult, current } = match;
    res.json({ match: { id, name, previousResult, balls: current } });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) return refuse(res, 404, 'Match not found');
    const since = parseSince(req.query.since);
    if (since === undefined) return refuse(res, 400, 'since must be a whole number');
    res.json({ balls: match.ballsAfter(since ?? 0) });
  });

  // Admins only. Bowls balls straight away, for example to finish an over during a demo. It
  // can only add balls, never pause or rewind the match, so the demo stays live whatever an
  // admin does.
  app.post('/api/matches/:id/simulate', requireUser(tokens), requireAdmin, async (req, res) => {
    const simulator = simulators.get(String(req.params.id));
    if (!simulator) return refuse(res, 404, 'Match not found');
    const count = Number(req.body?.balls ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > MAX_SIMULATED_BALLS) {
      return refuse(res, 400, `balls must be a whole number from 1 to ${MAX_SIMULATED_BALLS}`);
    }
    res.json({ balls: await simulator.bowlNow(count) });
  });

  app.use('/api', (_req, res) => refuse(res, 404, 'Not found'));

  // The page built by `npm run build`. Vite puts a hash of the contents in each asset's name,
  // so those can be cached for a year. index.html is checked again on every visit.
  app.use('/assets', express.static(`${webFolder}/assets`, { immutable: true, maxAge: '1y' }));
  app.use(express.static(webFolder));

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = typeof error?.status === 'number' && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(error);
    const message =
      status === 500 ? 'Something went wrong on our side'
      : error?.type === 'entity.parse.failed' ? 'The request body must be JSON'
      : 'Bad request';
    refuse(res, status, message);
  };
  app.use(onError);

  return app;
}
