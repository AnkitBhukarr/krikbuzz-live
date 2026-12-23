import type { SavedMatch } from './liveFeed.ts';

/**
 * Keeps the page's copy of each match in the browser's localStorage, so the scorecard can be
 * shown with no connection. Storage can be full or switched off; then nothing is kept.
 */
export const savedMatches = {
  read(matchId: string): SavedMatch | null {
    try {
      const saved = JSON.parse(localStorage.getItem(keyFor(matchId)) ?? 'null') as SavedMatch | null;
      if (!saved || !Array.isArray(saved.balls) || typeof saved.savedAt !== 'number') return null;
      return { balls: saved.balls, previousResult: saved.previousResult ?? null, savedAt: saved.savedAt };
    } catch {
      return null;
    }
  },
  write(matchId: string, match: SavedMatch): void {
    try {
      localStorage.setItem(keyFor(matchId), JSON.stringify(match));
    } catch {
      // Full or switched off. The page works the same, just not offline.
    }
  },
};

const keyFor = (matchId: string) => `krikbuzz.match.${matchId}`;
