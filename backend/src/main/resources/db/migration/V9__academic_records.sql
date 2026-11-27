-- Read-only academic records for the student portal: curriculum, transcript,
-- current-term assessment scores and electronic attendance.
-- The runtime only reads these tables; synthetic fixtures populate them.
CREATE SCHEMA records AUTHORIZATION portal_owner;
REVOKE ALL ON SCHEMA records FROM PUBLIC;

SET ROLE portal_owner;

-- Degree programme and its semester-by-semester plan.
CREATE TABLE records.programs (
    program_code text NOT NULL,
    title text NOT NULL,
    degree text NOT NULL,
    total_credits numeric(6,2) NOT NULL,
    CONSTRAINT pk_records_programs PRIMARY KEY (program_code),
    CONSTRAINT ck_programs_01 CHECK (char_length(program_code) BETWEEN 1 AND 32),
    CONSTRAINT ck_programs_02 CHECK (char_length(title) BETWEEN 1 AND 240),
    CONSTRAINT ck_programs_03 CHECK (char_length(degree) BETWEEN 1 AND 64),
    CONSTRAINT ck_programs_04 CHECK (total_credits >= 0)
);

CREATE TABLE records.curriculum_courses (
    program_code text NOT NULL,
    course_id uuid NOT NULL,
    semester_no smallint NOT NULL,
    requirement text NOT NULL,
    credits numeric(6,2) NOT NULL,
    CONSTRAINT pk_records_curriculum_courses PRIMARY KEY (program_code, course_id),
    CONSTRAINT fk_curriculum_program FOREIGN KEY (program_code) REFERENCES records.programs (program_code),
    CONSTRAINT fk_curriculum_course FOREIGN KEY (course_id) REFERENCES catalog.courses (course_id),
    CONSTRAINT ck_curriculum_courses_01 CHECK (semester_no BETWEEN 1 AND 12),
    CONSTRAINT ck_curriculum_courses_02 CHECK (requirement IN ('REQUIRED','ELECTIVE')),
    CONSTRAINT ck_curriculum_courses_03 CHECK (credits >= 0)
);

CREATE TABLE records.student_programs (
    student_id uuid NOT NULL,
    program_code text NOT NULL,
    admission_year smallint NOT NULL,
    advisor_name text,
    CONSTRAINT pk_records_student_programs PRIMARY KEY (student_id),
    CONSTRAINT fk_student_program_student FOREIGN KEY (student_id) REFERENCES students.students (student_id),
    CONSTRAINT fk_student_program_program FOREIGN KEY (program_code) REFERENCES records.programs (program_code),
    CONSTRAINT ck_student_programs_01 CHECK (admission_year BETWEEN 1990 AND 2100),
    CONSTRAINT ck_student_programs_02 CHECK (advisor_name IS NULL OR char_length(advisor_name) BETWEEN 1 AND 200)
);

-- Final grades of completed past terms (official transcript lines).
CREATE TABLE records.transcript_entries (
    student_id uuid NOT NULL,
    term_code text NOT NULL,
    term_order smallint NOT NULL,
    course_id uuid NOT NULL,
    credits numeric(6,2) NOT NULL,
    numeric_score numeric(5,2) NOT NULL,
    letter_grade text NOT NULL,
    grade_points numeric(3,2) NOT NULL,
    CONSTRAINT pk_records_transcript_entries PRIMARY KEY (student_id, term_code, course_id),
    CONSTRAINT fk_transcript_student FOREIGN KEY (student_id) REFERENCES students.students (student_id),
    CONSTRAINT fk_transcript_course FOREIGN KEY (course_id) REFERENCES catalog.courses (course_id),
    CONSTRAINT ck_transcript_entries_01 CHECK (char_length(term_code) BETWEEN 1 AND 32),
    CONSTRAINT ck_transcript_entries_02 CHECK (credits >= 0),
    CONSTRAINT ck_transcript_entries_03 CHECK (numeric_score BETWEEN 0 AND 100),
    CONSTRAINT ck_transcript_entries_04 CHECK (letter_grade IN ('A','A-','B+','B','B-','C+','C','C-','D+','D','F')),
    CONSTRAINT ck_transcript_entries_05 CHECK (grade_points BETWEEN 0 AND 4)
);

-- Running assessment scores of the current term (grades list).
CREATE TABLE records.assessment_scores (
    student_id uuid NOT NULL,
    offering_id uuid NOT NULL,
    component text NOT NULL,
    component_order smallint NOT NULL,
    score numeric(5,2),
    max_score numeric(5,2) NOT NULL,
    recorded_at timestamptz,
    CONSTRAINT pk_records_assessment_scores PRIMARY KEY (student_id, offering_id, component),
    CONSTRAINT fk_assessment_student FOREIGN KEY (student_id) REFERENCES students.students (student_id),
    CONSTRAINT fk_assessment_offering FOREIGN KEY (offering_id) REFERENCES catalog.course_offerings (offering_id),
    CONSTRAINT ck_assessment_scores_01 CHECK (char_length(component) BETWEEN 1 AND 32),
    CONSTRAINT ck_assessment_scores_02 CHECK (max_score > 0 AND (score IS NULL OR score BETWEEN 0 AND max_score)),
    CONSTRAINT ck_assessment_scores_03 CHECK ((score IS NULL AND recorded_at IS NULL) OR (score IS NOT NULL AND recorded_at IS NOT NULL))
);

-- One mark per student per scheduled meeting.
CREATE TABLE records.attendance_marks (
    student_id uuid NOT NULL,
    meeting_id uuid NOT NULL,
    status text NOT NULL,
    marked_at timestamptz NOT NULL,
    CONSTRAINT pk_records_attendance_marks PRIMARY KEY (student_id, meeting_id),
    CONSTRAINT fk_attendance_student FOREIGN KEY (student_id) REFERENCES students.students (student_id),
    CONSTRAINT fk_attendance_meeting FOREIGN KEY (meeting_id) REFERENCES sections.section_meetings (meeting_id),
    CONSTRAINT ck_attendance_marks_01 CHECK (status IN ('PRESENT','ABSENT','LATE','EXCUSED'))
);

CREATE INDEX ix_curriculum_course ON records.curriculum_courses (course_id);
CREATE INDEX ix_transcript_course ON records.transcript_entries (course_id);
CREATE INDEX ix_assessment_offering ON records.assessment_scores (offering_id);
CREATE INDEX ix_attendance_meeting ON records.attendance_marks (meeting_id);

GRANT USAGE ON SCHEMA records TO portal_runtime, portal_fixture;
GRANT SELECT ON ALL TABLES IN SCHEMA records TO portal_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA records TO portal_fixture;

RESET ROLE;
