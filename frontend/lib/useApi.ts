'use client';
import { useEffect, useState } from 'react';
import { ApiException, get } from './api';
import { useI18n, type Key } from './i18n';

/** Loads one GET endpoint; path null means "not ready yet" (e.g. no term selected). */
export function useApi<T>(path: string | null, failKey: Key) {
  const { t, err } = useI18n();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    setError(null);
    get<T>(path)
      .then((body) => { if (alive) setData(body); })
      .catch((e) => { if (alive) setError(e instanceof ApiException ? err(e.code, t(failKey)) : t(failKey)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, failKey, t, err]);

  return { data, loading, error };
}

export const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
export const fmt = (v: unknown, digits = 0) => {
  const x = n(v);
  return x === null ? '—' : x.toFixed(digits);
};
export function letterTone(letter?: string | null) {
  if (!letter) return 'none';
  if (letter.startsWith('A')) return 'a';
  if (letter.startsWith('B')) return 'b';
  if (letter.startsWith('C')) return 'c';
  if (letter.startsWith('D')) return 'd';
  return 'f';
}
