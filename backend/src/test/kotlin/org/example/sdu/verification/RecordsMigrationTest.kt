package org.example.sdu.verification
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Assertions.*

class RecordsMigrationTest {
    @Test fun `V9 adds a read-only records schema without changing V1 through V8`() {
        TestDatabase.create("8").use { db ->
            val before=db.value("SELECT string_agg(version||':'||checksum,',' ORDER BY installed_rank) FROM public.flyway_schema_history")
            assertEquals(1,db.flyway().migrate().migrationsExecuted)
            assertEquals(before,db.value("SELECT string_agg(version||':'||checksum,',' ORDER BY installed_rank) FROM public.flyway_schema_history WHERE version::int<=8"))
            for (table in listOf("programs","curriculum_courses","student_programs","transcript_entries","assessment_scores","attendance_marks")) {
                assertEquals(true,db.value("SELECT has_table_privilege('portal_runtime','records.$table','SELECT')"),table)
                assertEquals(false,db.value("SELECT has_table_privilege('portal_runtime','records.$table','INSERT')"),table)
                assertEquals(false,db.value("SELECT has_table_privilege('portal_runtime','records.$table','UPDATE')"),table)
            }
        }
    }
}
