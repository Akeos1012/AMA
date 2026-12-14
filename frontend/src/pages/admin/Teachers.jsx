import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import "./Teachers.css";

const USERS_ENDPOINT = "/api/admin/users";
const CLASSES_ENDPOINT = "/api/admin/classes";
const SUBJECTS_ENDPOINT = "/api/admin/subjects";
const ASSIGNMENTS_ENDPOINT = "/api/admin/teacher-assignments";
const GRADE_LEVELS = [
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
];
const PAGE_SIZE = 10;
const currentSchoolYear = () => {
  const now = new Date();
  const startYear = now.getFullYear() - (now.getMonth() + 1 < 6 ? 1 : 0);
  return `${startYear}-${startYear + 1}`;
};

async function readApiResponse(response) {
  let body = {};
  try {
    body = await response.json();
  } catch {
    // Use the HTTP status when the server does not return JSON.
  }
  if (!response.ok) {
    throw new Error(
      typeof body.detail === "string"
        ? body.detail
        : `The request failed (${response.status}).`,
    );
  }
  return body;
}

function accountStatus(teacher) {
  if (teacher.disabled) return "Disabled";
  if (isProfileIncomplete(teacher.profile_status)) {
    return teacher.profile_status ? "Profile inactive" : "Profile missing";
  }
  return "Active";
}

function isTeacherActive(teacher) {
  return Boolean(
    teacher &&
      !teacher.disabled &&
      teacher.profile_status === "active" &&
      teacher.role === "teacher",
  );
}

function assignmentIssue(assignment, teachersByUid, classesById, subjectsById) {
  const teacher = teachersByUid.get(assignment.teacher_uid);
  const schoolClass = classesById.get(assignment.class_id);
  const subject = subjectsById.get(assignment.subject_id);
  if (assignment.status !== "active") return "Assignment inactive";
  if (!isTeacherActive(teacher)) return "Teacher account inactive";
  if (!schoolClass || schoolClass.status !== "active") return "Section inactive";
  if (!subject || subject.status !== "active") return "Subject inactive";
  if (
    !Array.isArray(subject.grade_levels) ||
    !subject.grade_levels.includes(schoolClass.grade_level)
  ) {
    return "Subject not offered for this grade";
  }
  if (
    !Array.isArray(subject.teacher_ids) ||
    !subject.teacher_ids.includes(assignment.teacher_uid)
  ) {
    return "Teacher is no longer eligible";
  }
  return "";
}

function assignmentKey(assignment) {
  return JSON.stringify([
    assignment.class_id,
    assignment.subject_id,
    assignment.teacher_uid,
  ]);
}

