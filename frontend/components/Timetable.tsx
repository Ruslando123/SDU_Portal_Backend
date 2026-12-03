'use client';
import { useI18n } from '@/lib/i18n';
import type { Meeting } from '@/lib/model';

export type TimetableItem = { meeting: Meeting; title: string; ghost?: boolean };
type Block = { day: number; start: number; end: number; title: string; place?: string; ghost?: boolean; lane: number; lanes: number };

const HOUR_PX = 56;
const PALETTE: [string, string][] = [
  ['#dbeafe', '#3b82f6'], ['#dcfce7', '#22c55e'], ['#fef3c7', '#f59e0b'],
  ['#f3e8ff', '#a855f7'], ['#ffe4e6', '#f43f5e'], ['#cffafe', '#06b6d4'],
];
const EN_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function parts(iso: string, tz: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  const day = EN_DAYS.indexOf(get('weekday'));
  if (day < 0) return null;
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export default function Timetable({ items, timezone }: { items: TimetableItem[]; timezone?: string }) {
  const { t } = useI18n();
  const tz = timezone || 'Asia/Almaty';
  const seen = new Set<string>();
  const raw: Omit<Block, 'lane' | 'lanes'>[] = [];
  for (const { meeting: m, title, ghost } of items) {
    if (!m.startsAt || !m.endsAt) continue;
    let a, b;
    try { a = parts(m.startsAt, tz); b = parts(m.endsAt, tz); } catch { continue; }
    if (!a || !b || b.minutes <= a.minutes) continue;
    const key = `${title}|${a.day}|${a.minutes}|${b.minutes}`;
    if (seen.has(key)) continue; // the same weekly slot repeats every week
    seen.add(key);
    raw.push({ day: a.day, start: a.minutes, end: b.minutes, title, place: m.location, ghost });
  }
  if (raw.length === 0) return null;

  // Place overlapping lessons side by side inside their day.
  const blocks: Block[] = [];
  for (let day = 0; day < 7; day++) {
    const dayItems = raw.filter((r) => r.day === day).sort((x, y) => x.start - y.start);
    const laneEnds: number[] = [];
    const placed = dayItems.map((r) => {
      let lane = laneEnds.findIndex((end) => end <= r.start);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(r.end); } else laneEnds[lane] = r.end;
      return { ...r, lane };
    });
    placed.forEach((p) => blocks.push({ ...p, lanes: Math.max(1, laneEnds.length) }));
  }

  const firstHour = Math.min(8, Math.floor(Math.min(...raw.map((r) => r.start)) / 60));
  const lastHour = Math.max(18, Math.ceil(Math.max(...raw.map((r) => r.end)) / 60));
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const showWeekend = raw.some((r) => r.day >= 5);
  const days = Array.from({ length: showWeekend ? 7 : 5 }, (_, i) => i);
  const fmt = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

  return (
    <div className="timetable-scroll">
      <div className="timetable" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(120px, 1fr))` }}>
        <div className="tt-corner" />
        {days.map((d) => <div key={d} className="tt-dayhead">{t(`day.${d}` as never)}</div>)}
        <div className="tt-hours" style={{ height: hours.length * HOUR_PX }}>
          {hours.map((h) => <div key={h} style={{ height: HOUR_PX }}>{String(h).padStart(2, '0')}:00</div>)}
        </div>
        {days.map((d) => (
          <div key={d} className="tt-col" style={{ height: hours.length * HOUR_PX, backgroundSize: `100% ${HOUR_PX}px` }}>
            {blocks.filter((b) => b.day === d).map((b, i) => (
              <div
                key={i}
                className={b.ghost ? 'tt-block ghost' : 'tt-block'}
                style={{
                  top: ((b.start - firstHour * 60) / 60) * HOUR_PX,
                  height: Math.max(28, ((b.end - b.start) / 60) * HOUR_PX - 2),
                  left: `calc(${(b.lane / b.lanes) * 100}% + 2px)`,
                  width: `calc(${100 / b.lanes}% - 4px)`,
                  background: PALETTE[hash(b.title) % PALETTE.length][0],
                  borderLeftColor: PALETTE[hash(b.title) % PALETTE.length][1],
                }}
                title={`${b.title} ${fmt(b.start)}–${fmt(b.end)}${b.place ? ' · ' + b.place : ''}`}
              >
                <b>{b.title}</b>
                <span>{fmt(b.start)}–{fmt(b.end)}</span>
                {b.place && <span>{b.place}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
