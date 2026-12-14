import React, { useEffect, useMemo, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

const STATUSES = [
  ["present", "Present"],
  ["late", "Late"],
  ["absent", "Absent"],
  ["excused", "Excused"],
];

/** Today's date in Philippine time as YYYY-MM-DD. */
export function manilaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(now);
}

function shiftDate(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** HRIS → student attendance, recorded per class + subject + day. */
export default function TeacherAttendance() {
  const { user, status } = usePortalUser("teacher");
  const today = manilaToday();
  const [classes, setClasses] = useState([]);
  const [pairKey, setPairKey] = useState("");
  const [attendanceDate, setAttendanceDate] = useState(today);
  const [view, setView] = useState("day");
  const [day, setDay] = useState(null);
  const [marks, setMarks] = useState({});
  const [summary, setSummary] = useState(null);
  const [range, setRange] = useState({ from: shiftDate(today, -29), to: today });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const pairs = useMemo(
    () =>
      classes.flatMap((schoolClass) =>
        (schoolClass.assigned_subjects ?? []).map((subject) => ({
          key: `${schoolClass.id}::${subject.id}`,
          class_id: schoolClass.id,
          subject_id: subject.id,
          label: `${schoolClass.grade_level} - ${schoolClass.section} · ${subject.name || subject.code}`,
        })),
      ),
    [classes],
  );
  const pair = pairs.find((item) => item.key === pairKey);

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/teacher/classes?include_students=false")
      .then((data) => {
        setClasses(data);
        const first = data.find((item) => item.assigned_subjects?.length);
        if (first) setPairKey(`${first.id}::${first.assigned_subjects[0].id}`);
      })
      .catch((loadError) => {
        console.error("Could not load classes:", loadError);
        setError("Unable to load your classes right now.");
      });
  }, [user]);

  useEffect(() => {
    if (!user || !pair || view !== "day") return;
    let active = true;
    setLoading(true);
    setMessage("");
    const params = new URLSearchParams({
      class_id: pair.class_id,
      subject_id: pair.subject_id,
      attendance_date: attendanceDate,
    });
    fetchJson(user, `/api/teacher/attendance?${params}`)
      .then((data) => {
        if (!active) return;
        setDay(data);
        setMarks(
          Object.fromEntries(
            data.students.map((student) => [
              student.student_uid,
              { status: student.status ?? "", remarks: student.remarks ?? "" },
            ]),
          ),
        );
        setError("");
      })
      .catch((loadError) => active && setError(loadError.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [user, pair?.key, attendanceDate, view]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!user || !pair || view !== "summary") return;
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({
      class_id: pair.class_id,
      subject_id: pair.subject_id,
      date_from: range.from,
      date_to: range.to,
    });
    fetchJson(user, `/api/teacher/attendance/summary?${params}`)
      .then((data) => {
        if (!active) return;
        setSummary(data);
        setError("");
      })
      .catch((loadError) => active && setError(loadError.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [user, pair?.key, range.from, range.to, view]); // eslint-disable-line react-hooks/exhaustive-deps

  const setMark = (uid, changes) =>
    setMarks((current) => ({ ...current, [uid]: { ...current[uid], ...changes } }));

  const unmarked = day ? day.students.filter((student) => !marks[student.student_uid]?.status).length : 0;

  const save = async () => {
    if (!day || saving) return;
    if (unmarked) {
      setError(`Mark all students first (${unmarked} still unmarked).`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await fetchJson(user, "/api/teacher/attendance", {
        method: "PUT",
        body: {
          class_id: pair.class_id,
          subject_id: pair.subject_id,
          attendance_date: attendanceDate,
          records: day.students.map((student) => ({
            student_uid: student.student_uid,
            status: marks[student.student_uid].status,
            remarks: marks[student.student_uid].remarks.trim() || null,
          })),
        },
      });
      setDay(saved);
      setMessage("Attendance saved.");
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const counts = STATUSES.map(([value, label]) => [
    label,
    Object.values(marks).filter((mark) => mark.status === value).length,
  ]);

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-attendance"
      title="HRIS · Attendance"
      description="Record and review your students' attendance."
    >
      <section className="teacher-portal-panel">
        {status === "error" && (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        )}
        <div className="teacher-portal-filters">
          <label className="teacher-portal-field">
            Class and subject
            <select aria-label="Class and subject" value={pairKey} onChange={(event) => setPairKey(event.target.value)}>
              {!pairs.length && <option value="">No assigned subjects</option>}
              {pairs.map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </select>
          </label>
          {view === "day" ? (
            <label className="teacher-portal-field">
              Date
              <input
                type="date"
                aria-label="Attendance date"
                max={today}
                value={attendanceDate}
                onChange={(event) => event.target.value && setAttendanceDate(event.target.value)}
              />
            </label>
          ) : (
            <>
              <label className="teacher-portal-field">
                From
                <input type="date" aria-label="From date" max={range.to} value={range.from}
                  onChange={(event) => event.target.value && setRange((current) => ({ ...current, from: event.target.value }))} />
              </label>
              <label className="teacher-portal-field">
                To
                <input type="date" aria-label="To date" min={range.from} max={today} value={range.to}
                  onChange={(event) => event.target.value && setRange((current) => ({ ...current, to: event.target.value }))} />
              </label>
            </>
          )}
          <div className="teacher-portal-actions" role="group" aria-label="View">
            <button type="button" className={view === "day" ? "primary-button" : "secondary-button"} aria-pressed={view === "day"} onClick={() => setView("day")}>
              Take attendance
            </button>
            <button type="button" className={view === "summary" ? "primary-button" : "secondary-button"} aria-pressed={view === "summary"} onClick={() => setView("summary")}>
              Summary
            </button>
          </div>
        </div>

        {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}
        {message && <p className="teacher-portal-notice success" role="status">{message}</p>}

        {!pair ? (
          <p className="teacher-portal-muted">You have no subject assignments to take attendance for.</p>
        ) : loading ? (
          <Spinner inline label="Loading attendance..." />
        ) : view === "day" && day ? (
          day.students.length === 0 ? (
            <p className="teacher-portal-muted">This class has no active students.</p>
          ) : (
            <>
              <div className="teacher-portal-stats" aria-label="Attendance counts">
                {counts.map(([label, count]) => (
                  <div className="teacher-portal-stat" key={label}><span>{label}</span><strong>{count}</strong></div>
                ))}
              </div>
              <p className="teacher-portal-muted">
                {day.recorded ? "Attendance for this day was already recorded; saving updates it." : "Not recorded yet for this day."}
              </p>
              <div className="teacher-portal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() =>
                    setMarks((current) =>
                      Object.fromEntries(
                        Object.entries(current).map(([uid, mark]) => [uid, { ...mark, status: mark.status || "present" }]),
                      ),
                    )
                  }
                >
                  Mark unmarked as present
                </button>
              </div>
              <div className="teacher-portal-table-wrap">
                <table className="teacher-portal-table">
                  <thead>
                    <tr><th scope="col">#</th><th scope="col">Student</th><th scope="col">Status</th><th scope="col">Remarks</th></tr>
                  </thead>
                  <tbody>
                    {day.students.map((student, index) => (
                      <tr key={student.student_uid}>
                        <td>{index + 1}</td>
                        <td>{student.name}</td>
                        <td>
                          <div className="attendance-choices" role="radiogroup" aria-label={`Status for ${student.name}`}>
                            {STATUSES.map(([value, label]) => (
                              <label key={value}>
                                <input
                                  type="radio"
                                  name={`status-${student.student_uid}`}
                                  value={value}
                                  checked={marks[student.student_uid]?.status === value}
                                  onChange={() => setMark(student.student_uid, { status: value })}
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                        </td>
                        <td>
                          <input
                            className="attendance-remarks"
                            aria-label={`Remarks for ${student.name}`}
                            maxLength={300}
                            value={marks[student.student_uid]?.remarks ?? ""}
                            onChange={(event) => setMark(student.student_uid, { remarks: event.target.value })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="teacher-portal-actions">
                <button type="button" className="primary-button" disabled={saving} onClick={save}>
                  {saving ? "Saving..." : "Save attendance"}
                </button>
              </div>
            </>
          )
        ) : view === "summary" && summary ? (
          <>
            <p className="teacher-portal-muted">
              {summary.session_dates.length} recorded day{summary.session_dates.length === 1 ? "" : "s"} in this range.
              Attendance rate counts present and late.
            </p>
            <div className="teacher-portal-table-wrap">
              <table className="teacher-portal-table">
                <thead>
                  <tr>
                    <th scope="col">Student</th><th scope="col">Present</th><th scope="col">Late</th>
                    <th scope="col">Absent</th><th scope="col">Excused</th><th scope="col">Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.students.map((row) => (
                    <tr key={row.student_uid}>
                      <td>{row.name}</td><td>{row.present}</td><td>{row.late}</td>
                      <td>{row.absent}</td><td>{row.excused}</td>
                      <td>{row.days_recorded ? `${row.attendance_rate}%` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
    </PortalLayout>
  );
}
