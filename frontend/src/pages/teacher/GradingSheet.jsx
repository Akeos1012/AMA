import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import { COMPONENT_LABELS, PairSelect, STATUS_LABELS, useTeacherPairs } from "./useTeacherPairs.jsx";
import "./TeacherPortal.css";
import "./Activities.css";

const pct = (value) => (value === null || value === undefined ? "—" : `${value}%`);

function cellText(cell) {
  if (!cell) return "—";
  if (cell.status === "graded") return `${cell.score}${cell.provisional ? "*" : ""}`;
  if (cell.status === "missing") return "0";
  return STATUS_LABELS[cell.status];
}

function downloadCsv(sheet) {
  const header = ["Student", ...sheet.items.map((item) => `${item.title} (${item.max_points})`),
    "WW %", "PT %", "QA %", "Initial grade", "Transmuted grade"];
  const rows = sheet.students.map((student) => [
    student.name,
    ...sheet.items.map((item) => cellText(student.cells[`${item.item_type}:${item.item_id}`])),
    student.components.ww ?? "", student.components.pt ?? "", student.components.qa ?? "",
    student.initial_grade ?? "", student.transmuted_grade ?? "",
  ]);
  const csv = [header, ...rows]
    .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `grading-sheet-${sheet.class_label}-${sheet.subject_label}.csv`.replace(/\s+/g, "-");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Class record with component percentages and DepEd transmuted grades. */
export default function GradingSheet() {
  const { user, status } = usePortalUser("teacher");
  const { pairs, error: pairsError } = useTeacherPairs(user);
  const [pairKey, setPairKey] = useState("");
  const [sheet, setSheet] = useState(null);
  const [error, setError] = useState("");
  const pair = pairs?.find((item) => item.key === pairKey);

  useEffect(() => {
    if (pairs?.length && !pairKey) setPairKey(pairs[0].key);
  }, [pairs, pairKey]);

  useEffect(() => {
    if (!user || !pair) return;
    let active = true;
    setSheet(null);
    const params = new URLSearchParams({ class_id: pair.class_id, subject_id: pair.subject_id });
    fetchJson(user, `/api/teacher/grading/sheet?${params}`)
      .then((data) => {
        if (active) {
          setSheet(data);
          setError("");
        }
      })
      .catch((loadError) => active && setError(loadError.message));
    return () => {
      active = false;
    };
  }, [user, pair?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <PortalLayout role="teacher" pageClassName="page-teacher-grading-sheet" title="Grading Sheet" description="Scores, component percentages and grades for a class.">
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
              {sheet && sheet.students.length > 0 && (
                <button type="button" className="secondary-button" onClick={() => downloadCsv(sheet)}>Download CSV</button>
              )}
            </div>
            {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}
            {!sheet ? (
              <Spinner inline label="Loading grading sheet..." />
            ) : (
              <>
                <p className="teacher-portal-muted">
                  Weights: {Object.entries(COMPONENT_LABELS).map(([key, label]) => `${label} ${sheet.weights[key]}%`).join(" · ")}.
                  Missing work past its due date counts as 0; work not yet graded is left out until you grade it.
                  * = quiz with essays still to grade. Change weights in Grade Setup.
                </p>
                {sheet.students.length === 0 ? (
                  <p className="teacher-portal-muted">This class has no active students.</p>
                ) : (
                  <div className="teacher-portal-table-wrap">
                    <table className="teacher-portal-table grading-sheet-table">
                      <thead>
                        <tr>
                          <th scope="col">Student</th>
                          {sheet.items.map((item) => (
                            <th scope="col" key={`${item.item_type}:${item.item_id}`} title={COMPONENT_LABELS[item.component]}>
                              {item.title}
                              <div className="teacher-portal-muted">{item.component.toUpperCase()} · {item.max_points}</div>
                            </th>
                          ))}
                          <th scope="col">WW</th><th scope="col">PT</th><th scope="col">QA</th>
                          <th scope="col">Initial</th><th scope="col">Grade</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sheet.students.map((student) => (
                          <tr key={student.student_uid}>
                            <th scope="row">
                              {student.name}
                              {student.ungraded_count > 0 && <div className="teacher-portal-muted">{student.ungraded_count} to grade</div>}
                            </th>
                            {sheet.items.map((item) => {
                              const cell = student.cells[`${item.item_type}:${item.item_id}`];
                              return <td key={`${item.item_type}:${item.item_id}`} className={`grade-cell ${cell?.status ?? ""}`}>{cellText(cell)}</td>;
                            })}
                            <td>{pct(student.components.ww)}</td>
                            <td>{pct(student.components.pt)}</td>
                            <td>{pct(student.components.qa)}</td>
                            <td>{student.initial_grade ?? "—"}</td>
                            <td><strong>{student.transmuted_grade ?? "—"}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
    </PortalLayout>
  );
}
