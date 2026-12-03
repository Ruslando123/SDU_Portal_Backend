'use client';
import { Fragment, useState } from 'react';
import { useSession } from '@/components/Session';
import { useI18n, type Key } from '@/lib/i18n';
import { formatDateTime, pick } from '@/lib/model';
import { useApi } from '@/lib/useApi';

type Mark = { meetingId: string; startsAt: string; type: string; status: string | null };
type Row = {
  offeringId: string; code: string; title: string; credits?: unknown; total: number; marked: number;
  present: number; late: number; excused: number; absent: number; percent: unknown; marks: Mark[];
};
const LIMIT = 30; // % of all hours of a course; at LIMIT or more the student is not admitted to the final

// Same as the university portal: absences divided by all hours of the course.
function absence(c: Row) {
  const pct = c.total ? (c.absent / c.total) * 100 : 0;
  const tone = pct >= LIMIT ? 'over' : pct >= 20 ? 'high' : pct >= 10 ? 'mid' : 'low';
  return { pct, tone };
}

export default function AttendancePage() {
  const { term } = useSession();
  const { t, locale } = useI18n();
  const { data, loading, error } = useApi<{ courses: Row[] }>(term ? `/me/attendance?termId=${term.id}` : null, 'at.fail');
  const [open, setOpen] = useState<string | null>(null);
  const courses = data?.courses ?? [];
  const tz = term?.timezone;

  return (
    <>
      <h1>{t('at.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <p className="muted">{t('at.intro')}</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {!loading && !error && courses.length === 0 && <div className="empty">{t('at.empty')}</div>}

      {courses.length > 0 && (
        <div className="tablewrap">
          <table className="grid abs-table">
            <thead>
              <tr>
                <th>{t('col.no')}</th>
                <th>{t('col.code')}</th>
                <th className="left">{t('at.colName')}</th>
                <th>{t('at.colCredits')}</th>
                <th>{t('at.colHours')}</th>
                <th title={t('at.PRESENT')}><span className="abs-ico ok" aria-label={t('at.PRESENT')}>✓</span></th>
                <th title={t('at.ABSENT')}><span className="abs-ico no" aria-label={t('at.ABSENT')}>✕</span></th>
                <th title={t('at.EXCUSED')}><span className="abs-ico p" aria-label={t('at.EXCUSED')}>P</span></th>
                <th className="abs-col">{t('at.colAbs')}</th>
              </tr>
            </thead>
            <tbody>
              {courses.map((c, i) => {
                const abs = absence(c);
                const dates = c.marks.filter((m) => m.status === 'ABSENT');
                const isOpen = open === c.offeringId;
                const credits = pick(c, 'credits');
                return (
                  <Fragment key={c.offeringId}>
                    <tr className={abs.tone === 'over' ? 'abs-over' : undefined}>
                      <td>{i + 1}</td>
                      <td className="code">
                        <button className="link code-btn" disabled={!dates.length} aria-expanded={isOpen}
                          title={dates.length ? t(isOpen ? 'at.hideAbs' : 'at.showAbs') : t('at.noAbs')}
                          onClick={() => setOpen(isOpen ? null : c.offeringId)}>{c.code}</button>
                      </td>
                      <td className="name">{c.title}</td>
                      <td className="tnum">{credits === undefined ? '—' : String(credits)}</td>
                      <td className="tnum">{c.total}</td>
                      <td className="tnum">{c.present + c.late}</td>
                      <td className="tnum">{c.absent}</td>
                      <td className="tnum">{c.excused}</td>
                      <td className="abs-col">
                        {c.marked === 0 ? <strong>N/A</strong> : (
                          <div className={`abs-cell abs-${abs.tone}`} title={t(`at.${abs.tone === 'over' ? 'over' : abs.tone === 'high' ? 'near' : 'ok'}` as Key)}>
                            <div className="abs-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(abs.pct)} aria-label={`${c.code} ${t('at.absences')}`}>
                              <span style={{ width: `${Math.min(100, abs.pct)}%` }} />
                              <i style={{ left: `${LIMIT}%` }} />
                            </div>
                            <span className="tnum">{abs.pct.toFixed(0)}%</span>
                          </div>
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="abs-dates">
                        <td colSpan={9}>
                          {dates.map((m) => (
                            <span key={m.meetingId} className="att-chip att-ABSENT">{formatDateTime(m.startsAt, tz, locale)} · {m.type}</span>
                          ))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
