import React, { useEffect, useState } from "react";
import { fetchJson } from "../../services/usePortalUser.js";

/** Every class + subject the teacher teaches, as select options. */
export function useTeacherPairs(user) {
  const [pairs, setPairs] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/teacher/classes?include_students=false")
      .then((classes) =>
        setPairs(
          classes.flatMap((schoolClass) =>
            (schoolClass.assigned_subjects ?? []).map((subject) => ({
              key: `${schoolClass.id}::${subject.id}`,
              class_id: schoolClass.id,
              subject_id: subject.id,
              label: `${schoolClass.grade_level} - ${schoolClass.section} · ${subject.name || subject.code}`,
            })),
          ),
        ),
      )
      .catch((loadError) => {
        console.error("Could not load classes:", loadError);
        setError("Unable to load your classes right now.");
        setPairs([]);
      });
  }, [user]);

  return { pairs, error };
}

export function PairSelect({ pairs, value, onChange }) {
  return (
    <label className="teacher-portal-field">
      Class and subject
      <select aria-label="Class and subject" value={value} onChange={(event) => onChange(event.target.value)}>
        {!pairs.length && <option value="">No assigned subjects</option>}
        {pairs.map((pair) => (
          <option key={pair.key} value={pair.key}>{pair.label}</option>
        ))}
      </select>
    </label>
  );
}

export const COMPONENT_LABELS = {
  ww: "Written Works",
  pt: "Performance Tasks",
  qa: "Quarterly Assessment",
};

export const STATUS_LABELS = {
  graded: "Graded",
  submitted: "Submitted",
  late: "Late",
  missing: "Missing",
  pending: "Not yet due",
};