export default function Teachers() {
  const [teachers, setTeachers] = useState([]);
  const [classes, setClasses] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState(
    () => new URLSearchParams(window.location.search).get("search") || "",
  );
  const [statusFilter, setStatusFilter] = useState(
    () => new URLSearchParams(window.location.search).get("status") || "",
  );
  const [schoolYear, setSchoolYear] = useState(
    () => new URLSearchParams(window.location.search).get("schoolYear") || currentSchoolYear(),
  );
  const [assignmentFilter, setAssignmentFilter] = useState(
    () => new URLSearchParams(window.location.search).get("assignments") || "",
  );
  const [sortKey, setSortKey] = useState(
    () => new URLSearchParams(window.location.search).get("sort") || "teacher",
  );
  const [sortDirection, setSortDirection] = useState(
    () => new URLSearchParams(window.location.search).get("dir") || "asc",
  );
  const [page, setPage] = useState(
    () => Math.max(1, Number(new URLSearchParams(window.location.search).get("page")) || 1),
  );
  const [selectedTeacherUid, setSelectedTeacherUid] = useState("");
  const [pageMessage, setPageMessage] = useState("");
  const [pageError, setPageError] = useState("");
  const [isAssignmentDialogOpen, setIsAssignmentDialogOpen] = useState(false);
  const [assignmentTeacherUid, setAssignmentTeacherUid] = useState("");
  const [assignmentGrade, setAssignmentGrade] = useState("");
  const [assignmentClassId, setAssignmentClassId] = useState("");
  const [assignmentSubjectId, setAssignmentSubjectId] = useState("");
  const [reassigningAssignment, setReassigningAssignment] = useState(null);
  const [assignmentError, setAssignmentError] = useState("");
  const [isSavingAssignment, setIsSavingAssignment] = useState(false);
  const [changingAssignmentId, setChangingAssignmentId] = useState("");
  const assignmentPrefillHandled = useRef(false);
  const loadRequestId = useRef(0);

  const loadData = useCallback(async (user) => {
    const requestId = ++loadRequestId.current;
    setLoading(true);
    setLoadError("");
    try {
      const responses = await Promise.all([
        authenticatedFetch(user, USERS_ENDPOINT),
        authenticatedFetch(user, CLASSES_ENDPOINT),
        authenticatedFetch(user, SUBJECTS_ENDPOINT),
        authenticatedFetch(user, ASSIGNMENTS_ENDPOINT),
      ]);
      const [userData, classData, subjectData, assignmentData] =
        await Promise.all(responses.map(readApiResponse));
      if (
        !Array.isArray(userData) ||
        !Array.isArray(classData) ||
        !Array.isArray(subjectData) ||
        !Array.isArray(assignmentData)
      ) {
        throw new Error("The server returned unexpected teacher assignment data.");
      }

      if (requestId !== loadRequestId.current) return;
      const teacherData = userData.filter(
        (userRecord) => userRecord.role === "teacher",
      );
      setTeachers(teacherData);
      setClasses(classData);
      setSubjects(subjectData);
      setAssignments(assignmentData);
      const requestedTeacherUid = new URLSearchParams(
        window.location.search,
      ).get("teacher");
      setSelectedTeacherUid((currentUid) => {
        const selectable = (teacher) => isTeacherActive(teacher);
        if (
          teacherData.some(
            (teacher) => teacher.uid === requestedTeacherUid && selectable(teacher),
          )
        ) {
          return requestedTeacherUid;
        }
        if (
          teacherData.some(
            (teacher) => teacher.uid === currentUid && selectable(teacher),
          )
        ) {
          return currentUid;
        }
        return teacherData.find(selectable)?.uid ?? "";
      });
      const params = new URLSearchParams(window.location.search);
      const requestedClassId = params.get("class") ?? "";
      const requestedSubjectId = params.get("subject") ?? "";
      if (
        !assignmentPrefillHandled.current &&
        requestedClassId &&
        requestedSubjectId
      ) {
        assignmentPrefillHandled.current = true;
        const requestedClass = classData.find(
          (schoolClass) => schoolClass.id === requestedClassId,
        );
        const requestedSubject = subjectData.find(
          (subject) => subject.id === requestedSubjectId,
        );
        const requestedGrade =
          params.get("grade") || requestedClass?.grade_level || "";
        if (
          requestedClass?.status === "active" &&
          requestedClass.grade_level === requestedGrade &&
          requestedSubject?.status === "active" &&
          requestedSubject.grade_levels?.includes(requestedGrade)
        ) {
          setAssignmentTeacherUid("");
          setAssignmentGrade(requestedGrade);
          setAssignmentClassId(requestedClassId);
          setAssignmentSubjectId(requestedSubjectId);
          setAssignmentError("");
          setIsAssignmentDialogOpen(true);
        }
      }
    } catch (error) {
      console.error("Could not load teacher directory:", error);
      if (requestId === loadRequestId.current) {
        setLoadError(error.message || "Unable to load teacher assignment data.");
      }
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let isActive = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }
        try {
          const tokenResult = await getIdTokenResult(user, true);
          if (!isActive) return;
          if (tokenResult.claims.role !== "admin") {
            window.location.replace("/login?notice=unconfigured");
            return;
          }
          if (isActive) await loadData(user);
        } catch (error) {
          if (!isActive) return;
          console.error("Admin authentication check failed:", error);
          setLoadError("Your administrator account could not be verified.");
          setLoading(false);
        }
      },
      (error) => {
        if (!isActive) return;
        console.error("Admin authentication check failed:", error);
        setLoadError("Your administrator account could not be verified.");
        setLoading(false);
      },
    );
    return () => {
      isActive = false;
      unsubscribe();
    };
  }, [loadData]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const values = {
      search,
      status: statusFilter,
      schoolYear,
      assignments: assignmentFilter,
      sort: sortKey,
      dir: sortDirection,
      page: page > 1 ? String(page) : "",
      teacher: selectedTeacherUid,
    };
    Object.entries(values).forEach(([key, value]) => {
      if (value) params.set(key, value);
      else params.delete(key);
    });
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
  }, [search, statusFilter, schoolYear, assignmentFilter, sortKey, sortDirection, page, selectedTeacherUid]);

  const teachersByUid = useMemo(
    () => new Map(teachers.map((teacher) => [teacher.uid, teacher])),
    [teachers],
  );
  const classesById = useMemo(
    () => new Map(classes.map((schoolClass) => [schoolClass.id, schoolClass])),
    [classes],
  );
  const subjectsById = useMemo(
    () => new Map(subjects.map((subject) => [subject.id, subject])),
    [subjects],
  );

  const directory = useMemo(
    () =>
      teachers.map((teacher) => {
        const validAssignments = assignments.filter(
          (assignment) =>
            assignment.teacher_uid === teacher.uid &&
            (!schoolYear ||
              !classesById.get(assignment.class_id)?.school_year ||
              classesById.get(assignment.class_id).school_year === schoolYear) &&
            !assignmentIssue(assignment, teachersByUid, classesById, subjectsById),
        );
        const advisoryClasses = classes.filter(
          (schoolClass) =>
            schoolClass.lead_teacher_uid === teacher.uid &&
            (!schoolYear || (schoolClass.school_year || currentSchoolYear()) === schoolYear),
        );
        const sectionIds = new Set(
          advisoryClasses
            .filter((schoolClass) => schoolClass.status === "active")
            .map((schoolClass) => schoolClass.id),
        );
        validAssignments.forEach((assignment) =>
          sectionIds.add(assignment.class_id),
        );
        const distinctAssignments = new Set(validAssignments.map(assignmentKey));
        return {
          ...teacher,
          status: accountStatus(teacher),
          advisoryClasses,
          sectionCount: sectionIds.size,
          assignmentCount: distinctAssignments.size,
        };
      }),
    [assignments, classes, subjectsById, teachers, teachersByUid, classesById, schoolYear],
  );

  const filteredTeachers = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    const filtered = directory.filter((teacher) => {
      const searchableText = [
        teacher.display_name,
        teacher.email,
        teacher.employee_id,
        ...teacher.advisoryClasses.map((schoolClass) => schoolClass.name),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const matchesSearch = searchableText.includes(normalizedSearch);
      const matchesStatus =
        !statusFilter ||
        (statusFilter === "Profile Incomplete"
          ? isProfileIncomplete(teacher.profile_status)
          : statusFilter === "Inactive"
            ? Boolean(teacher.disabled)
            : statusFilter === "Active"
              ? isTeacherActive(teacher)
              : true);
      const matchesAssignments =
        !assignmentFilter ||
        (assignmentFilter === "Has Advisory Class"
          ? teacher.advisoryClasses.length > 0
          : assignmentFilter === "No Advisory Class"
            ? teacher.advisoryClasses.length === 0
            : assignmentFilter === "No Assignments"
              ? teacher.assignmentCount === 0
              : true);
      return matchesSearch && matchesStatus && matchesAssignments;
    });
    return [...filtered].sort((a, b) => {
      let comparison = 0;
      if (sortKey === "status") {
        comparison = accountStatus(a).localeCompare(accountStatus(b));
      } else if (sortKey === "workload") {
        comparison = a.assignmentCount - b.assignmentCount;
      } else {
        const lastName = (teacher) =>
          (teacher.display_name || "").trim().split(/\s+/).at(-1) || "";
        comparison = lastName(a).localeCompare(lastName(b), undefined, { sensitivity: "base" })
          || (a.display_name || "").localeCompare(b.display_name || "", undefined, { sensitivity: "base" });
      }
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [directory, search, statusFilter, assignmentFilter, sortKey, sortDirection]);

  const paginatedTeachers = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredTeachers.slice(start, start + PAGE_SIZE);
  }, [filteredTeachers, page]);

  const selectedTeacher =
    directory.find((teacher) => teacher.uid === selectedTeacherUid) ?? null;
  const selectedAssignments = selectedTeacher
    ? assignments
        .filter((assignment) => assignment.teacher_uid === selectedTeacher.uid)
        .map((assignment) => ({
          ...assignment,
          issue: assignmentIssue(
            assignment,
            teachersByUid,
            classesById,
            subjectsById,
          ),
          schoolClass: classesById.get(assignment.class_id),
          subject: subjectsById.get(assignment.subject_id),
        }))
        .sort((first, second) =>
          `${first.schoolClass?.grade_level ?? ""}${first.schoolClass?.section ?? ""}${first.subject?.name ?? ""}`.localeCompare(
            `${second.schoolClass?.grade_level ?? ""}${second.schoolClass?.section ?? ""}${second.subject?.name ?? ""}`,
          ),
        )
    : [];
  const advisoryClasses = selectedTeacher?.advisoryClasses ?? [];
  const eligibleTeachers = teachers.filter(isTeacherActive);
  const activeSectionClasses = classes.filter(
    (schoolClass) =>
      schoolClass.status === "active" &&
      (!assignmentGrade || schoolClass.grade_level === assignmentGrade),
  );
  const gradeSubjects = subjects.filter(
    (subject) =>
      subject.status === "active" &&
      Array.isArray(subject.grade_levels) &&
      (!assignmentGrade || subject.grade_levels.includes(assignmentGrade)),
  );
  const assignmentTeacher = teachersByUid.get(assignmentTeacherUid);
  const assignmentSubject = subjectsById.get(assignmentSubjectId);
  const teacherEligibleForSubject = Boolean(
    assignmentTeacher &&
      Array.isArray(assignmentSubject?.teacher_ids) &&
      assignmentSubject.teacher_ids.includes(assignmentTeacher.uid),
  );
  const activeDuplicate = assignments.some(
    (assignment) =>
      assignment.status === "active" &&
      assignment.class_id === assignmentClassId &&
      assignment.subject_id === assignmentSubjectId &&
      assignment.teacher_uid === assignmentTeacherUid &&
      assignment.id !== reassigningAssignment?.id,
  );

  function openAssignmentDialog(assignment = null) {
    setReassigningAssignment(assignment);
    setAssignmentTeacherUid(
      assignment?.teacher_uid ||
      (!assignment && selectedTeacher && isTeacherActive(selectedTeacher)
        ? selectedTeacher.uid
        : ""),
    );
    setAssignmentGrade(assignment?.schoolClass?.grade_level ?? "");
    setAssignmentClassId(assignment?.class_id ?? "");
    setAssignmentSubjectId(assignment?.subject_id ?? "");
    setAssignmentError("");
    setIsAssignmentDialogOpen(true);
  }

  function closeAssignmentDialog() {
    if (isSavingAssignment) return;
    setIsAssignmentDialogOpen(false);
    setAssignmentError("");
    setReassigningAssignment(null);
  }

  async function saveAssignment(event) {
    event.preventDefault();
    setAssignmentError("");
    const teacher = teachersByUid.get(assignmentTeacherUid);
    const schoolClass = classesById.get(assignmentClassId);
    const subject = subjectsById.get(assignmentSubjectId);
    if (!isTeacherActive(teacher)) {
      setAssignmentError("Select an active teacher account with an active profile.");
      return;
    }
    if (
      !schoolClass ||
      schoolClass.status !== "active" ||
      schoolClass.grade_level !== assignmentGrade
    ) {
      setAssignmentError("Select an active section in the selected grade level.");
      return;
    }
    if (
      !subject ||
      subject.status !== "active" ||
      !Array.isArray(subject.grade_levels) ||
      !subject.grade_levels.includes(assignmentGrade)
    ) {
      setAssignmentError("Select an active subject offered at this grade level.");
      return;
    }
    if (!teacherEligibleForSubject) {
      setAssignmentError(
        "This teacher is not eligible for the selected subject. Update teacher eligibility in Subjects before assigning a section.",
      );
      return;
    }
    if (activeDuplicate) {
      setAssignmentError(
        "This teacher already has an active assignment for this subject and section.",
      );
      return;
    }
    if (
      reassigningAssignment &&
      reassigningAssignment.teacher_uid === teacher.uid
    ) {
      setAssignmentError("Choose a different teacher to reassign this assignment.");
      return;
    }

    const user = auth.currentUser;
    if (!user) {
      setAssignmentError("Your session expired. Sign in again and retry.");
      return;
    }
    setIsSavingAssignment(true);
    const endpoint = `${CLASSES_ENDPOINT}/${encodeURIComponent(schoolClass.id)}/teacher-assignments`;
    let oldAssignmentDeactivated = false;
    try {
      if (reassigningAssignment) {
        const oldClassEndpoint = `${CLASSES_ENDPOINT}/${encodeURIComponent(reassigningAssignment.class_id)}/teacher-assignments`;
        await readApiResponse(
          await authenticatedFetch(
            user,
            `${oldClassEndpoint}/${encodeURIComponent(reassigningAssignment.id)}`,
            { method: "DELETE" },
          ),
        );
        oldAssignmentDeactivated = true;
      }

      await readApiResponse(
        await authenticatedFetch(user, endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            class_id: schoolClass.id,
            subject_id: subject.id,
            teacher_uid: teacher.uid,
            status: "active",
          }),
        }),
      );
    } catch (error) {
      if (oldAssignmentDeactivated) {
        try {
          const oldEndpoint = `${CLASSES_ENDPOINT}/${encodeURIComponent(reassigningAssignment.class_id)}/teacher-assignments`;
          await readApiResponse(
            await authenticatedFetch(user, oldEndpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                class_id: reassigningAssignment.class_id,
                subject_id: reassigningAssignment.subject_id,
                teacher_uid: reassigningAssignment.teacher_uid,
                status: "active",
              }),
            }),
          );
        } catch (restoreError) {
          console.error("Could not restore the previous assignment:", restoreError);
          setAssignmentError(
            `The new assignment failed (${error.message}), and the previous assignment could not be restored (${restoreError.message}). Reload and check the assignment status.`,
          );
          await loadData(user);
          setIsSavingAssignment(false);
          return;
        }
      }
      console.error("Could not save teacher assignment:", error);
      setAssignmentError(
        oldAssignmentDeactivated
          ? `The new assignment failed. The previous assignment was restored. ${error.message}`
          : error.message || "Unable to save the assignment.",
      );
      await loadData(user);
      setIsSavingAssignment(false);
      return;
    }

    setIsAssignmentDialogOpen(false);
    setReassigningAssignment(null);
    setPageMessage(
      reassigningAssignment
        ? `${teacher.display_name || teacher.email} was reassigned successfully.`
        : `${teacher.display_name || teacher.email} was assigned successfully.`,
    );
    setIsSavingAssignment(false);
    await loadData(user);
  }

  async function changeAssignmentStatus(assignment) {
    const user = auth.currentUser;
    const schoolClass = classesById.get(assignment.class_id);
    if (!user || !schoolClass) {
      setPageError("The assignment's section could not be found.");
      return;
    }
    setChangingAssignmentId(assignment.id);
    setPageError("");
    setPageMessage("");
    try {
      const endpoint = `${CLASSES_ENDPOINT}/${encodeURIComponent(schoolClass.id)}/teacher-assignments`;
      const response =
        assignment.status === "active"
          ? await authenticatedFetch(
              user,
              `${endpoint}/${encodeURIComponent(assignment.id)}`,
              { method: "DELETE" },
            )
          : await authenticatedFetch(user, endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                class_id: assignment.class_id,
                subject_id: assignment.subject_id,
                teacher_uid: assignment.teacher_uid,
                status: "active",
              }),
            });
      await readApiResponse(response);
      setPageMessage(
        assignment.status === "active"
          ? "The assignment was deactivated."
          : "The assignment was reactivated.",
      );
      await loadData(user);
    } catch (error) {
      console.error("Could not change teacher assignment status:", error);
      setPageError(error.message || "Unable to update the assignment.");
    } finally {
      setChangingAssignmentId("");
    }
  }

  return (
    <PortalLayout
      role="admin"
      pageClassName="page-admin-teachers"
      title="Teachers"
      description="Manage teacher profiles and section-specific subject assignments."
      headerAction={
        <button
          type="button"
          className="primary-button"
          onClick={() => openAssignmentDialog()}
          disabled={selectedTeacher ? !isTeacherActive(selectedTeacher) : !eligibleTeachers.length}
          title={selectedTeacher && isProfileIncomplete(selectedTeacher.profile_status) ? "Complete this teacher's profile first." : undefined}
        >
          + Assign Subject
        </button>
      }
    >
      {pageMessage && (
        <p className="form-message success teachers-page-message" role="status">
          {pageMessage}
        </p>
      )}
      {pageError && (
        <p className="form-message error teachers-page-message" role="alert">
          {pageError}
        </p>
      )}
      {loadError && (
        <p className="form-message error teachers-page-message" role="alert">
          {loadError}
        </p>
      )}

      <div className="teachers-toolbar">
        <label>
          <span>Search</span>
          <input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search by name, email, employee ID, or advisory section"
          />
        </label>
        <label>
          <span>School Year</span>
          <select value={schoolYear} onChange={(event) => { setSchoolYear(event.target.value); setPage(1); }}>
            <option value="">All School Years</option>
            {[currentSchoolYear(), `${Number(currentSchoolYear().slice(0, 4)) - 1}-${Number(currentSchoolYear().slice(0, 4))}`, `${Number(currentSchoolYear().slice(0, 4)) + 1}-${Number(currentSchoolYear().slice(0, 4)) + 2}`].map((year) => (
              <option key={year} value={year}>{year}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Status</span>
          <select
            value={statusFilter}
            onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}
          >
            <option value="">All Statuses</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
            <option value="Profile Incomplete">Profile Incomplete</option>
            <option value="Disabled">Disabled</option>
          </select>
        </label>
        <label>
          <span>Assignments</span>
          <select value={assignmentFilter} onChange={(event) => { setAssignmentFilter(event.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="Has Advisory Class">Has Advisory Class</option>
            <option value="No Advisory Class">No Advisory Class</option>
            <option value="No Assignments">No Assignments</option>
          </select>
        </label>
        {(search || statusFilter || schoolYear !== currentSchoolYear() || assignmentFilter) && (
          <button type="button" className="teachers-clear-filters" onClick={() => {
            setSearch("");
            setStatusFilter("");
            setSchoolYear(currentSchoolYear());
            setAssignmentFilter("");
            setPage(1);
          }}>Clear filters</button>
        )}
      </div>

      <div className="teachers-workspace">
        <section className="teachers-panel" aria-labelledby="teacher-directory-title">
          <div className="section-header teachers-panel-header">
            <h3 id="teacher-directory-title">Teacher Directory</h3>
            <span>{filteredTeachers.length === 0 ? "No teachers" : filteredTeachers.length === 1 ? "1 teacher" : filteredTeachers.length <= PAGE_SIZE ? `${filteredTeachers.length} teachers` : `Showing ${(page - 1) * PAGE_SIZE + 1}-${Math.min(page * PAGE_SIZE, filteredTeachers.length)} of ${filteredTeachers.length} teachers`}</span>
          </div>
          {loading ? (
            <div className="teacher-skeletons" aria-label="Loading teachers">
              {Array.from({ length: 5 }).map((_, index) => <div className="teacher-skeleton-row" key={index} />)}
            </div>
          ) : loadError ? (
            <div className="empty-state"><p>Could not load teachers.</p><button type="button" className="secondary-button" onClick={() => loadData(auth.currentUser)}>Try again</button></div>
          ) : filteredTeachers.length === 0 ? (
            <div className="empty-state"><p>{directory.length === 0 ? "No teachers yet." : "No teachers match your filters."}</p>{directory.length === 0 ? <a href="/admin/users">Teacher accounts are created in Users.</a> : <button type="button" className="secondary-button" onClick={() => setSearch("")}>Clear filters</button>}</div>
          ) : (
            <div className="teachers-table-wrap">
              <table className="teachers-table">
                <thead>
                  <tr>
                    <th scope="col" aria-sort={sortKey === "teacher" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                      <button type="button" className="teacher-sort-button" onClick={() => {
                        if (sortKey !== "teacher") { setSortKey("teacher"); setSortDirection("asc"); }
                        else if (sortDirection === "asc") setSortDirection("desc");
                        else { setSortKey("teacher"); setSortDirection("asc"); }
                        setPage(1);
                      }}>
                        Teacher
                        {sortKey === "teacher" && (
                          <svg className="teacher-sort-icon" viewBox="0 0 12 12" aria-hidden="true">
                            <path d={sortDirection === "asc" ? "m2 7 4-4 4 4" : "m2 5 4 4 4-4"} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </button>
                    </th>
                    <th scope="col" aria-sort={sortKey === "status" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                      <button type="button" className="teacher-sort-button" onClick={() => { setSortKey("status"); setSortDirection(sortKey === "status" && sortDirection === "asc" ? "desc" : "asc"); setPage(1); }}>
                        Status
                        {sortKey === "status" && <svg className="teacher-sort-icon" viewBox="0 0 12 12" aria-hidden="true"><path d={sortDirection === "asc" ? "m2 7 4-4 4 4" : "m2 5 4 4 4-4"} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                      </button>
                    </th>
                    <th scope="col">Advisory Class</th>
                    <th scope="col" aria-sort={sortKey === "workload" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                      <button type="button" className="teacher-sort-button" onClick={() => { setSortKey("workload"); setSortDirection(sortKey === "workload" && sortDirection === "asc" ? "desc" : "asc"); setPage(1); }}>
                        Workload
                        {sortKey === "workload" && <svg className="teacher-sort-icon" viewBox="0 0 12 12" aria-hidden="true"><path d={sortDirection === "asc" ? "m2 7 4-4 4 4" : "m2 5 4 4 4-4"} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                      </button>
                    </th>
                    <th scope="col" className="teacher-actions-column">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedTeachers.map((teacher) => (
                    <tr
                      key={teacher.uid}
                      className={
                        selectedTeacherUid === teacher.uid ? "selected" : ""
                      }
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedTeacherUid(teacher.uid);
                        }
                      }}
                      onClick={() => setSelectedTeacherUid(teacher.uid)}
                    >
                      <td>
                        <button
                          type="button"
                          className="teacher-select-button"
                          onClick={() => setSelectedTeacherUid(teacher.uid)}
                        >
                          <strong className={teacher.display_name ? "" : "muted-italic"}>{teacher.display_name || "Unnamed teacher"}</strong>
                          <span title={teacher.email || "Not set"}>{teacher.email || "Not set"}</span>
                          <small title={teacher.employee_id || "Not set"}>{teacher.employee_id ? `ID: ${teacher.employee_id}` : "ID: Not set"}</small>
                        </button>
                      </td>
                      <td>
                        <span
                          className={`teacher-account-status ${teacher.disabled ? "inactive" : "active"}`}
                        >
                          {teacher.disabled ? "Inactive" : "Active"}
                        </span>
                        {isProfileIncomplete(teacher.profile_status) && (
                          <span className="teacher-profile-badge">Profile incomplete</span>
                        )}
                      </td>
                      <td>
                        {teacher.advisoryClasses.length
                          ? `${teacher.advisoryClasses[0].grade_level || ""} - ${teacher.advisoryClasses[0].section || teacher.advisoryClasses[0].name}${teacher.advisoryClasses.length > 1 ? ` +${teacher.advisoryClasses.length - 1}` : ""}`
                          : <span className="muted-text">None</span>}
                      </td>
                      <td>
                        {teacher.assignmentCount
                          ? <>
                              <span className="teacher-workload teacher-workload-long">{teacher.sectionCount} section{teacher.sectionCount === 1 ? "" : "s"} · {teacher.assignmentCount} subject{teacher.assignmentCount === 1 ? "" : "s"}</span>
                              <span className="teacher-workload teacher-workload-short">{teacher.sectionCount} sec · {teacher.assignmentCount} subj</span>
                            </>
                          : <span className="muted-text">No assignments</span>}
                      </td>
                      <td>
                        <button type="button" className="teacher-row-menu" aria-label={`More actions for ${teacher.display_name || "Unnamed teacher"}`} title="More actions">
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            <circle cx="4" cy="10" r="1.25" fill="currentColor" />
                            <circle cx="10" cy="10" r="1.25" fill="currentColor" />
                            <circle cx="16" cy="10" r="1.25" fill="currentColor" />
                          </svg>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!loading && !loadError && filteredTeachers.length > PAGE_SIZE && (
            <nav className="teachers-pagination" aria-label="Teacher directory pagination">
              <button type="button" className="secondary-button" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
              <span>Page {page} of {Math.ceil(filteredTeachers.length / PAGE_SIZE)}</span>
              <button type="button" className="secondary-button" disabled={page >= Math.ceil(filteredTeachers.length / PAGE_SIZE)} onClick={() => setPage((value) => value + 1)}>Next</button>
            </nav>
          )}
        </section>

        <section className="teachers-panel teacher-details" aria-labelledby="teacher-details-title">
          <div className="section-header teachers-panel-header">
            <h3 id="teacher-details-title">Teacher Details</h3>
            {selectedTeacher && (
              <button
                type="button"
                className="primary-button"
                onClick={() => openAssignmentDialog()}
                disabled={!isTeacherActive(selectedTeacher)}
                title={isProfileIncomplete(selectedTeacher.profile_status) ? "Complete this teacher's profile first." : undefined}
              >
                Assign Subject
              </button>
            )}
          </div>
          {loading ? (
            <div className="empty-state"><Spinner inline label="Loading teacher details..." /></div>
          ) : selectedTeacher ? (
            <div className="teacher-details-content">
              {isProfileIncomplete(selectedTeacher.profile_status) && (
                <div className="teacher-incomplete-alert" role="alert">
                  <svg className="teacher-alert-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path d="M10 2.5 18 17H2L10 2.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    <path d="M10 7v4.5M10 14.2v.1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  <span>This teacher has no profile yet. Complete the profile before assigning subjects or making them an adviser.</span>
                  <a className="secondary-button" href={`/admin/users?edit=${encodeURIComponent(selectedTeacher.uid)}&role=teacher`}>Complete profile</a>
                </div>
              )}
              <dl className="teacher-profile">
                <div>
                  <dt>Name</dt>
                  <dd>{selectedTeacher.display_name || "Unnamed teacher"}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{selectedTeacher.email || "Not set"}</dd>
                </div>
                <div>
                  <dt>Employee ID</dt>
                  <dd>{selectedTeacher.employee_id || "Not set"}</dd>
                </div>
                <div>
                  <dt>Account Status</dt>
                  <dd>{selectedTeacher.disabled ? "Inactive" : "Active"}</dd>
                </div>
              </dl>

              <div className="teacher-detail-heading">
                <h4>Advisory Classes</h4>
                <span>{schoolYear}</span>
              </div>
              {advisoryClasses.length ? (
                <ul className="teacher-advisory-list">
                  {advisoryClasses.map((schoolClass) => (
                    <li key={schoolClass.id}>
                      <a href={`/admin/classes?class=${encodeURIComponent(schoolClass.id)}&selected=${encodeURIComponent(schoolClass.id)}`}>
                        <strong>{schoolClass.grade_level} - {schoolClass.section}</strong>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="teacher-details-empty">No advisory classes.</p>
              )}

              <div className="teacher-detail-heading">
                <h4>Subject-Teaching Assignments</h4>
                <span>{selectedAssignments.length} records</span>
              </div>
              {selectedAssignments.length ? (
                <div className="teachers-table-wrap">
                  <table className="teachers-table assignment-table">
                    <thead>
                      <tr>
                        <th>Grade / Section</th>
                        <th>Subject</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedAssignments.map((assignment) => {
                        const effective = !assignment.issue;
                        const canReactivate =
                          assignment.status !== "active" &&
                          isTeacherActive(selectedTeacher) &&
                          assignment.schoolClass?.status === "active" &&
                          assignment.subject?.status === "active" &&
                          Array.isArray(assignment.subject?.grade_levels) &&
                          assignment.subject?.grade_levels?.includes(
                            assignment.schoolClass?.grade_level,
                          ) &&
                          Array.isArray(assignment.subject?.teacher_ids) &&
                          assignment.subject?.teacher_ids?.includes(
                            selectedTeacher.uid,
                          );
                        const canReassign =
                          assignment.schoolClass?.status === "active" &&
                          assignment.subject?.status === "active" &&
                          Array.isArray(assignment.subject?.grade_levels) &&
                          assignment.subject.grade_levels.includes(
                            assignment.schoolClass.grade_level,
                          );
                        return (
                          <tr key={assignment.id}>
                            <td>
                              {assignment.schoolClass
                                ? `${assignment.schoolClass.grade_level} - ${assignment.schoolClass.section}`
                                : "Unknown section"}
                            </td>
                            <td>{assignment.subject?.name || "Unknown subject"}</td>
                            <td>
                              <span
                                className={`teacher-assignment-status ${effective ? "effective" : "unavailable"}`}
                                title={assignment.issue || ""}
                              >
                                {effective
                                  ? "Active"
                                  : assignment.status === "active"
                                    ? `Unavailable · ${assignment.issue}`
                                    : "Inactive"}
                              </span>
                            </td>
                            <td>
                              <div className="teacher-assignment-actions">
                                <button
                                  type="button"
                                  className="secondary-button"
                                  onClick={() => openAssignmentDialog(assignment)}
                                  disabled={!canReassign}
                                >
                                  Reassign
                                </button>
                                <button
                                  type="button"
                                  className="secondary-button"
                                  onClick={() => changeAssignmentStatus(assignment)}
                                  disabled={
                                    changingAssignmentId === assignment.id ||
                                    (assignment.status !== "active" &&
                                      !canReactivate)
                                  }
                                >
                                  {changingAssignmentId === assignment.id
                                    ? "Saving..."
                                    : assignment.status === "active"
                                      ? "Deactivate"
                                      : "Reactivate"}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="teacher-details-empty">
                  No section-specific subject assignments.
                </p>
              )}
              <p className="teacher-eligibility-note">
                Subject eligibility is managed in{" "}
                <a href="/admin/subjects">Subjects</a>. Eligibility alone does
                not assign a teacher to a section.
              </p>
            </div>
          ) : (
            <div className="empty-state"><p>Select a teacher to view details.</p></div>
          )}
        </section>
      </div>

      {isAssignmentDialogOpen && (
        <div
          className="modal-overlay active"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeAssignmentDialog();
          }}
        >
          <section
            className="modal teacher-assignment-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="teacher-assignment-title"
          >
            <div className="modal-header">
              <div>
                <h3 id="teacher-assignment-title">
                  {reassigningAssignment ? "Reassign Subject" : "Assign Subject"}
                </h3>
                <p>
                  Select a teacher, grade, section, and subject. Adviser
                  assignments remain separate.
                </p>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close"
                disabled={isSavingAssignment}
                onClick={closeAssignmentDialog}
              >
                &times;
              </button>
            </div>
            <form className="teacher-assignment-form" onSubmit={saveAssignment}>
              {assignmentError && (
                <p className="form-message error" role="alert">
                  {assignmentError}
                </p>
              )}
              <label>
                <span>Teacher</span>
                <select
                  value={assignmentTeacherUid}
                  onChange={(event) => {
                    setAssignmentTeacherUid(event.target.value);
                    setAssignmentError("");
                  }}
                  required
                >
                  <option value="">Select a teacher</option>
                  {teachers.filter((teacher) => teacher.role === "teacher").map((teacher) => (
                    <option
                      key={teacher.uid}
                      value={teacher.uid}
                      disabled={!isTeacherActive(teacher)}
                    >
                      {teacher.display_name || teacher.email || "Unnamed teacher"}
                      {!isTeacherActive(teacher)
                        ? isProfileIncomplete(teacher.profile_status)
                          ? " · Profile incomplete"
                          : " · Inactive"
                        : ` · ${teacher.employee_id || "No employee ID"}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Grade Level</span>
                <select
                  value={assignmentGrade}
                  onChange={(event) => {
                    setAssignmentGrade(event.target.value);
                    setAssignmentClassId("");
                    setAssignmentSubjectId("");
                    setAssignmentError("");
                  }}
                  required
                >
                  <option value="">Select a grade</option>
                  {GRADE_LEVELS.map((grade) => (
                    <option key={grade} value={grade}>{grade}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Class Section</span>
                <select
                  value={assignmentClassId}
                  onChange={(event) => {
                    setAssignmentClassId(event.target.value);
                    setAssignmentError("");
                  }}
                  disabled={!assignmentGrade}
                  required
                >
                  <option value="">Select an active section</option>
                  {activeSectionClasses.map((schoolClass) => (
                    <option key={schoolClass.id} value={schoolClass.id}>
                      {schoolClass.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Subject</span>
                <select
                  value={assignmentSubjectId}
                  onChange={(event) => {
                    setAssignmentSubjectId(event.target.value);
                    setAssignmentError("");
                  }}
                  disabled={!assignmentGrade}
                  required
                >
                  <option value="">Select an active subject</option>
                  {gradeSubjects.map((subject) => {
                    const eligible = Boolean(
                      assignmentTeacherUid &&
                        subject.teacher_ids?.includes(assignmentTeacherUid),
                    );
                    return (
                      <option key={subject.id} value={subject.id}>
                        {subject.name} ({subject.code})
                        {assignmentTeacherUid && !eligible
                          ? " · teacher not eligible"
                          : ""}
                      </option>
                    );
                  })}
                </select>
              </label>
              {assignmentTeacherUid &&
                assignmentSubjectId &&
                !teacherEligibleForSubject && (
                <p className="form-message error" role="status">
                  This teacher is not eligible for this subject. Update the
                  teacher&apos;s eligibility in Subjects, then retry.
                </p>
              )}
              {activeDuplicate && (
                <p className="form-message error" role="alert">
                  This exact active assignment already exists.
                </p>
              )}
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={closeAssignmentDialog}
                  disabled={isSavingAssignment}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={
                    isSavingAssignment ||
                    !teacherEligibleForSubject ||
                    activeDuplicate
                  }
                >
                  {isSavingAssignment
                    ? "Saving..."
                    : reassigningAssignment
                      ? "Confirm Reassignment"
                      : "Save Assignment"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </PortalLayout>
  );
}
import { isProfileIncomplete } from "../../utils/profileStatus.js";
