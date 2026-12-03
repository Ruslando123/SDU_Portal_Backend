\set ON_ERROR_STOP on
\getenv student_password SDU_STUDENT_PASSWORD
BEGIN;
CREATE TEMP TABLE selection_students ON COMMIT DROP AS
SELECT ('80000000-0000-4000-8000-'||suffix)::uuid AS student_id,
       ('81000000-0000-4000-8000-'||suffix)::uuid AS principal_id,
       ('82000000-0000-4000-8000-'||suffix)::uuid AS snapshot_id,
       'cloud-bench-'||lpad(num::text,greatest(3,length(num::text)),'0') AS login
FROM generate_series(1,8000) AS num CROSS JOIN LATERAL (SELECT lpad(num::text,12,'0') AS suffix) AS ids;

INSERT INTO students.students
SELECT student_id,login,'Synthetic Selection Student',transaction_timestamp() FROM selection_students;
WITH verifier AS MATERIALIZED (SELECT '{bcrypt}'||crypt(:'student_password',gen_salt('bf',10)) AS hash)
INSERT INTO identity.test_accounts(principal_id,student_id,login_name,password_hash,role,enabled,auth_version,created_at)
SELECT principal_id,student_id,login,hash,'STUDENT',true,1,transaction_timestamp()
FROM selection_students CROSS JOIN verifier;
INSERT INTO students.eligibility_snapshots
SELECT snapshot_id,student_id,'selection-v1','COMPLETE','ACTIVE',transaction_timestamp() FROM selection_students;
INSERT INTO enrollment.student_terms
SELECT student_id,'10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003',
       'SYNTHETIC',snapshot_id,NULL,transaction_timestamp() FROM selection_students;

CREATE TEMP TABLE selection_sections ON COMMIT DROP AS
SELECT num,('94000000-0000-4000-8000-'||suffix)::uuid AS course_id,
       ('95000000-0000-4000-8000-'||suffix)::uuid AS offering_id,
       CASE WHEN num=193 THEN '93000000-0000-4000-8000-000000000001'::uuid
            ELSE ('92000000-0000-4000-8000-'||suffix)::uuid END AS section_id,
       ('96000000-0000-4000-8000-'||suffix)::uuid AS meeting_id,
       current_date+interval '7 days 8 hours'+interval '2 hours'*((num-1)/64) AS starts
FROM generate_series(1,193) AS num CROSS JOIN LATERAL (SELECT lpad(num::text,12,'0') AS suffix) AS ids;
INSERT INTO catalog.courses
SELECT course_id,'SEL'||lpad(num::text,3,'0'),'Synthetic course '||num,transaction_timestamp() FROM selection_sections;
INSERT INTO catalog.course_offerings
SELECT offering_id,'10000000-0000-4000-8000-000000000002',course_id,'Synthetic offering '||num,
       3,'PUBLISHED',1,transaction_timestamp() FROM selection_sections;
INSERT INTO rules.offering_policy_eligibility
SELECT offering_id,'10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002' FROM selection_sections;
INSERT INTO sections.course_sections(section_id,offering_id,term_id,section_code,capacity,publication_status,published_at,config_version)
SELECT section_id,offering_id,'10000000-0000-4000-8000-000000000002',
       CASE WHEN num=193 THEN 'HOT100' ELSE 'DIST'||lpad(num::text,3,'0') END,
       CASE WHEN num=193 THEN 100 ELSE 125 END,'PUBLISHED',transaction_timestamp(),1 FROM selection_sections;
INSERT INTO sections.section_meetings
SELECT meeting_id,section_id,starts,starts+interval '1 hour','LECTURE',true,'Synthetic room '||num FROM selection_sections;
COMMIT;
ANALYZE;
