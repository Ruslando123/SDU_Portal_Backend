'use client';
import { useI18n, type Key } from '@/lib/i18n';
import { fmt, letterTone, n, useApi } from '@/lib/useApi';

type Item = { code: string; title: string; credits: unknown; requirement: string; letter: string | null; status: string };
type Semester = { semester: number; credits: unknown; courses: Item[] };
type Curriculum = {
  program: { title: string; degree: string; totalCredits: unknown } | null;
  semesters: Semester[]; completedCredits: unknown; plannedCredits: unknown;
};

export default function CurriculumPage() {
  const { t } = useI18n();
  const { data, loading, error } = useApi<Curriculum>('/me/curriculum', 'cu.fail');
  const done = n(data?.completedCredits) ?? 0;
  const total = n(data?.program?.totalCredits) || n(data?.plannedCredits) || 0;
  const pct = total ? Math.min(100, (done / total) * 100) : 0;

  return (
    <>
      <h1>{t('cu.title')}</h1>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}
      {data && !data.program && <div className="empty">{t('cu.empty')}</div>}

      {data?.program && (
        <div className="statusbox">
          <div>
            <div className="label">{t('tr.program')}</div>
            <div className="value small-value">{data.program.title}</div>
            <div className="muted small">{data.program.degree}</div>
          </div>
          <div>
            <div className="label">{t('cu.progress')}</div>
            <div className="value">{pct.toFixed(0)}%</div>
            <div className="meter"><span style={{ width: `${pct}%` }} /></div>
            <div className="muted small">{t('cu.creditsOf', { done: fmt(done), total: fmt(total) })}</div>
          </div>
        </div>
      )}

      <div className="sem-grid">
        {data?.semesters.map((s) => (
          <section key={s.semester} className="card sem-card">
            <div className="head">
              <h3>{t('cu.semester', { n: s.semester })}</h3>
              <span className="muted small">{fmt(s.credits)} {t('col.cr')}</span>
            </div>
            <ul className="sem-list">
              {s.courses.map((c) => (
                <li key={c.code} className={`st-${c.status}`}>
                  <span className="dot" aria-hidden="true" />
                  <div className="sem-main">
                    <div><span className="code-label">{c.code}</span> {c.title}</div>
                    <div className="muted small">
                      {fmt(c.credits)} {t('col.cr')} · {t(`cu.${c.requirement}` as Key)}
                    </div>
                  </div>
                  {c.letter && c.status === 'COMPLETED'
                    ? <span className={`grade g-${letterTone(c.letter)}`}>{c.letter}</span>
                    : <span className={`status-tag st-${c.status}`}>{t(`cu.${c.status}` as Key)}</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
