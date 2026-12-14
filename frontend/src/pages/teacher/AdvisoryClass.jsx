import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

/** The class the teacher advises, with its full student list. */
export default function AdvisoryClass() {
  const { user, status } = usePortalUser("teacher");
  const [classes, setClasses] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/teacher/classes")
      .then((data) => setClasses(data.filter((schoolClass) => schoolClass.is_adviser)))
      .catch((loadError) => {
        console.error("Could not load advisory class:", loadError);
        setError("Unable to load your advisory class right now.");
      });
  }, [user]);

  const term = query.trim().toLowerCase();

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-advisory"
      title="Advisory Class"
      description="The section you advise and its students."
    >
      {status === "error" ? (
        <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
      ) : error ? (
        <p className="teacher-portal-notice error" role="alert">{error}</p>
      ) : !classes ? (
        <Spinner inline label="Loading advisory class..." />
      ) : classes.length === 0 ? (
        <section className="teacher-portal-panel">
          <p className="teacher-portal-muted">You are not assigned as an adviser of any class.</p>
        </section>
      ) : (
        classes.map((schoolClass) => {
          const students = [...(schoolClass.students ?? [])]
            .sort((left, right) => (left.name || left.uid).localeCompare(right.name || right.uid))
            .filter((student) => !term || (student.name || student.uid).toLowerCase().includes(term));
          return (
            <section className="teacher-portal-panel" key={schoolClass.id} aria-label={`${schoolClass.grade_level} - ${schoolClass.section}`}>
              <h3>{schoolClass.grade_level} - {schoolClass.section}</h3>
              <div className="teacher-portal-stats">
                <div className="teacher-portal-stat"><span>School year</span><strong>{schoolClass.school_year || "—"}</strong></div>
                <div className="teacher-portal-stat"><span>Active students</span><strong>{schoolClass.student_count ?? 0}</strong></div>
                <div className="teacher-portal-stat"><span>Subjects you teach here</span><strong>{schoolClass.assigned_subjects?.length ?? 0}</strong></div>
              </div>
              <label className="teacher-portal-field">
                Search students
                <input type="search" aria-label="Search advisory students" value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              {students.length ? (
                <div className="teacher-portal-table-wrap">
                  <table className="teacher-portal-table">
                    <thead><tr><th scope="col">#</th><th scope="col">Student</th></tr></thead>
                    <tbody>
                      {students.map((student, index) => (
                        <tr key={student.uid}><td>{index + 1}</td><td>{student.name || student.uid}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="teacher-portal-muted">{term ? "No students match your search." : "No active students yet."}</p>
              )}
            </section>
          );
        })
      )}
    </PortalLayout>
  );
}
