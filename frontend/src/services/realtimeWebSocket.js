import { API_BASE_URL } from "./api.js";
import { auth } from "./firebase.js";

export const REALTIME_TERMINAL_CLOSE_CODE = 4000;

export const REALTIME_RECONNECT_DEFAULTS = Object.freeze({
  initialDelayMs: 500,
  maxDelayMs: 8000,
  maxAttempts: 8,
  jitterRatio: 0.2,
});

function connectionError(type, message, code = null) {
  const error = new Error(message);
  error.connectionType = type;
  error.closeCode = code;
  return error;
}

export function createRealtimeWebSocketConnection({
  user,
  sessionId,
  onMessage,
  onStatus,
  onError,
  WebSocketImpl = globalThis.WebSocket,
  random = Math.random,
  initialDelayMs = REALTIME_RECONNECT_DEFAULTS.initialDelayMs,
  maxDelayMs = REALTIME_RECONNECT_DEFAULTS.maxDelayMs,
  maxAttempts = REALTIME_RECONNECT_DEFAULTS.maxAttempts,
  jitterRatio = REALTIME_RECONNECT_DEFAULTS.jitterRatio,
} = {}) {
  let socket = null;
  let retryTimer = null;
  let connectInFlight = false;
  let stopped = false;
  let generation = 0;
  let retryAttempt = 0;

  const notifyStatus = (status) => onStatus?.(status);
  const notifyError = (error) => onError?.(error);
  const wsBase = (API_BASE_URL || globalThis.location?.origin || "").replace(/^http/, "ws");

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      globalThis.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const fail = (error) => {
    stopped = true;
    clearRetryTimer();
    notifyStatus("failed");
    notifyError(error);
  };

  const scheduleReconnect = (reason) => {
    if (stopped || retryTimer !== null || connectInFlight) return;
    if (retryAttempt >= maxAttempts) {
      fail(connectionError("retry-limit", "The live quiz connection could not be restored."));
      return;
    }

    retryAttempt += 1;
    const baseDelay = Math.min(
      maxDelayMs,
      initialDelayMs * (2 ** (retryAttempt - 1)),
    );
    const jitter = Math.min(1, Math.max(0, random())) * baseDelay * jitterRatio;
    const delay = Math.min(maxDelayMs, baseDelay + jitter);
    notifyStatus("reconnecting");
    if (reason === "server") {
      notifyError(connectionError("server", "The live quiz server interrupted the connection."));
    } else {
      notifyError(connectionError("network", "The live quiz connection was interrupted."));
    }
    retryTimer = globalThis.setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = async () => {
    if (stopped || connectInFlight || socket) return;
    connectInFlight = true;
    const connectionGeneration = ++generation;
    notifyStatus(retryAttempt > 0 ? "reconnecting" : "connecting");

    try {
      await auth?.authStateReady?.();
      const currentUser = auth?.currentUser || user;
      if (
        !currentUser ||
        typeof currentUser.uid !== "string" ||
        currentUser.uid !== user?.uid
      ) {
        throw connectionError("auth", "Your Firebase session is no longer available.");
      }
      const token = await currentUser.getIdToken(true);
      if (stopped || connectionGeneration !== generation) return;
      if (typeof token !== "string" || !token) {
        throw connectionError("auth", "A valid Firebase token could not be obtained.");
      }

      const candidate = new WebSocketImpl(
        `${wsBase}/api/realtime/sessions/${encodeURIComponent(sessionId)}/ws`,
      );
      socket = candidate;
      candidate.onopen = () => {
        if (stopped || socket !== candidate || connectionGeneration !== generation) return;
        notifyStatus("connected");
        candidate.send(JSON.stringify({ token }));
      };
      candidate.onmessage = (event) => {
        if (stopped || socket !== candidate || connectionGeneration !== generation) return;
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          notifyError(connectionError("protocol", "A live quiz update could not be read."));
          return;
        }
        if (message?.type === "state") {
          retryAttempt = 0;
        }
        onMessage?.(message);
      };
      candidate.onerror = () => {
        if (stopped || socket !== candidate || connectionGeneration !== generation) return;
        notifyError(connectionError("network", "The live quiz connection was interrupted."));
      };
      candidate.onclose = (event) => {
        if (socket !== candidate || connectionGeneration !== generation) return;
        socket = null;
        if (stopped) return;
        if (event.code === 1008) {
          fail(connectionError("auth", "Authentication or live quiz access was denied.", 1008));
          return;
        }
        if (event.code === REALTIME_TERMINAL_CLOSE_CODE) {
          stopped = true;
          clearRetryTimer();
          notifyStatus("ended");
          notifyError(connectionError("terminal", "The live quiz session has ended.", event.code));
          return;
        }
        scheduleReconnect(event.code === 1011 ? "server" : "network");
      };
    } catch (error) {
      if (!stopped && connectionGeneration === generation) {
        socket = null;
        fail(
          error?.connectionType === "auth"
            ? error
            : connectionError("token", "Firebase authentication could not be refreshed."),
        );
      }
    } finally {
      connectInFlight = false;
    }
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    generation += 1;
    clearRetryTimer();
    const activeSocket = socket;
    socket = null;
    if (
      activeSocket &&
      typeof activeSocket.close === "function" &&
      activeSocket.readyState < (WebSocketImpl.CLOSING ?? 2)
    ) {
      activeSocket.close();
    }
  };

  connect();
  return { stop };
}
