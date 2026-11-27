'use client';
import { useState } from 'react';
import { useSession } from '@/components/Session';
import { useI18n, type Key } from '@/lib/i18n';
import { formatDateTime } from '@/lib/model';
import { n, useApi } from '@/lib/useApi';

type Mark = { meetingId: string; startsAt: string; type: string; status: string | null };
type Row = {
  offeringId: string; code: string; title: string; total: number; marked: number;
  present: number; late: number; excused: number; absent: number; percent: unknown; marks: Mark[];
};
const KINDS = ['PRESENT', 'LATE', 'EXCUSED', 'ABSENT'] as const;

export default function AttendancePage() {
  const { term } = useSession();
  const { t, locale } = useI18n();
  const { data, loading, error } = useApi<{ courses: Row[] }>(term ? `/me/attendance?termId=${term.id}` : null, 'at.fail');
  const [open, setOpen] = useState<string | null>(null);
  const courses = data?.courses ?? [];
  const tz = term?.timezone;
  const marked = courses.reduce((a, c) => a + c.marked, 0);
  const attended = courses.reduce((a, c) => a + c.present + c.late + c.excused, 0);
  const overall = marked ? (attended / marked) * 100 : null;

  return (
    <>
      <h1>{t('at.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <p className="muted">{t('at.intro')}</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {!loading && !error && courses.length === 0 && <div className="empty">{t('at.empty')}</div>}

      {overall !== null && (
        <div className="statusbox">
          <div>
            <div className="label">{t('at.overall')}</div>
            <div className="value">{overall.toFixed(1)}%</div>
            <div className="meter"><span style={{ width: `${overall}%` }} /></div>
          </div>
          <div className="legend">
            {KINDS.map((k) => (
              <span key={k} className={`att-chip att-${k}`}>{t(`at.${k}` as Key)}: {courses.reduce((a, c) => a + c[k.toLowerCase() as 'present'], 0)}</span>
            ))}
          </div>
        </div>
      )}

      <div className="att-grid">
        {courses.map((c) => {
          const pct = n(c.percent);
          const low = pct !== null && pct < 70;
          return (
            <article key={c.offeringId} className={`card att-card${low ? ' low' : ''}`}>
              <div className="head">
                <div>
                  <div className="code-label">{c.code}</div>
                  <h3>{c.title}</h3>
                </div>
                <div className={`att-pct${low ? ' bad' : ''}`}>{pct === null ? '—' : `${pct.toFixed(0)}%`}</div>
              </div>
              <div className="stack-bar" aria-label={t('at.rate')}>
                {KINDS.map((k) => {
                  const v = c[k.toLowerCase() as 'present'];
                  return v ? <span key={k} className={`att-${k}`} style={{ flex: v }} title={`${t(`at.${k}` as Key)}: ${v}`} /> : null;
                })}
              </div>
              <div className="att-counts">
                {KINDS.map((k) => <span key={k} className={`att-chip att-${k}`}>{t(`at.${k}` as Key)} {c[k.toLowerCase() as 'present']}</span>)}
              </div>
              <div className="row">
                <span className="muted small">{t('at.classes', { n: c.marked, total: c.total })}</span>
                {low && <span className="pill bad">{t('at.warn')}</span>}
                <span className="spacer" />
                <button className="link small" onClick={() => setOpen(open === c.offeringId ? null : c.offeringId)}>
                  {open === c.offeringId ? t('at.hide') : t('at.details')}
                </button>
              </div>
              {open === c.offeringId && (
                <ul className="att-list">
                  {c.marks.map((m) => (
                    <li key={m.meetingId}>
                      <span>{formatDateTime(m.startsAt, tz, locale)}</span>
                      <span className="muted small">{m.type}</span>
                      <span className={`att-chip att-${m.status ?? 'NOT_MARKED'}`}>{t(`at.${m.status ?? 'NOT_MARKED'}` as Key)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}
