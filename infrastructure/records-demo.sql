-- Synthetic academic records (curriculum, transcript, grades list, attendance).
-- Apply with the migrator after the catalog/student fixture (student-demo.sql or the benchmark seed).
-- Works for any number of students: every value is derived deterministically from IDs via hashtext,
-- so re-running produces the same data. Not real SDU data.
BEGIN;

INSERT INTO records.programs VALUES ('CS-BSC', 'Computer Science', 'Bachelor of Science', 240.00)
ON CONFLICT (program_code) DO NOTHING;

CREATE TEMP TABLE plan(n int, code text, title text, credits numeric, semester int, requirement text) ON COMMIT DROP;
INSERT INTO plan VALUES
 (1,'MAT-101','Calculus I',5,1,'REQUIRED'), (2,'CSC-101','Introduction to Programming',5,1,'REQUIRED'),
 (3,'ENG-101','Academic English I',5,1,'REQUIRED'), (4,'HIS-101','History of Kazakhstan',5,1,'REQUIRED'),
 (5,'PHY-101','Physics I',5,1,'ELECTIVE'),
 (6,'MAT-102','Calculus II',5,2,'REQUIRED'), (7,'CSC-102','Object-Oriented Programming',5,2,'REQUIRED'),
 (8,'ENG-102','Academic English II',5,2,'REQUIRED'), (9,'PHL-101','Philosophy',5,2,'REQUIRED'),
 (10,'KAZ-101','Kazakh Language',5,2,'ELECTIVE'),
 (11,'MAT-201','Linear Algebra',5,3,'REQUIRED'), (12,'CSC-201','Computer Architecture',5,3,'REQUIRED'),
 (13,'CSC-205','Web Development',5,3,'ELECTIVE'), (14,'SOC-201','Sociology',5,3,'ELECTIVE'),
 (15,'MAT-202','Probability and Statistics',5,4,'REQUIRED'), (16,'CSC-220','Operating Systems',5,4,'REQUIRED'),
 (17,'CSC-230','Computer Networks',5,4,'REQUIRED'), (18,'ECO-201','Economics',5,4,'ELECTIVE'),
 (19,'CSC-320','Machine Learning',5,6,'ELECTIVE'), (20,'CSC-330','Information Security',5,6,'REQUIRED'),
 (21,'CSC-340','Mobile Development',5,6,'ELECTIVE'),
 (22,'CSC-410','Distributed Systems',5,7,'REQUIRED'), (23,'CSC-420','Cloud Computing',5,7,'ELECTIVE'),
 (24,'CSC-430','Compiler Construction',5,7,'ELECTIVE'),
 (25,'CSC-490','Senior Project',10,8,'REQUIRED'), (26,'CSC-495','Internship',10,8,'REQUIRED');

