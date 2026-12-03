'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import Banner from '@/components/Banner';
import { useSession } from '@/components/Session';
import SduSchedule, { SduLegend, SlotEntry, typeLetter } from '@/components/SduSchedule';
import { ApiException, get } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Course, Meeting, Section, isActive, list, pick, readCourse, readSections } from '@/lib/model';
import { usePendingFlow } from '@/lib/usePending';
import { useTermData } from '@/lib/useTermData';

const PAGE = 24;
const ms = (iso?: string) => (iso ? Date.parse(iso) : NaN);
const overlaps = (a: Meeting, b: Meeting) => {
  const v = [ms(a.startsAt), ms(a.endsAt), ms(b.startsAt), ms(b.endsAt)];
  return v.every(Number.isFinite) && v[0] < v[3] && v[2] < v[1];
};
const sum = (xs: (string | undefined)[]) => xs.reduce((a, x) => a + (Number(x) || 0), 0);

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
  const [focus, setFocus] = useState<Course | null>(null);
  const [sections, setSections] = useState<Record<string, Section[]>>({}); // courseId -> sections
  const seq = useRef(0);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);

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
  const courseOf = (offeringId?: string) => (offeringId ? codes[offeringId] : undefined);

  // Sections are needed for section codes (05-N) of registered courses and for the focused course.
  const fetchSections = useCallback(
    async (courseIds: string[]) => {
      if (!term || !courseIds.length) return;
      const got = await Promise.all(
        courseIds.map(async (id) => {
          try {
            return [id, readSections(await get(`/courses/${id}/sections?termId=${term.id}&includeInstructors=true`)).sections] as const;
          } catch {
            return [id, [] as Section[]] as const;
          }
        }),
      );
      setSections((prev) => ({ ...prev, ...Object.fromEntries(got) }));
    },
    [term],
  );
  // A string, so the effect below only re-runs when the set of courses really changes.
  const neededIds = [...new Set([...registered.map((e) => courseOf(e.offeringId)?.courseId), focus?.courseId].filter((x): x is string => !!x))].sort().join(',');
  useEffect(() => {
    void fetchSections(neededIds ? neededIds.split(',') : []);
  }, [neededIds, fetchSections]);

  const refresh = useCallback(() => {
    void reload();
    void fetchSections(neededIds ? neededIds.split(',') : []);
  }, [reload, fetchSections, neededIds]);
  const flow = usePendingFlow(me?.principalId ?? '', refresh);
  const locked = flow.busy || !!flow.pending;

  const sectionCode = (sectionId: string) => {
    for (const list of Object.values(sections)) {
      const s = list.find((x) => x.sectionId === sectionId);
      if (s) return s.code ?? sectionId.slice(0, 4);
    }
    return '…';
  };

  const myMeetings = schedule?.meetings ?? [];
  const entries: SlotEntry[] = myMeetings.map((m, i) => {
    const e = registered.find((x) => x.sectionId === m.sectionId);
    const c = courseOf(e?.offeringId);
    return {
      key: `mine-${i}`, meeting: m, kind: 'selected',
      label: `${c?.code ?? '—'} [${sectionCode(m.sectionId ?? '')}-${typeLetter(m.type)}]`,
      hint: [c?.title, m.type, m.location].filter(Boolean).join(' · '),
    };
  });
  if (focus) {
    const inCourse = !!focus.offeringId && registeredOfferings.has(focus.offeringId);
    for (const s of sections[focus.courseId] ?? []) {
      if (registered.some((e) => e.sectionId === s.sectionId)) continue;
      const full = s.available !== undefined && s.available <= 0;
      const clash = s.meetings.some((m) => myMeetings.some((x) => overlaps(m, x)));
      const blocked = full || clash || inCourse;
      const why = full ? t('br.full') : clash ? t('err.SCHEDULE_CONFLICT') : inCourse ? t('err.ALREADY_ENROLLED') : '';
      s.meetings.forEach((m, i) =>
        entries.push({
          key: `${s.sectionId}-${i}`, meeting: m, kind: blocked ? 'unavailable' : 'available',
          label: `${focus.code} [${s.code ?? '?'}-${typeLetter(m.type)}]`,
          hint: [s.instructors.join(', '), s.available !== undefined && s.capacity !== undefined ? t('course.seats', { n: s.available, cap: s.capacity }) : '', m.location, why].filter(Boolean).join(' · '),
          onClick: blocked || locked ? undefined : () => {
            if (confirm(t('reg.confirmEnroll', { code: focus.code, sec: s.code ?? '' }))) void flow.run('enroll', s.sectionId);
          },
        }),
      );
    }
  }

  const limit = Number(term?.creditLimit);
  const pct = Number.isFinite(limit) && limit > 0 ? Math.min(100, (Number(schedule?.credits ?? 0) / limit) * 100) : null;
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
          <div className="sdu-approved">{t('reg.registeredTitle')}</div>
          <div className="tablewrap">
            <table className="grid sdu-reg">
              <thead>
                <tr>
                  <th>{t('col.no')}</th><th>{t('col.code')}</th><th>N</th><th>P</th><th>L</th>
                  <th className="left">{t('col.name')}</th><th>{t('col.cr')}</th><th>ects</th><th>{t('col.status')}</th><th />
                </tr>
              </thead>
              <tbody>
                {registered.map((e, i) => {
                  const c = courseOf(e.offeringId);
                  const sec = Object.values(sections).flat().find((x) => x.sectionId === e.sectionId);
                  const letters = new Set((sec?.meetings ?? myMeetings.filter((m) => m.sectionId === e.sectionId)).map((m) => typeLetter(m.type)));
                  const code = sec?.code ?? '…';
                  return (
                    <tr key={e.enrollmentId}>
                      <td>{i + 1}</td>
                      <td className="code">{c?.code ?? '—'}</td>
                      {(['N', 'P', 'L'] as const).map((l) => <td key={l} className="sdu-sec">{letters.has(l) ? code : ''}</td>)}
                      <td className="name"><i>{(e.offeringId && schedule?.courseTitles[e.offeringId]) || c?.title || `…${e.sectionId.slice(0, 8)}`}</i></td>
                      <td className="sdu-num">{c?.credits ?? '—'}</td>
                      <td className="sdu-num">{c?.ects ?? '—'}</td>
                      <td className="sdu-first">{t('reg.firstTime')}</td>
                      <td>
                        <button className="danger sm" disabled={locked}
                          onClick={() => { if (confirm(t('reg.confirmWithdraw'))) void flow.run('withdraw', e.enrollmentId); }}>
                          {t('common.withdraw')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={6} />
                  <td className="sdu-num">{schedule?.credits ?? sum(registered.map((e) => courseOf(e.offeringId)?.credits))}</td>
                  <td className="sdu-num">{sum(registered.map((e) => courseOf(e.offeringId)?.ects))}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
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
          <thead><tr><th>{t('col.no')}</th><th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.cr')}</th><th>ects</th><th /></tr></thead>
          <tbody>
            {items.map((c, i) => {
              const on = focus?.courseId === c.courseId;
              return (
                <tr key={c.courseId + (c.offeringId ?? '')} className={on ? 'sdu-focus' : undefined}>
                  <td>{i + 1}</td>
                  <td className="code">{c.code}</td>
                  <td className="name">{c.title}</td>
                  <td>{c.credits ?? '—'}</td>
                  <td>{c.ects ?? '—'}</td>
                  <td className="sdu-actions">
                    {c.offeringId && registeredOfferings.has(c.offeringId) && <span className="pill good">{t('reg.pill')}</span>}
                    <button className={`sm ${on ? 'primary' : ''}`} aria-pressed={on} onClick={() => setFocus(on ? null : c)}>
                      {on ? t('reg.hideOnGrid') : t('reg.showOnGrid')}
                    </button>
                    <Link href={`/student/courses/${c.courseId}`}>{t('reg.sections')}</Link>
                  </td>
                </tr>
              );
            })}
            {!loading && !error && items.length === 0 && <tr><td colSpan={6} className="muted">{t('reg.empty')}</td></tr>}
          </tbody>
        </table>
      </div>
      {loading && <p className="loading">{t('common.loading')}</p>}
      {hasMore && !loading && <button onClick={() => void load(items.length)}>{t('common.loadMore')}</button>}

      <h2 className="sdu-sched-title">{t('reg.schedule')}</h2>
      <SduLegend />
      <p className="muted small sdu-hint">{focus ? t('reg.gridFocus', { code: focus.code }) : t('reg.gridHint')}</p>
      <SduSchedule entries={entries} timezone={term?.timezone} />
    </>
  );
}
