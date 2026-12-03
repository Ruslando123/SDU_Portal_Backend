'use client';
import { useI18n } from '@/lib/i18n';
import type { Meeting } from '@/lib/model';

// Weekly grid in the style of the university portal: one row per academic hour (HH:30–HH+1:20), Mon–Sat.
export type SlotKind = 'selected' | 'available' | 'unavailable';
export type SlotEntry = { key: string; meeting: Meeting; label: string; kind: SlotKind; hint?: string; onClick?: () => void };

const EN_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FIRST = 8; // 08:30
const pad = (x: number) => String(x).padStart(2, '0');

function place(iso: string, tz: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { day: EN_DAYS.indexOf(g('weekday')), min: Number(g('hour')) * 60 + Number(g('minute')) };
}

// "LECTURE" -> N, "PRACTICE" -> P, "LAB" -> L, as in section codes like 05-N.
export const typeLetter = (type?: string) => {
  const x = (type ?? '').toUpperCase();
  return x.startsWith('LEC') ? 'N' : x.startsWith('PRA') || x.startsWith('SEM') ? 'P' : x.startsWith('LAB') ? 'L' : x.slice(0, 1) || '?';
};

export function SduLegend() {
  const { t } = useI18n();
  return (
    <div className="sdu-legend">
      <span className="sdu-k-selected">{t('reg.legSelected')}</span>|
      <span className="sdu-k-available">{t('reg.legAvailable')}</span>|
      <span className="sdu-k-unavailable">{t('reg.legUnavailable')}</span>
    </div>
  );
}

export default function SduSchedule({ entries, timezone }: { entries: SlotEntry[]; timezone?: string }) {
  const { t } = useI18n();
  const tz = timezone || 'Asia/Almaty';
  const cells = new Map<string, SlotEntry[]>();
  let last = 19; // through 19:30–20:20
  let sunday = false;
  for (const e of entries) {
    if (!e.meeting.startsAt || !e.meeting.endsAt) continue;
    const a = place(e.meeting.startsAt, tz);
    const b = place(e.meeting.endsAt, tz);
    if (!a || !b || a.day < 0) continue;
    if (a.day === 6) sunday = true;
    for (let h = FIRST; h <= 22; h++) {
      const s = h * 60 + 30;
      const end = s + 50;
      if (a.min < end && b.min > s) {
        const k = `${a.day}:${h}`;
        cells.set(k, [...(cells.get(k) ?? []), e]);
        last = Math.max(last, h);
      }
    }
  }
  const days = Array.from({ length: sunday ? 7 : 6 }, (_, i) => i);
  const hours = Array.from({ length: last - FIRST + 1 }, (_, i) => FIRST + i);

  return (
    <div className="tablewrap">
      <table className="sdu-grid">
        <thead>
          <tr>
            <th />
            {days.map((d) => <th key={d}>{t(`day.${d}` as never)}</th>)}
          </tr>
        </thead>
        <tbody>
          {hours.map((h) => (
            <tr key={h}>
              <th className="sdu-time">{pad(h)}:30<br />{pad(h + 1)}:20</th>
              {days.map((d) => (
                <td key={d}>
                  {(cells.get(`${d}:${h}`) ?? []).map((e) =>
                    e.onClick ? (
                      <button key={e.key} className={`sdu-slot sdu-k-${e.kind}`} title={e.hint} onClick={e.onClick}>{e.label}</button>
                    ) : (
                      <span key={e.key} className={`sdu-slot sdu-k-${e.kind}`} title={e.hint}>{e.label}</span>
                    ),
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
