// Tolerant readers for backend JSON. The API contract documents the fields informally,
// so every reader accepts a few likely spellings and falls back to the raw object.

export type Json = Record<string, unknown>;

export function pick(obj: unknown, ...keys: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const o = obj as Json;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}
const str = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : String(v));
const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
export function list(value: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const inner = pick(value, ...keys);
  return Array.isArray(inner) ? inner : [];
}

export type Term = { id: string; code: string; startsOn?: string; endsOn?: string; timezone?: string; creditLimit?: string };
export function readTerm(raw: unknown): Term {
  const id = str(pick(raw, 'termId', 'id')) ?? '';
  return {
    id,
    code: str(pick(raw, 'code', 'name', 'title')) ?? id.slice(0, 8),
    startsOn: str(pick(raw, 'startsOn', 'startDate', 'startsAt', 'start')),
    endsOn: str(pick(raw, 'endsOn', 'endDate', 'endsAt', 'end')),
    timezone: str(pick(raw, 'timezone', 'timeZone')),
    creditLimit: str(pick(raw, 'creditLimit', 'effectiveCreditLimit', 'maxCredits')),
  };
}

export type Course = { courseId: string; offeringId?: string; code: string; title: string; credits?: string; ects?: string };
export function readCourse(raw: unknown): Course {
  const courseId = str(pick(raw, 'courseId', 'id')) ?? '';
  return {
    courseId,
    offeringId: str(pick(raw, 'offeringId')),
    code: str(pick(raw, 'code', 'courseCode')) ?? '',
    title: str(pick(raw, 'title', 'name', 'courseTitle')) ?? courseId,
    credits: str(pick(raw, 'credits', 'creditHours')),
    ects: str(pick(raw, 'ects', 'ectsCredits')),
  };
}

export type Meeting = { startsAt?: string; endsAt?: string; type?: string; location?: string; sectionId?: string; raw: unknown };
export function readMeeting(raw: unknown): Meeting {
  return {
    startsAt: str(pick(raw, 'startsAt', 'startAt', 'startTime', 'start', 'starts_at')),
    endsAt: str(pick(raw, 'endsAt', 'endAt', 'endTime', 'end', 'ends_at')),
    type: str(pick(raw, 'type', 'meetingType', 'kind')),
    location: str(pick(raw, 'location', 'room', 'venue')),
    sectionId: str(pick(raw, 'sectionId', 'section')),
    raw,
  };
}

export type Section = {
  sectionId: string;
  code?: string;
  capacity?: number;
  available?: number;
  instructors: string[];
  meetings: Meeting[];
  raw: unknown;
};
export function readSections(body: unknown): { sections: Section[]; observedAt?: string; timezone?: string } {
  const details = list(pick(body, 'sectionDetails'));
  const sections = list(pick(body, 'sections')).map((raw): Section => {
    const sectionId = str(pick(raw, 'sectionId', 'id')) ?? '';
    const mine = details.filter((d) => str(pick(d, 'sectionId', 'id')) === sectionId);
    const instructors = [
      ...new Set(
        mine
          .map((d) => str(pick(d, 'instructorName', 'instructor', 'name')))
          .filter((n): n is string => !!n)
          .concat(list(pick(raw, 'instructors')).map((i) => str(typeof i === 'string' ? i : pick(i, 'name', 'instructorName'))).filter((n): n is string => !!n)),
      ),
    ];
    const capacity = num(pick(raw, 'capacity', 'seats', 'totalSeats'));
    let available = num(pick(raw, 'availableSeats', 'seatsAvailable', 'available', 'remaining', 'remainingSeats'));
    const enrolled = num(pick(raw, 'enrolledCount', 'enrolled', 'seatsTaken', 'occupied'));
    if (available === undefined && capacity !== undefined && enrolled !== undefined) available = capacity - enrolled;
    return {
      sectionId,
      code: str(pick(raw, 'sectionCode', 'code')) ?? str(pick(mine[0], 'sectionCode')),
      capacity,
      available,
      instructors,
      meetings: list(pick(raw, 'meetings')).map(readMeeting),
      raw,
    };
  });
  return { sections, observedAt: str(pick(body, 'observedAt')), timezone: str(pick(body, 'timezone')) };
}

export type Enrollment = {
  enrollmentId: string;
  sectionId: string;
  offeringId?: string;
  termId?: string;
  status: string;
  enrolledAt?: string;
  withdrawnAt?: string;
};
export function readEnrollment(raw: unknown): Enrollment {
  return {
    enrollmentId: str(pick(raw, 'enrollmentId', 'id')) ?? '',
    sectionId: str(pick(raw, 'sectionId')) ?? '',
    offeringId: str(pick(raw, 'offeringId')),
    termId: str(pick(raw, 'termId')),
    status: str(pick(raw, 'status', 'state')) ?? 'UNKNOWN',
    enrolledAt: str(pick(raw, 'enrolledAt')),
    withdrawnAt: str(pick(raw, 'withdrawnAt')),
  };
}
export const isActive = (e: Enrollment) => e.status.toUpperCase() === 'ACTIVE' || (!e.withdrawnAt && e.status.toUpperCase() !== 'WITHDRAWN');

export type Schedule = {
  timezone?: string;
  observedAt?: string;
  credits?: string;
  enrollments: Enrollment[];
  meetings: Meeting[];
  courseTitles: Record<string, string>;
};
export function readSchedule(body: unknown): Schedule {
  const credits = pick(body, 'credits', 'totalCredits', 'creditTotal');
  const titles = pick(body, 'courseTitles');
  return {
    timezone: str(pick(body, 'timezone', 'timeZone')),
    observedAt: str(pick(body, 'observedAt')),
    credits: credits && typeof credits === 'object' ? str(pick(credits, 'total', 'registered', 'value')) : str(credits),
    enrollments: list(pick(body, 'enrollments')).map(readEnrollment),
    meetings: list(pick(body, 'meetings')).map(readMeeting),
    courseTitles: titles && typeof titles === 'object' ? (titles as Record<string, string>) : {},
  };
}

const KK_MONTHS = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'];

// Not every browser ships Kazakh month names, so that locale is formatted by hand.
function formatKazakh(d: Date, timezone: string, withDate: boolean): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  const time = `${get('hour')}:${get('minute')}`;
  return withDate ? `${get('day')} ${KK_MONTHS[Number(get('month')) - 1]} ${get('year')} ж., ${time}` : time;
}

export function formatDateTime(value: string | undefined, timezone = 'Asia/Almaty', locale = 'en-GB'): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    if (locale.startsWith('kk')) return formatKazakh(d, timezone, true);
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(d);
  } catch {
    return d.toLocaleString(locale);
  }
}
export function formatRange(m: Meeting, timezone?: string, locale = 'en-GB', none = 'Time not provided'): string {
  if (!m.startsAt) return none;
  const end = m.endsAt ? new Date(m.endsAt) : null;
  let endText = '';
  if (end && !Number.isNaN(end.getTime())) {
    const tz = timezone || 'Asia/Almaty';
    try {
      endText = ' – ' + (locale.startsWith('kk') ? formatKazakh(end, tz, false) : new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: tz }).format(end));
    } catch {
      endText = ' – ' + end.toLocaleTimeString(locale);
    }
  }
  return formatDateTime(m.startsAt, timezone, locale) + endText;
}
