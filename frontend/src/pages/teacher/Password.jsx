import React, { useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import {
  auth,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from "../../services/firebase.js";
import { usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

const MIN_LENGTH = 8;

function errorMessage(error) {
  switch (error?.code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "Your current password is incorrect.";
    case "auth/weak-password":
      return `Choose a stronger password (at least ${MIN_LENGTH} characters).`;
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a moment and try again.";
    case "auth/network-request-failed":
      return "We could not reach the login service. Check your connection.";
    default:
      return "Your password could not be changed. Please try again.";
  }
}

/** Change the signed-in user's password (confirms the current one first). */
export default function PasswordPage({ role = "teacher" }) {
  const { user, status } = usePortalUser(role);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const hasPassword = user?.providerData?.some((provider) => provider.providerId === "password") ?? true;

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setMessage("");
    if (next.length < MIN_LENGTH) {
      setError(`The new password must be at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (next !== confirm) {
      setError("The new passwords do not match.");
      return;
    }
    if (next === current) {
      setError("The new password must be different from the current one.");
      return;
    }
    setSaving(true);
    try {
      const credential = EmailAuthProvider.credential(user.email, current);
      await reauthenticateWithCredential(auth.currentUser ?? user, credential);
      await updatePassword(auth.currentUser ?? user, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setMessage("Your password was changed.");
    } catch (changeError) {
      setError(errorMessage(changeError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PortalLayout
      role={role}
      pageClassName="page-password"
      title="Password"
      description="Change the password you use to sign in."
    >
      <section className="teacher-portal-panel">
        {status === "error" ? (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        ) : !hasPassword ? (
          <p className="teacher-portal-muted">
            You sign in with Google, so there is no AMA LMS password to change. Manage your
            password in your Google account.
          </p>
        ) : (
          <form className="password-form" onSubmit={submit} noValidate>
            <label className="teacher-portal-field">
              Current password
              <input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
            </label>
            <label className="teacher-portal-field">
              New password
              <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} required />
            </label>
            <label className="teacher-portal-field">
              Confirm new password
              <input type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required />
            </label>
            {error && <p className="teacher-portal-notice error" role="alert">{error}</p>}
            {message && <p className="teacher-portal-notice success" role="status">{message}</p>}
            <div className="teacher-portal-actions">
              <button type="submit" className="primary-button" disabled={saving || !user || !current || !next || !confirm}>
                {saving ? "Changing..." : "Change password"}
              </button>
            </div>
          </form>
        )}
      </section>
    </PortalLayout>
  );
}
