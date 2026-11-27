'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as api from '@/lib/api';
import { Term, list, readTerm } from '@/lib/model';
import { useI18n } from '@/lib/i18n';

export type Profile = {
  displayName?: string; studentNumber?: string; status?: string; registeredOn?: string;
  program?: { title?: string; degree?: string; admissionYear?: number; advisor?: string } | null;
};
type SessionValue = {
  me: api.Me | null;
  profile: Profile | null;
  displayName: string;
  loading: boolean;
  error: string | null;
  signIn: (u: string, p: string) => Promise<void>;
  signOut: () => Promise<void>;
  terms: Term[];
  term: Term | null;
  setTermId: (id: string) => void;
};
const Ctx = createContext<SessionValue | null>(null);
export const useSession = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside provider');
  return v;
};

const TERM_KEY = 'sdu.term';

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const { err } = useI18n();
  const errRef = useRef(err);
  errRef.current = err;
  const [me, setMe] = useState<api.Me | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [terms, setTerms] = useState<Term[]>([]);
  const [termId, setTermIdState] = useState<string | null>(null);

  const loadProfile = useCallback(async (current: api.Me | null) => {
    if (!current || current.role !== 'STUDENT') return setProfile(null);
    try {
      setProfile(await api.get<Profile>('/me/profile'));
    } catch {
      setProfile(null); // optional: the header falls back to the principal
    }
  }, []);

  const loadTerms = useCallback(async () => {
    const body = await api.get('/terms');
    const t = list(body, 'items', 'terms').map(readTerm).filter((x) => x.id);
    setTerms(t);
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(TERM_KEY);
    } catch {
      /* ignore */
    }
    setTermIdState(t.find((x) => x.id === saved)?.id ?? t[0]?.id ?? null);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const current = await api.me();
        setMe(current);
        if (current) await Promise.all([loadTerms(), loadProfile(current)]);
      } catch (e) {
        setError(errRef.current((e as api.ApiException).code, (e as Error).message));
      } finally {
        setLoading(false);
      }
    })();
  }, [loadTerms, loadProfile]);

  const signIn = useCallback(
    async (u: string, p: string) => {
      const current = await api.login(u, p);
      setMe(current);
      setError(null);
      await Promise.all([loadTerms(), loadProfile(current)]);
    },
    [loadTerms, loadProfile],
  );
  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setMe(null);
      setProfile(null);
      setTerms([]);
      setTermIdState(null);
    }
  }, []);
  const setTermId = useCallback((id: string) => {
    setTermIdState(id);
    try {
      localStorage.setItem(TERM_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      me, profile, loading, error, signIn, signOut, terms, term: terms.find((t) => t.id === termId) ?? null, setTermId,
      displayName: profile?.displayName || profile?.studentNumber || (me && !/^[0-9a-f-]{36}$/i.test(me.principalId) ? me.principalId.replace(/^synthetic-/, '') : ''),
    }),
    [me, profile, loading, error, signIn, signOut, terms, termId, setTermId],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
