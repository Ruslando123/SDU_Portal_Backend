'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import Banner from '@/components/Banner';
import { useSession } from '@/components/Session';
import { IconBack } from '@/components/Icons';
import { ApiException, get } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Enrollment, Section, formatRange, isActive, list, readEnrollment, readSections } from '@/lib/model';
import { usePendingFlow } from '@/lib/usePending';

export default function CoursePage() {
  const { id } = useParams<{ id: string }>();
  const { me, term } = useSession();
  const { t, err, locale } = useI18n();
  const [sections, setSections] = useState<Section[]>([]);
  const [timezone, setTimezone] = useState<string | undefined>();
  const [observedAt, setObservedAt] = useState<string | undefined>();
  const [mine, setMine] = useState<Enrollment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  const reload = useCallback(async () => {
    if (!term) return;
    setError(null);
    try {
      const [s, e] = await Promise.all([
        get(`/courses/${id}/sections?termId=${term.id}&includeInstructors=true`),
        get(`/me/enrollments?termId=${term.id}`),
      ]);
      const parsed = readSections(s);
      setSections(parsed.sections);
      setTimezone(parsed.timezone ?? term.timezone);
      setObservedAt(parsed.observedAt);
      setMine(list(e, 'items', 'enrollments').map(readEnrollment));
    } catch (e2) {
      setError(e2 instanceof ApiException ? err(e2.code, e2.message) : t('course.fail'));
    } finally {
      setLoading(false);
    }
  }, [id, term, err, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const flow = usePendingFlow(me?.principalId ?? '', reload);
  const active = mine.filter(isActive);
  const enrolledIn = (sectionId: string) => active.find((e) => e.sectionId === sectionId);

  return (
    <>
      <Link href="/student" className="back-link"><IconBack />{t('course.back').replace(/^[←<\s]+/, '')}</Link>
      <h1>{t('course.title')}</h1>
      <Banner notice={flow.notice} pending={flow.pending} busy={flow.busy} onRetry={flow.retry} onDiscard={flow.discard} onDismiss={flow.dismiss} />
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {!loading && !error && sections.length === 0 && <p className="muted">{t('course.none')}</p>}
      {sections.map((s) => {
        const enrollment = enrolledIn(s.sectionId);
        const full = s.available !== undefined && s.available <= 0;
        return (
          <article key={s.sectionId} className="card">
            <div className="head">
              <h2>{t('course.section', { code: s.code ?? s.sectionId.slice(0, 8) })}</h2>
              {s.available !== undefined && (
                <span className={`pill ${full ? 'bad' : 'good'}`}>
                  {full ? t('course.full') : s.capacity !== undefined ? t('course.seats', { n: s.available, cap: s.capacity }) : t('course.seatsOnly', { n: s.available })}
                </span>
              )}
            </div>
            {s.available !== undefined && s.capacity !== undefined && s.capacity > 0 && (
              <div className={`seatbar ${full ? 'bad' : s.available / s.capacity <= 0.2 ? 'low' : 'good'}`} title={`${s.capacity - s.available} / ${s.capacity}`}>
                <span style={{ width: `${Math.min(100, ((s.capacity - s.available) / s.capacity) * 100)}%` }} />
              </div>
            )}
            {!full && s.available !== undefined && s.capacity !== undefined && s.capacity > 0 && s.available / s.capacity <= 0.2 && <p className="lowseats">{t('course.fillLow')}</p>}
            <p className="muted">{s.instructors.length ? t('course.instructor', { names: s.instructors.join(', ') }) : t('course.noInstructor')}</p>
            <ul className="meetings">
              {s.meetings.length === 0 && <li className="muted">{t('course.noMeetings')}</li>}
              {s.meetings.map((m, i) => (
                <li key={i}>
                  {formatRange(m, timezone, locale, t('time.none'))}
                  {m.type ? ` · ${m.type}` : ''}
                  {m.location ? ` · ${m.location}` : ''}
                </li>
              ))}
            </ul>
            {enrollment ? (
              <button className="danger" disabled={flow.busy || !!flow.pending} onClick={() => void flow.run('withdraw', enrollment.enrollmentId)}>
                {flow.busy ? t('common.working') : t('common.withdraw')}
              </button>
            ) : (
              <button className="primary" disabled={flow.busy || !!flow.pending} onClick={() => void flow.run('enroll', s.sectionId)}>
                {flow.busy ? t('common.working') : t('common.enroll')}
              </button>
            )}
          </article>
        );
      })}
      {observedAt && <p className="muted small">{t('course.advisory', { at: observedAt })}</p>}
      <button className="link small" onClick={() => setShowRaw((v) => !v)}>{showRaw ? t('course.hideRaw') : t('course.showRaw')}</button>
      {showRaw && <pre className="raw">{JSON.stringify(sections.map((s) => s.raw), null, 2)}</pre>}
    </>
  );
}
