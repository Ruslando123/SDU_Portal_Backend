-- All input tables are temporary and populated by the local fixture builder.
-- Only the dedicated, newly initialized database receives synthetic records.
INSERT INTO catalog.academic_terms VALUES
    (:'term', 'LIVE-CAMPUS', current_date, current_date + 180, 'Asia/Almaty');
INSERT INTO rules.term_policy_gates VALUES (:'term','PREPARING',1,now());
INSERT INTO rules.registration_policies
SELECT policy, :'term', 'F'||faculty, 1, 18, now() FROM live_faculties;
INSERT INTO rules.registration_windows
SELECT window_id,policy,'ENROLL',now()-interval '1 day',now()+interval '7 days',false,NULL FROM live_faculties;

INSERT INTO students.students SELECT student,login,'Synthetic student '||number,now() FROM live_students;
WITH verifier AS MATERIALIZED (SELECT '{bcrypt}'||crypt(:'student_password',gen_salt('bf',10)) AS password_hash)
INSERT INTO identity.test_accounts
SELECT principal,student,login,password_hash,'STUDENT',true,1,now() FROM live_students CROSS JOIN verifier;
INSERT INTO students.eligibility_snapshots
SELECT snapshot,student,'live-campus-v1','COMPLETE','ACTIVE',now() FROM live_students;
INSERT INTO enrollment.student_terms
SELECT student,:'term',policy,'F'||faculty,snapshot,NULL,now() FROM live_students JOIN live_faculties USING(faculty);

INSERT INTO catalog.courses SELECT course,code,title,now() FROM live_courses;
INSERT INTO catalog.course_offerings
SELECT offering,:'term',course,title,3,'PUBLISHED',1,now() FROM live_courses;
INSERT INTO rules.offering_policy_eligibility
SELECT c.offering,f.policy,:'term' FROM live_courses c
JOIN live_faculties f ON c.faculty=0 OR f.faculty=c.faculty;
INSERT INTO sections.course_sections(section_id,offering_id,term_id,section_code,capacity,publication_status,published_at,config_version)
SELECT section,offering,:'term',code,capacity,'PUBLISHED',now(),1 FROM live_sections;
INSERT INTO sections.section_meetings
SELECT m.meeting,s.section,day_start + m.start_hour*interval '1 hour',day_start + (m.start_hour+1)*interval '1 hour',
       m.kind,true,c.code||'-'||s.code||'-'||m.kind
FROM live_sections s JOIN live_courses c USING(offering)
CROSS JOIN LATERAL (SELECT (current_date+7+c.slot)::date::timestamptz AS day_start) d
CROSS JOIN LATERAL (VALUES (s.lecture,'LECTURE',9),(s.practice,'PRACTICE',14)) m(meeting,kind,start_hour);
UPDATE rules.term_policy_gates SET configuration_state='PUBLISHED',revision=2,updated_at=now() WHERE term_id=:'term';
COMMIT;
ANALYZE;
