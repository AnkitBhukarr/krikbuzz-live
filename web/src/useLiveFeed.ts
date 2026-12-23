import { useEffect, useRef, useState } from 'react';
import { NO_EXTRAS, withExtra, type Extras } from './extras.ts';
import { LiveFeed, STARTING, type FeedState } from './liveFeed.ts';
import { savedMatches } from './savedMatch.ts';

export function useLiveFeed(matchId: string): FeedState & { extras: Extras; addExtra: (message: { type: string }) => void; retry: () => void } {
  const [state, setState] = useState(STARTING);
  const [extras, setExtras] = useState(NO_EXTRAS);
  const feed = useRef<LiveFeed | null>(null);
  const addExtra = (message: { type: string }) => setExtras((before) => withExtra(before, message));

  useEffect(() => {
    const current = new LiveFeed(matchId, setState, { extras: true, onExtra: addExtra, store: savedMatches });
    feed.current = current;
    current.start();
    return () => current.stop();
  }, [matchId]);

  return { ...state, extras, addExtra, retry: () => feed.current?.retry() };
}
