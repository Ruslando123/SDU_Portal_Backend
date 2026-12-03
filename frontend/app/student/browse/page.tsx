'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Banner from '@/components/Banner';
import { useSession } from '@/components/Session';
import Timetable, { TimetableItem } from '@/components/Timetable';
import { ApiException, get } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Course, Meeting, Section, isActive, list, pick, readCourse, readSections } from '@/lib/model';
import { usePendingFlow } from '@/lib/usePending';
import { useTermData } from '@/lib/useTermData';

type Sort = 'code' | 'title' | 'credits';
const PAGE = 100;
const EN_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const dept = (code: string) => code.split(/[-\s]/)[0] || code;
const ms = (iso?: string) => (iso ? Date.parse(iso) : NaN);
const overlaps = (a: Meeting, b: Meeting) => {
  const [as, ae, bs, be] = [ms(a.startsAt), ms(a.endsAt), ms(b.startsAt), ms(b.endsAt)];
  return [as, ae, bs, be].every(Number.isFinite) && as < be && bs < ae;
};

// "Mon · 09:00–10:30" in the term's timezone.
function slot(m: Meeting, tz: string) {
  if (!m.startsAt) return null;
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const p = (iso: string) => {
      const x = f.formatToParts(new Date(iso));
      const g = (t: string) => x.find((y) => y.type === t)?.value ?? '';
      return { day: EN_DAYS.indexOf(g('weekday')), time: `${g('hour')}:${g('minute')}` };
    };
    const a = p(m.startsAt);
    return { day: a.day, from: a.time, to: m.endsAt ? p(m.endsAt).time : undefined };
  } catch {
    return null;
  }
}

