'use client';
import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/components/Session';
import { ApiException, deleteEnrollment, get, newKey, postEnroll } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Course, Section, isActive, list, pick, readCourse, readEnrollment, readSections } from '@/lib/model';

type Row = { n: number; status: number; code: string; replayed: boolean };

async function fire(sectionId: string, key: string): Promise<Omit<Row, 'n'>> {
  try {
    const r = await postEnroll(sectionId, key);
    const code = String(pick(r.body, 'code') ?? 'ENROLLED');
    return { status: r.status, code, replayed: r.replayed };
  } catch (e) {
    if (e instanceof ApiException) return { status: e.status, code: e.code, replayed: false };
    return { status: 0, code: 'ERROR', replayed: false };
  }
}

export default function DemoPage() {
  const { term } = useSession();
  const { t } = useI18n();
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [sections, setSections] = useState<Section[]>([]);
  const [sectionId, setSectionId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!term) return;
    get(`/courses?termId=${term.id}&limit=100`)
      .then((b) => {
        const cs = list(b, 'items', 'courses').map(readCourse);
        setCourses(cs);
        setCourseId(cs[0]?.courseId ?? '');
      })
      .catch(() => setError(t('demo.fail')));
  }, [term, t]);

  useEffect(() => {
    if (!term || !courseId) return;
    get(`/courses/${courseId}/sections?termId=${term.id}`)
      .then((b) => {
        const s = readSections(b).sections;
        setSections(s);
        setSectionId(s[0]?.sectionId ?? '');
      })
      .catch(() => setError(t('demo.fail')));
  }, [term, courseId, t]);

  const myActive = useCallback(async () => {
    if (!term) return [];
    const e = await get(`/me/enrollments?termId=${term.id}`);
    return list(e, 'items', 'enrollments').map(readEnrollment).filter((x) => isActive(x) && x.sectionId === sectionId);
  }, [term, sectionId]);

  async function run(kind: 'same' | 'many') {
    if (!sectionId) return;
    setBusy(true); setError(''); setRows([]); setSummary('');
    try {
      const key = newKey();
      const results = await Promise.all(
        kind === 'same'
          ? [fire(sectionId, key), fire(sectionId, key)]
          : Array.from({ length: 5 }, () => fire(sectionId, newKey())),
      );
      setRows(results.map((r, i) => ({ n: i + 1, ...r })));
      const count = (await myActive()).length;
      setSummary(t('demo.summary', { n: count }));
    } catch {
      setError(t('demo.fail'));
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true); setError('');
    try {
      for (const e of await myActive()) await deleteEnrollment(e.enrollmentId, newKey());
      setRows([]); setSummary(t('demo.cleared'));
    } catch {
      setError(t('demo.fail'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>{t('demo.title')}</h1>
      <p className="muted">{t('demo.intro')}</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      <div className="card demo-controls">
        <label>{t('col.course')}
          <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            {courses.map((c) => <option key={c.courseId} value={c.courseId}>{c.code} {c.title}</option>)}
          </select>
        </label>
        <label>{t('demo.section')}
          <select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
            {sections.map((s) => <option key={s.sectionId} value={s.sectionId}>{s.code ?? s.sectionId.slice(0, 8)}</option>)}
          </select>
        </label>
        <div className="demo-buttons">
          <button className="primary" disabled={busy || !sectionId} onClick={() => void run('same')}>{t('demo.same')}</button>
          <button className="primary" disabled={busy || !sectionId} onClick={() => void run('many')}>{t('demo.many')}</button>
          <button disabled={busy || !sectionId} onClick={() => void reset()}>{t('demo.reset')}</button>
        </div>
      </div>
      {rows.length > 0 && (
        <div className="tablewrap">
          <table className="grid">
            <thead><tr><th>#</th><th>HTTP</th><th>{t('demo.code')}</th><th>{t('demo.replayed')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.n}>
                  <td>{r.n}</td><td>{r.status}</td>
                  <td className={r.status === 201 || r.status === 200 ? 'code' : undefined}>{r.code}</td>
                  <td>{r.replayed ? t('demo.yes') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {summary && <p className="demo-summary">{summary}</p>}
    </>
  );
}
