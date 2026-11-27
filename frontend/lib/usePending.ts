'use client';
import { useCallback, useEffect, useState } from 'react';
import { ApiException, MutationOutcome, Pending, clearPending, getPending, startMutation, submitPending } from './api';
import { useI18n } from './i18n';

export type Notice = { tone: 'ok' | 'error' | 'info'; text: string } | null;

// Runs enroll/withdraw with a persisted idempotency key and reports a human-readable result.
export function usePendingFlow(principal: string, onSettled: () => void) {
  const { t, err } = useI18n();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    setPending(getPending(principal));
  }, [principal]);

  const report = useCallback(
    (kind: Pending['kind'], o: MutationOutcome) => {
      if (o.ok) {
        const done = t(kind === 'enroll' ? 'flow.enrolled' : 'flow.withdrawn');
        setNotice({ tone: 'ok', text: o.replayed ? t('flow.replayed', { text: done }) : done });
      } else {
        setNotice({ tone: 'error', text: err(o.code, o.message) });
      }
      setPending(null);
      onSettled();
    },
    [onSettled, t, err],
  );

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiException) {
        setNotice(e.retryable ? { tone: 'info', text: t('flow.noConfirm') } : { tone: 'error', text: err(e.code, e.message) });
      } else setNotice({ tone: 'error', text: t('flow.unexpected') });
      setPending(getPending(principal));
    },
    [principal, t, err],
  );

  const run = useCallback(
    async (kind: Pending['kind'], targetId: string) => {
      setBusy(true);
      setNotice(null);
      try {
        report(kind, await startMutation(principal, kind, targetId));
      } catch (e) {
        fail(e);
      } finally {
        setBusy(false);
      }
    },
    [principal, report, fail],
  );

  const retry = useCallback(async () => {
    const p = getPending(principal);
    if (!p) return setPending(null);
    setBusy(true);
    setNotice(null);
    try {
      report(p.kind, await submitPending(p));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }, [principal, report, fail]);

  const discard = useCallback(() => {
    clearPending();
    setPending(null);
    setNotice(null);
  }, []);

  return { busy, notice, pending, run, retry, discard, dismiss: () => setNotice(null) };
}
