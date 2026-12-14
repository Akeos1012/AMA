import React, { useEffect, useRef, useState } from "react";

/** Full, searchable student list for one class (My Classes → "View students"). */
export default function ClassStudentsModal({ schoolClass, onClose }) {
  const [query, setQuery] = useState("");
  const closeButtonRef = useRef(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (!schoolClass) return null;

  const students = [...(schoolClass.students ?? [])].sort((left, right) =>
    (left.name || left.uid).localeCompare(right.name || right.uid),
  );
  const term = query.trim().toLowerCase();
  const visible = term
    ? students.filter((student) => (student.name || student.uid).toLowerCase().includes(term))
    : students;
  const title = `${schoolClass.grade_level || "Grade"} - ${schoolClass.section || "Section"}`;

  return (
    <div
      className="modal-overlay active"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="modal class-students-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="class-students-title"
      >
        <div className="modal-header">
          <div>
            <h3 id="class-students-title">Students · {title}</h3>
            <p>
              {students.length} active student{students.length === 1 ? "" : "s"}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="modal-close"
            aria-label="Close student list"
            onClick={onClose}
          >
            &times;
          </button>
        </div>

        {students.length > 0 && (
          <label className="class-students-search">
            <span>Search</span>
            <input
              type="search"
              aria-label="Search students"
              placeholder="Search by name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}

        {students.length === 0 ? (
          <p className="teacher-class-empty">No active students in this class yet.</p>
        ) : visible.length === 0 ? (
          <p className="teacher-class-empty">No students match "{query.trim()}".</p>
        ) : (
          <ol className="class-students-list">
            {visible.map((student) => (
              <li key={student.uid || student.name}>{student.name || student.uid}</li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
