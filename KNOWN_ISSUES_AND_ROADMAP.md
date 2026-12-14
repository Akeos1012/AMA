# AMA LMS — Known Issues & Requested Improvements

## Known Issues / Bugs

1. Intermittent 401 Invalid or expired Firebase ID token.
2. 401 Missing bearer token on API requests.
3. Teacher classes endpoint returning 403 Forbidden.
4. Users page failing to load due to incorrect API URL configuration.
5. Quiz unpublish endpoint returning 500 Internal Server Error.
6. Assignment Quiz expiry worker repeatedly querying Firestore even when no attempts were expired.
7. Assignment Quiz worker repeatedly processing ineligible or failed records.
8. Excessive retrying of failed background worker operations.
9. Realtime Quiz scheduler consuming unnecessary Firestore reads.
10. Realtime Quiz startup recovery loading all waiting and active sessions without limits.
11. Overlapping Realtime Quiz recovery queries.
12. Realtime Quiz timer callbacks unnecessarily fetching sessions again.
13. Waiting-session expiration performing an unnecessary Firestore read before its transaction.
14. Firestore Spark daily read quota exceeded.
15. Public amalearning.tech returning 500 Internal Server Error on /api/lessons.
16. Python virtual environment referencing a missing Python 3.11 installation.
17. Missing Firestore composite index configuration.
18. Realtime WebSocket authentication not revalidating revoked Firebase tokens.
19. Potential duplicate background workers when multiple backend processes run.

## December 7, 2026, 2:39 PM — Notes and Requested Improvements

### Teacher side

20. Allow changing the assigned teacher's name.
21. Add subject schedules and check for scheduling conflicts.
22. Add login options through Gmail and other providers.
23. Add schedules under My Classes.
24. Add a teacher sidebar containing:
    - Dashboard
    - HRIS
    - Advisory Class
    - Faculty Load
    - Class List
    - Grading Sheet
    - Faculty Profile
    - Password
    - Grade Setup
25. Add a student list under My Classes, accessible through a button that opens a modal.
26. Add a calendar providing an overview of all posted activities.
27. Add Canvas-style in-app chat under Course → People → Chat.

### Student side

28. Display teacher-posted content with a Canvas-like reference and organization.
29. Improve the student experience and polish the interface.

### Realtime Quiz

30. Improve and polish the interactive realtime quiz functionality.

### Reports and grading

31. Fix reports to show students who complied and did not comply.
32. Add an activity-viewing workflow where students can open posted activities.
33. Add a SpeedGrader-style checking interface on the right side.
34. Display uploaded student files in the grading interface for teacher checking.
