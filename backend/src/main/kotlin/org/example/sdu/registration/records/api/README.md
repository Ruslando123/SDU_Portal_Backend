# Records module

Read-only academic records of the signed-in student: grades list (current-term assessments), transcript (completed terms, GPA), electronic attendance and curriculum. Endpoints live under `/api/v1/me/**` and require the STUDENT role. Data lives in the `records` schema (migration V9) and is populated by synthetic fixtures only.
