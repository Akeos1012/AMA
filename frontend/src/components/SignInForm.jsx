import React, { useState } from "react";
import signinImage from "../../assets/images/signin-bg.jpg";
import {
  auth,
  getIdTokenResult,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from "../services/firebase.js";
import { authenticatedFetch } from "../services/api.js";
import "./SignInForm.css";

// School email domain allowed to use "Sign in with Google", e.g. ama.edu.ph.
// Leave VITE_GOOGLE_LOGIN_DOMAIN unset to hide the button.
function googleLoginDomain() {
  return (import.meta.env.VITE_GOOGLE_LOGIN_DOMAIN || "").trim().replace(/^@/, "").toLowerCase();
}

const routeByRole = {
  admin: "/admin/dashboard",
  student: "/student/dashboard",
  teacher: "/teacher/dashboard",
};

function PasswordVisibilityIcon({ isVisible }) {
  return (
    <svg
      aria-hidden="true"
      className="password-visibility-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {isVisible ? (
        <>
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      ) : (
        <>
          <path d="m3 3 18 18" />
          <path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a18.3 18.3 0 0 1-3.1 3.7" />
          <path d="M6.2 6.2C3.5 8 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 3.4-.6" />
          <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        </>
      )}
    </svg>
  );
}

export default function SignInForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const notice = params.get("notice");
    if (!notice) return "";

    window.history.replaceState({}, "", window.location.pathname);
    if (notice === "admin") {
      return "Admin access is not available in this MVP.";
    }
    if (notice === "unconfigured") {
      return "Your account is not configured. Please contact your administrator.";
    }
    return "";
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);
  const googleDomain = googleLoginDomain();
  const isBusy = isSubmitting || isResetting || isGoogleSigningIn;

  function getAuthErrorMessage(error) {
    if (error.code === "auth/invalid-credential") {
      return "The email or password is incorrect.";
    }
    if (error.code === "auth/user-disabled") {
      return "This account is disabled. Please contact your school administrator.";
    }
    if (error.code === "auth/too-many-requests") {
      return "Too many attempts. Please wait a moment and try again.";
    }
    if (error.code === "auth/network-request-failed") {
      return "We could not connect to the login service. Check your connection and try again.";
    }
    return "We could not sign you in. Please try again.";
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setMessage("");
    setIsSubmitting(true);

    try {
      const { user } = await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password,
      );
      const tokenResult = await getIdTokenResult(user, true);

      console.log("Signed-in email:", user.email);
      console.log("Firebase role claim:", tokenResult.claims.role);

      if (!user.uid || !tokenResult.token) {
        throw new Error("Firebase did not return an authenticated identity.");
      }

      const destination = routeByRole[tokenResult.claims.role];
      if (destination) {
        window.location.assign(destination);
      } else {
        setMessage(
          "Your account is not configured. Please contact your administrator.",
        );
      }
    } catch (error) {
      setMessage(getAuthErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setMessage("");
    setIsGoogleSigningIn(true);
    let user = null;
    try {
      const provider = new GoogleAuthProvider();
      // "hd" makes Google suggest school accounts; the backend enforces it.
      provider.setCustomParameters({ hd: googleDomain, prompt: "select_account" });
      ({ user } = await signInWithPopup(auth, provider));
      const email = (user.email || "").toLowerCase();
      const inSchoolDomain = user.emailVerified && email.endsWith(`@${googleDomain}`);
      const tokenResult = await getIdTokenResult(user, true);
      const destination = inSchoolDomain ? routeByRole[tokenResult.claims.role] : null;
      if (destination) {
        window.location.assign(destination);
        return;
      }

      // Not a school account, or an email the school never registered:
      // remove the account Google sign-in may have just created, then sign out.
      try {
        await authenticatedFetch(user, "/api/auth/google/unregistered", { method: "POST" });
      } catch (cleanupError) {
        console.error("Could not discard unregistered Google account:", cleanupError);
      }
      await signOut(auth);
      setMessage(
        inSchoolDomain
          ? "This Google account is not registered in AMA LMS. Please contact your administrator."
          : `Use your @${googleDomain} school account to sign in with Google.`,
      );
    } catch (error) {
      if (
        error.code === "auth/popup-closed-by-user" ||
        error.code === "auth/cancelled-popup-request"
      ) {
        return;
      }
      if (error.code === "auth/account-exists-with-different-credential") {
        setMessage("Sign in with your email and password first, then try Google again.");
        return;
      }
      if (user) await signOut(auth).catch(() => {});
      setMessage(getAuthErrorMessage(error));
    } finally {
      setIsGoogleSigningIn(false);
    }
  }

  async function handlePasswordReset() {
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setMessage("Enter your personal email address to receive a password reset link.");
      return;
    }

    setMessage("");
    setIsResetting(true);
    try {
      await sendPasswordResetEmail(auth, normalizedEmail);
      setMessage("If an account exists for this email, password-reset instructions have been sent.");
    } catch (error) {
      setMessage(
        error.code === "auth/invalid-email"
          ? "Enter a valid email address before requesting a reset."
          : "We could not send reset instructions. Please try again or contact your school administrator.",
      );
    } finally {
      setIsResetting(false);
    }
  }

  return (
    <main className="signin-page">
      <section className="signin-panel">
        <div className="signin-header">
          <h1>AMA LMS</h1>
          <p>Learn today, innovate tomorrow!</p>
          <p>Your learning adventure starts here.</p>
        </div>

        <form id="signin-form" onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="email">Email Address</label>
            <input
              type="email"
              id="email"
              name="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>

          <div className="form-group password-group">
            <label htmlFor="password">Password</label>
            <div className="password-input-wrap">
              <input
                type={showPassword ? "text" : "password"}
                id="password"
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                title={showPassword ? "Hide password" : "Show password"}
              >
                <PasswordVisibilityIcon isVisible={showPassword} />
              </button>
            </div>
          </div>

          <button
            type="submit"
            id="signin-button"
            disabled={isBusy}
          >
            {isSubmitting ? "Signing in..." : "Sign In"}
          </button>

          {/*
            Google sign-in (#22) is turned off for now, until the school domain
            and the Firebase Google provider are set up. To turn it back on,
            uncomment this block and set VITE_GOOGLE_LOGIN_DOMAIN (frontend) and
            ALLOWED_GOOGLE_DOMAINS (backend), e.g. ama.edu.ph.

          {googleDomain && (
            <button
              type="button"
              className="google-signin-button"
              onClick={handleGoogleSignIn}
              disabled={isBusy}
            >
              {isGoogleSigningIn
                ? "Signing in with Google..."
                : `Sign in with Google (@${googleDomain})`}
            </button>
          )}
          */}

          <button
            type="button"
            className="forgot-password-button"
            onClick={handlePasswordReset}
            disabled={isBusy}
          >
            {isResetting ? "Sending reset link..." : "Forgot password?"}
          </button>

          <p id="signin-message" role="alert">
            {message}
          </p>
        </form>

        <p className="signin-help">
          Need an account? Contact your school administrator.
        </p>
      </section>

      <section className="signin-image">
        <img src={signinImage} alt="AMA LMS" />
      </section>
    </main>
  );
}
