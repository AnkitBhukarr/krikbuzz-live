import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express, { type ErrorRequestHandler, type Express } from 'express';
import type { LiveMatch } from './liveMatch.ts';
import { parseSince } from './parseSince.ts';

const webFolder = fileURLToPath(new URL('../dist', import.meta.url));

/** The HTTP side of the server. `isHealthy` is false once the match has stopped, so the host can restart us. */
export function createApp(matches: Map<string, LiveMatch>, isHealthy: () => boolean): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(compression());

  app.get('/api/health', (_req, res) => {
    if (isHealthy()) res.json({ status: 'ok' });
    else res.status(503).json({ status: 'stalled' });
  });

  app.get('/api/matches', (_req, res) => {
    res.json({ matches: [...matches.values()].map(({ id, name }) => ({ id, name })) });
  });

  app.get('/api/matches/:id', (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const { id, name, previousResult, current } = match;
    res.json({ match: { id, name, previousResult, balls: current } });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const since = parseSince(req.query.since);
    if (since === undefined) {
      res.status(400).json({ error: 'since must be a whole number' });
      return;
    }
    res.json({ balls: match.ballsAfter(since ?? 0) });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // The page built by `npm run build`. Vite puts a hash of the contents in each asset's name,
  // so those can be cached for a year. index.html is checked again on every visit.
  app.use('/assets', express.static(`${webFolder}/assets`, { immutable: true, maxAge: '1y' }));
  app.use(express.static(webFolder));

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = typeof error?.status === 'number' && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(error);
    res.status(status).json({ error: status === 500 ? 'Something went wrong on our side' : 'Bad request' });
  };
  app.use(onError);

  return app;
}
