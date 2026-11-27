'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import Banner from '@/components/Banner';
import { useSession } from '@/components/Session';
import { ApiException, get } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Course, isActive, list, pick, readCourse } from '@/lib/model';
import { usePendingFlow } from '@/lib/usePending';
import { useTermData } from '@/lib/useTermData';

const PAGE = 24;

export default function Registration() {
  const { me, term } = useSession();
  const { t, err } = useI18n();
  const { schedule, enrollments, codes, error: mineError, reload } = useTermData(term?.id, 'reg.failLoad');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [available, setAvailable] = useState(false);
  const [items, setItems] = useState<Course[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);

  const flow = usePendingFlow(me?.principalId ?? '', reload);

  const load = useCallback(
    async (offset: number) => {
      if (!term) return;
      const mine = ++seq.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ termId: term.id, limit: String(PAGE), offset: String(offset), available: String(available) });
        if (debounced) params.set('q', debounced);
        const body = await get(`/courses?${params}`);
        if (mine !== seq.current) return; // a newer request superseded this one
        const next = list(body, 'items').map(readCourse);
        setItems((prev) => (offset ? [...prev, ...next] : next));
        setHasMore(pick(body, 'hasMore') === true);
      } catch (e) {
        if (mine === seq.current) setError(e instanceof ApiException ? err(e.code, e.message) : t('reg.failCatalog'));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [term, debounced, available, err, t],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  const registered = (schedule?.enrollments.length ? schedule.enrollments : enrollments).filter(isActive);
  const registeredOfferings = new Set(registered.map((e) => e.offeringId).filter(Boolean));
  const used = Number(schedule?.credits ?? 0);
  const limit = Number(term?.creditLimit);
  const pct = Number.isFinite(limit) && limit > 0 ? Math.min(100, (used / limit) * 100) : null;
  const creditsText = term?.creditLimit
    ? t('reg.creditsOf', { used: schedule?.credits ?? '0', limit: term.creditLimit })
    : t('reg.credits', { used: schedule?.credits ?? '0' });

  return (
    <>
      <h1>{t('reg.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <Banner notice={flow.notice} pending={flow.pending} busy={flow.busy} onRetry={flow.retry} onDiscard={flow.discard} onDismiss={flow.dismiss} />
      {mineError && <div className="notice error" role="alert">{mineError}</div>}

      <div className="statusbox">
        <div>
          <div className="label">{t('reg.status')}</div>
          <div className="value">{registered.length ? t('reg.registered') : t('reg.none')}</div>
        </div>
        <div>
          <div><strong>{creditsText}</strong></div>
          {pct !== null && <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>}
        </div>
      </div>

      {registered.length > 0 && (
        <>
          <div className="table-title">{t('reg.registeredTitle')}</div>
          <div className="tablewrap">
            <table className="grid">
              <thead><tr><th>{t('col.no')}</th><th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.cr')}</th><th>{t('col.status')}</th><th /></tr></thead>
              <tbody>
                {registered.map((e, i) => {
                  const c = e.offeringId ? codes[e.offeringId] : undefined;
                  return (
                    <tr key={e.enrollmentId}>
                      <td>{i + 1}</td>
                      <td className="code">{c?.code ?? '—'}</td>
                      <td className="name">{(e.offeringId && schedule?.courseTitles[e.offeringId]) || c?.title || `…${e.sectionId.slice(0, 8)}`}</td>
                      <td>{c?.credits ?? '—'}</td>
                      <td className="code">{t('reg.firstTime')}</td>
                      <td>
                        <button className="danger sm" disabled={flow.busy || !!flow.pending}
                          onClick={() => { if (confirm(t('reg.confirmWithdraw'))) void flow.run('withdraw', e.enrollmentId); }}>
                          {t('common.withdraw')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr><td colSpan={3} className="left">{t('common.total')}</td><td>{schedule?.credits ?? '0'}</td><td colSpan={2} /></tr></tfoot>
            </table>
          </div>
        </>
      )}

      <h2>{t('reg.available')}</h2>
      <div className="filters">
        <input type="search" placeholder={t('reg.search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('reg.search')} />
        <label className="check"><input type="checkbox" checked={available} onChange={(e) => setAvailable(e.target.checked)} /> {t('reg.openOnly')}</label>
      </div>
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="tablewrap">
        <table className="grid">
          <thead><tr><th>{t('col.no')}</th><th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.cr')}</th><th /></tr></thead>
          <tbody>
            {items.map((c, i) => (
              <tr key={c.courseId + (c.offeringId ?? '')}>
                <td>{i + 1}</td>
                <td className="code">{c.code}</td>
                <td className="name">{c.title}</td>
                <td>{c.credits ?? '—'}</td>
                <td>
                  {c.offeringId && registeredOfferings.has(c.offeringId)
                    ? <span className="pill good">{t('reg.pill')}</span>
                    : <Link href={`/student/courses/${c.courseId}`}>{t('reg.sections')}</Link>}
                </td>
              </tr>
            ))}
            {!loading && !error && items.length === 0 && <tr><td colSpan={5} className="muted">{t('reg.empty')}</td></tr>}
          </tbody>
        </table>
      </div>
      {loading && <p className="loading">{t('common.loading')}</p>}
      {hasMore && !loading && <button onClick={() => void load(items.length)}>{t('common.loadMore')}</button>}
    </>
  );
}
