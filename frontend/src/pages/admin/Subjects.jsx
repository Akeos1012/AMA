import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import SubjectFormDialog from "./subjects/SubjectFormDialog.jsx";
import "./Subjects.css";

const SUBJECTS_ENDPOINT = "/api/admin/subjects";
const TEACHERS_ENDPOINT = "/api/admin/users";
const CLASSES_ENDPOINT = "/api/admin/classes";
const ASSIGNMENTS_ENDPOINT = "/api/admin/teacher-assignments";
const gradeLevels = [
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
];
const emptyForm = {
  name: "",
  code: "",
  description: "",
  grade_levels: [],
  status: "active",
  teacher_ids: [],
};

function readPageState() {
  const params = new URLSearchParams(window.location.search);
  const sortBy = ["name", "code", "status"].includes(params.get("sort"))
    ? params.get("sort")
    : "code";
  return {
    search: params.get("q") ?? "",
    grade: gradeLevels.includes(params.get("grade")) ? params.get("grade") : "",
    status: ["active", "inactive"].includes(params.get("status"))
      ? params.get("status")
      : "",
    sortBy,
    sortDirection: params.get("dir") === "desc" ? "desc" : "asc",
    selectedSubjectId: params.get("subject") ?? "",
  };
}

function gradeNumber(grade) {
  const match = /^Grade\s+(\d+)$/i.exec(grade ?? "");
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function formatGradeLevels(grades = []) {
  const sortedGrades = [...new Set(grades)]
    .filter((grade) => gradeNumber(grade) !== Number.MAX_SAFE_INTEGER)
    .sort((first, second) => gradeNumber(first) - gradeNumber(second));
  if (!sortedGrades.length) return "—";

  const numbers = sortedGrades.map(gradeNumber);
  const ranges = [];
  let start = numbers[0];
  let end = numbers[0];
  for (const number of numbers.slice(1)) {
    if (number === end + 1) {
      end = number;
    } else {
      ranges.push([start, end]);
      start = number;
      end = number;
    }
  }
  ranges.push([start, end]);
  if (numbers.length === 1) return `Grade ${numbers[0]}`;
  return `Grades ${ranges
    .map(([rangeStart, rangeEnd]) =>
      rangeStart === rangeEnd ? rangeStart : `${rangeStart}-${rangeEnd}`,
    )
    .join(", ")}`;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

async function readApiResponse(response) {
  let body = {};
  try {
    body = await response.json();
  } catch {
    // Use the HTTP status message when the response has no JSON body.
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

export default function Subjects() {
  const initialPageState = readPageState();
  const [subjects, setSubjects] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [classes, setClasses] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [searchInput, setSearchInput] = useState(initialPageState.search);
  const [searchTerm, setSearchTerm] = useState(initialPageState.search);
  const [gradeFilter, setGradeFilter] = useState(initialPageState.grade);
  const [statusFilter, setStatusFilter] = useState(initialPageState.status);
  const [sortBy, setSortBy] = useState(initialPageState.sortBy);
  const [sortDirection, setSortDirection] = useState(
    initialPageState.sortDirection,
  );
  const [selectedSubjectId, setSelectedSubjectId] = useState(
    initialPageState.selectedSubjectId,
  );
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSubjectId, setEditingSubjectId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isChangingStatus, setIsChangingStatus] = useState("");
  const [confirmingSubject, setConfirmingSubject] = useState(null);
  const [pageMessage, setPageMessage] = useState("");
  const [pageMessageType, setPageMessageType] = useState("success");
  const loadRequestId = useRef(0);

  const loadData = useCallback(async (user) => {
    const requestId = ++loadRequestId.current;
    setIsLoading(true);
    setLoadError("");

    try {
      const responses = await Promise.all([
        authenticatedFetch(user, SUBJECTS_ENDPOINT),
        authenticatedFetch(user, TEACHERS_ENDPOINT),
        authenticatedFetch(user, CLASSES_ENDPOINT),
        authenticatedFetch(user, ASSIGNMENTS_ENDPOINT),
      ]);
      const [subjectData, userData, classData, assignmentData] =
        await Promise.all(responses.map(readApiResponse));

      if (
        !Array.isArray(subjectData) ||
        !Array.isArray(userData) ||
        !Array.isArray(classData) ||
        !Array.isArray(assignmentData)
      ) {
        throw new Error("The server returned unexpected subject assignment data.");
      }

      if (requestId !== loadRequestId.current) return;
      setSubjects(subjectData);
      setTeachers(
        userData
          .filter((userRecord) => userRecord.role === "teacher")
          .map((teacher) => ({
            id: teacher.uid,
            name: teacher.display_name || teacher.email || "Unnamed teacher",
            active: !teacher.disabled && teacher.profile_status === "active",
          }))
          .sort((first, second) => first.name.localeCompare(second.name)),
      );
      setClasses(classData);
      setAssignments(assignmentData);
    } catch (error) {
      console.error("Could not load admin subjects:", error);
      if (requestId === loadRequestId.current) {
        setLoadError(error.message || "Unable to load subjects and assignments.");
      }
    } finally {
      if (requestId === loadRequestId.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }

        try {
          const tokenResult = await getIdTokenResult(user, true);
          if (tokenResult.claims.role !== "admin") {
            window.location.replace("/login?notice=unconfigured");
            return;
          }
          if (isMounted) {
            await loadData(user);
          }
        } catch (error) {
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
      isMounted = false;
      unsubscribe();
    };
  }, [loadData]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setSearchTerm(searchInput);
    }, 300);
    return () => window.clearTimeout(timeoutId);
  }, [searchInput]);

  useEffect(() => {
    function restorePageState() {
      const state = readPageState();
      setSearchInput(state.search);
      setSearchTerm(state.search);
      setGradeFilter(state.grade);
      setStatusFilter(state.status);
      setSortBy(state.sortBy);
      setSortDirection(state.sortDirection);
      setSelectedSubjectId(state.selectedSubjectId);
    }
    window.addEventListener("popstate", restorePageState);
    return () => window.removeEventListener("popstate", restorePageState);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const values = {
      q: searchInput,
      grade: gradeFilter,
      status: statusFilter,
      sort: sortBy === "code" ? "" : sortBy,
      dir: sortDirection === "asc" ? "" : sortDirection,
      subject: selectedSubjectId,
    };
    Object.entries(values).forEach(([key, value]) => {
      if (value) params.set(key, value);
      else params.delete(key);
    });
    const query = params.toString();
    const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", nextUrl);
  }, [
    gradeFilter,
    searchInput,
    selectedSubjectId,
    sortBy,
    sortDirection,
    statusFilter,
  ]);

  const filteredSubjects = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase();
    const filtered = subjects.filter((subject) => {
      const matchesSearch =
        (subject.name ?? "").toLowerCase().includes(normalizedSearch) ||
        (subject.code ?? "").toLowerCase().includes(normalizedSearch);
      const matchesGrade =
        !gradeFilter || (subject.grade_levels ?? []).includes(gradeFilter);
      const matchesStatus = !statusFilter || subject.status === statusFilter;
      return matchesSearch && matchesGrade && matchesStatus;
    });

    return filtered.sort((first, second) => {
      const firstValue = String(first[sortBy] ?? "").toLowerCase();
      const secondValue = String(second[sortBy] ?? "").toLowerCase();
      const comparison = firstValue.localeCompare(secondValue, undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return (sortDirection === "asc" ? comparison : -comparison) ||
        String(first.name ?? "").localeCompare(String(second.name ?? ""));
    });
  }, [
    gradeFilter,
    searchTerm,
    sortBy,
    sortDirection,
    statusFilter,
    subjects,
  ]);

  const selectedSubject =
    subjects.find((subject) => subject.id === selectedSubjectId) ?? null;
  const selectedAssignments = useMemo(() => {
    if (!selectedSubject) return [];
    const classesById = new Map(classes.map((schoolClass) => [schoolClass.id, schoolClass]));
    const teachersById = new Map(teachers.map((teacher) => [teacher.id, teacher]));
    const uniqueAssignments = new Map();
    assignments
      .filter(
        (assignment) =>
          assignment.subject_id === selectedSubject.id &&
          assignment.status === "active",
      )
      .forEach((assignment) => {
        const schoolClass = classesById.get(assignment.class_id);
        if (!schoolClass || schoolClass.status !== "active") return;
        const key = `${schoolClass.id}:${assignment.teacher_uid}`;
        if (uniqueAssignments.has(key)) return;
        uniqueAssignments.set(key, {
          schoolClass,
          teacher:
            teachersById.get(assignment.teacher_uid)?.name ??
            "Unlisted teacher",
        });
      });
    return [...uniqueAssignments.values()].sort(
      (first, second) =>
        gradeNumber(first.schoolClass.grade_level) -
          gradeNumber(second.schoolClass.grade_level) ||
        first.schoolClass.section.localeCompare(second.schoolClass.section) ||
        first.teacher.localeCompare(second.teacher),
    );
  }, [assignments, classes, selectedSubject, teachers]);
  const sectionCount = new Set(
    selectedAssignments.map(({ schoolClass }) => schoolClass.id),
  ).size;
  const selectableTeachers = [
    ...teachers.filter(
      (teacher) => teacher.active || form.teacher_ids.includes(teacher.id),
    ),
    ...form.teacher_ids
      .filter((teacherId) => !teachers.some((teacher) => teacher.id === teacherId))
      .map((teacherId) => ({
        id: teacherId,
        name: "Unlisted teacher",
        active: false,
      })),
  ];
  const hasActiveFilters = Boolean(searchInput.trim() || gradeFilter || statusFilter);

  function clearFilters() {
    setSearchInput("");
    setSearchTerm("");
    setGradeFilter("");
    setStatusFilter("");
  }

  function handleSort(column) {
    if (sortBy === column) {
      setSortDirection((direction) => (direction === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(column);
      setSortDirection("asc");
    }
  }

  function openCreateDialog() {
    setEditingSubjectId(null);
    setForm(emptyForm);
    setFormError("");
    setPageMessage("");
    setIsModalOpen(true);
  }

  function openEditDialog(subject) {
    setEditingSubjectId(subject.id);
    setForm({
      name: subject.name ?? "",
      code: subject.code ?? "",
      description: subject.description ?? "",
      grade_levels: [...(subject.grade_levels ?? [])].sort(
        (first, second) => gradeNumber(first) - gradeNumber(second),
      ),
      status: subject.status ?? "active",
      teacher_ids: subject.teacher_ids ?? [],
    });
    setFormError("");
    setPageMessage("");
    setSelectedSubjectId(subject.id);
    setIsModalOpen(true);
  }

  function closeDialog() {
    setIsModalOpen(false);
    setFormError("");
  }

  function updateForm(event) {
    const { name, value } = event.target;
    setForm((currentForm) => ({ ...currentForm, [name]: value }));
  }

  function toggleFormSelection(field, value) {
    setForm((currentForm) => {
      const currentValues = currentForm[field];
      const nextValues = currentValues.includes(value)
        ? currentValues.filter((currentValue) => currentValue !== value)
        : [...currentValues, value];
      return { ...currentForm, [field]: nextValues };
    });
  }

  async function handleSaveSubject(event) {
    event.preventDefault();
    setFormError("");

    if (form.grade_levels.length === 0) {
      setFormError("Select at least one applicable grade level.");
      return;
    }
    setIsSaving(true);
    const user = auth.currentUser;
    if (!user) {
      setFormError("Your session has expired. Sign in again and retry.");
      setIsSaving(false);
      return;
    }

    const subjectFields = {
      name: form.name.trim(),
      code: form.code.trim().toUpperCase(),
      description: form.description.trim(),
      grade_levels: [...form.grade_levels].sort(
        (first, second) => gradeNumber(first) - gradeNumber(second),
      ),
      status: form.status,
    };

    try {
      let savedSubject;
      if (editingSubjectId) {
        const originalSubject = subjects.find(
          (subject) => subject.id === editingSubjectId,
        );
        const previousTeacherIds = originalSubject?.teacher_ids ?? [];
        const addTeacherIds = form.teacher_ids.filter(
          (teacherId) => !previousTeacherIds.includes(teacherId),
        );
        const removeTeacherIds = previousTeacherIds.filter(
          (teacherId) => !form.teacher_ids.includes(teacherId),
        );
        const response = await authenticatedFetch(
          user,
          `${SUBJECTS_ENDPOINT}/${editingSubjectId}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...subjectFields,
              add_teacher_ids: addTeacherIds,
              remove_teacher_ids: removeTeacherIds,
            }),
          },
        );
        savedSubject = await readApiResponse(response);
      } else {
        const response = await authenticatedFetch(user, SUBJECTS_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...subjectFields,
            teacher_ids: form.teacher_ids,
          }),
        });
        savedSubject = await readApiResponse(response);
      }

      await loadData(user);
      setSelectedSubjectId(savedSubject.id);
      setPageMessage(editingSubjectId ? "Subject updated." : "Subject added.");
      setPageMessageType("success");
      closeDialog();
    } catch (error) {
      console.error("Could not save subject:", error);
      setFormError(error.message || "Unable to save the subject.");
    } finally {
      setIsSaving(false);
    }
  }

  async function changeSubjectStatus(subject) {
    const user = auth.currentUser;
    if (!user) {
      setPageMessage("Your session has expired. Sign in again and retry.");
      setPageMessageType("error");
      setConfirmingSubject(null);
      return;
    }

    const nextStatus = subject.status === "active" ? "inactive" : "active";
    setIsChangingStatus(subject.id);
    setPageMessage("");
    try {
      const response = await authenticatedFetch(
        user,
        `${SUBJECTS_ENDPOINT}/${subject.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      await readApiResponse(response);
      await loadData(user);
      setPageMessage(`${subject.name} is now ${nextStatus}.`);
      setPageMessageType("success");
    } catch (error) {
      console.error("Could not change subject status:", error);
      setPageMessage(error.message || "Unable to change the subject status.");
      setPageMessageType("error");
    } finally {
      setIsChangingStatus("");
      setConfirmingSubject(null);
    }
  }

  function handleRowKeyDown(event, subject) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setSelectedSubjectId(subject.id);
    }
  }

  function renderSortHeader(label, column) {
    const active = sortBy === column;
    const direction = active
      ? sortDirection === "asc"
        ? "ascending"
        : "descending"
      : "none";
    return (
      <th scope="col" aria-sort={direction}>
        <button
          type="button"
          className="subject-sort-button"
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

  return (
    <PortalLayout
      role="admin"
      pageClassName="page-admin-subjects"
      title="Subjects"
      description="Manage curriculum and offered grade levels."
      headerAction={
        <button
          type="button"
          className="primary-button"
          onClick={openCreateDialog}
        >
          + Add Subject
        </button>
      }
    >
      {loadError && (
        <p className="form-message error subjects-page-message" role="alert">
          {loadError}
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              if (auth.currentUser) loadData(auth.currentUser);
            }}
          >
            Try again
          </button>
        </p>
      )}
      {pageMessage && (
        <div
          className={`subjects-toast ${pageMessageType}`}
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

      <div className="subjects-toolbar">
        <label className="subjects-search">
          <span>Search</span>
          <input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search by subject name or code."
          />
        </label>
        <label>
          <span>Grade Level</span>
          <select
            value={gradeFilter}
            onChange={(event) => setGradeFilter(event.target.value)}
          >
            <option value="">All Grades</option>
            {gradeLevels.map((grade) => (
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
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        {hasActiveFilters && (
          <button
            type="button"
            className="subjects-clear-link"
            onClick={clearFilters}
          >
            Clear filters
          </button>
        )}
      </div>

      <div className="subjects-workspace">
        <section className="subjects-panel" aria-labelledby="subjects-list-heading">
          <div className="section-header subjects-panel-header">
            <h3 id="subjects-list-heading">Subject List</h3>
            <span>
              {filteredSubjects.length}{" "}
              {filteredSubjects.length === 1 ? "subject" : "subjects"}
            </span>
          </div>
          {isLoading ? (
            <div className="empty-state subjects-empty-state">
              <Spinner inline label="Loading subjects..." />
            </div>
          ) : filteredSubjects.length === 0 ? (
            <div className="empty-state subjects-empty-state">
              {hasActiveFilters ? (
                <div>
                  <p>No subjects match your filters.</p>
                  <button
                    type="button"
                    className="secondary-button subjects-empty-clear"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <p>No subjects yet. Add a subject to get started.</p>
              )}
            </div>
          ) : (
            <div className="subjects-table-wrap">
              <table className="subjects-table">
                <thead>
                  <tr>
                    {renderSortHeader("Subject", "name")}
                    {renderSortHeader("Code", "code")}
                    <th scope="col">Grade Levels</th>
                    {renderSortHeader("Status", "status")}
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSubjects.map((subject) => (
                    <tr
                      key={subject.id}
                      tabIndex={0}
                      onClick={() => setSelectedSubjectId(subject.id)}
                      onKeyDown={(event) => handleRowKeyDown(event, subject)}
                      className={[
                        selectedSubject?.id === subject.id ? "selected" : "",
                        subject.status === "inactive" ? "inactive-row" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      aria-selected={selectedSubject?.id === subject.id}
                    >
                      <td className="subject-cell">
                        <strong>{subject.name}</strong>
                      </td>
                      <td className="subject-code-cell">{subject.code}</td>
                      <td className="subject-grade-cell">
                        {formatGradeLevels(subject.grade_levels)}
                      </td>
                      <td>
                        <span className={`subject-status ${subject.status}`}>
                          {subject.status === "active" ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="subject-actions-cell">
                        <div className="subject-row-actions">
                          <button
                            type="button"
                            className="subject-edit-button"
                            onClick={(event) => {
                              event.stopPropagation();
                              openEditDialog(subject);
                            }}
                          >
                            Edit
                          </button>
                          <details className="subject-overflow">
                            <summary
                              aria-label={`More actions for ${subject.name}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              ⋯
                            </summary>
                            <div className="subject-overflow-menu">
                              <button
                                type="button"
                                disabled={isChangingStatus === subject.id}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  const menu = event.currentTarget.closest("details");
                                  if (menu) menu.open = false;
                                  setConfirmingSubject(subject);
                                }}
                              >
                                {subject.status === "active"
                                  ? "Deactivate"
                                  : "Activate"}
                              </button>
                            </div>
                          </details>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section
          className="subjects-panel subject-details"
          aria-labelledby="subject-details-heading"
        >
          <div className="section-header subjects-panel-header">
            <h3 id="subject-details-heading">Subject Details</h3>
          </div>
          {selectedSubject ? (
            <div className="subject-details-content">
              <div className="subject-details-compact-header">
                <h4>{selectedSubject.name}</h4>
                <div className="subject-details-actions">
                  <button
                    type="button"
                    className="subject-edit-button"
                    onClick={() => openEditDialog(selectedSubject)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={isChangingStatus === selectedSubject.id}
                    onClick={() => setConfirmingSubject(selectedSubject)}
                  >
                    {selectedSubject.status === "active"
                      ? "Deactivate"
                      : "Activate"}
                  </button>
                </div>
              </div>
              <dl className="subject-summary">
                <div>
                  <dt>Description</dt>
                  <dd>{selectedSubject.description || "No description"}</dd>
                </div>
                <div>
                  <dt>Grade Levels</dt>
                  <dd>{formatGradeLevels(selectedSubject.grade_levels)}</dd>
                </div>
                <div>
                  <dt>Sections offering this subject</dt>
                  <dd>{sectionCount}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatDate(selectedSubject.created_at)}</dd>
                </div>
                <div>
                  <dt>Last updated</dt>
                  <dd>{formatDate(selectedSubject.updated_at)}</dd>
                </div>
              </dl>
              <div className="subject-assigned-heading">
                <h4>Assigned teachers</h4>
                <span>{selectedAssignments.length}</span>
              </div>
              {selectedAssignments.length ? (
                <ul className="subject-assignment-list">
                  {selectedAssignments.map(({ schoolClass, teacher }, index) => (
                    <li key={`${schoolClass.id}:${teacher}:${index}`}>
                      <strong>
                        {schoolClass.grade_level} · {schoolClass.section}
                      </strong>
                      <span>{teacher}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="subject-assignment-empty">
                  No teachers are assigned to active sections.
                </p>
              )}
              <a className="subject-teachers-link" href="/admin/teachers">
                Go to the Teachers tab
              </a>
            </div>
          ) : (
            <div className="empty-state subjects-empty-state">
              <p>Select a subject to see details.</p>
            </div>
          )}
        </section>
      </div>

      {confirmingSubject && (
        <div
          className="modal-overlay active subject-confirm-overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setConfirmingSubject(null);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setConfirmingSubject(null);
          }}
        >
          <div
            className="modal subject-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="subject-confirm-title"
            aria-describedby="subject-confirm-description"
          >
            <div className="modal-header">
              <div>
                <h3 id="subject-confirm-title">
                  {confirmingSubject.status === "active"
                    ? "Deactivate subject?"
                    : "Activate subject?"}
                </h3>
              </div>
            </div>
            <div className="subject-confirm-content">
              <p id="subject-confirm-description">
                Are you sure you want to{" "}
                {confirmingSubject.status === "active"
                  ? "deactivate"
                  : "activate"}{" "}
                <strong>{confirmingSubject.name}</strong>?
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  autoFocus
                  onClick={() => setConfirmingSubject(null)}
                  disabled={isChangingStatus === confirmingSubject.id}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => changeSubjectStatus(confirmingSubject)}
                  disabled={isChangingStatus === confirmingSubject.id}
                >
                  {isChangingStatus === confirmingSubject.id
                    ? "Saving..."
                    : confirmingSubject.status === "active"
                      ? "Deactivate"
                      : "Activate"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <SubjectFormDialog
        isOpen={isModalOpen}
        editingSubjectId={editingSubjectId}
        form={form}
        formError={formError}
        isSaving={isSaving}
        selectableTeachers={selectableTeachers}
        gradeLevels={gradeLevels}
        onClose={closeDialog}
        onSubmit={handleSaveSubject}
        onFormChange={updateForm}
        onToggleSelection={toggleFormSelection}
      />
    </PortalLayout>
  );
}
