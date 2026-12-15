import React, { useCallback, useEffect, useMemo, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import SectionPicker from "./SectionPicker.jsx";
import SpeedGrader from "./SpeedGrader.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import {
  ACCEPTED_FILES,
  UPLOAD_LIMIT_LABEL,
  downloadFile,
  fileProblems,
  formatBytes,
  formatManila,
  isoToManilaLocal,
  manilaLocalToIso,
  sendForm,
} from "../../services/activityHelpers.js";
import "./TeacherPortal.css";
import "./Activities.css";

const EMPTY_FORM = {
  title: "",
  instructions: "",
  subjectId: "",
  moduleId: "",
  classIds: [],
  dueLocal: "",
  points: "100",
  allowLate: false,
};

function classLabel(schoolClass) {
  return `${schoolClass.grade_level} - ${schoolClass.section}`;
}

/** Teacher → Activities (#32): post work, collect files, grade submissions. */
export default function TeacherActivities() {
  const { user, status } = usePortalUser("teacher");
  const [classes, setClasses] = useState([]);
  const [modules, setModules] = useState([]);
  const [activities, setActivities] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [formMode, setFormMode] = useState("");
  const [editingId, setEditingId] = useState("");
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [roster, setRoster] = useState(null);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const [classData, moduleData, activityData] = await Promise.all([
        fetchJson(user, "/api/teacher/classes?include_students=false"),
        fetchJson(user, "/api/modules"),
        fetchJson(user, "/api/activities"),
      ]);
      setClasses(classData);
      setModules(moduleData);
      setActivities(activityData);
      setError("");
    } catch (loadError) {
      console.error("Could not load activities:", loadError);
      setError("Unable to load your activities right now.");
      setActivities([]);
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  const subjects = useMemo(() => {
    const seen = new Map();
    classes.forEach((schoolClass) =>
      (schoolClass.assigned_subjects ?? []).forEach((subject) => {
        if (!seen.has(subject.id)) seen.set(subject.id, subject.name || subject.code);
      }),
    );
    return [...seen].map(([id, label]) => ({ id, label }));
  }, [classes]);
  const subjectLabel = (id) => subjects.find((subject) => subject.id === id)?.label || id;
  const sectionLabels = (ids) =>
    ids
      .map((id) => classes.find((item) => item.id === id))
      .filter(Boolean)
      .map(classLabel)
      .join(", ");

  const selectedModule = modules.find((module) => module.id === form.moduleId);
  const sectionOptions = classes
    .filter((schoolClass) => (schoolClass.assigned_subjects ?? []).some((subject) => subject.id === form.subjectId))
    .map((schoolClass) => {
      const option = { id: schoolClass.id, label: classLabel(schoolClass) };
      return selectedModule && !(selectedModule.class_ids ?? [selectedModule.class_id]).includes(schoolClass.id)
        ? { ...option, disabled: true, hint: "Not in the selected module." }
        : option;
    });

  const update = (changes) => setForm((current) => ({ ...current, ...changes }));

  const startCreate = () => {
    const first = classes.find((item) => item.assigned_subjects?.length);
    setForm({
      ...EMPTY_FORM,
      subjectId: first?.assigned_subjects[0].id ?? "",
      classIds: first ? [first.id] : [],
    });
    setEditingId("");
    setFormMode("create");
    setFormError("");
    setMessage("");
    setRoster(null);
  };

  const startEdit = (activity) => {
    setForm({
      title: activity.title,
      instructions: activity.instructions ?? "",
      subjectId: activity.subject_id,
      moduleId: activity.module_id ?? "",
      classIds: activity.class_ids,
      dueLocal: isoToManilaLocal(activity.due_at),
      points: String(activity.points),
      allowLate: activity.allow_late_submissions,
    });
    setEditingId(activity.id);
    setFormMode("edit");
    setFormError("");
    setMessage("");
    setRoster(null);
  };

  const replaceActivity = (saved) =>
    setActivities((current) =>
      current.some((item) => item.id === saved.id)
        ? current.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...current],
    );

  const save = async (event) => {
    event.preventDefault();
    const points = Number(form.points);
    if (!form.title.trim()) return setFormError("Enter a title.");
    if (!form.subjectId) return setFormError("Select a subject.");
    if (!form.classIds.length) return setFormError("Select at least one section.");
    if (!Number.isInteger(points) || points < 1 || points > 1000) return setFormError("Points must be a whole number from 1 to 1000.");
    const body = {
      title: form.title.trim(),
      instructions: form.instructions.trim() || null,
      class_ids: form.classIds,
      module_id: form.moduleId || null,
      due_at: manilaLocalToIso(form.dueLocal),
      points,
      allow_late_submissions: form.allowLate,
    };
    if (formMode === "create") {
      body.subject_id = form.subjectId;
      body.class_id = form.classIds[0];
    }
    setSaving(true);
    setFormError("");
    try {
      const saved = await fetchJson(
        user,
        formMode === "create" ? "/api/activities" : `/api/activities/${encodeURIComponent(editingId)}`,
        { method: formMode === "create" ? "POST" : "PATCH", body },
      );
      replaceActivity(saved);
      setEditingId(saved.id);
      setFormMode("edit");
      setMessage(formMode === "create" ? "Activity created as a draft. You can attach files below." : "Activity saved.");
    } catch (saveError) {
      setFormError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const editing = activities?.find((item) => item.id === editingId);

  const uploadAttachments = async (event) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (!files.length || !editing) return;
    const problem = fileProblems(files, editing.attachments.length);
    if (problem) return setFormError(problem);
    const data = new FormData();
    files.forEach((file) => data.append("files", file));
    setBusyId(editing.id);
    try {
      replaceActivity(await sendForm(user, `/api/activities/${encodeURIComponent(editing.id)}/files`, data));
      setFormError("");
    } catch (uploadError) {
      setFormError(uploadError.message);
    } finally {
      setBusyId("");
    }
  };

  const removeAttachment = async (file) => {
    if (!editing || !window.confirm(`Remove "${file.original_name}"?`)) return;
    try {
      replaceActivity(
        await fetchJson(user, `/api/activities/${encodeURIComponent(editing.id)}/files/${encodeURIComponent(file.id)}`, { method: "DELETE" }),
      );
    } catch (removeError) {
      setFormError(removeError.message);
    }
  };

  const togglePublish = async (activity) => {
    const publish = activity.status !== "published";
    if (!window.confirm(`${publish ? "Publish" : "Unpublish"} "${activity.title}"?`)) return;
    setBusyId(activity.id);
    try {
      replaceActivity(
        await fetchJson(user, `/api/activities/${encodeURIComponent(activity.id)}/${publish ? "publish" : "unpublish"}`, { method: "POST" }),
      );
      setMessage(publish ? "Activity published." : "Activity unpublished.");
    } catch (toggleError) {
      setError(toggleError.message);
    } finally {
      setBusyId("");
    }
  };

  const remove = async (activity) => {
    if (!window.confirm(`Delete "${activity.title}"? This cannot be undone.`)) return;
    setBusyId(activity.id);
    try {
      await fetchJson(user, `/api/activities/${encodeURIComponent(activity.id)}`, { method: "DELETE" });
      setActivities((current) => current.filter((item) => item.id !== activity.id));
      if (editingId === activity.id) setFormMode("");
      setMessage("Activity deleted.");
    } catch (removeError) {
      setError(removeError.message);
    } finally {
      setBusyId("");
    }
  };

  const openSubmissions = async (activity) => {
    setFormMode("");
    setMessage("");
    try {
      const data = await fetchJson(user, `/api/activities/${encodeURIComponent(activity.id)}/submissions`);
      setRoster(data);
    } catch (loadError) {
      setError(loadError.message);
    }
  };

  const download = (file) =>
    downloadFile(user, file).catch((downloadError) => setError(downloadError.message));

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-activities"
      title="Activities"
      description="Post activities, collect student files, and grade submissions."
      headerAction={
        <button type="button" className="primary-button" onClick={startCreate} disabled={!subjects.length}>
          Create activity
        </button>
      }
    >
      {status === "error" && <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>}
      {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}
      {message && <p className="teacher-portal-notice success" role="status">{message}</p>}

      {formMode && (
        <section className="teacher-portal-panel" aria-labelledby="activity-form-title">
          <div className="activity-panel-header">
            <h3 id="activity-form-title">{formMode === "create" ? "Create activity" : "Edit activity"}</h3>
            <button type="button" className="secondary-button" onClick={() => setFormMode("")}>Close</button>
          </div>
          <form className="activity-form" onSubmit={save} noValidate>
            <label className="teacher-portal-field">
              Title
              <input aria-label="Activity title" maxLength={200} value={form.title} onChange={(event) => update({ title: event.target.value })} />
            </label>
            <label className="teacher-portal-field">
              Instructions
              <textarea aria-label="Instructions" rows={5} value={form.instructions} onChange={(event) => update({ instructions: event.target.value })} />
            </label>
            <div className="teacher-portal-filters">
              <label className="teacher-portal-field">
                Subject
                <select
                  aria-label="Activity subject"
                  value={form.subjectId}
                  disabled={formMode === "edit"}
                  onChange={(event) => update({ subjectId: event.target.value, moduleId: "", classIds: [] })}
                >
                  <option value="">Select a subject</option>
                  {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.label}</option>)}
                </select>
              </label>
              <label className="teacher-portal-field">
                Module
                <select
                  aria-label="Activity module"
                  value={form.moduleId}
                  onChange={(event) => {
                    const module = modules.find((item) => item.id === event.target.value);
                    const allowed = module ? module.class_ids ?? [module.class_id] : null;
                    update({
                      moduleId: event.target.value,
                      classIds: allowed ? form.classIds.filter((id) => allowed.includes(id)) : form.classIds,
                    });
                  }}
                >
                  <option value="">No module</option>
                  {modules.filter((module) => module.subject_id === form.subjectId).map((module) => (
                    <option key={module.id} value={module.id}>{module.title}{module.status === "published" ? "" : " (draft)"}</option>
                  ))}
                </select>
              </label>
              <label className="teacher-portal-field">
                Due date (Philippine time)
                <input type="datetime-local" aria-label="Due date" value={form.dueLocal} onChange={(event) => update({ dueLocal: event.target.value })} />
              </label>
              <label className="teacher-portal-field">
                Points
                <input type="number" aria-label="Points" min={1} max={1000} value={form.points} onChange={(event) => update({ points: event.target.value })} />
              </label>
            </div>
            <SectionPicker legend="Sections" options={sectionOptions} value={form.classIds} onChange={(classIds) => update({ classIds })} emptyMessage="Select a subject to see your sections." />
            <label className="activity-checkbox">
              <input type="checkbox" checked={form.allowLate} onChange={(event) => update({ allowLate: event.target.checked })} />
              Accept late submissions after the due date
            </label>
            {formError && <p className="teacher-portal-notice error" role="alert">{formError}</p>}
            <div className="teacher-portal-actions">
              <button type="submit" className="primary-button" disabled={saving}>
                {saving ? "Saving..." : formMode === "create" ? "Create activity" : "Save changes"}
              </button>
            </div>
          </form>

          {editing && (
            <div className="activity-attachments">
              <h4>Attachments for students</h4>
              {editing.attachments.length ? (
                <ul className="activity-file-list">
                  {editing.attachments.map((file) => (
                    <li key={file.id}>
                      <button type="button" className="link-button" onClick={() => download(file)}>{file.original_name}</button>
                      <span className="teacher-portal-muted">{formatBytes(file.size_bytes)}</span>
                      <button type="button" className="secondary-button" onClick={() => removeAttachment(file)}>Remove</button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="teacher-portal-muted">No attachments.</p>
              )}
              <label className="teacher-portal-field">
                Add files (PDF, Word, PowerPoint, Excel, TXT, JPG, PNG · less than {UPLOAD_LIMIT_LABEL} per upload)
                <input type="file" aria-label="Attach files" multiple accept={ACCEPTED_FILES} disabled={busyId === editing.id} onChange={uploadAttachments} />
              </label>
            </div>
          )}
        </section>
      )}

      {roster && (
        <SpeedGrader
          key={roster.activity.id}
          user={user}
          roster={roster}
          onClose={() => setRoster(null)}
          onError={setError}
          onRowUpdated={(row) => {
            setRoster((current) => ({
              ...current,
              students: current.students.map((item) => (item.student_uid === row.student_uid ? row : item)),
            }));
            setActivities((current) =>
              current.map((item) =>
                item.id === roster.activity.id
                  ? { ...item, graded_count: item.graded_count + (roster.students.find((r) => r.student_uid === row.student_uid)?.state === "graded" ? 0 : 1) }
                  : item,
              ),
            );
          }}
        />
      )}

      <section className="teacher-portal-panel" aria-labelledby="activity-list-title">
        <h3 id="activity-list-title">Your activities</h3>
        {!activities ? (
          <Spinner inline label="Loading activities..." />
        ) : activities.length === 0 ? (
          <p className="teacher-portal-muted">No activities yet. Use "Create activity" to post one.</p>
        ) : (
          <div className="activity-list">
            {activities.map((activity) => (
              <article className="activity-card" key={activity.id} aria-label={`Activity ${activity.title}`}>
                <div>
                  <h4>
                    {activity.title} <span className={`activity-status-badge ${activity.status}`}>{activity.status}</span>
                  </h4>
                  <p className="teacher-portal-muted">
                    {subjectLabel(activity.subject_id)} · {sectionLabels(activity.class_ids)} · Due {formatManila(activity.due_at)} · {activity.points} pts
                  </p>
                  <p className="teacher-portal-muted">
                    {activity.submitted_count} submitted · {activity.graded_count} graded
                    {activity.attachments.length ? ` · ${activity.attachments.length} attachment${activity.attachments.length === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <div className="teacher-portal-actions">
                  <button type="button" className="secondary-button" onClick={() => openSubmissions(activity)}>Submissions</button>
                  <button type="button" className="secondary-button" onClick={() => startEdit(activity)}>Edit</button>
                  <button type="button" className={activity.status === "published" ? "secondary-button" : "primary-button"} disabled={busyId === activity.id} onClick={() => togglePublish(activity)}>
                    {activity.status === "published" ? "Unpublish" : "Publish"}
                  </button>
                  <button type="button" className="activity-delete-button" disabled={busyId === activity.id} onClick={() => remove(activity)}>Delete</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </PortalLayout>
  );
}
