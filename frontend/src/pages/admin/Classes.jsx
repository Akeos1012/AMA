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
import { classGrades } from "./classesMockData.js";
import { parseClassStudentsCsv } from "./classes/classCsv.js";
import ClassFormDialog from "./classes/ClassFormDialog.jsx";
import ClassStudentsDialog from "./classes/ClassStudentsDialog.jsx";
import ClassScheduleDialog from "./classes/ClassScheduleDialog.jsx";
import "./Classes.css";

const USERS_ENDPOINT = "/api/admin/users";
const SUBJECTS_ENDPOINT = "/api/admin/subjects";
const CLASSES_ENDPOINT = "/api/admin/classes";
const ASSIGNMENTS_ENDPOINT = "/api/admin/teacher-assignments";
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const CLASSES_PER_PAGE = 10;
const SCHOOL_YEAR_START_MONTH = 6;

const emptyClassForm = {
  gradeLevel: "",
  section: "",
  schoolYear: "",
  capacity: "",
  teacherId: "",
  status: "Active",
};

const emptyScheduleForm = {
  day: "Monday",
  startTime: "",
  endTime: "",
  subjectId: "",
  teacherId: "",
};

function getCurrentSchoolYear(now = new Date()) {
  const startYear =
    now.getFullYear() -
    (now.getMonth() + 1 < SCHOOL_YEAR_START_MONTH ? 1 : 0);
  return `${startYear}-${startYear + 1}`;
}

function readPageState() {
  const params = new URLSearchParams(window.location.search);
  const requestedPage = Number.parseInt(params.get("page") ?? "1", 10);
  const sortBy = ["grade", "section", "schoolYear", "students", "status"].includes(
    params.get("sort"),
  )
    ? params.get("sort")
    : "grade";
  return {
    search: params.get("q") ?? "",
    schoolYear: params.has("year")
      ? params.get("year") === "all"
        ? ""
        : params.get("year")
      : getCurrentSchoolYear(),
    grade: classGrades.includes(params.get("grade")) ? params.get("grade") : "",
    status: ["Active", "Inactive"].includes(params.get("status"))
      ? params.get("status")
      : "",
    sortBy,
    sortDirection: params.get("dir") === "desc" ? "desc" : "asc",
    page: Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1,
    selectedClassId: params.get("class") ?? "",
  };
}

function classYearStart(schoolYear) {
  const year = Number.parseInt(String(schoolYear ?? "").slice(0, 4), 10);
  return Number.isFinite(year) ? year : 0;
}

function formatClassDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function sortStudentsByLastName(students) {
  return [...students].sort((first, second) => {
    const firstNames = first.name.trim().split(/\s+/);
    const secondNames = second.name.trim().split(/\s+/);
    const lastNameOrder = firstNames.at(-1).localeCompare(secondNames.at(-1));
    return (
      lastNameOrder ||
      first.name.localeCompare(second.name) ||
      first.id.localeCompare(second.id)
    );
  });
}

async function requestJson(user, endpoint, options = {}) {
  const response = await authenticatedFetch(user, endpoint, options);
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      typeof result?.detail === "string"
        ? result.detail
        : `Request failed (${response.status}).`,
    );
  }
  return result;
}

function toUiClass(record, memberships, accounts) {
  const accountsByUid = new Map(accounts.map((account) => [account.uid, account]));
  const students = sortStudentsByLastName(memberships
    .filter((membership) => membership.status === "active")
    .map((membership) => {
      const account = accountsByUid.get(membership.student_uid);
      return {
        id: account?.student_id || membership.student_uid,
        uid: membership.student_uid,
        membershipId: membership.id,
        name: account?.display_name || account?.name || membership.student_uid,
        email: account?.email || "",
        sex: account?.sex,
      };
    }));

  return {
    id: record.id,
    name: record.name,
    gradeLevel: record.grade_level,
    section: record.section,
    schoolYear: record.school_year || getCurrentSchoolYear(),
    capacity: record.capacity ?? null,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    teacherId: record.lead_teacher_uid || "",
    status: record.status === "active" ? "Active" : "Inactive",
    students,
    schedule: (record.schedule || []).map((entry) => ({
      id: entry.id,
      day: entry.day,
      startTime: entry.start_time,
      endTime: entry.end_time,
      subjectId: entry.subject_id,
      teacherId: entry.teacher_uid,
    })),
  };
}

