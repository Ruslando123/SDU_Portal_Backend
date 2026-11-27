'use client';
import { useSession } from '@/components/Session';
import { useI18n, type Key } from '@/lib/i18n';
import { fmt, letterTone, n, useApi } from '@/lib/useApi';

type Component = { component: string; score: unknown; maxScore: unknown };
type GradeCourse = {
  offeringId: string; code: string; title: string; credits: unknown; components: Component[];
  earned: unknown; recordedPossible: unknown; total: unknown; letter: string | null; complete: boolean;
};

export default function GradesPage() {
  const { term } = useSession();
  const { t } = useI18n();
  const { data, loading, error } = useApi<{ courses: GradeCourse[] }>(term ? `/me/grades?termId=${term.id}` : null, 'gr.fail');
  const courses = data?.courses ?? [];
  const columns = [...new Set(courses.flatMap((c) => c.components.map((x) => x.component)))];
  const label = (c: string) => t(`gr.${c}` as Key) === `gr.${c}` ? c : t(`gr.${c}` as Key);
  const current = (c: GradeCourse) => {
    const e = n(c.earned), p = n(c.recordedPossible);
    return e !== null && p ? (e / p) * 100 : null;
  };
  const currents = courses.map(current).filter((x): x is number => x !== null);
  const avg = currents.length ? currents.reduce((a, b) => a + b, 0) / currents.length : null;

  return (
    <>
      <h1>{t('gr.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
      <p className="muted">{t('gr.intro')}</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}

      {courses.length > 0 && (
        <div className="statusbox">
          <div><div className="label">{t('gr.courses')}</div><div className="value">{courses.length}</div></div>
          <div>
            <div className="label">{t('gr.avg')}</div>
            <div className="value">{avg === null ? '—' : `${avg.toFixed(1)}%`}</div>
            {avg !== null && <div className="meter"><span style={{ width: `${Math.min(100, avg)}%` }} /></div>}
          </div>
        </div>
      )}

      {!loading && !error && courses.length === 0 && <div className="empty">{t('gr.empty')}</div>}
      {courses.length > 0 && (
        <div className="tablewrap">
          <table className="grid">
            <thead>
              <tr>
                <th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.cr')}</th>
                {columns.map((c) => <th key={c}>{label(c)}</th>)}
                <th>{t('gr.current')}</th><th>{t('gr.letter')}</th>
              </tr>
            </thead>
            <tbody>
              {courses.map((c) => {
                const cur = current(c);
                return (
                  <tr key={c.offeringId}>
                    <td className="code">{c.code}</td>
                    <td className="name">{c.title}</td>
                    <td>{fmt(c.credits)}</td>
                    {columns.map((col) => {
                      const part = c.components.find((x) => x.component === col);
                      return (
                        <td key={col} className="score">
                          {part && n(part.score) !== null
                            ? <><b>{fmt(part.score, 1)}</b><span className="muted"> / {fmt(part.maxScore)}</span></>
                            : <span className="muted">{part ? `— / ${fmt(part.maxScore)}` : '—'}</span>}
                        </td>
                      );
                    })}
                    <td>
                      {cur === null ? '—' : (
                        <div className="mini-meter" title={`${cur.toFixed(1)}%`}>
                          <span>{cur.toFixed(1)}%</span>
                          <i><b style={{ width: `${Math.min(100, cur)}%` }} /></i>
                        </div>
                      )}
                    </td>
                    <td>{c.letter ? <span className={`grade g-${letterTone(c.letter)}`}>{c.letter}</span> : <span className="muted">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {courses.length > 0 && <p className="muted small">{t('gr.note')}</p>}
    </>
  );
}
