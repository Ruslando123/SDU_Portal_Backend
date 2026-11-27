'use client';
import { useSession } from '@/components/Session';
import { useI18n } from '@/lib/i18n';
import { Enrollment, formatDateTime, isActive } from '@/lib/model';
import { useTermData } from '@/lib/useTermData';

export default function WithdrawalsPage() {
  const { term } = useSession();
  const { t, locale } = useI18n();
  const { schedule, enrollments, codes, loading, error } = useTermData(term?.id, 'wd.fail');

  const tz = schedule?.timezone ?? term?.timezone;
  const withdrawn = enrollments
    .filter((e) => !isActive(e))
    .sort((a, b) => (b.withdrawnAt ?? '').localeCompare(a.withdrawnAt ?? ''));
  const courseOf = (e: Enrollment) => (e.offeringId ? codes[e.offeringId] : undefined);

  return (
    <>
      <h1>{t('wd.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <p className="muted">{t('wd.intro')}</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {!loading && !error && withdrawn.length === 0 && <p className="muted">{t('wd.empty')}</p>}
      {withdrawn.length > 0 && (
        <div className="tablewrap">
          <table className="grid">
            <thead>
              <tr><th>{t('col.no')}</th><th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.enrolled')}</th><th>{t('col.withdrawn')}</th><th>{t('col.status')}</th></tr>
            </thead>
            <tbody>
              {withdrawn.map((e, i) => (
                <tr key={e.enrollmentId}>
                  <td>{i + 1}</td>
                  <td className="code">{courseOf(e)?.code ?? '—'}</td>
                  <td className="name">{courseOf(e)?.title ?? `…${e.sectionId.slice(0, 8)}`}</td>
                  <td>{formatDateTime(e.enrolledAt, tz, locale)}</td>
                  <td>{formatDateTime(e.withdrawnAt, tz, locale)}</td>
                  <td>{e.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
