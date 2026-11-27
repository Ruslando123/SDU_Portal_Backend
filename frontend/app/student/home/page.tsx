'use client';
import Link from 'next/link';
import { useSession } from '@/components/Session';
import { IconArrow, IconAttendance, IconBook, IconCalendar, IconCurriculum, IconGrades, IconTranscript } from '@/components/Icons';
import { fmt, useApi } from '@/lib/useApi';
import { useI18n } from '@/lib/i18n';
import { Enrollment, formatRange, isActive } from '@/lib/model';
import { useTermData } from '@/lib/useTermData';

export default function HomePage() {
  const { displayName, profile, term } = useSession();
  const { t, locale } = useI18n();
  const { schedule, enrollments, codes, loading, error } = useTermData(term?.id, 'home.fail');

  const tz = schedule?.timezone ?? term?.timezone;
  const active = (schedule?.enrollments.length ? schedule.enrollments : enrollments).filter(isActive);
  const titleOf = (sectionId: string) => {
    const e: Enrollment | undefined = active.find((x) => x.sectionId === sectionId);
    return (e?.offeringId && (schedule?.courseTitles[e.offeringId] || codes[e.offeringId]?.title)) || '';
  };
  const now = Date.now();
  const upcoming = (schedule?.meetings ?? [])
    .filter((m) => m.startsAt && new Date(m.startsAt).getTime() >= now)
    .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''))
    .slice(0, 5);

  const used = Number(schedule?.credits);
  const limit = Number(term?.creditLimit);
  const pct = Number.isFinite(used) && Number.isFinite(limit) && limit > 0 ? Math.min(100, (used / limit) * 100) : null;
  const name = displayName || t('common.student');
  const initials = (profile?.displayName ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const admitted = profile?.program?.admissionYear;
  const today = new Date();
  const courseYear = admitted ? Math.max(1, today.getFullYear() - admitted + (today.getMonth() >= 7 ? 1 : 0)) : null;
  const transcript = useApi<{ gpa: unknown }>('/me/transcript', 'tr.fail');
  const attendance = useApi<{ courses: { marked: number; present: number; late: number; excused: number }[] }>(term ? `/me/attendance?termId=${term.id}` : null, 'at.fail');
  const marked = attendance.data?.courses.reduce((a, c) => a + c.marked, 0) ?? 0;
  const attended = attendance.data?.courses.reduce((a, c) => a + c.present + c.late + c.excused, 0) ?? 0;

  return (
    <>
      <h1>{t('menu.home')}</h1>
      <section className="card profile-card" aria-label={t('home.profile')}>
        <div className="profile-photo" aria-hidden="true">{initials || '?'}</div>
        <table className="kv">
          <tbody>
            <tr><th>{t('pf.number')}</th><td>{profile?.studentNumber ?? '—'}</td></tr>
            <tr><th>{t('pf.name')}</th><td><b>{name}</b></td></tr>
            <tr><th>{t('pf.program')}</th><td>{profile?.program ? `${profile.program.title}${courseYear ? ` · ${t('pf.year', { n: courseYear })}` : ''}` : '—'}</td></tr>
            <tr><th>{t('pf.advisor')}</th><td>{profile?.program?.advisor ?? '—'}</td></tr>
            <tr><th>{t('pf.status')}</th><td>{profile?.status ? <span className={`pill ${profile.status === 'ACTIVE' ? 'good' : 'bad'}`}>{t(`pf.${profile.status}` as 'pf.ACTIVE')}</span> : '—'}</td></tr>
            <tr><th>{t('pf.term')}</th><td>{term?.code ?? '—'}</td></tr>
            <tr><th>{t('pf.registered')}</th><td>{profile?.registeredOn ?? '—'}</td></tr>
          </tbody>
        </table>
      </section>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}

      <div className="statusbox">
        <div>
          <div className="label">{t('home.credits')}</div>
          <div className="value">{schedule?.credits ?? '0'}{term?.creditLimit ? ` / ${term.creditLimit}` : ''}</div>
          {pct !== null && <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>}
        </div>
        <div>
          <div className="label">{t('home.courses')}</div>
          <div className="value">{active.length}</div>
        </div>
        <div>
          <div className="label">{t('home.gpa')}</div>
          <div className="value">{fmt(transcript.data?.gpa, 2)}<span className="muted small"> / 4.00</span></div>
        </div>
        <div>
          <div className="label">{t('home.attendance')}</div>
          <div className="value">{marked ? `${((attended / marked) * 100).toFixed(0)}%` : '—'}</div>
          {marked > 0 && <div className="meter"><span style={{ width: `${(attended / marked) * 100}%` }} /></div>}
        </div>
      </div>

      <h2>{t('home.upcoming')}</h2>
      {!loading && upcoming.length === 0 && <p className="muted">{t('home.noUpcoming')}</p>}
      {upcoming.length > 0 && (
        <div className="tablewrap">
          <table className="grid">
            <thead><tr><th className="left">{t('col.course')}</th><th className="left">{t('col.meetings')}</th></tr></thead>
            <tbody>
              {upcoming.map((m, i) => (
                <tr key={i}>
                  <td className="name">{(m.sectionId && titleOf(m.sectionId)) || '—'}</td>
                  <td className="left">{formatRange(m, tz, locale, t('time.none'))}{m.location ? ` · ${m.location}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="actions">
        <Link href="/student" className="action-card primary">
          <span className="ico"><IconBook /></span>
          <strong>{t('home.goRegistration')}</strong>
          <span className="arrow"><IconArrow /></span>
        </Link>
        <Link href="/student/schedule" className="action-card">
          <span className="ico"><IconCalendar /></span>
          <strong>{t('home.goSchedule')}</strong>
          <span className="arrow"><IconArrow /></span>
        </Link>
      </div>

      <h2>{t('home.quick')}</h2>
      <div className="quick">
        <Link href="/student/curriculum"><span className="ico"><IconCurriculum /></span>{t('menu.curricula')}</Link>
        <Link href="/student/grades"><span className="ico"><IconGrades /></span>{t('menu.grades')}</Link>
        <Link href="/student/transcript"><span className="ico"><IconTranscript /></span>{t('menu.transcript')}</Link>
        <Link href="/student/attendance"><span className="ico"><IconAttendance /></span>{t('menu.attendance')}</Link>
      </div>
    </>
  );
}