export default function RegistrationBrowser() {
  const { me, term } = useSession();
  const { t, err } = useI18n();
  const tz = term?.timezone || 'Asia/Almaty';
  const { schedule, enrollments, codes, error: mineError, reload: reloadMine } = useTermData(term?.id, 'reg.failLoad');

  // ---- catalog ----
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [hideMine, setHideMine] = useState(false);
  const [department, setDepartment] = useState('');
  const [credits, setCredits] = useState('');
  const [sort, setSort] = useState<Sort>('code');
  const [catalog, setCatalog] = useState<Course[]>([]);
  const [catLoading, setCatLoading] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);

  useEffect(() => {
    if (!term) return;
    const mine = ++seq.current;
    setCatLoading(true);
    setCatError(null);
    (async () => {
      try {
        const all: Course[] = [];
        for (let offset = 0; offset < 2000; offset += PAGE) {
          const params = new URLSearchParams({ termId: term.id, limit: String(PAGE), offset: String(offset), available: String(openOnly) });
          if (debounced) params.set('q', debounced);
          const body = await get(`/courses?${params}`);
          all.push(...list(body, 'items').map(readCourse));
          if (pick(body, 'hasMore') !== true) break;
        }
        if (mine === seq.current) setCatalog(all);
      } catch (e) {
        if (mine === seq.current) setCatError(e instanceof ApiException ? err(e.code, e.message) : t('reg.failCatalog'));
      } finally {
        if (mine === seq.current) setCatLoading(false);
      }
    })();
  }, [term, debounced, openOnly, err, t]);

  // ---- what the student already has ----
  const active = useMemo(
    () => (schedule?.enrollments.length ? schedule.enrollments : enrollments).filter(isActive),
    [schedule, enrollments],
  );
  const mineByOffering = useMemo(() => new Map(active.filter((e) => e.offeringId).map((e) => [e.offeringId!, e])), [active]);
  const sectionCourse = useMemo(() => {
    const m = new Map<string, Course | undefined>();
    for (const e of active) m.set(e.sectionId, e.offeringId ? codes[e.offeringId] : undefined);
    return m;
  }, [active, codes]);
  const myMeetings = schedule?.meetings ?? [];
  const used = Number(schedule?.credits ?? 0);
  const limit = Number(term?.creditLimit);
  const hasLimit = Number.isFinite(limit) && limit > 0;

  const departments = useMemo(() => [...new Set(catalog.map((c) => dept(c.code)))].sort(), [catalog]);
  const creditOptions = useMemo(
    () => [...new Set(catalog.map((c) => c.credits).filter((x): x is string => !!x))].sort((a, b) => Number(a) - Number(b)),
    [catalog],
  );
  const shown = useMemo(() => {
    const rows = catalog.filter(
      (c) =>
        (!department || dept(c.code) === department) &&
        (!credits || Number(c.credits) === Number(credits)) &&
        (!hideMine || !(c.offeringId && mineByOffering.has(c.offeringId))),
    );
    const by: Record<Sort, (a: Course, b: Course) => number> = {
      code: (a, b) => a.code.localeCompare(b.code),
      title: (a, b) => a.title.localeCompare(b.title),
      credits: (a, b) => Number(b.credits ?? 0) - Number(a.credits ?? 0) || a.code.localeCompare(b.code),
    };
    return rows.sort(by[sort]);
  }, [catalog, department, credits, hideMine, mineByOffering, sort]);

  // ---- selected course ----
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = catalog.find((c) => c.courseId === selectedId) ?? null;
  const [sections, setSections] = useState<Section[]>([]);
  const [secLoading, setSecLoading] = useState(false);
  const [secError, setSecError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const secSeq = useRef(0);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('course');
    if (id) setSelectedId(id);
  }, []);

  const choose = (id: string | null) => {
    setSelectedId(id);
    setPreview(null);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('course', id);
    else url.searchParams.delete('course');
    window.history.replaceState(null, '', url);
  };

  const loadSections = useCallback(async () => {
    if (!term || !selectedId) return setSections([]);
    const mine = ++secSeq.current;
    setSecLoading(true);
    setSecError(null);
    try {
      const body = await get(`/courses/${selectedId}/sections?termId=${term.id}&includeInstructors=true`);
      if (mine === secSeq.current) setSections(readSections(body).sections);
    } catch (e) {
      if (mine === secSeq.current) setSecError(e instanceof ApiException ? err(e.code, e.message) : t('course.fail'));
    } finally {
      if (mine === secSeq.current) setSecLoading(false);
    }
  }, [term, selectedId, err, t]);

  useEffect(() => {
    setSections([]);
    void loadSections();
  }, [loadSections]);

  const settled = useCallback(() => {
    void reloadMine();
    void loadSections();
  }, [reloadMine, loadSections]);
  const flow = usePendingFlow(me?.principalId ?? '', settled);
  const locked = flow.busy || !!flow.pending;

  const mineInSelected = selected?.offeringId ? mineByOffering.get(selected.offeringId) : undefined;
  const conflictOf = (s: Section) => {
    for (const m of s.meetings) {
      const hit = myMeetings.find((x) => x.sectionId !== s.sectionId && overlaps(m, x));
      if (hit) return sectionCourse.get(hit.sectionId ?? '')?.code ?? '…';
    }
    return null;
  };

  // ---- timetable: own week plus the previewed section ----
  const titleOf = (sectionId?: string) => sectionCourse.get(sectionId ?? '')?.code ?? schedule?.courseTitles[active.find((e) => e.sectionId === sectionId)?.offeringId ?? ''] ?? '—';
  const previewSection = sections.find((s) => s.sectionId === preview && s.sectionId !== mineInSelected?.sectionId);
  const weekItems: TimetableItem[] = [
    ...myMeetings.map((m) => ({ meeting: m, title: titleOf(m.sectionId) })),
    ...(previewSection && selected ? previewSection.meetings.map((m) => ({ meeting: m, title: `${selected.code} ${previewSection.code ?? ''}`.trim(), ghost: true })) : []),
  ];

  const previewCredits = previewSection && selected?.credits ? used + Number(selected.credits) : null;
  const pct = (n: number) => (hasLimit ? Math.min(100, (n / limit) * 100) : 0);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ marginBottom: 4 }}>{t('br.title')}{term?.code && <span className="term-chip">{term.code}</span>}</h1>
          <p className="muted" style={{ margin: 0 }}>{t('br.lead')}</p>
        </div>
        <div className="br-credits" aria-live="polite">
          <div className="small muted">{t('br.credits')}</div>
          <div className="br-credits-num">
            <strong>{schedule?.credits ?? '0'}</strong>{hasLimit && <span className="muted"> / {term?.creditLimit}</span>}
            {previewCredits !== null && <span className={`br-after ${hasLimit && previewCredits > limit ? 'bad' : ''}`}>{t('br.after', { n: previewCredits })}</span>}
          </div>
          {hasLimit && (
            <div className="meter br-meter" role="progressbar" aria-valuenow={Math.round(pct(used))} aria-valuemin={0} aria-valuemax={100}>
              {previewCredits !== null && <i className={previewCredits > limit ? 'bad' : ''} style={{ width: `${pct(previewCredits)}%` }} />}
              <span style={{ width: `${pct(used)}%` }} />
            </div>
          )}
        </div>
      </div>

      <Banner notice={flow.notice} pending={flow.pending} busy={flow.busy} onRetry={flow.retry} onDiscard={flow.discard} onDismiss={flow.dismiss} />
      {mineError && <div className="notice error" role="alert">{mineError}</div>}

      <div className="br-filters">
        <input type="search" placeholder={t('reg.search')} aria-label={t('reg.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label={t('br.credits')} value={credits} onChange={(e) => setCredits(e.target.value)}>
          <option value="">{t('br.anyCredits')}</option>
          {creditOptions.map((c) => <option key={c} value={c}>{c} cr</option>)}
        </select>
        <select aria-label={t('br.sort')} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="code">{t('br.sortCode')}</option>
          <option value="title">{t('br.sortTitle')}</option>
          <option value="credits">{t('br.sortCredits')}</option>
        </select>
        <label className="check"><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> {t('reg.openOnly')}</label>
        <label className="check"><input type="checkbox" checked={hideMine} onChange={(e) => setHideMine(e.target.checked)} /> {t('br.hideMine')}</label>
      </div>
      {departments.length > 1 && (
        <div className="br-chips" role="group" aria-label="Department">
          {['', ...departments].map((d) => (
            <button key={d || 'all'} className={`chip ${department === d ? 'on' : ''}`} aria-pressed={department === d} onClick={() => setDepartment(d)}>
              {d || t('br.allDepts')}
            </button>
          ))}
        </div>
      )}

      <div className={`br-layout ${selected ? 'has-detail' : ''}`}>
        <section className="br-list" aria-label={t('reg.available')}>
          <div className="br-list-head small muted">
            <span>{t('br.count', { n: shown.length })}</span>
            {catLoading && <span className="loading small">{t('common.loading')}</span>}
          </div>
          {catError && <div className="notice error" role="alert">{catError}</div>}
          {!catLoading && !catError && shown.length === 0 && <div className="empty">{t('reg.empty')}</div>}
          <ul>
            {shown.map((c) => {
              const reg = c.offeringId ? mineByOffering.has(c.offeringId) : false;
              const on = c.courseId === selectedId;
              return (
                <li key={c.courseId + (c.offeringId ?? '')}>
                  <button className={`br-course ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => choose(on ? null : c.courseId)}>
                    <span className="br-code">{c.code}</span>
                    <span className="br-name">{c.title}</span>
                    <span className="br-meta">
                      {reg && <span className="pill good">{t('br.registered')}</span>}
                      <span className="br-cr">{c.credits ?? '—'} cr</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="br-detail" aria-live="polite">
          {!selected ? (
            <div className="empty br-pick">{t('br.pick')}</div>
          ) : (
            <div className="card br-card" key={selected.courseId}>
              <div className="head">
                <div style={{ minWidth: 0 }}>
                  <span className="code-label">{selected.code} · {selected.credits ?? '—'} cr</span>
                  <h2 className="br-title">{selected.title}</h2>
                </div>
                <button className="link small" onClick={() => choose(null)} aria-label={t('br.close')}>✕</button>
              </div>
              <div className="row small muted" style={{ marginBottom: 12 }}>
                <span>{t('br.sectionsN', { n: sections.length })}</span>
                <Link href={`/student/courses/${selected.courseId}`}>{t('br.fullPage')} →</Link>
              </div>
              {secError && <div className="notice error" role="alert">{secError}</div>}
              {secLoading && sections.length === 0 && <p className="loading">{t('common.loading')}</p>}
              {!secLoading && !secError && sections.length === 0 && <p className="muted">{t('course.none')}</p>}

              <div className="br-sections">
                {sections.map((s) => {
                  const here = mineInSelected?.sectionId === s.sectionId;
                  const otherHere = !!mineInSelected && !here;
                  const full = s.available !== undefined && s.available <= 0;
                  const conflict = here ? null : conflictOf(s);
                  const over = !here && hasLimit && selected.credits ? used + Number(selected.credits) > limit : false;
                  const taken = s.capacity !== undefined && s.available !== undefined ? s.capacity - s.available : undefined;
                  const fill = taken !== undefined && s.capacity ? taken / s.capacity : 0;
                  const otherCode = otherHere ? sections.find((x) => x.sectionId === mineInSelected?.sectionId)?.code ?? '' : '';
                  return (
                    <div
                      key={s.sectionId}
                      className={`br-section ${here ? 'here' : ''} ${preview === s.sectionId ? 'previewing' : ''}`}
                      onMouseEnter={() => setPreview(s.sectionId)}
                      onMouseLeave={() => setPreview((p) => (p === s.sectionId ? null : p))}
                      onFocus={() => setPreview(s.sectionId)}
                    >
                      <div className="br-sec-top">
                        <strong>{t('course.section', { code: s.code ?? s.sectionId.slice(0, 6) })}</strong>
                        {s.available !== undefined && (
                          <span className={`pill ${full ? 'bad' : fill >= 0.8 ? 'warn' : 'good'}`}>
                            {full ? t('br.full') : s.capacity !== undefined ? t('course.seats', { n: s.available, cap: s.capacity }) : t('course.seatsOnly', { n: s.available })}
                          </span>
                        )}
                      </div>
                      <div className="muted small">{s.instructors.length ? s.instructors.join(', ') : t('course.noInstructor')}</div>
                      {s.capacity !== undefined && s.capacity > 0 && taken !== undefined && (
                        <div className={`seatbar ${full ? 'bad' : fill >= 0.8 ? 'low' : 'good'}`}><span style={{ width: `${Math.min(100, fill * 100)}%` }} /></div>
                      )}
                      <ul className="br-slots">
                        {s.meetings.length === 0 && <li className="muted">{t('course.noMeetings')}</li>}
                        {s.meetings.map((m, i) => {
                          const sl = slot(m, tz);
                          return (
                            <li key={i}>
                              <span className="br-day">{sl && sl.day >= 0 ? t(`day.${sl.day}` as never) : '—'}</span>
                              <span className="br-time">{sl ? `${sl.from}${sl.to ? '–' + sl.to : ''}` : t('time.none')}</span>
                              <span className="muted">{[m.type, m.location].filter(Boolean).join(' · ')}</span>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="br-sec-foot">
                        <div className="br-warns">
                          {here && <span className="pill good">{t('br.here')}</span>}
                          {otherHere && <span className="pill muted-pill">{t('br.other', { code: otherCode })}</span>}
                          {conflict && <span className="pill warn">{t('br.conflict', { code: conflict })}</span>}
                          {over && !otherHere && <span className="pill warn">{t('br.overCredits', { limit: term?.creditLimit ?? '' })}</span>}
                        </div>
                        {here ? (
                          <button className="danger sm" disabled={locked} onClick={() => { if (confirm(t('reg.confirmWithdraw'))) void flow.run('withdraw', mineInSelected!.enrollmentId); }}>
                            {flow.busy ? t('common.working') : t('common.withdraw')}
                          </button>
                        ) : (
                          <button className="primary sm" disabled={locked || full || otherHere} onClick={() => void flow.run('enroll', s.sectionId)}>
                            {flow.busy ? t('common.working') : t('common.enroll')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      </div>

      <h2>{previewSection ? t('br.weekPreview', { code: `${selected?.code ?? ''} ${previewSection.code ?? ''}`.trim() }) : t('br.week')}</h2>
      {weekItems.length ? <Timetable items={weekItems} timezone={tz} /> : <div className="empty">{t('br.weekEmpty')}</div>}
    </>
  );
}
