'use client';
import Link from 'next/link';
import Banner from '@/components/Banner';
import Timetable from '@/components/Timetable';
import { useSession } from '@/components/Session';
import { useI18n } from '@/lib/i18n';
import { Enrollment, formatDateTime, formatRange, isActive } from '@/lib/model';
import { usePendingFlow } from '@/lib/usePending';
import { useTermData } from '@/lib/useTermData';

export default function SchedulePage() {
  const { me, term } = useSession();
  const { t, locale } = useI18n();
  const { schedule, enrollments, codes, loading, error, reload } = useTermData(term?.id, 'sch.fail');
  const flow = usePendingFlow(me?.principalId ?? '', reload);

  const tz = schedule?.timezone ?? term?.timezone;
  const active = (schedule?.enrollments.length ? schedule.enrollments : enrollments).filter(isActive);
  const titleOf = (e: Enrollment) =>
    (e.offeringId && (schedule?.courseTitles[e.offeringId] || codes[e.offeringId]?.title)) || `…${e.sectionId.slice(0, 8)}`;

  const used = Number(schedule?.credits);
  const limit = Number(term?.creditLimit);
  const pct = Number.isFinite(used) && Number.isFinite(limit) && limit > 0 ? Math.min(100, (used / limit) * 100) : null;

  return (
    <>
      <h1>{t('sch.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <Banner notice={flow.notice} pending={flow.pending} busy={flow.busy} onRetry={flow.retry} onDiscard={flow.discard} onDismiss={flow.dismiss} />
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {schedule && (
        <div className="statusbox">
          <div>
            <div className="label">{t('sch.credits')}</div>
            <div className="value">{schedule.credits ?? '0'}{term?.creditLimit ? ` / ${term.creditLimit}` : ''}</div>
          </div>
          <div>
            {pct !== null && <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>}
            <p className="muted small">{t('sch.snapshot', { at: `${formatDateTime(schedule.observedAt, tz, locale)}${tz ? ` (${tz})` : ''}` })}</p>
          </div>
        </div>
      )}

      <div className="table-title">{t('sch.enrolledTitle')}</div>
      {!loading && active.length === 0 && <p className="muted">{t('sch.empty')} <Link href="/student">{t('sch.open')}</Link>.</p>}
      {active.length > 0 && (
        <div className="tablewrap">
          <table className="grid">
            <thead><tr><th>{t('col.no')}</th><th className="left">{t('col.course')}</th><th className="left">{t('col.meetings')}</th><th /></tr></thead>
            <tbody>
              {active.map((e, i) => {
                const meetings = schedule?.meetings.filter((m) => m.sectionId === e.sectionId) ?? [];
                return (
                  <tr key={e.enrollmentId}>
                    <td>{i + 1}</td>
                    <td className="name">{titleOf(e)}<div className="muted small">{t('sch.enrolledAt', { at: formatDateTime(e.enrolledAt, tz, locale) })}</div></td>
                    <td className="left">
                      {meetings.length
                        ? meetings.map((m, k) => <div key={k}>{formatRange(m, tz, locale, t('time.none'))}{m.location ? ` · ${m.location}` : ''}</div>)
                        : <span className="muted">—</span>}
                    </td>
                    <td>
                      <button className="danger sm" disabled={flow.busy || !!flow.pending}
                        onClick={() => { if (confirm(t('sch.confirmWithdraw'))) void flow.run('withdraw', e.enrollmentId); }}>
                        {t('common.withdraw')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {schedule && schedule.meetings.length > 0 && (
        <>
          <h2>{t('sch.week')}</h2>
          <Timetable
            timezone={tz}
            items={schedule.meetings.map((m) => {
              const e = active.find((x) => x.sectionId === m.sectionId);
              return { meeting: m, title: e ? titleOf(e) : '…' };
            })}
          />
          <h2>{t('sch.all')}</h2>
          <ul className="card meetings">
            {[...schedule.meetings].sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '')).map((m, i) => (
              <li key={i}>{formatRange(m, tz, locale, t('time.none'))}{m.location ? ` · ${m.location}` : ''}{m.type ? ` · ${m.type}` : ''}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
