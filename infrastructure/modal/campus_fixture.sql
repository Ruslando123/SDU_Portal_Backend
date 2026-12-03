-- Private synthetic campus fixture. Run after the shared term bootstrap in an empty Sandbox.
\set ON_ERROR_STOP on
\getenv student_password SDU_STUDENT_PASSWORD
BEGIN;
CREATE FUNCTION pg_temp.campus_id(prefix text, n integer) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
    SELECT (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;

CREATE TEMP TABLE campus_cohorts ON COMMIT DROP AS
SELECT g, 'F'||(g/4+1)||'-Y'||(g%4+1) AS cohort, pg_temp.campus_id('83100000',g+1) AS policy_id,
       '10000000-0000-4000-8000-000000000002'::uuid AS term_id
FROM generate_series(0,23) g;
INSERT INTO rules.registration_policies(policy_id,term_id,cohort_code,policy_version,credit_limit,created_at)
SELECT policy_id,term_id,cohort,1,18,transaction_timestamp() FROM campus_cohorts;
INSERT INTO rules.registration_windows(window_id,policy_id,operation_type,opens_at,closes_at,is_closed,closed_at)
SELECT pg_temp.campus_id(w.prefix,g+1),policy_id,w.action,transaction_timestamp()-interval '1 day',
       transaction_timestamp()+interval '7 days',false,NULL
FROM campus_cohorts CROSS JOIN (VALUES ('83200000','ENROLL'),('83300000','WITHDRAW')) AS w(prefix,action);

CREATE TEMP TABLE campus_students ON COMMIT DROP AS
SELECT n, pg_temp.campus_id('80000000',n) AS student_id,pg_temp.campus_id('81000000',n) AS principal_id,
       pg_temp.campus_id('82000000',n) AS snapshot_id,'cloud-bench-'||lpad(n::text,greatest(3,length(n::text)),'0') AS login,
       c.*
FROM generate_series(1,8000) n JOIN campus_cohorts c ON c.g=(n-1)*24/8000;
INSERT INTO students.students(student_id,student_number,display_name,created_at)
SELECT student_id,login,'Synthetic student '||cohort||' '||n,transaction_timestamp() FROM campus_students;
WITH verifier AS MATERIALIZED (SELECT '{bcrypt}'||crypt(:'student_password',gen_salt('bf',10)) AS hash)
INSERT INTO identity.test_accounts(principal_id,student_id,login_name,password_hash,role,enabled,auth_version,created_at)
SELECT principal_id,student_id,login,hash,'STUDENT',true,1,transaction_timestamp() FROM campus_students CROSS JOIN verifier;
INSERT INTO students.eligibility_snapshots
SELECT snapshot_id,student_id,'campus-opening-v1','COMPLETE','ACTIVE',transaction_timestamp() FROM campus_students;
INSERT INTO enrollment.student_terms
SELECT student_id,term_id,policy_id,cohort,snapshot_id,NULL,transaction_timestamp() FROM campus_students;

CREATE TEMP TABLE campus_courses ON COMMIT DROP AS
SELECT c.*, subject, n, pg_temp.campus_id('94000000',n) AS course_id, pg_temp.campus_id('95000000',n) AS offering_id,
       'CAMP-'||cohort||'-S'||(subject+1) AS code,
       CASE WHEN n%2=1 THEN 2 ELSE 3 END AS streams
FROM campus_cohorts c CROSS JOIN generate_series(0,4) subject
CROSS JOIN LATERAL (SELECT g*5+subject+1 AS n) AS course_numbers;
INSERT INTO catalog.courses(course_id,code,title,created_at)
SELECT course_id,code,cohort||' subject '||(subject+1),transaction_timestamp() FROM campus_courses;
INSERT INTO catalog.course_offerings
SELECT offering_id,term_id,course_id,cohort||' subject '||(subject+1),3,'PUBLISHED',1,transaction_timestamp() FROM campus_courses;
INSERT INTO rules.offering_policy_eligibility
SELECT offering_id,policy_id,term_id FROM campus_courses;

-- A section is the single enrollable bundle. Its practice group owns 30 seats. Groups
-- sharing a lecture use one venue/time; their capacities sum to 180 or 120 seats.
CREATE TEMP TABLE campus_groups ON COMMIT DROP AS
SELECT c.*, p AS practice, p/(12/streams) AS lecture, (n-1)*12+p+1 AS bundle,
       pg_temp.campus_id('92000000',(n-1)*12+p+1) AS section_id,
       date_trunc('week',current_timestamp AT TIME ZONE 'Asia/Almaty') + (7+subject)*interval '1 day' AS day_local
FROM campus_courses c CROSS JOIN generate_series(0,11) p;
INSERT INTO sections.course_sections(section_id,offering_id,term_id,section_code,capacity,publication_status,published_at,config_version)
SELECT section_id,offering_id,term_id,'L'||(lecture+1)||'-P'||lpad((practice+1)::text,2,'0'),
       30,'PUBLISHED',transaction_timestamp(),1 FROM campus_groups;
INSERT INTO sections.section_meetings(meeting_id,section_id,starts_at,ends_at,meeting_kind,is_required,venue)
SELECT pg_temp.campus_id(kind.id,bundle),section_id,
       (day_local+kind.hour*interval '1 hour') AT TIME ZONE 'Asia/Almaty',
       (day_local+(kind.hour+1)*interval '1 hour') AT TIME ZONE 'Asia/Almaty',
       kind.name,true,kind.room
FROM campus_groups CROSS JOIN LATERAL (VALUES
    ('96000000','LECTURE',8+lecture,'Hall '||cohort),
    ('97000000','PRACTICE',13+practice%4,'Lab '||cohort||'-'||(practice/4+1))
) AS kind(id,name,hour,room);
COMMIT;
ANALYZE;
