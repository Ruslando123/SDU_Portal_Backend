'use client';
import { useI18n, type Key } from '@/lib/i18n';
import { fmt, n, useApi } from '@/lib/useApi';

type Item = {
  code: string; title: string; credits: unknown; ects?: unknown; teor?: unknown; pr?: unknown;
  requirement: string; letter: string | null; status: string;
};
type Semester = { semester: number; credits: unknown; ects?: unknown; courses: Item[] };
type Curriculum = {
  program: { title: string; degree: string; totalCredits: unknown; admissionYear?: unknown } | null;
  semesters: Semester[]; completedCredits: unknown; plannedCredits: unknown;
};

// Portal colours: Failed red, Not taken blue, Passed green, Taken (this term) orange.
const TONE: Record<string, string> = { FAILED: 'failed', PLANNED: 'nottaken', COMPLETED: 'passed', IN_PROGRESS: 'taken' };
const cell = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : fmt(v));

export default function CurriculumPage() {
  const { t } = useI18n();
  const { data, loading, error } = useApi<Curriculum>('/me/curriculum', 'cu.fail');
  const p = data?.program;

  return (
    <>
      <h1>{t('cu.title')}</h1>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {data && !p && <div className="empty">{t('cu.empty')}</div>}

      {p && (
        <div className="cu-head">
          <div className="cu-program">{p.admissionYear ? `${fmt(p.admissionYear)}-` : ''}{p.title}</div>
          <div className="muted small">{p.degree}</div>
          <div className="cu-legend">
            <span className="cu-failed">{t('cu.legFailed')}</span>|
            <span className="cu-nottaken">{t('cu.legNotTaken')}</span>|
            <span className="cu-passed">{t('cu.legPassed')}</span>|
            <span className="cu-taken">{t('cu.legTaken')}</span>
          </div>
        </div>
      )}

      {data?.semesters.map((s) => {
        const ects = n(s.ects) ?? s.courses.reduce((a, c) => a + (n(c.ects) ?? 0), 0);
        return (
          <section key={s.semester} className="cu-sem">
            <div className="tablewrap">
              <table className="grid cu-table" aria-label={t('cu.semester', { n: s.semester })}>
                <thead>
                  <tr>
                    <th>{t('col.no')}</th>
                    <th>{t('col.code')}</th>
                    <th className="left">{t('col.name')}</th>
                    <th>{t('cu.teor')}</th>
                    <th>{t('cu.pr')}</th>
                    <th>{t('col.cr')}</th>
                    <th>ects</th>
                    <th>{t('cu.grade')}</th>
                    <th>{t('cu.type')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.courses.map((c, i) => (
                    <tr key={c.code} className={`cu-${TONE[c.status] ?? 'nottaken'}`} title={t(`cu.${c.status}` as Key)}>
                      <td>{i + 1}</td>
                      <td className="cu-code">{c.code}</td>
                      <td className="left cu-name">{c.title}</td>
                      <td>{cell(c.teor)}</td>
                      <td>{cell(c.pr)}</td>
                      <td>{cell(c.credits)}</td>
                      <td>{cell(c.ects)}</td>
                      <td className="cu-grade">{c.letter ?? ''}</td>
                      <td className="small">{t(`cu.${c.requirement}` as Key)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <span className="cu-watermark" aria-hidden="true">{s.semester}</span>
            </div>
            <div className="cu-sum">{t('cu.sumEcts', { n: fmt(ects) })}</div>
          </section>
        );
      })}
    </>
  );
}
