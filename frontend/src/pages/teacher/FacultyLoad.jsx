import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

function minutesBetween(start, end) {
  const toMinutes = (value) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 60 + minutes;
  };
  return Math.max(0, toMinutes(end) - toMinutes(start));
}

function formatHours(minutes) {
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} hr${hours === 1 ? "" : "s"}`;
}

/** Subjects, sections and weekly time slots assigned to the teacher. */
export default function FacultyLoad() {
  const { user, status } = usePortalUser("teacher");
  const [classes, setClasses] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/teacher/classes?include_students=false")
      .then(setClasses)
      .catch((loadError) => {
        console.error("Could not load faculty load:", loadError);
        setError("Unable to load your faculty load right now.");
      });
  }, [user]);

  const loads = (classes ?? []).flatMap((schoolClass) =>
    (schoolClass.assigned_subjects ?? []).map((subject) => {
      const slots = (schoolClass.schedule ?? []).filter((entry) => entry.subject_id === subject.id);
      return {
        key: `${schoolClass.id}::${subject.id}`,
        section: `${schoolClass.grade_level} - ${schoolClass.section}`,
        subject: subject.name || subject.code,
        code: subject.code,
        students: schoolClass.student_count ?? 0,
        minutes: slots.reduce((total, slot) => total + minutesBetween(slot.start_time, slot.end_time), 0),
        slots,
      };
    }),
  );
  const subjectNames = new Map(
    (classes ?? []).flatMap((schoolClass) =>
      (schoolClass.assigned_subjects ?? []).map((subject) => [subject.id, subject.name || subject.code]),
    ),
  );
  const weekly = DAYS.map((day) => ({
    day,
    slots: (classes ?? [])
      .flatMap((schoolClass) =>
        (schoolClass.schedule ?? [])
          .filter((entry) => entry.day === day)
          .map((entry) => ({
            ...entry,
            section: `${schoolClass.grade_level} - ${schoolClass.section}`,
            subject: subjectNames.get(entry.subject_id) || entry.subject_id,
          })),
      )
      .sort((left, right) => left.start_time.localeCompare(right.start_time)),
  }));
  const totalMinutes = loads.reduce((total, load) => total + load.minutes, 0);
  const advisory = (classes ?? []).filter((schoolClass) => schoolClass.is_adviser);

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-faculty-load"
      title="Faculty Load"
      description="Your subjects, sections and weekly schedule."
    >
      <section className="teacher-portal-panel">
        {status === "error" ? (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        ) : error ? (
          <p className="teacher-portal-notice error" role="alert">{error}</p>
        ) : !classes ? (
          <Spinner inline label="Loading faculty load..." />
        ) : (
          <>
            <div className="teacher-portal-stats" aria-label="Faculty load summary">
              <div className="teacher-portal-stat"><span>Subject loads</span><strong>{loads.length}</strong></div>
              <div className="teacher-portal-stat"><span>Sections</span><strong>{new Set(loads.map((load) => load.section)).size}</strong></div>
              <div className="teacher-portal-stat"><span>Hours per week</span><strong>{formatHours(totalMinutes)}</strong></div>
              <div className="teacher-portal-stat"><span>Advisory class</span><strong>{advisory.length ? advisory.map((item) => `${item.grade_level} - ${item.section}`).join(", ") : "None"}</strong></div>
            </div>

            <h4>Subject loads</h4>
            {loads.length ? (
              <div className="teacher-portal-table-wrap">
                <table className="teacher-portal-table">
                  <thead>
                    <tr><th scope="col">Subject</th><th scope="col">Section</th><th scope="col">Students</th><th scope="col">Hours / week</th></tr>
                  </thead>
                  <tbody>
                    {loads.map((load) => (
                      <tr key={load.key}>
                        <td>{load.subject}{load.code && load.code !== load.subject ? ` (${load.code})` : ""}</td>
                        <td>{load.section}</td>
                        <td>{load.students}</td>
                        <td>{load.minutes ? formatHours(load.minutes) : "No schedule yet"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="teacher-portal-muted">No subjects are assigned to you yet.</p>
            )}

            <h4>Weekly schedule</h4>
            <div className="teacher-portal-table-wrap">
              <table className="teacher-portal-table">
                <thead><tr><th scope="col">Day</th><th scope="col">Time slots</th></tr></thead>
                <tbody>
                  {weekly.map(({ day, slots }) => (
                    <tr key={day}>
                      <th scope="row">{day}</th>
                      <td>
                        {slots.length
                          ? slots.map((slot) => `${slot.start_time}–${slot.end_time} ${slot.subject} (${slot.section})`).join(" · ")
                          : <span className="teacher-portal-muted">No classes</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </PortalLayout>
  );
}
