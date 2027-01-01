import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauriRuntime } from './api';
import {
  FEEDBACK_HISTORY_PAGE_SIZE,
  fetchFeedbackReplyCounts,
  fetchFeedbackHistory,
} from './feedback';

// Public replies are append-only and returned in revision order, even when timestamps coincide.
export const replyKey = (ticket: string, index: number) => `${ticket}:${index}`;
const storageKey = 'nioh3_feedback_read_v1';

function readReceipt() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    return Array.isArray(value) ? new Set<string>(value) : null;
  } catch {
    return null;
  }
}

export function useFeedbackReplies(ready: boolean) {
  // No background requests until a submission succeeds or linked history is found.
  const [seen, setSeen] = useState(readReceipt);
  const [replies, setReplies] = useState(new Map<string, number>());
  const enabled = ready && seen !== null && isTauriRuntime();
  const generation = useRef(0);

  useEffect(() => {
    if (!seen) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...seen]));
    } catch {
      // Keep the session usable when local storage is unavailable.
    }
  }, [seen]);

  const markRead = useCallback((key: string) => {
    setSeen(previous => new Set(previous).add(key));
  }, []);

  const activate = useCallback(() => setSeen(previous => previous ?? new Set<string>()), []);

  const onSubmitted = () => {
    // New tickets are prepended. The last ticket of a page may now be on the next page.
    generation.current++;
    activate();
    setReplies(previous => new Map([...previous].map(([key, row]) => [key, row + 1])));
  };

  const loadPage = useCallback(async (page: number) => {
    const current = generation.current;
    const result = await fetchFeedbackHistory(page);
    if (current !== generation.current) return result;
    if (result.total) activate();
    setReplies(previous => {
      const next = new Map(previous);
      const offset = (page - 1) * FEEDBACK_HISTORY_PAGE_SIZE;
      result.items.forEach((item, row) => {
        item.replies.forEach((_, i) => next.set(replyKey(item.id, i), offset + row));
      });
      return next;
    });
    return result;
  }, [activate]);

  useEffect(() => {
    if (!enabled) return;
    let busy = false;
    let last = 0;
    const check = async () => {
      if (document.hidden || busy || Date.now() - last < 30_000) return;
      const current = generation.current;
      busy = true;
      last = Date.now();
      try {
        const counts = await fetchFeedbackReplyCounts();
        if (current !== generation.current) return;
        const next = new Map<string, number>();
        counts.forEach(({ id, replyCount }, row) => {
          for (let i = 0; i < replyCount; i++) next.set(replyKey(id, i), row);
        });
        // A manual refresh can see a newer reply while this request is in flight.
        setReplies(previous => new Map([...previous, ...next]));
      } catch {
        // Background failures leave the last known count intact. Manual refresh shows errors.
      } finally {
        busy = false;
      }
    };
    void check();
    const timer = window.setInterval(check, 120_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      generation.current++;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [enabled]);

  const unread = useMemo(() => {
    const entries = new Map<string, number>();
    for (const [key, row] of replies) {
      if (!seen?.has(key)) entries.set(key, Math.floor(row / FEEDBACK_HISTORY_PAGE_SIZE) + 1);
    }
    return entries;
  }, [seen, replies]);

  return { unread, markRead, loadPage, onSubmitted };
}
