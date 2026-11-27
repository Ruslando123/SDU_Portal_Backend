package org.example.sdu.registration.records.internal

import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

@RestController
class RecordsController(private val records: AcademicRecords) {
    @GetMapping("/api/v1/me/profile")
    fun profile() = records.profile()

    @GetMapping("/api/v1/me/grades")
    fun grades(@RequestParam termId: UUID) = records.grades(termId)

    @GetMapping("/api/v1/me/transcript")
    fun transcript() = records.transcript()

    @GetMapping("/api/v1/me/attendance")
    fun attendance(@RequestParam termId: UUID) = records.attendance(termId)

    @GetMapping("/api/v1/me/curriculum")
    fun curriculum() = records.curriculum()
}
