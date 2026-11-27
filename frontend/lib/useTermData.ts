'use client';
import { useCallback, useEffect, useState } from 'react';
import { ApiException, get } from './api';
import { useI18n } from './i18n';
import { Course, Enrollment, Schedule, list, readCourse, readEnrollment, readSchedule } from './model';

// Everything a page needs about the signed-in student for one term:
// timetable snapshot, own enrollment history and an offeringId -> course lookup (for codes and credits).
export function useTermData(termId: string | undefined, failKey: 'reg.failLoad' | 'home.fail' | 'wd.fail' | 'sch.fail') {
  const { t, err } = useI18n();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [codes, setCodes] = useState<Record<string, Course>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!termId) return;
    try {
      const [s, e, all] = await Promise.all([
        get(`/me/schedule?termId=${termId}&includeCourseTitles=true`),
        get(`/me/enrollments?termId=${termId}`),
        get(`/courses?termId=${termId}&limit=100&offset=0`),
      ]);
      setSchedule(readSchedule(s));
      setEnrollments(list(e, 'items', 'enrollments').map(readEnrollment));
      const map: Record<string, Course> = {};
      for (const c of list(all, 'items').map(readCourse)) if (c.offeringId) map[c.offeringId] = c;
      setCodes(map);
      setError(null);
    } catch (e2) {
      setError(e2 instanceof ApiException ? err(e2.code, e2.message) : t(failKey));
    } finally {
      setLoading(false);
    }
  }, [termId, err, t, failKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { schedule, enrollments, codes, loading, error, reload };
}
