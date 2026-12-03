import { auth } from "./firebase.js";

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");
const tokenRefreshes = new WeakMap();

function createRequestId() {
  return (
    globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

function logDiagnostic(context, event, details = {}) {
  console.info("[auth-diagnostic]", {
    event,
    timestamp: new Date().toISOString(),
    requestId: context.requestId,
    endpoint: context.endpoint,
    method: context.method,
    ...details,
  });
}

function assertCurrentUser(user, context, attempt) {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== user.uid) {
    logDiagnostic(context, "request_stopped", {
      attempt,
      reason: currentUser ? "user_changed" : "signed_out",
    });
    throw new Error("Your session changed. Sign in again to continue.");
  }
}

function getTokenRefresh(user) {
  let refresh = tokenRefreshes.get(user);
  if (!refresh) {
    refresh = Promise.resolve().then(() => user.getIdToken(true));
    tokenRefreshes.set(user, refresh);
    refresh.then(
      () => {
        if (tokenRefreshes.get(user) === refresh) tokenRefreshes.delete(user);
      },
      () => {
        if (tokenRefreshes.get(user) === refresh) tokenRefreshes.delete(user);
      },
    );
  }
  return refresh;
}

function withAuthorization(headersInit, token, requestId) {
  const headers = new Headers(headersInit);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Request-ID", requestId);
  return headers;
}

export async function authenticatedFetch(user, endpoint, options = {}) {
  const suppliedRequestId = new Headers(options.headers).get("X-Request-ID");
  const context = {
    requestId:
      suppliedRequestId && /^[A-Za-z0-9._:-]{1,128}$/.test(suppliedRequestId)
        ? suppliedRequestId
        : createRequestId(),
    endpoint,
    method: options.method ?? "GET",
  };
  logDiagnostic(context, "request_started", { attempt: 1 });

  if (!user || typeof user.uid !== "string" || !user.uid) {
    throw new Error("An authenticated user is required for this request.");
  }

  await auth.authStateReady();
  assertCurrentUser(user, context, 1);

  const token = await user.getIdToken();
  assertCurrentUser(user, context, 1);

  const request = new Request(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers: withAuthorization(options.headers, token, context.requestId),
  });
  const response = await fetch(request.clone());
  logDiagnostic(context, "initial_response", {
    attempt: 1,
    status: response.status,
  });
  assertCurrentUser(user, context, 1);
  if (response.status !== 401) return response;

  assertCurrentUser(user, context, 1);
  logDiagnostic(context, "token_refresh_started", { attempt: 2 });
  let refreshedToken;
  try {
    refreshedToken = await getTokenRefresh(user);
  } catch (error) {
    logDiagnostic(context, "token_refresh_failed", { attempt: 2 });
    assertCurrentUser(user, context, 2);
    throw error;
  }
  logDiagnostic(context, "token_refresh_succeeded", { attempt: 2 });
  assertCurrentUser(user, context, 2);

  const retryRequest = new Request(request, {
    headers: withAuthorization(
      request.headers,
      refreshedToken,
      context.requestId,
    ),
  });
  const retryResponse = await fetch(retryRequest);
  logDiagnostic(context, "retry_response", {
    attempt: 2,
    status: retryResponse.status,
  });
  assertCurrentUser(user, context, 2);
  return retryResponse;
}
