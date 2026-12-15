# AMA LMS — Known Issues & Requested Improvements

_Checked December 15, 2026, against the code on `main`. `[x]` = done, `[ ]` = still to do._

## Known Issues / Bugs

- [x] 1. Intermittent 401 Invalid or expired Firebase ID token.
- [x] 2. 401 Missing bearer token on API requests.
- [x] 3. Teacher classes endpoint returning 403 Forbidden.
- [x] 4. Users page failing to load due to incorrect API URL configuration.
- [x] 5. Quiz unpublish endpoint returning 500 Internal Server Error.
- [ ] 6. Assignment Quiz expiry worker repeatedly querying Firestore even when no attempts were expired. _(Firestore)_
- [x] 7. Assignment Quiz worker repeatedly processing ineligible or failed records.
  - Failed records now back off (30 s → 1 h) and no longer block the rest of the batch.
- [x] 8. Excessive retrying of failed background worker operations.
  - Same backoff for the realtime quiz sweep (10 s → 10 min); full error logged once.
- [ ] 9. Realtime Quiz scheduler consuming unnecessary Firestore reads. _(Firestore)_
- [x] 10. Realtime Quiz startup recovery loading all waiting and active sessions without limits.
- [ ] 11. Overlapping Realtime Quiz recovery queries. _(Firestore)_
- [ ] 12. Realtime Quiz timer callbacks unnecessarily fetching sessions again. _(Firestore)_
- [ ] 13. Waiting-session expiration performing an unnecessary Firestore read before its transaction. _(Firestore)_
- [ ] 14. Firestore Spark daily read quota exceeded. _(Firestore)_
- [ ] 15. Public amalearning.tech returning 500 Internal Server Error on /api/lessons.
  - Check on the live site.
- [ ] 16. Python virtual environment referencing a missing Python 3.11 installation.
  - Check on the VPS: `backend/.venv/bin/python --version`.
- [ ] 17. Missing Firestore composite index configuration. _(Firestore)_
- [x] 18. Realtime WebSocket authentication not revalidating revoked Firebase tokens.
- [ ] 19. Potential duplicate background workers when multiple backend processes run.
  - Safe for now with one backend process.

## December 7, 2026, 2:39 PM — Notes and Requested Improvements

### Teacher side

- [x] 20. Allow changing the assigned teacher's name.
- [x] 21. Add subject schedules and check for scheduling conflicts.
  - Overlaps within a class, and the same teacher in two active classes at the same time (same school year).
- [ ] 22. Add login options through Gmail and other providers.
  - Built but turned off: the button is commented out in `SignInForm.jsx` until the school domain and the Firebase Google provider are set up. To turn on: uncomment it, set `VITE_GOOGLE_LOGIN_DOMAIN` (frontend) and `ALLOWED_GOOGLE_DOMAINS` (backend), and enable Google in Firebase Authentication.
- [x] 23. Add schedules under My Classes.
- [x] 24. Add a teacher sidebar containing:
  - [x] Dashboard
  - [x] HRIS _(student attendance per class, subject and day, with a summary)_
  - [x] Advisory Class
  - [x] Faculty Load _(subjects, sections, weekly schedule, hours per week)_
  - [x] Class List
  - [x] Grading Sheet _(class record, WW/PT/QA percentages, initial and DepEd transmuted grade, CSV download)_
  - [x] Faculty Profile _(read-only; the admin edits it)_
  - [x] Password
  - [x] Grade Setup _(weights per class + subject with DepEd presets; which component each quiz/activity counts toward)_
- [x] 25. Add a student list under My Classes, accessible through a button that opens a modal.
  - "View student list" button opens a searchable, alphabetical list.
- [x] 26. Add a calendar providing an overview of all posted activities.
  - Teacher and student calendars show when published quizzes open and are due, and activity due dates.
- [ ] 27. Add Canvas-style in-app chat under Course → People → Chat.

### Student side

- [ ] 28. Display teacher-posted content with a Canvas-like reference and organization.
  - Done: lessons grouped under modules.
- [ ] 29. Improve the student experience and polish the interface.

### Realtime Quiz

- [ ] 30. Improve and polish the interactive realtime quiz functionality.

### Reports and grading

- [x] 31. Fix reports to show students who complied and did not comply.
  - Reports page: per class + subject, complied / did not comply / not yet due for every quiz and activity, the names in each group, and missing work per student.
- [x] 32. Add an activity-viewing workflow where students can open posted activities.
  - Teacher → Activities: instructions, attachments, due date, points, late policy, sections, module. Student → Activities: open, download attachments, turn in text and files, see score and feedback.
- [x] 33. Add a SpeedGrader-style checking interface on the right side.
  - Student's work on the left with inline PDF / image / text preview; student navigation, score, feedback and "Save & next" on the right.
- [x] 34. Display uploaded student files in the grading interface for teacher checking.
  - Submissions list shows each student's answer and files (download), status (missing / submitted / late / graded), and score + feedback.

## Done on December 15, 2026 (not in the original list)

- [x] Modules: teachers group lessons into modules and publish each module.
- [x] Multi-section publishing for modules, lessons and quizzes, with a section filter on quiz results.
