import { useEffect, useState } from "react";
import { auth, getIdTokenResult, onAuthStateChanged } from "./firebase.js";
import { authenticatedFetch } from "./api.js";

/**
 * Signed-in user for a portal page. Sends visitors who are signed out to
 * /login and anyone with a different role to the "not configured" notice.
 * Returns { user, status } where status is "checking" | "ready" | "error".
 */
export function usePortalUser(role) {
  const [state, setState] = useState({ user: null, status: "checking" });

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }
        try {
          const tokenResult = await getIdTokenResult(user, true);
          if (tokenResult.claims.role !== role) {
            window.location.replace("/login?notice=unconfigured");
            return;
          }
          if (active) setState({ user, status: "ready" });
        } catch (error) {
          console.error("Account verification failed:", error);
          if (active) setState({ user: null, status: "error" });
        }
      },
      (error) => {
        console.error("Account verification failed:", error);
        if (active) setState({ user: null, status: "error" });
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [role]);

  return state;
}

/** GET/POST JSON through authenticatedFetch; throws Error(detail) on failure. */
export async function fetchJson(user, endpoint, options = {}) {
  const init = { ...options };
  if (options.body !== undefined && typeof options.body !== "string") {
    init.body = JSON.stringify(options.body);
    init.headers = { "Content-Type": "application/json", ...(options.headers ?? {}) };
  }
  const response = await authenticatedFetch(user, endpoint, init);
  if (response.status === 204) return null;
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = data?.detail;
    throw new Error(
      typeof detail === "string"
        ? detail
        : Array.isArray(detail)
          ? detail.map((issue) => issue?.msg).filter(Boolean).join(" ") ||
            `Request failed (${response.status}).`
          : `Request failed (${response.status}).`,
    );
  }
  return data;
}
