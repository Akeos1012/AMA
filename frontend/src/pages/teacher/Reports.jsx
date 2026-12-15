import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import { formatManila } from "../../services/activityHelpers.js";
import { PairSelect, STATUS_LABELS, useTeacherPairs } from "./useTeacherPairs.jsx";
import "./TeacherPortal.css";
import "./Activities.css";

/** #31: who complied and who did not, per quiz and activity. */
export default function Reports() {
  const { user, status } = usePortalUser("teacher");
  const { pairs, error: pairsError } = useTeacherPairs(user);
  const [pairKey, setPairKey] = useState("");
  const [report, setReport] = useState(null);
  const [itemKey, setItemKey] = useState("");
  const [error, setError] = useState("");
  const pair = pairs?.find((item) => item.key === pairKey);

  useEffect(() => {
    if (pairs?.length && !pairKey) setPairKey(pairs[0].key);
  }, [pairs, pairKey]);

  useEffect(() => {
    if (!user || !pair) return;
    let active = true;
    setReport(null);
    setItemKey("");
    const params = new URLSearchParams({ class_id: pair.class_id, subject_id: pair.subject_id });
    fetchJson(user, `/api/teacher/reports/compliance?${params}`)
      .then((data) => {
        if (active) {
          setReport(data);
          setError("");
        }
      })
      .catch((loadError) => active && setError(loadError.message));
    return () => {
      active = false;
    };
  }, [user, pair?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = report?.items.find((entry) => `${entry.item_type}:${entry.item_id}` === itemKey);
  const groups = item
    ? {
        complied: report.students.filter((student) => ["graded", "submitted", "late"].includes(student.cells[itemKey]?.status)),
        missing: report.students.filter((student) => student.cells[itemKey]?.status === "missing"),
        pending: report.students.filter((student) => student.cells[itemKey]?.status === "pending"),
      }
    : null;

  return (
    <PortalLayout role="teacher" pageClassName="page-teacher-reports" title="Reports" description="Who complied and who did not, per quiz and activity.">
      <section className="teacher-portal-panel">
        {status === "error" && <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>}
        {pairsError && <p className="teacher-portal-notice error" role="alert">{pairsError}</p>}
        {!pairs ? (
          <Spinner inline label="Loading classes..." />
        ) : !pairs.length ? (
          <p className="teacher-portal-muted">You have no subject assignments.</p>
        ) : (
          <>
            <div className="teacher-portal-filters">
              <PairSelect pairs={pairs} value={pairKey} onChange={setPairKey} />
            </div>
            {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}
            {!report ? (
              <Spinner inline label="Loading report..." />
            ) : report.items.length === 0 ? (
              <p className="teacher-portal-muted">No published quizzes or activities for this class and subject yet.</p>
            ) : (
              <>
                <h4>Compliance per item</h4>
                <div className="teacher-portal-table-wrap">
                  <table className="teacher-portal-table">
                    <thead>
                      <tr><th scope="col">Item</th><th scope="col">Due</th><th scope="col">Complied</th><th scope="col">Did not comply</th><th scope="col">Not yet due</th><th scope="col" /></tr>
                    </thead>
                    <tbody>
                      {report.items.map((entry) => {
                        const key = `${entry.item_type}:${entry.item_id}`;
                        return (
                          <tr key={key}>
                            <td>{entry.title}<div className="teacher-portal-muted">{entry.item_type === "quiz" ? "Quiz" : "Activity"}</div></td>
                            <td>{formatManila(entry.due_at)}</td>
                            <td>{entry.complied}</td>
                            <td>{entry.not_complied}</td>
                            <td>{entry.pending}</td>
                            <td><button type="button" className="secondary-button" aria-pressed={itemKey === key} onClick={() => setItemKey(itemKey === key ? "" : key)}>Who?</button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {item && (
                  <section className="compliance-detail" aria-label={`Students for ${item.title}`}>
                    <h4>{item.title}</h4>
                    {[["complied", "Complied"], ["missing", "Did not comply"], ["pending", "Not yet due, not submitted"]].map(([key, label]) => (
                      <div key={key}>
                        <h5>{label} ({groups[key].length})</h5>
                        {groups[key].length ? (
                          <ul>
                            {groups[key].map((student) => (
                              <li key={student.student_uid}>
                                {student.name}
                                {key === "complied" && <span className="teacher-portal-muted"> · {STATUS_LABELS[student.cells[itemKey].status]}</span>}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="teacher-portal-muted">None</p>
                        )}
                      </div>
                    ))}
                  </section>
                )}

                <h4>Per student</h4>
                <div className="teacher-portal-table-wrap">
                  <table className="teacher-portal-table">
                    <thead><tr><th scope="col">Student</th><th scope="col">Complied</th><th scope="col">Missing</th></tr></thead>
                    <tbody>
                      {[...report.students].sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name)).map((student) => (
                        <tr key={student.student_uid}>
                          <td>{student.name}</td>
                          <td>{student.complied}</td>
                          <td className={student.missing ? "activity-grade-error" : ""}>{student.missing}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </PortalLayout>
  );
}
