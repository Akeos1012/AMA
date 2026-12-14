import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

/** Read-only faculty record; the school admin edits it in Admin → Users. */
export default function FacultyProfile() {
  const { user, status } = usePortalUser("teacher");
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    fetchJson(user, "/api/teacher/profile")
      .then(setProfile)
      .catch((loadError) => {
        console.error("Could not load profile:", loadError);
        setError("Unable to load your profile right now.");
      });
  }, [user]);

  const rows = profile
    ? [
        ["Name", profile.name],
        ["Email", profile.email],
        ["Employee ID", profile.employee_id],
        ["Department / subject", profile.department_subject],
        ["Account status", profile.status],
        [
          "Member since",
          profile.created_at
            ? new Intl.DateTimeFormat("en-PH", { dateStyle: "long", timeZone: "Asia/Manila" }).format(new Date(profile.created_at))
            : null,
        ],
      ]
    : [];

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-profile"
      title="Faculty Profile"
      description="Your faculty record."
    >
      <section className="teacher-portal-panel">
        {status === "error" ? (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        ) : error ? (
          <p className="teacher-portal-notice error" role="alert">{error}</p>
        ) : !profile ? (
          <Spinner inline label="Loading profile..." />
        ) : (
          <>
            <dl className="profile-grid">
              {rows.map(([label, value]) => (
                <React.Fragment key={label}>
                  <dt>{label}</dt>
                  <dd>{value || "—"}</dd>
                </React.Fragment>
              ))}
            </dl>
            <p className="teacher-portal-muted">
              To correct your details, contact your school administrator.
            </p>
          </>
        )}
      </section>
    </PortalLayout>
  );
}