INSERT INTO catalog.courses
SELECT ('15000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, code, title, clock_timestamp() FROM plan
ON CONFLICT (code) DO NOTHING;

INSERT INTO records.curriculum_courses
SELECT 'CS-BSC', c.course_id, p.semester, p.requirement, p.credits
FROM plan p JOIN catalog.courses c ON c.code = p.code
ON CONFLICT DO NOTHING;

-- Courses of the open registration term join the plan in semesters 5 and 6.
INSERT INTO records.curriculum_courses
SELECT DISTINCT ON (c.course_id) 'CS-BSC', c.course_id,
       CASE WHEN c.code LIKE 'CSC-3%' THEN 6 ELSE 5 END,
       CASE WHEN c.code LIKE 'QA-%' THEN 'ELECTIVE' ELSE 'REQUIRED' END, o.credits
FROM catalog.course_offerings o JOIN catalog.courses c ON c.course_id = o.course_id
JOIN rules.term_policy_gates g ON g.term_id = o.term_id AND g.configuration_state = 'PUBLISHED'
WHERE o.publication_status = 'PUBLISHED' AND c.course_id NOT IN (SELECT course_id FROM records.curriculum_courses)
ORDER BY c.course_id, o.term_id
LIMIT 12
ON CONFLICT DO NOTHING;

INSERT INTO records.student_programs
SELECT student_id, 'CS-BSC', 2024, 'Demo Advisor ' || chr(65 + abs(hashtext(student_id::text)) % 6)
FROM students.students
ON CONFLICT (student_id) DO NOTHING;

-- Transcript: semesters 1-4 are completed terms.
CREATE TEMP TABLE scale(min_score numeric, letter text, points numeric) ON COMMIT DROP;
INSERT INTO scale VALUES (95,'A',4.00),(90,'A-',3.67),(85,'B+',3.33),(80,'B',3.00),(75,'B-',2.67),
 (70,'C+',2.33),(65,'C',2.00),(60,'C-',1.67),(55,'D+',1.33),(50,'D',1.00),(0,'F',0.00);

INSERT INTO records.transcript_entries
SELECT s.student_id, t.term_code, p.semester, c.course_id, p.credits, sc.score, g.letter, g.points
FROM students.students s
CROSS JOIN plan p
JOIN catalog.courses c ON c.code = p.code
JOIN (VALUES (1,'FALL-2024'),(2,'SPRING-2025'),(3,'FALL-2025'),(4,'SPRING-2026')) t(semester, term_code) ON t.semester = p.semester
CROSS JOIN LATERAL (
  SELECT CASE WHEN abs(hashtext(s.student_id::text || p.code || 'f')) % 29 = 0 THEN 41.00
              ELSE (58 + abs(hashtext(s.student_id::text || p.code)) % 43)::numeric(5,2) END AS score
) sc
CROSS JOIN LATERAL (SELECT letter, points FROM scale WHERE sc.score >= min_score ORDER BY min_score DESC LIMIT 1) g
WHERE p.semester <= 4
ON CONFLICT DO NOTHING;

-- Demo sections only: add seven past weekly meetings so attendance has history.
INSERT INTO sections.section_meetings
SELECT gen_random_uuid(), m.section_id, m.starts_at - k * interval '7 days', m.ends_at - k * interval '7 days',
       m.meeting_kind, m.is_required, m.venue
FROM (SELECT DISTINCT ON (section_id) * FROM sections.section_meetings
      WHERE section_id::text LIKE '13000000-%' OR section_id = '10000000-0000-4000-8000-000000000008'
      ORDER BY section_id, starts_at) m
CROSS JOIN generate_series(1, 7) k
ON CONFLICT DO NOTHING;

-- Grades list and attendance exist for at most eight offerings per student (all of them in the small demo),
-- which keeps the 5,000-student benchmark fixture to a few hundred thousand rows.
CREATE TEMP TABLE graded(student_id uuid, offering_id uuid) ON COMMIT DROP;
INSERT INTO graded
SELECT student_id, offering_id FROM (
  SELECT st.student_id, o.offering_id,
         row_number() OVER (PARTITION BY st.student_id ORDER BY abs(hashtext(st.student_id::text || o.offering_id::text))) AS rank
  FROM enrollment.student_terms st
  JOIN catalog.course_offerings o ON o.term_id = st.term_id AND o.publication_status = 'PUBLISHED'
) ranked WHERE rank <= 8;

INSERT INTO records.assessment_scores
SELECT g.student_id, g.offering_id, part.component, part.ord,
       CASE WHEN part.recorded THEN round(part.max_score * (0.55 + (abs(hashtext(g.student_id::text || g.offering_id::text || part.component)) % 46) / 100.0), 1) END,
       part.max_score,
       CASE WHEN part.recorded THEN clock_timestamp() - (4 - part.ord) * interval '3 weeks' END
FROM graded g
CROSS JOIN (VALUES ('MIDTERM_1',1,30.00,true),('MIDTERM_2',2,30.00,true),('FINAL',3,40.00,false)) part(component, ord, max_score, recorded)
ON CONFLICT DO NOTHING;

INSERT INTO records.attendance_marks
SELECT g.student_id, m.meeting_id,
       CASE WHEN h < 80 THEN 'PRESENT' WHEN h < 88 THEN 'LATE' WHEN h < 92 THEN 'EXCUSED' ELSE 'ABSENT' END,
       m.starts_at + interval '10 minutes'
FROM graded g
JOIN sections.course_sections s ON s.offering_id = g.offering_id
JOIN sections.section_meetings m ON m.section_id = s.section_id AND m.starts_at < clock_timestamp()
CROSS JOIN LATERAL (SELECT abs(hashtext(g.student_id::text || m.meeting_id::text)) % 100 AS h) r
ON CONFLICT DO NOTHING;

COMMIT;
