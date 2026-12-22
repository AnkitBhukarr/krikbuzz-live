import { useEffect, useRef, useState } from 'react';
import { LiveFeed, STARTING, type FeedState } from './liveFeed.ts';

export function useLiveFeed(matchId: string): FeedState & { retry: () => void } {
  const [state, setState] = useState(STARTING);
  const feed = useRef<LiveFeed | null>(null);

  useEffect(() => {
    const current = new LiveFeed(matchId, setState);
    feed.current = current;
    current.start();
    return () => current.stop();
  }, [matchId]);

  return { ...state, retry: () => feed.current?.retry() };
}
