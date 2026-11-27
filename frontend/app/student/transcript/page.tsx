'use client';
import { useI18n } from '@/lib/i18n';
import { IconPrint } from '@/components/Icons';
import { fmt, letterTone, useApi } from '@/lib/useApi';

type Line = { code: string; title: string; credits: unknown; score: unknown; letter: string; points: unknown };
type TermBlock = { termCode: string; courses: Line[]; credits: unknown; gpa: unknown; cumulativeGpa: unknown };
type Program = { programCode: string; title: string; degree: string; totalCredits: unknown; admissionYear: unknown; advisor?: string };
type Transcript = { program: Program | null; terms: TermBlock[]; totalCredits: unknown; gpa: unknown };

export default function TranscriptPage() {
  const { t } = useI18n();
  const { data, loading, error } = useApi<Transcript>('/me/transcript', 'tr.fail');
  const terms = data?.terms ?? [];

  return (
    <>
      <div className="page-head">
        <h1>{t('tr.title')}</h1>
        {terms.length > 0 && <button onClick={() => window.print()}><IconPrint />{t('tr.print')}</button>}
      </div>
      {error && <div className="notice error" role="alert">{error}</div>}
      {loading && <p className="loading">{t('common.loading')}</p>}

      {data && (
        <div className="statusbox">
          <div>
            <div className="label">{t('tr.gpa')}</div>
            <div className="value big-num">{fmt(data.gpa, 2)}<span className="muted small"> / 4.00</span></div>
          </div>
          <div>
            <div className="label">{t('tr.credits')}</div>
            <div className="value">{fmt(data.totalCredits)}{data.program ? <span className="muted small"> / {fmt(data.program.totalCredits)}</span> : null}</div>
          </div>
          {data.program && (
            <div>
              <div className="label">{t('tr.program')}</div>
              <div className="value small-value">{data.program.title}</div>
              <div className="muted small">{data.program.degree} · {t('tr.admitted', { year: String(data.program.admissionYear) })}{data.program.advisor ? ` · ${t('tr.advisor')}: ${data.program.advisor}` : ''}</div>
            </div>
          )}
        </div>
      )}

      {!loading && !error && terms.length === 0 && <div className="empty">{t('tr.empty')}</div>}
      {terms.map((term) => (
        <section key={term.termCode} className="term-block">
          <div className="term-head">
            <h2>{term.termCode}</h2>
            <span className="muted small">{t('tr.termGpa', { gpa: fmt(term.gpa, 2) })} · {t('tr.cumGpa', { gpa: fmt(term.cumulativeGpa, 2) })}</span>
          </div>
          <div className="tablewrap">
            <table className="grid">
              <thead><tr><th>{t('col.code')}</th><th className="left">{t('col.name')}</th><th>{t('col.cr')}</th><th>{t('tr.score')}</th><th>{t('gr.letter')}</th><th>{t('tr.points')}</th></tr></thead>
              <tbody>
                {term.courses.map((c) => (
                  <tr key={c.code}>
                    <td className="code">{c.code}</td>
                    <td className="name">{c.title}</td>
                    <td>{fmt(c.credits)}</td>
                    <td>{fmt(c.score, 0)}</td>
                    <td><span className={`grade g-${letterTone(c.letter)}`}>{c.letter}</span></td>
                    <td>{fmt(c.points, 2)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={2} className="left">{t('common.total')}</td><td>{fmt(term.credits)}</td><td colSpan={2} /><td>{fmt(term.gpa, 2)}</td></tr></tfoot>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
