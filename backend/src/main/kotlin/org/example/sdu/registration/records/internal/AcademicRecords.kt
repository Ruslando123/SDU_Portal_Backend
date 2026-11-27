package org.example.sdu.registration.records.internal

import org.example.sdu.registration.authentication.api.CurrentActor
import org.example.sdu.registration.enrollment.api.OwnEnrollments
import org.example.sdu.registration.shared.database.Row
import org.example.sdu.registration.shared.database.Sql
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.UUID

/** Read-only academic records of the signed-in student. No student parameter is ever accepted. */
@Service
class AcademicRecords(private val current: CurrentActor, private val enrollments: OwnEnrollments, private val sql: Sql) {
    private fun student(): UUID = requireNotNull(current.student().studentId)
    private fun uuidArray(ids: Collection<UUID>) = "{" + ids.joinToString(",") + "}"

    /** Current-term assessment components for every active enrollment. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 5)
    fun grades(term: UUID): Map<String, Any?> {
        val student = student()
        val active = enrollments.activeForSchedule(term)
        val offerings = active.map { it.offeringId }.distinct()
        if (offerings.isEmpty()) return mapOf("termId" to term, "courses" to emptyList<Any>())
        val courses = sql.rows("""
            SELECT o.offering_id AS "offeringId", c.code, o.title, o.credits
            FROM catalog.course_offerings o JOIN catalog.courses c ON c.course_id=o.course_id
            WHERE o.offering_id = ANY (CAST(? AS uuid[]))
            ORDER BY c.code, o.offering_id
        """, uuidArray(offerings))
        val scores = sql.rows("""
            SELECT offering_id AS "offeringId", component, score, max_score AS "maxScore", recorded_at AS "recordedAt"
            FROM records.assessment_scores
            WHERE student_id=? AND offering_id = ANY (CAST(? AS uuid[]))
            ORDER BY offering_id, component_order, component
        """, student, uuidArray(offerings)).groupBy { it["offeringId"] as UUID }
        return mapOf("termId" to term, "courses" to courses.map { course ->
            val parts = scores[course["offeringId"] as UUID].orEmpty()
            val recorded = parts.filter { it["score"] != null }
            val earned = recorded.sumOf { it["score"] as BigDecimal }
            val possible = parts.sumOf { it["maxScore"] as BigDecimal }
            val complete = parts.isNotEmpty() && recorded.size == parts.size
            val percent = if (complete && possible > BigDecimal.ZERO) earned.multiply(BigDecimal(100)).divide(possible, 2, RoundingMode.HALF_UP) else null
            course + mapOf(
                "components" to parts.map { it - "offeringId" },
                "earned" to earned, "possible" to possible, "complete" to complete,
                "recordedPossible" to recorded.sumOf { it["maxScore"] as BigDecimal },
                "total" to percent, "letter" to percent?.let { Grading.letter(it) },
            )
        })
    }

    /** All completed terms with term and cumulative GPA. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 5)
    fun transcript(): Map<String, Any?> {
        val student = student()
        val program = program(student)
        val rows = sql.rows("""
            SELECT t.term_code AS "termCode", t.term_order AS "termOrder", c.code, c.title, t.credits,
                   t.numeric_score AS "score", t.letter_grade AS "letter", t.grade_points AS "points"
            FROM records.transcript_entries t JOIN catalog.courses c ON c.course_id=t.course_id
            WHERE t.student_id=?
            ORDER BY t.term_order, c.code
        """, student)
        var totalCredits = BigDecimal.ZERO
        var totalQuality = BigDecimal.ZERO
        val terms = rows.groupBy { it["termCode"] as String }.map { (code, lines) ->
            val credits = lines.sumOf { it["credits"] as BigDecimal }
            val quality = lines.sumOf { (it["credits"] as BigDecimal) * (it["points"] as BigDecimal) }
            totalCredits += credits
            totalQuality += quality
            mapOf("termCode" to code, "courses" to lines.map { it - "termCode" - "termOrder" },
                "credits" to credits, "gpa" to Grading.gpa(quality, credits),
                "cumulativeCredits" to totalCredits, "cumulativeGpa" to Grading.gpa(totalQuality, totalCredits))
        }
        return mapOf("program" to program, "terms" to terms, "totalCredits" to totalCredits, "gpa" to Grading.gpa(totalQuality, totalCredits))
    }

    /** Attendance marks for every meeting of the student's active sections in a term. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 5)
    fun attendance(term: UUID): Map<String, Any?> {
        val student = student()
        val active = enrollments.activeForSchedule(term)
        if (active.isEmpty()) return mapOf("termId" to term, "courses" to emptyList<Any>())
        val rows = sql.rows("""
            SELECT s.offering_id AS "offeringId", c.code, o.title, m.meeting_id AS "meetingId",
                   m.starts_at AS "startsAt", m.meeting_kind AS "type", a.status
            FROM sections.course_sections s
            JOIN catalog.course_offerings o ON o.offering_id=s.offering_id
            JOIN catalog.courses c ON c.course_id=o.course_id
            JOIN sections.section_meetings m ON m.section_id=s.section_id AND m.starts_at <= clock_timestamp()
            LEFT JOIN records.attendance_marks a ON a.meeting_id=m.meeting_id AND a.student_id=?
            WHERE s.section_id = ANY (CAST(? AS uuid[]))
            ORDER BY c.code, m.starts_at
        """, student, uuidArray(active.map { it.sectionId }.distinct()))
        return mapOf("termId" to term, "courses" to rows.groupBy { it["offeringId"] as UUID }.map { (offering, marks) ->
            val counts = marks.groupingBy { it["status"] as String? ?: "NOT_MARKED" }.eachCount()
            val marked = marks.count { it["status"] != null }
            val attended = (counts["PRESENT"] ?: 0) + (counts["LATE"] ?: 0) + (counts["EXCUSED"] ?: 0)
            mapOf("offeringId" to offering, "code" to marks[0]["code"], "title" to marks[0]["title"],
                "total" to marks.size, "marked" to marked,
                "present" to (counts["PRESENT"] ?: 0), "late" to (counts["LATE"] ?: 0),
                "excused" to (counts["EXCUSED"] ?: 0), "absent" to (counts["ABSENT"] ?: 0),
                "percent" to if (marked == 0) null else BigDecimal(attended * 100).divide(BigDecimal(marked), 1, RoundingMode.HALF_UP),
                "marks" to marks.map { mapOf("meetingId" to it["meetingId"], "startsAt" to it["startsAt"], "type" to it["type"], "status" to it["status"]) })
        })
    }

    /** Programme plan with each course's completion state for this student. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 5)
    fun curriculum(): Map<String, Any?> {
        val student = student()
        val program = program(student) ?: return mapOf("program" to null, "semesters" to emptyList<Any>())
        val rows = sql.rows("""
            SELECT k.semester_no AS "semester", c.code, c.title, k.credits, k.requirement,
                   best.letter_grade AS "letter",
                   EXISTS (
                       SELECT 1 FROM enrollment.enrollments e JOIN catalog.course_offerings o ON o.offering_id=e.offering_id
                       WHERE e.student_id=? AND e.status='ACTIVE' AND o.course_id=k.course_id
                   ) AS "inProgress"
            FROM records.curriculum_courses k
            JOIN catalog.courses c ON c.course_id=k.course_id
            LEFT JOIN LATERAL (
                SELECT t.letter_grade FROM records.transcript_entries t
                WHERE t.student_id=? AND t.course_id=k.course_id ORDER BY t.term_order DESC LIMIT 1
            ) best ON true
            WHERE k.program_code=?
            ORDER BY k.semester_no, k.requirement DESC, c.code
        """, student, student, program["programCode"])
        val semesters = rows.groupBy { (it["semester"] as Number).toInt() }.map { (no, courses) ->
            mapOf("semester" to no, "credits" to courses.sumOf { it["credits"] as BigDecimal },
                "courses" to courses.map { row ->
                    val letter = row["letter"] as String?
                    val status = when {
                        letter != null && letter != "F" -> "COMPLETED"
                        row["inProgress"] == true -> "IN_PROGRESS"
                        letter == "F" -> "FAILED"
                        else -> "PLANNED"
                    }
                    (row - "semester" - "inProgress") + ("status" to status)
                })
        }
        val all = semesters.flatMap { @Suppress("UNCHECKED_CAST") (it["courses"] as List<Row>) }
        return mapOf("program" to program, "semesters" to semesters,
            "completedCredits" to all.filter { it["status"] == "COMPLETED" }.sumOf { it["credits"] as BigDecimal },
            "plannedCredits" to all.sumOf { it["credits"] as BigDecimal })
    }

    /** Display name, student number and programme for the portal header. */
    @Transactional(readOnly = true, timeout = 5)
    fun profile(): Map<String, Any?> {
        val student = student()
        val row = sql.one("""
            SELECT s.student_number AS "studentNumber", s.display_name AS "displayName",
                   s.created_at::date::text AS "registeredOn",
                   (SELECT e.academic_status FROM students.eligibility_snapshots e
                    WHERE e.student_id=s.student_id ORDER BY e.captured_at DESC LIMIT 1) AS "status"
            FROM students.students s WHERE s.student_id=?
        """, student)
        return (row ?: emptyMap()) + mapOf("studentId" to student, "program" to program(student))
    }

    private fun program(student: UUID): Row? = sql.one("""
        SELECT p.program_code AS "programCode", p.title, p.degree, p.total_credits AS "totalCredits",
               sp.admission_year AS "admissionYear", sp.advisor_name AS "advisor"
        FROM records.student_programs sp JOIN records.programs p ON p.program_code=sp.program_code
        WHERE sp.student_id=?
    """, student)
}

internal object Grading {
    private val scale = listOf(95 to "A", 90 to "A-", 85 to "B+", 80 to "B", 75 to "B-", 70 to "C+", 65 to "C", 60 to "C-", 55 to "D+", 50 to "D")
    fun letter(percent: BigDecimal): String = scale.firstOrNull { percent >= BigDecimal(it.first) }?.second ?: "F"
    fun gpa(quality: BigDecimal, credits: BigDecimal): BigDecimal? =
        if (credits.signum() == 0) null else quality.divide(credits, 2, RoundingMode.HALF_UP)
}
