import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import {
  ACCEPTED_FILES,
  UPLOAD_LIMIT_LABEL,
  downloadFile,
  fileProblems,
  formatBytes,
  formatManila,
  sendForm,
} from "../../services/activityHelpers.js";
import "../teacher/TeacherPortal.css";
import "../teacher/Activities.css";

const STATE_LABELS = {
  open: "To do",
  submitted: "Submitted",
  late: "Submitted late",
  graded: "Graded",
  missing: "Missing",
  closed: "Closed",
};

/** Student → Activities (#32): open posted activities and hand in work. */
export default function StudentActivities() {
  const { user, status } = usePortalUser("student");
  const [activities, setActivities] = useState(null);
  const [selected, setSelected] = useState(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  const [error, setError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/student/activities")
      .then(setActivities)
      .catch((loadError) => {
        console.error("Could not load activities:", loadError);
        setError("Unable to load your activities right now.");
        setActivities([]);
      });
  }, [user]);

  const show = (activity) => {
    setSelected(activity);
    setText(activity.submission?.text_response ?? "");
    setFiles([]);
    setFileInputKey((key) => key + 1);
    setSubmitError("");
    setMessage("");
  };

  const replace = (activity) => {
    setActivities((current) => current.map((item) => (item.id === activity.id ? activity : item)));
    setSelected(activity);
  };

  const submit = async (event) => {
    event.preventDefault();
    const already = selected.submission?.files.length ?? 0;
    const problem = fileProblems(files, already);
    if (problem) return setSubmitError(problem);
    if (!text.trim() && !files.length && !already) return setSubmitError("Write an answer or attach at least one file.");
    const data = new FormData();
    data.append("text_response", text);
    files.forEach((file) => data.append("files", file));
    setSubmitting(true);
    setSubmitError("");
    try {
      const saved = await sendForm(user, `/api/student/activities/${encodeURIComponent(selected.id)}/submission`, data);
      replace(saved);
      setFiles([]);
      setFileInputKey((key) => key + 1);
      setMessage(saved.submission?.late ? "Submitted (late)." : "Submitted.");
    } catch (sendError) {
      setSubmitError(sendError.message);
    } finally {
      setSubmitting(false);
    }
  };

  const removeFile = async (file) => {
    if (!window.confirm(`Remove "${file.original_name}" from your submission?`)) return;
    try {
      replace(
        await fetchJson(
          user,
          `/api/student/activities/${encodeURIComponent(selected.id)}/submission/files/${encodeURIComponent(file.id)}`,
          { method: "DELETE" },
        ),
      );
    } catch (removeError) {
      setSubmitError(removeError.message);
    }
  };

  const download = (file) => downloadFile(user, file).catch((downloadError) => setSubmitError(downloadError.message));

  return (
    <PortalLayout
      role="student"
      pageClassName="page-student-activities"
      title={selected ? selected.title : "Activities"}
      description={selected ? `Due ${formatManila(selected.due_at)} · ${selected.points} points` : "Work your teachers posted for you."}
    >
      {status === "error" && <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>}
      {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}

      {selected ? (
        <section className="teacher-portal-panel" aria-label="Activity details">
          <div className="activity-panel-header">
            <span className={`activity-state ${selected.state}`}>{STATE_LABELS[selected.state]}</span>
            <button type="button" className="secondary-button" onClick={() => setSelected(null)}>Back to activities</button>
          </div>
          {selected.instructions ? <p className="activity-instructions">{selected.instructions}</p> : <p className="teacher-portal-muted">No instructions.</p>}

          {selected.attachments.length > 0 && (
            <div>
              <h4>Files from your teacher</h4>
              <ul className="activity-file-list">
                {selected.attachments.map((file) => (
                  <li key={file.id}>
                    <button type="button" className="link-button" onClick={() => download(file)}>{file.original_name}</button>
                    <span className="teacher-portal-muted">{formatBytes(file.size_bytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {selected.submission?.graded_at && (
            <div className="teacher-portal-notice success" role="status">
              Score: <strong>{selected.submission.score} / {selected.points}</strong>
              {selected.submission.feedback && <p className="activity-instructions">Feedback: {selected.submission.feedback}</p>}
            </div>
          )}

          {selected.submission && (
            <div>
              <h4>Your submission</h4>
              <p className="teacher-portal-muted">
                Last submitted {formatManila(selected.submission.submitted_at)}{selected.submission.late ? " (late)" : ""}
              </p>
              {selected.submission.files.length > 0 && (
                <ul className="activity-file-list">
                  {selected.submission.files.map((file) => (
                    <li key={file.id}>
                      <button type="button" className="link-button" onClick={() => download(file)}>{file.original_name}</button>
                      <span className="teacher-portal-muted">{formatBytes(file.size_bytes)}</span>
                      {selected.can_submit && (
                        <button type="button" className="secondary-button" onClick={() => removeFile(file)}>Remove</button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {selected.can_submit ? (
            <form className="activity-submit" onSubmit={submit} noValidate>
              <label className="teacher-portal-field">
                Your answer (optional if you attach files)
                <textarea aria-label="Your answer" rows={5} maxLength={20000} value={text} onChange={(event) => setText(event.target.value)} />
              </label>
              <label className="teacher-portal-field">
                Attach files (PDF, Word, PowerPoint, Excel, TXT, JPG, PNG · less than {UPLOAD_LIMIT_LABEL} per upload, 5 files total)
                <input
                  key={fileInputKey}
                  type="file"
                  aria-label="Attach files"
                  multiple
                  accept={ACCEPTED_FILES}
                  onChange={(event) => setFiles([...(event.target.files ?? [])])}
                />
              </label>
              {files.length > 0 && (
                <p className="teacher-portal-muted">Ready to upload: {files.map((file) => file.name).join(", ")}</p>
              )}
              {submitError && <p className="teacher-portal-notice error" role="alert">{submitError}</p>}
              {message && <p className="teacher-portal-notice success" role="status">{message}</p>}
              <div className="teacher-portal-actions">
                <button type="submit" className="primary-button" disabled={submitting}>
                  {submitting ? "Submitting..." : selected.submission ? "Update submission" : "Turn in"}
                </button>
              </div>
            </form>
          ) : (
            !selected.submission?.graded_at && (
              <p className="teacher-portal-muted">
                {selected.state === "closed" ? "This activity is past its due date and no longer accepts submissions." : "Submissions are closed."}
              </p>
            )
          )}
          {!selected.can_submit && submitError && <p className="teacher-portal-notice error" role="alert">{submitError}</p>}
        </section>
      ) : (
        <section className="teacher-portal-panel">
          {!activities ? (
            <Spinner inline label="Loading activities..." />
          ) : activities.length === 0 ? (
            <p className="teacher-portal-muted">No activities right now.</p>
          ) : (
            <div className="activity-list">
              {activities.map((activity) => (
                <article className="activity-card" key={activity.id} aria-label={`Activity ${activity.title}`}>
                  <div>
                    <h4>{activity.title} <span className={`activity-state ${activity.state}`}>{STATE_LABELS[activity.state]}</span></h4>
                    <p className="teacher-portal-muted">
                      Due {formatManila(activity.due_at)} · {activity.points} points
                      {activity.submission?.graded_at ? ` · Score ${activity.submission.score}/${activity.points}` : ""}
                    </p>
                  </div>
                  <button type="button" className="primary-button" onClick={() => show(activity)}>Open</button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </PortalLayout>
  );
}
