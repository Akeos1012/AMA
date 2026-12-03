import React, { useEffect, useRef, useState } from "react";

export default function ClassFormDialog({
  isOpen,
  isSaving,
  editingClassId,
  form,
  formError,
  formFieldErrors,
  focusField,
  classGrades,
  schoolYearOptions,
  teachers,
  classes,
  teachersLoading,
  teachersError,
  onClose,
  onFormChange,
  onSubmit,
}) {
  const [teacherSearch, setTeacherSearch] = useState("");
  const dialogRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    const target = focusField
      ? document.getElementById(
          `class-${focusField === "gradeLevel" ? "grade" : focusField}`,
        )
      : document.getElementById("class-grade");
    target?.focus();
  }, [focusField, isOpen]);

  function containDialogFocus(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = dialogRef.current?.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled])',
    );
    if (!controls?.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const matchingTeachers = teachers.filter((teacher) =>
    teacher.display_name.toLowerCase().includes(teacherSearch.trim().toLowerCase()),
  );
  const visibleTeachers =
    form.teacherId &&
    !matchingTeachers.some((teacher) => teacher.uid === form.teacherId)
      ? [
          ...matchingTeachers,
          teachers.find((teacher) => teacher.uid === form.teacherId),
        ].filter(Boolean)
      : matchingTeachers;

  return (
    <div
      className={`modal-overlay${isOpen ? " active" : ""}`}
      aria-hidden={!isOpen}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={containDialogFocus}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="class-dialog-title"
      >
        <div className="modal-header">
          <div>
            <h3 id="class-dialog-title">
              {editingClassId ? "Edit Class" : "Create Class"}
            </h3>
            <p>Set the section, school year, adviser, and capacity.</p>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="Close"
            disabled={isSaving}
            onClick={onClose}
          >
            &times;
          </button>
        </div>

        <form className="class-form" onSubmit={onSubmit} noValidate>
          {formError && (
            <div className="form-message error" role="alert">
              {formError}
            </div>
          )}
          <div className="form-group">
            <label htmlFor="class-grade">Grade Level</label>
            <select
              id="class-grade"
              name="gradeLevel"
              value={form.gradeLevel}
              onChange={onFormChange}
              required
              aria-invalid={Boolean(formFieldErrors.gradeLevel)}
              aria-describedby={
                formFieldErrors.gradeLevel ? "class-grade-error" : undefined
              }
            >
              <option value="">Select grade level</option>
              {classGrades.map((grade) => (
                <option key={grade} value={grade}>
                  {grade}
                </option>
              ))}
            </select>
            {formFieldErrors.gradeLevel && (
              <p id="class-grade-error" className="class-field-error">
                {formFieldErrors.gradeLevel}
              </p>
            )}
          </div>
          <div className="form-group">
            <label htmlFor="class-section">Section Name</label>
            <input
              id="class-section"
              name="section"
              type="text"
              value={form.section}
              onChange={onFormChange}
              placeholder="Enter section name"
              maxLength={30}
              required
              aria-invalid={Boolean(formFieldErrors.section)}
              aria-describedby={
                formFieldErrors.section ? "class-section-error" : undefined
              }
            />
            {formFieldErrors.section && (
              <p id="class-section-error" className="class-field-error">
                {formFieldErrors.section}
              </p>
            )}
          </div>
          <div className="form-group">
            <label htmlFor="class-schoolYear">School Year</label>
            <select
              id="class-schoolYear"
              name="schoolYear"
              value={form.schoolYear}
              onChange={onFormChange}
              required
              aria-invalid={Boolean(formFieldErrors.schoolYear)}
              aria-describedby={
                formFieldErrors.schoolYear
                  ? "class-school-year-error"
                  : undefined
              }
            >
              {schoolYearOptions.map((schoolYear) => (
                <option key={schoolYear} value={schoolYear}>
                  {schoolYear}
                </option>
              ))}
            </select>
            {formFieldErrors.schoolYear && (
              <p id="class-school-year-error" className="class-field-error">
                {formFieldErrors.schoolYear}
              </p>
            )}
          </div>
          <div className="form-group">
            <label htmlFor="class-adviser-search">Adviser</label>
            <input
              id="class-adviser-search"
              type="search"
              value={teacherSearch}
              onChange={(event) => setTeacherSearch(event.target.value)}
              placeholder="Search active teachers"
              aria-label="Search teachers by name"
              disabled={teachersLoading || Boolean(teachersError)}
            />
            <select
              id="class-teacherId"
              name="teacherId"
              value={form.teacherId}
              onChange={onFormChange}
              disabled={teachersLoading || Boolean(teachersError)}
              aria-invalid={Boolean(formFieldErrors.teacherId)}
              aria-describedby={
                formFieldErrors.teacherId
                  ? "class-adviser-error"
                  : undefined
              }
            >
              <option value="">
                {teachersLoading
                  ? "Loading teachers..."
                  : teachersError
                    ? "Unable to load teachers"
                    : "No adviser assigned"}
              </option>
              {visibleTeachers.map((teacher) => {
                const conflictingClass = classes.find(
                  (schoolClass) =>
                    schoolClass.id !== editingClassId &&
                    schoolClass.status === "Active" &&
                    schoolClass.schoolYear === form.schoolYear &&
                    schoolClass.teacherId === teacher.uid,
                );
                const disabledTeacher =
                  teacher.disabled ||
                  (Boolean(conflictingClass) &&
                    teacher.uid !== form.teacherId);
                const conflictLabel = conflictingClass
                  ? ` (advising ${conflictingClass.gradeLevel} - ${conflictingClass.section})`
                  : "";
                return (
                  <option
                    key={teacher.uid}
                    value={teacher.uid}
                    disabled={disabledTeacher}
                  >
                    {teacher.display_name}
                    {teacher.disabled ? " (inactive account)" : conflictLabel}
                  </option>
                );
              })}
            </select>
            {formFieldErrors.teacherId && (
              <p id="class-adviser-error" className="class-field-error">
                {formFieldErrors.teacherId}
              </p>
            )}
            {!teachersLoading && !teachersError && (
              <p className="classes-teacher-help">
                A teacher can advise one active section per school year.
              </p>
            )}
          </div>
          <div className="form-group">
            <label htmlFor="class-capacity">Capacity (optional)</label>
            <input
              id="class-capacity"
              name="capacity"
              type="number"
              min="1"
              max="100"
              step="1"
              value={form.capacity}
              onChange={onFormChange}
              aria-invalid={Boolean(formFieldErrors.capacity)}
              aria-describedby={
                formFieldErrors.capacity ? "class-capacity-error" : undefined
              }
            />
            {formFieldErrors.capacity && (
              <p id="class-capacity-error" className="class-field-error">
                {formFieldErrors.capacity}
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={onClose}
              disabled={isSaving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={isSaving || teachersLoading || Boolean(teachersError)}
            >
              {isSaving
                ? "Saving..."
                : editingClassId
                  ? "Save Changes"
                  : "+ Create Class"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