export default function Classes() {
  const [initialPageState] = useState(readPageState);
  const [classes, setClasses] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [assignmentsLoading, setAssignmentsLoading] = useState(true);
  const [assignmentsError, setAssignmentsError] = useState("");
  const [classesLoading, setClassesLoading] = useState(true);
  const [classesError, setClassesError] = useState("");
  const [accounts, setAccounts] = useState([]);
  const accountsRef = useRef([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsError, setAccountsError] = useState("");
  const [teachers, setTeachers] = useState([]);
  const [teachersLoading, setTeachersLoading] = useState(true);
  const [teachersError, setTeachersError] = useState("");
  const [subjects, setSubjects] = useState([]);
  const [subjectsLoading, setSubjectsLoading] = useState(true);
  const [subjectsError, setSubjectsError] = useState("");
  const [searchInput, setSearchInput] = useState(initialPageState.search);
  const [searchTerm, setSearchTerm] = useState(initialPageState.search);
  const [schoolYearFilter, setSchoolYearFilter] = useState(
    initialPageState.schoolYear,
  );
  const [gradeFilter, setGradeFilter] = useState(initialPageState.grade);
  const [statusFilter, setStatusFilter] = useState(initialPageState.status);
  const [sortBy, setSortBy] = useState(initialPageState.sortBy);
  const [sortDirection, setSortDirection] = useState(
    initialPageState.sortDirection,
  );
  const [selectedClassId, setSelectedClassId] = useState(
    initialPageState.selectedClassId,
  );
  const [currentPage, setCurrentPage] = useState(initialPageState.page);
  const [expandedStudentsClassId, setExpandedStudentsClassId] = useState("");
  const [openMenuId, setOpenMenuId] = useState("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClassId, setEditingClassId] = useState(null);
  const [form, setForm] = useState(emptyClassForm);
  const [formError, setFormError] = useState("");
  const [formFieldErrors, setFormFieldErrors] = useState({});
  const [focusField, setFocusField] = useState("");
  const [pageMessage, setPageMessage] = useState("");
  const [pageMessageType, setPageMessageType] = useState("success");
  const [pageError, setPageError] = useState("");
  const [studentsClassId, setStudentsClassId] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [csvPreview, setCsvPreview] = useState(null);
  const [csvErrors, setCsvErrors] = useState([]);
  const [scheduleForm, setScheduleForm] = useState(emptyScheduleForm);
  const [editingScheduleId, setEditingScheduleId] = useState(null);
  const [scheduleError, setScheduleError] = useState("");
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [deletingClass, setDeletingClass] = useState(null);
  const [isSavingClass, setIsSavingClass] = useState(false);
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);
  const [studentMutationUid, setStudentMutationUid] = useState("");
  const [isAssigningStudents, setIsAssigningStudents] = useState(false);
  const assignmentInProgress = useRef(false);
  const subjectsLoadId = useRef(0);
  const assignmentsLoadId = useRef(0);
  const teachersLoadId = useRef(0);
  const classesLoadId = useRef(0);
  const [isDeactivatingClass, setIsDeactivatingClass] = useState(false);
  const [assignmentSyncClassId, setAssignmentSyncClassId] = useState("");
  const overflowMenuRef = useRef(null);
  const overflowToggleRef = useRef(null);
  const dialogTriggerRef = useRef(null);
  const confirmationCancelRef = useRef(null);

  const loadSubjects = useCallback(async (user) => {
    const requestId = ++subjectsLoadId.current;
    setSubjectsLoading(true);
    setSubjectsError("");

    try {
      const subjectData = await requestJson(user, SUBJECTS_ENDPOINT);
      if (!Array.isArray(subjectData)) {
        throw new Error("The subject response was not a list.");
      }
      if (requestId === subjectsLoadId.current) setSubjects(subjectData);
    } catch (error) {
      console.error("Could not load class subjects:", error);
      if (requestId === subjectsLoadId.current) {
        setSubjectsError(
          `Unable to load subjects. Schedule management is unavailable. ${error.message}`,
        );
      }
    } finally {
      if (requestId === subjectsLoadId.current) setSubjectsLoading(false);
    }
  }, []);

  const loadAssignments = useCallback(async (user) => {
    const requestId = ++assignmentsLoadId.current;
    setAssignmentsLoading(true);
    setAssignmentsError("");
    try {
      const records = await requestJson(user, ASSIGNMENTS_ENDPOINT);
      if (!Array.isArray(records)) {
        throw new Error("The teacher assignment response was not a list.");
      }
      if (requestId === assignmentsLoadId.current) setAssignments(records);
    } catch (error) {
      console.error("Could not load section subject assignments:", error);
      if (requestId === assignmentsLoadId.current) {
        setAssignmentsError(
          `Teacher assignments are not available yet. ${error.message}`,
        );
      }
    } finally {
      if (requestId === assignmentsLoadId.current) setAssignmentsLoading(false);
    }
  }, []);

  const loadTeachers = useCallback(async (user) => {
    const requestId = ++teachersLoadId.current;
    setAccountsLoading(true);
    setAccountsError("");
    setTeachersLoading(true);
    setTeachersError("");

    try {
      const users = await requestJson(user, USERS_ENDPOINT);
      if (!Array.isArray(users)) {
        throw new Error("The teacher account response was not a list.");
      }

      if (requestId !== teachersLoadId.current) return accountsRef.current;
      setAccounts(users);
      accountsRef.current = users;
      setTeachers(
        users
          .filter((account) => account.role === "teacher")
          .map((account) => ({
            uid: account.uid,
            display_name:
              account.display_name || account.name || account.email || "",
            disabled:
              Boolean(account.disabled) || account.profile_status !== "active",
          }))
          .filter((teacher) => teacher.uid),
      );
      return users;
    } catch (error) {
      console.error("Could not load class teacher accounts:", error);
      if (requestId === teachersLoadId.current) {
        setAccountsError(
          `Unable to load student accounts. Please try again. ${error.message}`,
        );
        setTeachersError(
          `Unable to load teacher accounts. Please try again. ${error.message}`,
        );
      }
      return accountsRef.current;
    } finally {
      if (requestId === teachersLoadId.current) {
        setAccountsLoading(false);
        setTeachersLoading(false);
      }
    }
  }, []);

  const loadClasses = useCallback(async (user, accountList) => {
    const requestId = ++classesLoadId.current;
    setClassesLoading(true);
    setClassesError("");
    try {
      const records = await requestJson(user, CLASSES_ENDPOINT);
      if (!Array.isArray(records)) {
        throw new Error("The class response was not a list.");
      }
      const classData = await Promise.all(
        records.map(async (record) => {
          const memberships = await requestJson(
            user,
            `${CLASSES_ENDPOINT}/${encodeURIComponent(record.id)}/memberships`,
          );
          if (!Array.isArray(memberships)) {
            throw new Error("A class membership response was not a list.");
          }
          return toUiClass(record, memberships, accountList);
        }),
      );
      if (requestId !== classesLoadId.current) return false;
      setClasses(classData);
      return true;
    } catch (error) {
      console.error("Could not load classes:", error);
      if (requestId === classesLoadId.current) {
        setClassesError(error.message || "Unable to load classes. Please retry.");
      }
      return false;
    } finally {
      if (requestId === classesLoadId.current) setClassesLoading(false);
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
          const [userAccounts] = await Promise.all([
            loadTeachers(user),
            loadSubjects(user),
            loadAssignments(user),
          ]);
          if (isActive) await loadClasses(user, userAccounts);
        } catch (error) {
          if (!isActive) return;
          console.error("Admin authentication check failed:", error);
          window.location.replace("/login");
        }
      },
      (error) => {
        console.error("Admin authentication check failed:", error);
        window.location.replace("/login");
      },
    );

    return () => {
      isActive = false;
      unsubscribe();
    };
  }, [loadAssignments, loadClasses, loadSubjects, loadTeachers]);

  const currentSchoolYear = getCurrentSchoolYear();
  const schoolYearOptions = useMemo(
    () =>
      [...new Set([currentSchoolYear, ...classes.map((item) => item.schoolYear)])]
        .filter(Boolean)
        .sort((first, second) => classYearStart(second) - classYearStart(first)),
    [classes, currentSchoolYear],
  );
  const filteredClasses = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase();
    const filtered = classes.filter((schoolClass) => {
      const teacherName =
        teachers.find((teacher) => teacher.uid === schoolClass.teacherId)
          ?.display_name ?? "";
      const matchesSearch = [
        schoolClass.section,
        teacherName,
        schoolClass.gradeLevel,
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
      const matchesYear =
        !schoolYearFilter || schoolClass.schoolYear === schoolYearFilter;
      const matchesGrade =
        !gradeFilter || schoolClass.gradeLevel === gradeFilter;
      const matchesStatus =
        !statusFilter || schoolClass.status === statusFilter;
      return matchesSearch && matchesYear && matchesGrade && matchesStatus;
    });

    return filtered.sort((first, second) => {
      let comparison = 0;
      if (sortBy === "grade") {
        comparison =
          Number(first.gradeLevel.match(/\d+/)?.[0] ?? 0) -
          Number(second.gradeLevel.match(/\d+/)?.[0] ?? 0);
      } else if (sortBy === "section") {
        comparison = first.section.localeCompare(second.section, undefined, {
          sensitivity: "base",
          numeric: true,
        });
      } else if (sortBy === "schoolYear") {
        comparison =
          classYearStart(first.schoolYear) - classYearStart(second.schoolYear);
      } else if (sortBy === "students") {
        comparison = first.students.length - second.students.length;
      } else if (sortBy === "status") {
        comparison = first.status.localeCompare(second.status);
      }
      if (comparison && sortDirection === "desc") comparison *= -1;
      if (!comparison) {
        comparison =
          Number(first.gradeLevel.match(/\d+/)?.[0] ?? 0) -
            Number(second.gradeLevel.match(/\d+/)?.[0] ?? 0) ||
          first.section.localeCompare(second.section, undefined, {
            sensitivity: "base",
            numeric: true,
          });
      }
      return comparison || first.id.localeCompare(second.id);
    });
  }, [
    classes,
    gradeFilter,
    searchTerm,
    schoolYearFilter,
    sortBy,
    sortDirection,
    statusFilter,
    teachers,
  ]);
  const totalPageCount = Math.ceil(filteredClasses.length / CLASSES_PER_PAGE);
  const pageCount = Math.max(1, totalPageCount);
  const pageStart = (currentPage - 1) * CLASSES_PER_PAGE;
  const visibleClasses = filteredClasses.slice(
    pageStart,
    pageStart + CLASSES_PER_PAGE,
  );
  const firstVisibleClass = filteredClasses.length ? pageStart + 1 : 0;
  const lastVisibleClass = Math.min(
    pageStart + CLASSES_PER_PAGE,
    filteredClasses.length,
  );

  const selectedClass =
    filteredClasses.find((schoolClass) => schoolClass.id === selectedClassId) ??
    null;
  const studentsClass =
    classes.find((schoolClass) => schoolClass.id === studentsClassId) ?? null;
  const activeMembershipUids = useMemo(
    () =>
      new Set(
        classes.flatMap((schoolClass) =>
          schoolClass.students.map((student) => student.uid),
        ),
      ),
    [classes],
  );
  const availableStudents = useMemo(
    () =>
      accounts
        .filter(
          (account) =>
            account.role === "student" &&
            !account.disabled &&
            account.profile_status === "active" &&
            account.grade_level === studentsClass?.gradeLevel &&
            !activeMembershipUids.has(account.uid),
        )
        .map((account) => ({
          uid: account.uid,
          name:
            account.display_name ||
            account.name ||
            account.email ||
            account.uid,
          studentId: account.student_id || "",
          email: account.email || "",
        })),
    [accounts, activeMembershipUids, studentsClass],
  );
  const visibleStudents = (studentsClass?.students ?? []).filter((student) => {
    const normalizedSearch = studentSearch.trim().toLowerCase();
    return (
      student.id.toLowerCase().includes(normalizedSearch) ||
      student.name.toLowerCase().includes(normalizedSearch)
    );
  });
  const selectedAssignments = useMemo(
    () =>
      assignments.filter(
        (assignment) =>
          assignment.class_id === selectedClass?.id &&
          assignment.status === "active",
      ),
    [assignments, selectedClass?.id],
  );
  const selectedSubjects = useMemo(() => {
    if (!selectedClass) return [];
    return subjects
      .filter(
        (subject) =>
          subject.status === "active" &&
          Array.isArray(subject.grade_levels) &&
          subject.grade_levels.includes(selectedClass.gradeLevel),
      )
      .map((subject) => {
        const teachersForSubject = selectedAssignments
          .filter((assignment) => assignment.subject_id === subject.id)
          .map((assignment) => getTeacherName(assignment.teacher_uid))
          .filter((name) => name && name !== "Unassigned");
        return {
          ...subject,
          assignedTeachers: [...new Set(teachersForSubject)],
        };
      })
      .sort((first, second) =>
        first.name.localeCompare(second.name, undefined, {
          sensitivity: "base",
        }),
      );
  }, [selectedClass, selectedAssignments, subjects, teachers, teachersLoading]);
  const coveredSubjectCount = selectedSubjects.filter(
    (subject) => subject.assignedTeachers.length,
  ).length;
  const hasActiveFilters = Boolean(
    searchInput.trim() ||
      schoolYearFilter !== currentSchoolYear ||
      gradeFilter ||
      statusFilter,
  );

  function getTeacherName(teacherId) {
    if (!teacherId) return "Unassigned";
    const teacher = teachers.find((account) => account.uid === teacherId);
    if (!teacher && teachersLoading) return "Loading teacher...";
    if (!teacher) return "Unassigned";
    return `${teacher.display_name}${teacher.disabled ? " (disabled account)" : ""}`;
  }

  useEffect(() => {
    if (
      !classesLoading &&
      selectedClassId &&
      !classes.some((schoolClass) => schoolClass.id === selectedClassId)
    ) {
      setSelectedClassId("");
    }
  }, [classes, classesLoading, selectedClassId]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setSearchTerm(searchInput), 300);
    return () => window.clearTimeout(timeoutId);
  }, [searchInput]);

  const previousFilters = useRef({
    searchTerm,
    schoolYearFilter,
    gradeFilter,
    statusFilter,
  });
  useEffect(() => {
    const changed =
      previousFilters.current.searchTerm !== searchTerm ||
      previousFilters.current.schoolYearFilter !== schoolYearFilter ||
      previousFilters.current.gradeFilter !== gradeFilter ||
      previousFilters.current.statusFilter !== statusFilter;
    if (changed) setCurrentPage(1);
    previousFilters.current = {
      searchTerm,
      schoolYearFilter,
      gradeFilter,
      statusFilter,
    };
  }, [searchTerm, schoolYearFilter, gradeFilter, statusFilter]);

  useEffect(() => {
    if (currentPage > pageCount) setCurrentPage(pageCount);
  }, [currentPage, pageCount]);

  useEffect(() => {
    function restorePageState() {
      const state = readPageState();
      previousFilters.current = {
        searchTerm: state.search,
        schoolYearFilter: state.schoolYear,
        gradeFilter: state.grade,
        statusFilter: state.status,
      };
      setSearchInput(state.search);
      setSearchTerm(state.search);
      setSchoolYearFilter(state.schoolYear);
      setGradeFilter(state.grade);
      setStatusFilter(state.status);
      setSortBy(state.sortBy);
      setSortDirection(state.sortDirection);
      setCurrentPage(state.page);
      setSelectedClassId(state.selectedClassId);
    }
    window.addEventListener("popstate", restorePageState);
    return () => window.removeEventListener("popstate", restorePageState);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const values = {
      q: searchInput,
      year:
        schoolYearFilter === ""
          ? "all"
          : schoolYearFilter === currentSchoolYear
            ? ""
            : schoolYearFilter,
      grade: gradeFilter,
      status: statusFilter,
      sort: sortBy === "grade" ? "" : sortBy,
      dir: sortDirection === "asc" ? "" : sortDirection,
      page: currentPage === 1 ? "" : String(currentPage),
      class: selectedClassId,
    };
    Object.entries(values).forEach(([key, value]) => {
      if (value) params.set(key, value);
      else params.delete(key);
    });
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  }, [
    currentPage,
    currentSchoolYear,
    gradeFilter,
    schoolYearFilter,
    searchInput,
    selectedClassId,
    sortBy,
    sortDirection,
    statusFilter,
  ]);

  useEffect(() => {
    if (!openMenuId) return undefined;
    function closeMenuOutside(event) {
      if (!overflowMenuRef.current?.contains(event.target)) setOpenMenuId("");
    }
    function closeMenuOnEscape(event) {
      if (event.key === "Escape") {
        overflowToggleRef.current?.focus();
        setOpenMenuId("");
      }
    }
    document.addEventListener("pointerdown", closeMenuOutside);
    document.addEventListener("keydown", closeMenuOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenuOutside);
      document.removeEventListener("keydown", closeMenuOnEscape);
    };
  }, [openMenuId]);

  useEffect(() => {
    if (!isModalOpen && !deletingClass) dialogTriggerRef.current?.focus();
  }, [deletingClass, isModalOpen]);

  useEffect(() => {
    if (deletingClass) confirmationCancelRef.current?.focus();
  }, [deletingClass]);

  function clearFilters() {
    setSearchInput("");
    setSearchTerm("");
    setSchoolYearFilter(currentSchoolYear);
    setGradeFilter("");
    setStatusFilter("");
    setCurrentPage(1);
  }

  function handleSort(column) {
    if (sortBy !== column) {
      setSortBy(column);
      setSortDirection("asc");
    } else if (sortDirection === "asc") {
      setSortDirection("desc");
    } else {
      setSortBy("grade");
      setSortDirection("asc");
    }
  }

  function openCreateDialog(event) {
    dialogTriggerRef.current =
      event?.currentTarget ?? document.activeElement;
    setEditingClassId(null);
    setForm({ ...emptyClassForm, schoolYear: currentSchoolYear });
    setFormError("");
    setFormFieldErrors({});
    setFocusField("");
    setPageMessage("");
    setPageError("");
    setIsModalOpen(true);
  }

  function openEditDialog(schoolClass, event, requestedFocusField = "") {
    if (event?.currentTarget) dialogTriggerRef.current = event.currentTarget;
    setSelectedClassId(schoolClass.id);
    setEditingClassId(schoolClass.id);
    setForm({
      gradeLevel: schoolClass.gradeLevel,
      section: schoolClass.section,
      schoolYear: schoolClass.schoolYear,
      capacity:
        schoolClass.capacity === null ? "" : String(schoolClass.capacity),
      teacherId: schoolClass.teacherId,
      status: schoolClass.status,
    });
    setFormError("");
    setFormFieldErrors({});
    setFocusField(requestedFocusField);
    setPageMessage("");
    setPageError("");
    setIsModalOpen(true);
  }

  function closeDialog() {
    if (isSavingClass) return;
    setIsModalOpen(false);
    setFormError("");
  }

  function updateForm(event) {
    const { name, value } = event.target;
    setForm((currentForm) => ({ ...currentForm, [name]: value }));
    setFormError("");
    setFormFieldErrors((currentErrors) => {
      if (!currentErrors[name]) return currentErrors;
      const nextErrors = { ...currentErrors };
      delete nextErrors[name];
      return nextErrors;
    });
  }

  async function handleSaveClass(event) {
    event.preventDefault();
    setFormError("");
    setFormFieldErrors({});
    setPageError("");

    if (teachersLoading || teachersError) {
      setFormError("Load teacher accounts before saving this class.");
      return;
    }
    const existingClass = classes.find(
      (schoolClass) => schoolClass.id === editingClassId,
    );
    const selectedTeacher = teachers.find(
      (teacher) => teacher.uid === form.teacherId,
    );
    if (!form.gradeLevel || !form.schoolYear) {
      const field = !form.gradeLevel ? "gradeLevel" : "schoolYear";
      const label = field === "gradeLevel" ? "Grade level" : "School year";
      setFormFieldErrors({ [field]: `${label} is required.` });
      setFocusField(field);
      return;
    }
    if (
      form.teacherId &&
      (!selectedTeacher || selectedTeacher.disabled)
    ) {
      setFormError("Select an active teacher account as the class adviser.");
      return;
    }

    const section = form.section.trim();
    const duplicateClass = classes.some(
      (schoolClass) =>
        schoolClass.id !== editingClassId &&
        schoolClass.gradeLevel === form.gradeLevel &&
        schoolClass.schoolYear === form.schoolYear &&
        schoolClass.section.toLowerCase() === section.toLowerCase(),
    );
    if (duplicateClass || !section || section.length > 30) {
      const error = duplicateClass
        ? `A section named '${section}' already exists in ${form.gradeLevel} for ${form.schoolYear}.`
        : "Section name is required.";
      setFormFieldErrors({ section: error });
      setFocusField("section");
      return;
    }

    const capacity = form.capacity === "" ? null : Number(form.capacity);
    if (
      form.capacity !== "" &&
      (!Number.isInteger(capacity) || capacity < 1 || capacity > 100)
    ) {
      setFormFieldErrors({
        capacity: "Capacity must be a whole number between 1 and 100.",
      });
      setFocusField("capacity");
      return;
    }
    if (capacity !== null && capacity < (existingClass?.students.length ?? 0)) {
      const enrolledCount = existingClass?.students.length ?? 0;
      setFormFieldErrors({
        capacity: `Capacity cannot be lower than the ${enrolledCount} students already enrolled.`,
      });
      setFocusField("capacity");
      return;
    }

    const adviserConflict = form.teacherId
      ? classes.find(
          (schoolClass) =>
            schoolClass.id !== editingClassId &&
            schoolClass.status === "Active" &&
            schoolClass.schoolYear === form.schoolYear &&
            schoolClass.teacherId === form.teacherId &&
            form.status === "Active",
        )
      : null;
    if (adviserConflict) {
      const teacher = teachers.find((item) => item.uid === form.teacherId);
      setFormFieldErrors({
        teacherId: `${teacher?.display_name || "This teacher"} is already an adviser of ${adviserConflict.gradeLevel} - ${adviserConflict.section} for ${form.schoolYear}.`,
      });
      setFocusField("teacherId");
      return;
    }

    if (formError) setFormError("");
    const body = {
      name: `${form.gradeLevel} - ${section}`,
      grade_level: form.gradeLevel,
      section,
      school_year: form.schoolYear,
      capacity,
      lead_teacher_uid: selectedTeacher?.uid ?? null,
      status: form.status.toLowerCase(),
    };

    setIsSavingClass(true);
    try {
      const saved = await requestJson(
        auth.currentUser,
        editingClassId
          ? `${CLASSES_ENDPOINT}/${encodeURIComponent(editingClassId)}`
          : CLASSES_ENDPOINT,
        {
          method: editingClassId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const refreshed = await loadClasses(auth.currentUser, accounts);
      setSelectedClassId(saved.id);
      setPageMessage(editingClassId ? "Class updated." : "Class created.");
      setPageMessageType("success");
      setIsModalOpen(false);
      setFormError("");
      setFormFieldErrors({});
      if (!refreshed) {
        setPageError(
          "The class was saved, but the list could not be refreshed. Reload the page to see the latest data.",
        );
      }
    } catch (error) {
      console.error("Could not save class:", error);
      const message = error.message || "Unable to save this class.";
      if (message.includes("already exists")) {
        setFormFieldErrors({ section: message });
        setFocusField("section");
      } else if (message.includes("already an adviser")) {
        setFormFieldErrors({ teacherId: message });
        setFocusField("teacherId");
      } else if (message.includes("Capacity")) {
        setFormFieldErrors({ capacity: message });
        setFocusField("capacity");
      } else {
        setFormError(message);
      }
    } finally {
      setIsSavingClass(false);
    }
  }

  function openStudents(schoolClass) {
    setStudentsClassId(schoolClass.id);
    setStudentSearch("");
    setCsvPreview(null);
    setCsvErrors([]);
  }

  async function assignStudents(studentUids) {
    if (
      !studentsClass ||
      studentsClass.status !== "Active" ||
      assignmentInProgress.current ||
      !studentUids.length
    ) {
      return { succeededUids: [] };
    }

    assignmentInProgress.current = true;
    setIsAssigningStudents(true);
    setPageError("");
    setPageMessage("");
    try {
      const results = await Promise.all(
        studentUids.map(async (studentUid) => {
          try {
            await requestJson(
              auth.currentUser,
              `${CLASSES_ENDPOINT}/${encodeURIComponent(studentsClass.id)}/memberships`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  class_id: studentsClass.id,
                  student_uid: studentUid,
                  status: "active",
                }),
              },
            );
            return { studentUid, error: null };
          } catch (error) {
            console.error(`Could not assign student ${studentUid}:`, error);
            return {
              studentUid,
              error: error.message || "Unable to assign this student.",
            };
          }
        }),
      );

      const succeeded = results.filter((result) => !result.error);
      const failed = results.filter((result) => result.error);
      const refreshed = await loadClasses(auth.currentUser, accounts);
      const studentNames = new Map(
        availableStudents.map((student) => [student.uid, student.name]),
      );
      if (succeeded.length) {
        setPageMessage(
          `Assigned ${succeeded.length} of ${studentUids.length} selected student${studentUids.length === 1 ? "" : "s"} to ${studentsClass.gradeLevel} - ${studentsClass.section}.`,
        );
      }
      if (failed.length) {
        setPageError(
          `Could not assign ${failed
            .map(
              (result) =>
                `${studentNames.get(result.studentUid) || result.studentUid}: ${result.error}`,
            )
            .join("; ")}`,
        );
      } else if (succeeded.length && !refreshed) {
        setPageError(
          "Assignments were saved, but the class roster could not be refreshed.",
        );
      }

      return { succeededUids: succeeded.map((result) => result.studentUid) };
    } finally {
      assignmentInProgress.current = false;
      setIsAssigningStudents(false);
    }
  }

  async function handleCsvFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !studentsClass) return;

    setCsvPreview(null);
    setCsvErrors([]);
    try {
      const { previewStudents, validationErrors } = parseClassStudentsCsv(
        await file.text(),
        studentsClass.students,
      );
      setCsvPreview(previewStudents);
      setCsvErrors(validationErrors);
    } catch (error) {
      setCsvPreview([]);
      setCsvErrors([error.message || "Unable to read this CSV file."]);
    }
  }

  async function importCsvStudents() {
    if (!studentsClass || !csvPreview?.length || csvErrors.length) return;
    setPageError("");

    const resolvedStudents = csvPreview.map((student) => {
      const matches = accounts.filter(
        (account) =>
          account.role === "student" &&
          account.student_id?.trim().toLowerCase() ===
            student.id.trim().toLowerCase(),
      );
      if (matches.length !== 1) {
        return {
          error: `Student ID ${student.id} does not match exactly one registered student account.`,
        };
      }
      const [account] = matches;
      if (
        account.disabled ||
        account.email?.trim().toLowerCase() !==
          student.email.trim().toLowerCase()
      ) {
        return {
          error: `Student ID ${student.id} must match an active account and its registered email.`,
        };
      }
      return { student, account };
    });
    const resolutionErrors = resolvedStudents
      .filter((entry) => entry.error)
      .map((entry) => entry.error);
    if (resolutionErrors.length) {
      setCsvErrors(resolutionErrors);
      return;
    }

    let importedCount = 0;
    for (const { account, student } of resolvedStudents) {
      try {
        await requestJson(
          auth.currentUser,
          `${CLASSES_ENDPOINT}/${encodeURIComponent(studentsClass.id)}/memberships`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              class_id: studentsClass.id,
              student_uid: account.uid,
              status: "active",
            }),
          },
        );
        importedCount += 1;
      } catch (error) {
        console.error("Could not save an imported student membership:", error);
        await loadClasses(auth.currentUser, accounts);
        setCsvErrors([
          `Saved ${importedCount} of ${resolvedStudents.length} memberships. The remaining import stopped: ${error.message}`,
        ]);
        return;
      }
    }

    await loadClasses(auth.currentUser, accounts);
    setPageMessage(
      `${importedCount} students added to ${studentsClass.gradeLevel} - ${studentsClass.section}.`,
    );
    setCsvPreview(null);
    setCsvErrors([]);
  }

  async function removeStudent(student) {
    if (!studentsClass || !student?.membershipId || !student.uid) return;
    setStudentMutationUid(student.uid);
    setPageError("");
    setPageMessage("");
    try {
      await requestJson(
        auth.currentUser,
        `${CLASSES_ENDPOINT}/${encodeURIComponent(studentsClass.id)}/memberships/${encodeURIComponent(student.membershipId)}`,
        { method: "DELETE" },
      );
      setClasses((currentClasses) =>
        currentClasses.map((schoolClass) =>
          schoolClass.id === studentsClass.id
            ? {
                ...schoolClass,
                students: schoolClass.students.filter(
                  (currentStudent) => currentStudent.uid !== student.uid,
                ),
              }
            : schoolClass,
        ),
      );
      setPageMessage(`${student.name} was removed from the class.`);
    } catch (error) {
      console.error("Could not remove student membership:", error);
      setPageError(error.message || "Unable to remove the student.");
    } finally {
      setStudentMutationUid("");
    }
  }

  function getScheduleSubjects(schoolClass, scheduleId = editingScheduleId) {
    const currentSchedule = (schoolClass.schedule ?? []).find(
      (entry) => entry.id === scheduleId,
    );
    return subjects.filter(
      (subject) =>
        (subject.status === "active" &&
          (subject.grade_levels ?? []).includes(schoolClass.gradeLevel)) ||
        subject.id === currentSchedule?.subjectId,
    );
  }

  function openScheduleDialog(schoolClass, schedule = null) {
    setPageError("");
    if (schoolClass.status !== "Active") {
      setPageError("Reactivate this class before editing its schedule.");
      return;
    }
    if (subjectsLoading || teachersLoading || subjectsError || teachersError) {
      setPageError(
        subjectsLoading
          ? "Subjects are still loading."
          : teachersLoading
            ? "Teacher accounts are still loading."
            : "Unable to load subjects or teachers. Retry before editing the schedule.",
      );
      return;
    }
    setEditingScheduleId(schedule?.id ?? null);
    setScheduleForm(
      schedule
        ? {
            day: schedule.day,
            startTime: schedule.startTime,
            endTime: schedule.endTime,
            subjectId: schedule.subjectId,
            teacherId: schedule.teacherId,
          }
        : emptyScheduleForm,
    );
    setScheduleError("");
    setIsScheduleModalOpen(true);
  }

  async function persistSchedule(schoolClass, schedule) {
    const schedulePayload = schedule.map((entry) => ({
      id: entry.id,
      day: entry.day,
      start_time: entry.startTime,
      end_time: entry.endTime,
      subject_id: entry.subjectId,
      teacher_uid: entry.teacherId,
    }));
    const savedClass = await requestJson(
      auth.currentUser,
      `${CLASSES_ENDPOINT}/${encodeURIComponent(schoolClass.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schedule: schedulePayload }),
      },
    );

    try {
      const endpoint = `${CLASSES_ENDPOINT}/${encodeURIComponent(schoolClass.id)}/teacher-assignments`;
      const assignments = await requestJson(auth.currentUser, endpoint);
      if (!Array.isArray(assignments)) {
        throw new Error("The teacher assignment response was not a list.");
      }

      const desired = new Map(
        schedule.map((entry) => [
          JSON.stringify([entry.subjectId, entry.teacherId]),
          entry,
        ]),
      );
      const existing = new Map(
        assignments.map((assignment) => [
          JSON.stringify([assignment.subject_id, assignment.teacher_uid]),
          assignment,
        ]),
      );

      for (const [key, entry] of desired) {
        if (existing.get(key)?.status === "active") continue;
        await requestJson(auth.currentUser, endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            class_id: schoolClass.id,
            subject_id: entry.subjectId,
            teacher_uid: entry.teacherId,
            status: "active",
          }),
        });
      }

    } catch (error) {
      setAssignmentSyncClassId(schoolClass.id);
      await loadClasses(auth.currentUser, accounts);
      throw new Error(
        `Schedule details were saved, but teacher assignments could not be fully synchronized: ${error.message}`,
      );
    }

    setAssignmentSyncClassId("");
    const updatedClass = {
      ...toUiClass(savedClass, [], accounts),
      students: schoolClass.students,
    };
    setClasses((currentClasses) =>
      currentClasses.map((currentClass) =>
        currentClass.id === updatedClass.id ? updatedClass : currentClass,
      ),
    );
  }

  function closeScheduleDialog() {
    if (isSavingSchedule) return;
    setIsScheduleModalOpen(false);
    setScheduleError("");
    setEditingScheduleId(null);
  }

  function updateScheduleForm(event) {
    const { name, value } = event.target;
    setScheduleForm((currentForm) => ({
      ...currentForm,
      [name]: value,
      ...(name === "subjectId" ? { teacherId: "" } : {}),
    }));
  }

  async function saveScheduleEntry(event) {
    event.preventDefault();
    setScheduleError("");
    if (!selectedClass) return;

    const subject = subjects.find(
      (item) =>
        item.id === scheduleForm.subjectId &&
        getScheduleSubjects(selectedClass).some(
          (available) => available.id === item.id,
        ),
    );
    const teacher = teachers.find(
      (item) => item.uid === scheduleForm.teacherId,
    );
    const teacherIsAssigned = subject?.teacher_ids?.includes(
      scheduleForm.teacherId,
    );
    const currentEntry = (selectedClass.schedule ?? []).find(
      (entry) => entry.id === editingScheduleId,
    );
    const keepsExistingTeacher =
      currentEntry?.subjectId === scheduleForm.subjectId &&
      currentEntry?.teacherId === scheduleForm.teacherId;

    if (!subject || !teacherIsAssigned || (!teacher && !keepsExistingTeacher)) {
      setScheduleError(
        "Choose a subject and one of its assigned teacher accounts.",
      );
      return;
    }
    if (teacher?.disabled && !keepsExistingTeacher) {
      setScheduleError("A disabled teacher cannot be assigned to a schedule.");
      return;
    }
    if (!scheduleForm.startTime || !scheduleForm.endTime ||
      scheduleForm.startTime >= scheduleForm.endTime) {
      setScheduleError("End time must be later than start time.");
      return;
    }

    const hasTimeConflict = (selectedClass.schedule ?? []).some(
      (entry) =>
        entry.id !== editingScheduleId &&
        entry.day === scheduleForm.day &&
        scheduleForm.startTime < entry.endTime &&
        scheduleForm.endTime > entry.startTime,
    );
    if (hasTimeConflict) {
      setScheduleError("This schedule overlaps another entry on the same day.");
      return;
    }

    const entry = {
      id: editingScheduleId ?? `schedule-${Date.now()}`,
      ...scheduleForm,
    };
    const updatedSchedule = editingScheduleId
      ? (selectedClass.schedule ?? []).map((currentEntry) =>
          currentEntry.id === editingScheduleId ? entry : currentEntry,
        )
      : [...(selectedClass.schedule ?? []), entry];
    setIsSavingSchedule(true);
    try {
      await persistSchedule(selectedClass, updatedSchedule);
      setPageMessage(
        editingScheduleId
          ? "Schedule updated. Section assignments remain managed in Subjects."
          : "Schedule saved. Its teacher was assigned to this section.",
      );
      setIsScheduleModalOpen(false);
      setEditingScheduleId(null);
      setScheduleError("");
    } catch (error) {
      console.error("Could not save class schedule:", error);
      setScheduleError(error.message || "Unable to save the class schedule.");
    } finally {
      setIsSavingSchedule(false);
    }
  }

  async function deleteScheduleEntry(entryId) {
    if (!selectedClass || isSavingSchedule) return;
    setIsSavingSchedule(true);
    setPageError("");
    try {
      await persistSchedule(
        selectedClass,
        selectedClass.schedule.filter((entry) => entry.id !== entryId),
      );
      setPageMessage(
        "Schedule removed. The section assignment remains active until deactivated in Subjects.",
      );
    } catch (error) {
      console.error("Could not delete class schedule:", error);
      setPageError(error.message || "Unable to remove the class schedule.");
    } finally {
      setIsSavingSchedule(false);
    }
  }

  async function retryScheduleAssignmentSync() {
    if (!selectedClass || isSavingSchedule) return;
    setIsSavingSchedule(true);
    setPageError("");
    try {
      await persistSchedule(selectedClass, selectedClass.schedule);
      setPageMessage("Schedule and teacher assignments synchronized.");
    } catch (error) {
      console.error("Could not retry teacher assignment synchronization:", error);
      setPageError(error.message || "Unable to synchronize teacher assignments.");
    } finally {
      setIsSavingSchedule(false);
    }
  }

  async function deleteSelectedSection() {
    if (!deletingClass || isDeactivatingClass) return;
    setPageError("");
    setIsDeactivatingClass(true);
    try {
      await requestJson(
        auth.currentUser,
        `${CLASSES_ENDPOINT}/${encodeURIComponent(deletingClass.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "inactive" }),
        },
      );
      await loadClasses(auth.currentUser, accounts);
      setDeletingClass(null);
      setPageMessage("Class deactivated.");
      setPageMessageType("success");
    } catch (error) {
      console.error("Could not deactivate class:", error);
      setPageError(error.message || "Unable to deactivate this class.");
    } finally {
      setIsDeactivatingClass(false);
    }
  }

  async function activateClass(schoolClass) {
    try {
      await requestJson(
        auth.currentUser,
        `${CLASSES_ENDPOINT}/${encodeURIComponent(schoolClass.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "active" }),
        },
      );
      await loadClasses(auth.currentUser, accounts);
      setSelectedClassId(schoolClass.id);
      setPageMessage("Class activated.");
      setPageMessageType("success");
    } catch (error) {
      console.error("Could not activate class:", error);
      setPageError(error.message || "Unable to activate this class.");
    }
  }

  function handleClassStatusAction(schoolClass, event) {
    const trigger =
      event.currentTarget.closest(".class-overflow")?.querySelector(
        ".class-overflow-toggle",
      ) ?? event.currentTarget;
    setOpenMenuId("");
    if (schoolClass.status === "Active") {
      dialogTriggerRef.current = trigger;
      setSelectedClassId(schoolClass.id);
      setDeletingClass(schoolClass);
    } else {
      trigger.focus();
      activateClass(schoolClass);
    }
  }

  function renderSortHeader(label, column) {
    const active = sortBy === column;
    const ariaSort = active
      ? sortDirection === "asc"
        ? "ascending"
        : "descending"
      : "none";
    return (
      <th scope="col" aria-sort={ariaSort}>
        <button
          type="button"
          className="class-sort-button"
          onClick={() => handleSort(column)}
        >
          {label}
          <span aria-hidden="true">
            {active ? (sortDirection === "asc" ? "↑" : "↓") : ""}
          </span>
        </button>
      </th>
    );
  }

  const pageNumbers = (() => {
    if (pageCount <= 7) {
      return Array.from({ length: pageCount }, (_, index) => index + 1);
    }
    if (currentPage <= 4) return [1, 2, 3, 4, 5, "...", pageCount];
    if (currentPage >= pageCount - 3) {
      return [
        1,
        "...",
        pageCount - 4,
        pageCount - 3,
        pageCount - 2,
        pageCount - 1,
        pageCount,
      ];
    }
    return [
      1,
      "...",
      currentPage - 1,
      currentPage,
      currentPage + 1,
      "...",
      pageCount,
    ];
  })();
  const deletingClassAssignmentCount = deletingClass
    ? assignments.filter(
        (assignment) =>
          assignment.class_id === deletingClass.id &&
          assignment.status === "active",
      ).length
    : 0;
  const canConfirmAssignmentCount =
    !assignmentsLoading && !assignmentsError;

  return (
    <PortalLayout
      role="admin"
      pageClassName="page-admin-classes"
      title="Classes"
      description="Manage sections, advisers, and enrolled students."
      headerAction={
        <button
          type="button"
          className="primary-button"
          ref={dialogTriggerRef}
          onClick={openCreateDialog}
        >
          + Create Class
        </button>
      }
    >
      <div className="classes-page-content">
        {pageError && (
          <p className="form-message error classes-page-message" role="alert">
            {pageError}{" "}
            {assignmentSyncClassId === selectedClass?.id && (
              <button
                type="button"
                className="classes-retry-button"
                disabled={isSavingSchedule}
                onClick={retryScheduleAssignmentSync}
              >
                Retry assignment sync
              </button>
            )}
          </p>
        )}
        {classesError && (
          <p className="form-message error classes-teacher-error" role="alert">
            {classesError}
            <button
              type="button"
              className="classes-retry-button"
              onClick={() => {
                if (auth.currentUser) {
                  loadClasses(auth.currentUser, accountsRef.current);
                }
              }}
            >
              Retry classes
            </button>
          </p>
        )}
        {teachersError && (
          <p className="form-message error classes-teacher-error" role="alert">
            {teachersError}
            <button
              type="button"
              className="classes-retry-button"
              onClick={() => {
                if (auth.currentUser) loadTeachers(auth.currentUser);
              }}
            >
              Retry
            </button>
          </p>
        )}
        {subjectsError && (
          <p className="form-message error classes-teacher-error" role="alert">
            {subjectsError}
            <button
              type="button"
              className="classes-retry-button"
              onClick={() => {
                if (auth.currentUser) loadSubjects(auth.currentUser);
              }}
            >
              Retry subjects
            </button>
          </p>
        )}
        {pageMessage && (
          <div
            className={`classes-toast ${pageMessageType}`}
            role={pageMessageType === "error" ? "alert" : "status"}
            aria-live={pageMessageType === "error" ? "assertive" : "polite"}
          >
            <span>{pageMessage}</span>
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setPageMessage("")}
            >
              ×
            </button>
          </div>
        )}

        <div className="classes-toolbar">
          <label className="classes-search">
            <span>Search</span>
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search by section or adviser"
            />
          </label>
          <label>
            <span>School Year</span>
            <select
              value={schoolYearFilter}
              onChange={(event) => setSchoolYearFilter(event.target.value)}
            >
              <option value="">All School Years</option>
              {schoolYearOptions.map((schoolYear) => (
                <option key={schoolYear} value={schoolYear}>
                  {schoolYear}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Grade Level</span>
            <select
              value={gradeFilter}
              onChange={(event) => setGradeFilter(event.target.value)}
            >
              <option value="">All Grades</option>
              {classGrades.map((grade) => (
                <option key={grade} value={grade}>
                  {grade}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Status</span>
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </label>
          {hasActiveFilters && (
            <button
              type="button"
              className="classes-clear-filters"
              onClick={clearFilters}
            >
              Clear filters
            </button>
          )}
        </div>

        <div className="classes-workspace">
          <section className="classes-panel" aria-labelledby="classes-list-title">
            <div className="section-header classes-panel-header">
              <h3 id="classes-list-title">Class List</h3>
              <span>
                {filteredClasses.length === 0
                  ? "No classes"
                  : filteredClasses.length === 1
                    ? "1 class"
                    : totalPageCount > 1
                      ? `Showing ${firstVisibleClass}-${lastVisibleClass} of ${filteredClasses.length} classes`
                      : `${filteredClasses.length} classes`}
              </span>
            </div>

            {classesLoading && classes.length === 0 ? (
              <div className="classes-skeleton" aria-label="Loading classes">
                {Array.from({ length: 4 }, (_, index) => (
                  <div className="classes-skeleton-row" key={index}>
                    {Array.from({ length: 7 }, (_, cell) => (
                      <span key={cell} />
                    ))}
                  </div>
                ))}
              </div>
            ) : classesError && classes.length === 0 ? (
              <div className="empty-state classes-empty-state">
                <div>
                  <p>Could not load classes.</p>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      if (auth.currentUser) loadClasses(auth.currentUser, accounts);
                    }}
                  >
                    Try again
                  </button>
                </div>
              </div>
            ) : filteredClasses.length === 0 ? (
              <div className="empty-state classes-empty-state">
                {classes.length === 0 ? (
                  <div className="classes-first-empty">
                    <span aria-hidden="true">▧</span>
                    <p>No classes yet.</p>
                    <p>Create your first class to get started.</p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={openCreateDialog}
                    >
                      + Create Class
                    </button>
                  </div>
                ) : (
                  <div>
                    <p>No classes match your filters.</p>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={clearFilters}
                    >
                      Clear filters
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="classes-table-wrap">
                <table className="classes-table">
                  <thead>
                    <tr>
                      {renderSortHeader("Grade Level", "grade")}
                      {renderSortHeader("Section", "section")}
                      {renderSortHeader("School Year", "schoolYear")}
                      <th scope="col">Adviser</th>
                      {renderSortHeader("Students", "students")}
                      {renderSortHeader("Status", "status")}
                      <th scope="col" className="classes-actions-heading">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleClasses.map((schoolClass) => (
                      <tr
                        key={schoolClass.id}
                        tabIndex={0}
                        aria-selected={selectedClassId === schoolClass.id}
                        className={[
                          selectedClassId === schoolClass.id ? "selected" : "",
                          schoolClass.status === "Inactive" ? "inactive-row" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => setSelectedClassId(schoolClass.id)}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelectedClassId(schoolClass.id);
                          }
                        }}
                      >
                        <td>{schoolClass.gradeLevel}</td>
                        <td>
                          <strong className="class-section-name">
                            {schoolClass.section}
                          </strong>
                        </td>
                        <td>{schoolClass.schoolYear}</td>
                        <td className="class-adviser-cell">
                          {schoolClass.teacherId ? (
                            <span
                              className="class-adviser-name"
                              title={getTeacherName(schoolClass.teacherId)}
                            >
                              {getTeacherName(schoolClass.teacherId)}
                            </span>
                          ) : (
                            <span className="class-unassigned-badge">
                              No adviser
                            </span>
                          )}
                        </td>
                        <td
                          className={
                            schoolClass.capacity !== null &&
                            schoolClass.students.length >= schoolClass.capacity
                              ? "class-students-at-capacity"
                              : ""
                          }
                        >
                          {schoolClass.capacity
                            ? `${schoolClass.students.length} / ${schoolClass.capacity}`
                            : schoolClass.students.length}
                        </td>
                        <td>
                          <span
                            className={`class-status ${schoolClass.status.toLowerCase()}`}
                          >
                            {schoolClass.status}
                          </span>
                        </td>
                        <td className="class-actions-cell">
                          <div className="class-row-actions">
                            <button
                              type="button"
                              className="class-edit-button"
                              onClick={(event) => {
                                event.stopPropagation();
                                openEditDialog(schoolClass, event);
                              }}
                            >
                              Edit
                            </button>
                            <div
                              className="class-overflow"
                              ref={
                                openMenuId === schoolClass.id
                                  ? overflowMenuRef
                                  : null
                              }
                            >
                              <button
                                type="button"
                                className="class-overflow-toggle"
                                ref={
                                  openMenuId === schoolClass.id
                                    ? overflowToggleRef
                                    : null
                                }
                                aria-label={`More actions for ${schoolClass.gradeLevel} Section ${schoolClass.section}`}
                                aria-haspopup="menu"
                                aria-expanded={openMenuId === schoolClass.id}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setOpenMenuId((openId) =>
                                    openId === schoolClass.id
                                      ? ""
                                      : schoolClass.id,
                                  );
                                }}
                              >
                                ⋯
                              </button>
                              {openMenuId === schoolClass.id && (
                                <div
                                  className="class-overflow-menu"
                                  role="menu"
                                  aria-label={`Actions for ${schoolClass.gradeLevel} Section ${schoolClass.section}`}
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className={
                                      schoolClass.status === "Active"
                                        ? "class-menu-danger"
                                        : ""
                                    }
                                    autoFocus
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      handleClassStatusAction(schoolClass, event);
                                    }}
                                  >
                                    {schoolClass.status === "Active"
                                      ? "Deactivate"
                                      : "Activate"}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {totalPageCount > 1 && !classesLoading && !classesError && (
              <nav className="classes-pagination" aria-label="Class list pages">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                >
                  Previous
                </button>
                <div className="classes-page-numbers">
                  {pageNumbers.map((page, index) =>
                    page === "..." ? (
                      <span
                        className="classes-page-ellipsis"
                        key={`ellipsis-${index}`}
                      >
                        …
                      </span>
                    ) : (
                      <button
                        type="button"
                        key={page}
                        className={`classes-page-number${currentPage === page ? " active" : ""}`}
                        aria-current={currentPage === page ? "page" : undefined}
                        onClick={() => setCurrentPage(page)}
                      >
                        {page}
                      </button>
                    ),
                  )}
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() =>
                    setCurrentPage((page) => Math.min(pageCount, page + 1))
                  }
                  disabled={currentPage === pageCount}
                >
                  Next
                </button>
              </nav>
            )}
          </section>

          <section
            className="classes-panel class-details"
            aria-labelledby="class-details-title"
          >
            <div className="section-header classes-panel-header class-details-sticky-header">
              <h3 id="class-details-title">Class Details</h3>
            </div>
            {selectedClass ? (
              <div className="class-details-content">
                <div className="class-details-title-row">
                  <div>
                    <h4>
                      {selectedClass.gradeLevel} - {selectedClass.section}
                    </h4>
                    <p>School Year {selectedClass.schoolYear}</p>
                  </div>
                  <div className="class-details-actions">
                    <span
                      className={`class-status ${selectedClass.status.toLowerCase()}`}
                    >
                      {selectedClass.status}
                    </span>
                    <button
                      type="button"
                      className="class-edit-button"
                      onClick={(event) => openEditDialog(selectedClass, event)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={`class-detail-status-button${selectedClass.status === "Inactive" ? " activate" : " deactivate"}`}
                      onClick={(event) =>
                        handleClassStatusAction(selectedClass, event)
                      }
                    >
                      {selectedClass.status === "Active"
                        ? "Deactivate"
                        : "Activate"}
                    </button>
                  </div>
                </div>

                <section className="class-detail-section">
                  <h4>Overview</h4>
                  <dl className="class-summary">
                    <div>
                      <dt>Adviser</dt>
                      <dd>
                        {selectedClass.teacherId ? (
                          <a
                            href={`/admin/teachers?teacher=${encodeURIComponent(selectedClass.teacherId)}`}
                          >
                            {getTeacherName(selectedClass.teacherId)}
                          </a>
                        ) : (
                          <div className="class-unassigned-details">
                            <span className="class-unassigned-badge">
                              No adviser assigned
                            </span>
                            <button
                              type="button"
                              className="class-inline-action"
                              onClick={(event) =>
                                openEditDialog(selectedClass, event, "teacherId")
                              }
                            >
                              Assign adviser
                            </button>
                          </div>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Capacity</dt>
                      <dd>
                        {selectedClass.capacity ? (
                          <>
                            <span>
                              {selectedClass.students.length} of{" "}
                              {selectedClass.capacity} seats used
                            </span>
                            <div
                              className="class-capacity-track"
                              role="progressbar"
                              aria-label="Class capacity"
                              aria-valuemin="0"
                              aria-valuemax={selectedClass.capacity}
                              aria-valuenow={Math.min(
                                selectedClass.students.length,
                                selectedClass.capacity,
                              )}
                            >
                              <span
                                className={[
                                  "class-capacity-fill",
                                  selectedClass.students.length >=
                                  selectedClass.capacity
                                    ? "full"
                                    : selectedClass.students.length /
                                          selectedClass.capacity >=
                                        0.9
                                      ? "near-full"
                                      : "",
                                ]
                                  .filter(Boolean)
                                  .join(" ")}
                                style={{
                                  width: `${Math.min(
                                    100,
                                    (selectedClass.students.length /
                                      selectedClass.capacity) *
                                      100,
                                  )}%`,
                                }}
                              />
                            </div>
                          </>
                        ) : (
                          "No capacity limit"
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{formatClassDate(selectedClass.createdAt)}</dd>
                    </div>
                    <div>
                      <dt>Last updated</dt>
                      <dd>{formatClassDate(selectedClass.updatedAt)}</dd>
                    </div>
                  </dl>
                </section>

                <section className="class-detail-section">
                  <div className="class-detail-heading">
                    <h4>Subjects and Teachers</h4>
                    <span
                      className={
                        coveredSubjectCount < selectedSubjects.length
                          ? "class-coverage-warning"
                          : ""
                      }
                    >
                      {coveredSubjectCount} of {selectedSubjects.length} subjects
                      have teachers
                    </span>
                  </div>
                  {assignmentsLoading ? (
                    <p className="class-schedule-empty">
                      Loading teaching assignments...
                    </p>
                  ) : assignmentsError ? (
                    <p className="class-schedule-empty">
                      Teacher assignments are not available yet.
                      <button
                        type="button"
                        className="classes-retry-button"
                        onClick={() => {
                          if (auth.currentUser) {
                            loadAssignments(auth.currentUser);
                          }
                        }}
                      >
                        Retry assignments
                      </button>
                    </p>
                  ) : selectedSubjects.length ? (
                    <ul className="class-subject-list">
                      {selectedSubjects.map((subject) => {
                        const assignmentUrl = new URLSearchParams({
                          grade: selectedClass.gradeLevel,
                          class: selectedClass.id,
                          subject: subject.id,
                        });
                        return (
                          <li key={subject.id}>
                            <div className="class-subject-name">
                              <strong>{subject.name}</strong>
                              <span>{subject.code}</span>
                            </div>
                            {subject.assignedTeachers.length ? (
                              <span className="class-assigned-teacher">
                                {subject.assignedTeachers.join(", ")}
                              </span>
                            ) : (
                              <div className="class-unassigned-details">
                                <span className="class-unassigned-badge">
                                  Unassigned
                                </span>
                                <a
                                  className="class-inline-action"
                                  href={`/admin/teachers?${assignmentUrl.toString()}`}
                                >
                                  Assign
                                </a>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="class-schedule-empty">
                      No active subjects are offered for this grade.
                    </p>
                  )}
                </section>

                <section className="class-detail-section">
                  <div className="class-detail-heading">
                    <h4>Students ({selectedClass.students.length})</h4>
                    <button
                      type="button"
                      className="secondary-button class-view-students"
                      onClick={() => openStudents(selectedClass)}
                    >
                      Manage students
                    </button>
                  </div>
                  {selectedClass.students.length ? (
                    <>
                      <ul className="class-student-list">
                        {(expandedStudentsClassId === selectedClass.id
                          ? selectedClass.students
                          : selectedClass.students.slice(0, 10)
                        )
                          .map((student) => (
                            <li key={student.uid}>
                              <span>{student.name}</span>
                              <span>{student.id}</span>
                            </li>
                          ))}
                      </ul>
                      {selectedClass.students.length > 10 && (
                        <button
                          type="button"
                          className="class-inline-action"
                          onClick={() =>
                            setExpandedStudentsClassId((current) =>
                              current === selectedClass.id ? "" : selectedClass.id,
                            )
                          }
                        >
                          {expandedStudentsClassId === selectedClass.id
                            ? "Show fewer"
                            : `View all (${selectedClass.students.length})`}
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="class-students-empty">
                      No students enrolled yet.
                    </p>
                  )}
                </section>

                <section className="class-detail-section">
                  <div className="class-schedule-heading">
                    <h4>Schedule</h4>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => openScheduleDialog(selectedClass)}
                      disabled={
                        subjectsLoading ||
                        teachersLoading ||
                        Boolean(subjectsError || teachersError) ||
                        selectedClass.status !== "Active"
                      }
                    >
                      Add Schedule
                    </button>
                  </div>
                  {subjectsLoading ? (
                    <p className="class-schedule-empty">Loading subjects...</p>
                  ) : (selectedClass.schedule ?? []).length ? (
                    <div className="class-schedule-list">
                      {weekdays.map((day) => {
                        const entries = (selectedClass.schedule ?? [])
                          .filter((entry) => entry.day === day)
                          .sort((first, second) =>
                            first.startTime.localeCompare(second.startTime),
                          );
                        if (!entries.length) return null;
                        return (
                          <div className="class-schedule-day" key={day}>
                            <h5>{day}</h5>
                            {entries.map((entry) => {
                              const subject = subjects.find(
                                (item) => item.id === entry.subjectId,
                              );
                              return (
                                <div
                                  className="class-schedule-entry"
                                  key={entry.id}
                                >
                                  <div>
                                    <strong>
                                      {entry.startTime} - {entry.endTime}
                                    </strong>
                                    <span>
                                      {subject?.name ?? "Unavailable subject"}
                                    </span>
                                    <span>{getTeacherName(entry.teacherId)}</span>
                                  </div>
                                  <div className="class-schedule-actions">
                                    <button
                                      type="button"
                                      className="class-edit-button"
                                      disabled={isSavingSchedule}
                                      onClick={() =>
                                        openScheduleDialog(selectedClass, entry)
                                      }
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      className="class-edit-button class-delete-button"
                                      disabled={
                                        isSavingSchedule ||
                                        selectedClass.status !== "Active"
                                      }
                                      onClick={() =>
                                        deleteScheduleEntry(entry.id)
                                      }
                                    >
                                      Delete
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="class-schedule-empty">
                      No schedule entries for this section.
                    </p>
                  )}
                </section>
              </div>
            ) : (
              <div className="empty-state classes-empty-state">
                <p>Select a class to see its details.</p>
              </div>
            )}
          </section>
        </div>

      <ClassStudentsDialog
        studentsClass={studentsClass}
        visibleStudents={visibleStudents}
        availableStudents={availableStudents}
        accountsLoading={accountsLoading}
        accountsError={accountsError}
        isAssigningStudents={isAssigningStudents}
        studentSearch={studentSearch}
        onStudentSearchChange={(event) => setStudentSearch(event.target.value)}
        onClose={() => setStudentsClassId("")}
        onCsvFile={handleCsvFile}
        onRemoveStudent={removeStudent}
        onAssignStudents={assignStudents}
        onRetryAccounts={() => {
          if (auth.currentUser) loadTeachers(auth.currentUser);
        }}
        studentMutationUid={studentMutationUid}
        csvPreview={csvPreview}
        csvErrors={csvErrors}
        onCloseCsvPreview={() => {
          setCsvPreview(null);
          setCsvErrors([]);
        }}
        onImportCsv={importCsvStudents}
      />

      {isScheduleModalOpen && (
        <ClassScheduleDialog
          selectedClass={selectedClass}
          editingScheduleId={editingScheduleId}
          isSaving={isSavingSchedule}
          scheduleError={scheduleError}
          scheduleForm={scheduleForm}
          weekdays={weekdays}
          teachers={teachers}
          subjects={subjects}
          onClose={closeScheduleDialog}
          onSave={saveScheduleEntry}
          onFormChange={updateScheduleForm}
          getScheduleSubjects={getScheduleSubjects}
          getTeacherName={getTeacherName}
        />
      )}

      {deletingClass && (
        <div
          className="modal-overlay active"
          onClick={(event) => {
            if (event.target === event.currentTarget) setDeletingClass(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDeletingClass(null);
            if (event.key !== "Tab") return;
            const buttons = event.currentTarget.querySelectorAll(
              "button:not([disabled])",
            );
            if (!buttons.length) return;
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          <section
            className="modal class-delete-confirmation"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-class-title"
            aria-describedby="delete-class-description"
          >
            <div className="modal-header">
              <div>
                <h3 id="delete-class-title">
                  Deactivate {deletingClass.gradeLevel} -{" "}
                  {deletingClass.section}?
                </h3>
                <p id="delete-class-description">
                  {deletingClass.students.length ||
                  (canConfirmAssignmentCount &&
                    deletingClassAssignmentCount) ? (
                    <>
                      This class has {deletingClass.students.length} enrolled
                      student{deletingClass.students.length === 1 ? "" : "s"}{" "}
                      and{" "}
                      {canConfirmAssignmentCount
                        ? deletingClassAssignmentCount
                        : "an unknown number of"}{" "}
                      teaching assignment
                      {canConfirmAssignmentCount &&
                      deletingClassAssignmentCount === 1
                        ? ""
                        : "s"}
                      . Deactivating it hides it from active lists but does not
                      delete any records. You can reactivate it later.
                    </>
                  ) : !canConfirmAssignmentCount ? (
                    <>
                      This class has {deletingClass.students.length} enrolled
                      student{deletingClass.students.length === 1 ? "" : "s"}.
                      The number of active teaching assignments could not be
                      confirmed. Deactivating it hides it from active lists but
                      does not delete any records. You can reactivate it later.
                    </>
                  ) : (
                    <>
                      This class has no enrolled students or active teaching
                      assignments. Deactivating it hides it from active lists
                      but does not delete any records. You can reactivate it
                      later.
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="modal-actions class-students-modal-actions">
              <button
                type="button"
                className="secondary-button"
                ref={confirmationCancelRef}
                autoFocus
                disabled={isDeactivatingClass}
                onClick={() => setDeletingClass(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-button class-danger-button"
                disabled={isDeactivatingClass}
                onClick={deleteSelectedSection}
              >
                {isDeactivatingClass ? "Deactivating..." : "Deactivate"}
              </button>
            </div>
          </section>
        </div>
      )}

      <ClassFormDialog
        isOpen={isModalOpen}
        isSaving={isSavingClass}
        editingClassId={editingClassId}
        form={form}
        formError={formError}
        formFieldErrors={formFieldErrors}
        focusField={focusField}
        classGrades={classGrades}
        schoolYearOptions={schoolYearOptions}
        teachers={teachers}
        classes={classes}
        teachersLoading={teachersLoading}
        teachersError={teachersError}
        onClose={closeDialog}
        onFormChange={updateForm}
        onSubmit={handleSaveClass}
      />
      </div>
    </PortalLayout>
  );
}
