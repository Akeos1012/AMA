import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import { formatManila } from "../../services/activityHelpers.js";
import { COMPONENT_LABELS, PairSelect, useTeacherPairs } from "./useTeacherPairs.jsx";
import "./TeacherPortal.css";
import "./Activities.css";

// Common DepEd K-12 weights (Written Works / Performance Tasks / Quarterly Assessment).
const PRESETS = [
  ["Languages, AP, EsP", { ww: 30, pt: 50, qa: 20 }],
  ["Science, Math", { ww: 40, pt: 40, qa: 20 }],
  ["MAPEH, EPP/TLE", { ww: 20, pt: 60, qa: 20 }],
];

/** Weights per class + subject, and the component each quiz/activity counts toward. */
export default function GradeSetup() {
  const { user, status } = usePortalUser("teacher");
  const { pairs, error: pairsError } = useTeacherPairs(user);
  const [pairKey, setPairKey] = useState("");
  const [setup, setSetup] = useState(null);
  const [weights, setWeights] = useState({ ww: 30, pt: 50, qa: 20 });
  const [components, setComponents] = useState({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const pair = pairs?.find((item) => item.key === pairKey);

  useEffect(() => {
    if (pairs?.length && !pairKey) setPairKey(pairs[0].key);
  }, [pairs, pairKey]);

  useEffect(() => {
    if (!user || !pair) return;
    let active = true;
    setSetup(null);
    setMessage("");
    const params = new URLSearchParams({ class_id: pair.class_id, subject_id: pair.subject_id });
    fetchJson(user, `/api/teacher/grading/setup?${params}`)
      .then((data) => {
        if (!active) return;
        setSetup(data);
        setWeights(data.weights);
        setComponents(Object.fromEntries(data.items.map((item) => [`${item.item_type}:${item.item_id}`, item.component])));
        setError("");
      })
      .catch((loadError) => active && setError(loadError.message));
    return () => {
      active = false;
    };
  }, [user, pair?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = Number(weights.ww) + Number(weights.pt) + Number(weights.qa);

  const save = async () => {
    if (total !== 100) return setError("The three weights must add up to 100%.");
    setSaving(true);
    setError("");
    try {
      const saved = await fetchJson(user, "/api/teacher/grading/setup", {
        method: "PUT",
        body: {
          class_id: pair.class_id,
          subject_id: pair.subject_id,
          weights: { ww: Number(weights.ww), pt: Number(weights.pt), qa: Number(weights.qa) },
          components: setup.items.map((item) => ({
            item_type: item.item_type,
            item_id: item.item_id,
            component: components[`${item.item_type}:${item.item_id}`],
          })),
        },
      });
      setSetup(saved);
      setMessage("Grade setup saved.");
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <PortalLayout role="teacher" pageClassName="page-teacher-grade-setup" title="Grade Setup" description="Component weights and which items count toward each component.">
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
            {message && <p className="teacher-portal-notice success" role="status">{message}</p>}
            {!setup ? (
              <Spinner inline label="Loading grade setup..." />
            ) : (
              <>
                <h4>Weights</h4>
                <div className="teacher-portal-filters">
                  {Object.entries(COMPONENT_LABELS).map(([key, label]) => (
                    <label className="teacher-portal-field" key={key}>
                      {label} (%)
                      <input type="number" aria-label={`${label} weight`} min={0} max={100} value={weights[key]}
                        onChange={(event) => setWeights((current) => ({ ...current, [key]: event.target.value }))} />
                    </label>
                  ))}
                  <p className={total === 100 ? "teacher-portal-muted" : "activity-grade-error"} aria-live="polite">Total: {total}%</p>
                </div>
                <div className="teacher-portal-actions" aria-label="Presets">
                  {PRESETS.map(([label, preset]) => (
                    <button key={label} type="button" className="secondary-button" onClick={() => setWeights(preset)}>
                      {label} ({preset.ww}/{preset.pt}/{preset.qa})
                    </button>
                  ))}
                </div>
                {!setup.saved && <p className="teacher-portal-muted">Not saved yet — these are the default weights.</p>}

                <h4>Items</h4>
                {setup.items.length ? (
                  <div className="teacher-portal-table-wrap">
                    <table className="teacher-portal-table">
                      <thead><tr><th scope="col">Item</th><th scope="col">Type</th><th scope="col">Due</th><th scope="col">Points</th><th scope="col">Counts toward</th></tr></thead>
                      <tbody>
                        {setup.items.map((item) => {
                          const key = `${item.item_type}:${item.item_id}`;
                          return (
                            <tr key={key}>
                              <td>{item.title}</td>
                              <td>{item.item_type === "quiz" ? "Quiz" : "Activity"}</td>
                              <td>{formatManila(item.due_at)}</td>
                              <td>{item.max_points}</td>
                              <td>
                                <select aria-label={`Component for ${item.title}`} value={components[key]}
                                  onChange={(event) => setComponents((current) => ({ ...current, [key]: event.target.value }))}>
                                  {Object.entries(COMPONENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                                </select>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="teacher-portal-muted">No published quizzes or activities for this class and subject yet.</p>
                )}
                <div className="teacher-portal-actions">
                  <button type="button" className="primary-button" disabled={saving || total !== 100} onClick={save}>
                    {saving ? "Saving..." : "Save grade setup"}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </PortalLayout>
  );
}
