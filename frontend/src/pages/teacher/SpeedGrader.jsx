import React, { useEffect, useState } from "react";
import { authenticatedFetch } from "../../services/api.js";
import { fetchJson } from "../../services/usePortalUser.js";
import { downloadFile, formatBytes, formatManila } from "../../services/activityHelpers.js";

const STATE_LABELS = { missing: "Missing", submitted: "Submitted", late: "Late", graded: "Graded" };

function previewKind(file) {
  if (file.content_type === "application/pdf") return "pdf";
  if (file.content_type.startsWith("image/")) return "image";
  if (file.content_type === "text/plain") return "text";
  return "none";
}

/** Shows one file inline (PDF, image or text) from the protected download API. */
function FilePreview({ user, file }) {
  const [state, setState] = useState({ status: "loading" });

  useEffect(() => {
    if (!file || previewKind(file) === "none") {
      setState({ status: "none" });
      return undefined;
    }
    let active = true;
    let url = "";
    setState({ status: "loading" });
    authenticatedFetch(user, `/api/files/${encodeURIComponent(file.id)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("The file could not be loaded.");
        const blob = await response.blob();
        if (!active) return;
        if (previewKind(file) === "text") {
          setState({ status: "ready", text: await blob.text() });
        } else {
          url = URL.createObjectURL(new Blob([blob], { type: file.content_type }));
          setState({ status: "ready", url });
        }
      })
      .catch((error) => active && setState({ status: "error", message: error.message }));
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [user, file?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!file) return null;
  if (state.status === "loading") return <p className="teacher-portal-muted">Loading preview...</p>;
  if (state.status === "error") return <p className="activity-grade-error">{state.message}</p>;
  if (state.status === "none") {
    return <p className="teacher-portal-muted">No preview for this file type. Use Download to open it.</p>;
  }
  const kind = previewKind(file);
  if (kind === "text") return <pre className="speedgrader-text">{state.text}</pre>;
  if (kind === "image") return <img className="speedgrader-image" src={state.url} alt={file.original_name} />;
  return <iframe className="speedgrader-pdf" src={state.url} title={`Preview of ${file.original_name}`} />;
}

/**
 * SpeedGrader-style checking (#33): the student's work on the left,
 * student navigation and grading on the right.
 */
export default function SpeedGrader({ user, roster, onRowUpdated, onClose, onError }) {
  const [onlyUngraded, setOnlyUngraded] = useState(false);
  const [currentUid, setCurrentUid] = useState(
    () => (roster.students.find((row) => row.submission && row.state !== "graded") ?? roster.students[0])?.student_uid ?? "",
  );
  const [fileId, setFileId] = useState("");
  const [score, setScore] = useState("");
  const [feedback, setFeedback] = useState("");
  const [status, setStatus] = useState({ error: "", saved: false, saving: false });

  const visible = roster.students.filter((row) => !onlyUngraded || (row.submission && row.state !== "graded"));
  const index = visible.findIndex((row) => row.student_uid === currentUid);
  const current = roster.students.find((row) => row.student_uid === currentUid);
  const files = current?.submission?.files ?? [];
  const file = files.find((item) => item.id === fileId) ?? files[0];
  const points = roster.activity.points;

  useEffect(() => {
    setScore(current?.submission?.score ?? "");
    setFeedback(current?.submission?.feedback ?? "");
    setFileId("");
    setStatus({ error: "", saved: false, saving: false });
  }, [currentUid]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (offset) => {
    const next = visible[index + offset];
    if (next) setCurrentUid(next.student_uid);
  };

  const save = async (advance) => {
    const value = Number(score);
    if (score === "" || Number.isNaN(value) || value < 0 || value > points) {
      setStatus({ error: `Enter a score from 0 to ${points}.`, saved: false, saving: false });
      return;
    }
    setStatus({ error: "", saved: false, saving: true });
    try {
      const row = await fetchJson(
        user,
        `/api/activities/${encodeURIComponent(roster.activity.id)}/submissions/${encodeURIComponent(current.student_uid)}/grade`,
        { method: "PUT", body: { score: value, feedback: feedback.trim() || null } },
      );
      onRowUpdated(row);
      setStatus({ error: "", saved: true, saving: false });
      if (advance) {
        const next = visible.slice(index + 1).find((item) => item.submission && item.state !== "graded");
        if (next) setCurrentUid(next.student_uid);
      }
    } catch (error) {
      setStatus({ error: error.message, saved: false, saving: false });
    }
  };

  const graded = roster.students.filter((row) => row.state === "graded").length;
  const submitted = roster.students.filter((row) => row.submission).length;

  return (
    <section className="teacher-portal-panel speedgrader" aria-labelledby="speedgrader-title">
      <div className="activity-panel-header">
        <div>
          <h3 id="speedgrader-title">Grading · {roster.activity.title}</h3>
          <p className="teacher-portal-muted">
            {submitted} of {roster.students.length} submitted · {graded} graded · out of {points} points
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={onClose}>Close</button>
      </div>

      {roster.students.length === 0 ? (
        <p className="teacher-portal-muted">No students are in this activity's sections.</p>
      ) : (
        <div className="speedgrader-layout">
          <div className="speedgrader-work" aria-label="Student work">
            {!current?.submission ? (
              <p className="teacher-portal-muted">{current?.name} has not submitted anything.</p>
            ) : (
              <>
                <p className="teacher-portal-muted">
                  Submitted {formatManila(current.submission.submitted_at)}{current.submission.late ? " (late)" : ""}
                </p>
                {current.submission.text_response && (
                  <div className="speedgrader-answer">
                    <h4>Answer</h4>
                    <p className="activity-instructions">{current.submission.text_response}</p>
                  </div>
                )}
                {files.length > 0 && (
                  <>
                    <div className="speedgrader-files" role="tablist" aria-label="Submitted files">
                      {files.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={item.id === file?.id}
                          className={item.id === file?.id ? "primary-button" : "secondary-button"}
                          onClick={() => setFileId(item.id)}
                        >
                          {item.original_name}
                        </button>
                      ))}
                    </div>
                    <div className="speedgrader-file-bar">
                      <span className="teacher-portal-muted">{file.original_name} · {formatBytes(file.size_bytes)}</span>
                      <button type="button" className="secondary-button" onClick={() => downloadFile(user, file).catch((error) => onError(error.message))}>
                        Download
                      </button>
                    </div>
                    <FilePreview user={user} file={file} />
                  </>
                )}
              </>
            )}
          </div>

          <aside className="speedgrader-panel" aria-label="Grading">
            <div className="speedgrader-nav">
              <button type="button" className="secondary-button" aria-label="Previous student" disabled={index <= 0} onClick={() => go(-1)}>‹</button>
              <select aria-label="Student" value={currentUid} onChange={(event) => setCurrentUid(event.target.value)}>
                {(visible.some((row) => row.student_uid === currentUid) ? visible : [current, ...visible]).filter(Boolean).map((row) => (
                  <option key={row.student_uid} value={row.student_uid}>
                    {row.name} — {STATE_LABELS[row.state]}{row.section ? ` (${row.section})` : ""}
                  </option>
                ))}
              </select>
              <button type="button" className="secondary-button" aria-label="Next student" disabled={index < 0 || index >= visible.length - 1} onClick={() => go(1)}>›</button>
            </div>
            <label className="activity-checkbox">
              <input type="checkbox" checked={onlyUngraded} onChange={(event) => setOnlyUngraded(event.target.checked)} />
              Only show work to grade
            </label>

            {current && (
              <>
                <p>
                  <strong>{current.name}</strong>{current.section ? ` · Section ${current.section}` : ""}{" "}
                  <span className={`activity-state ${current.state}`}>{STATE_LABELS[current.state]}</span>
                </p>
                {current.submission ? (
                  <div className="activity-grade">
                    <label className="teacher-portal-field">
                      Score (out of {points})
                      <input type="number" aria-label={`Score for ${current.name}`} min={0} max={points} step="0.5"
                        value={score} onChange={(event) => { setScore(event.target.value); setStatus((s) => ({ ...s, saved: false })); }} />
                    </label>
                    <label className="teacher-portal-field">
                      Feedback
                      <textarea aria-label={`Feedback for ${current.name}`} rows={5} value={feedback}
                        onChange={(event) => { setFeedback(event.target.value); setStatus((s) => ({ ...s, saved: false })); }} />
                    </label>
                    <div className="teacher-portal-actions">
                      <button type="button" className="secondary-button" disabled={status.saving} onClick={() => save(false)}>Save</button>
                      <button type="button" className="primary-button" disabled={status.saving} onClick={() => save(true)}>Save &amp; next</button>
                    </div>
                    {status.error && <span className="activity-grade-error" role="alert">{status.error}</span>}
                    {status.saved && <span className="activity-grade-saved" role="status">Saved</span>}
                  </div>
                ) : (
                  <p className="teacher-portal-muted">Nothing to grade yet.</p>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
