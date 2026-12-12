import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRealtimeWebSocketConnection } from "./realtimeWebSocket.js";

const mocks = vi.hoisted(() => ({
  auth: {
    currentUser: null,
    authStateReady: vi.fn(async () => undefined),
  },
}));

vi.mock("./firebase.js", () => ({ auth: mocks.auth }));

class FakeWebSocket {
  static CLOSING = 2;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  send(message) {
    this.sent.push(message);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSING;
  }
}

async function flushAsyncWork() {
  await Promise.resolve();
  await Promise.resolve();
}

function createConnection(overrides = {}) {
  const user = {
    uid: "student-1",
    getIdToken: vi.fn(async () => "fresh-token"),
  };
  mocks.auth.currentUser = user;
  return {
    user,
    lifecycle: createRealtimeWebSocketConnection({
      user,
      sessionId: "session-1",
      WebSocketImpl: FakeWebSocket,
      jitterRatio: 0,
      ...overrides,
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  mocks.auth.currentUser = null;
  mocks.auth.authStateReady.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("realtime WebSocket lifecycle", () => {
  it("force-refreshes the token and authenticates after socket open", async () => {
    const onMessage = vi.fn();
    const { user } = createConnection({ onMessage });
    await flushAsyncWork();
    const socket = FakeWebSocket.instances[0];
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ type: "state", data: { status: "active" } }) });

    expect(user.getIdToken).toHaveBeenCalledWith(true);
    expect(JSON.parse(socket.sent[0])).toEqual({ token: "fresh-token" });
    expect(onMessage).toHaveBeenCalledWith({ type: "state", data: { status: "active" } });
  });

  it("reconnects after a 1011 close with bounded exponential backoff", async () => {
    const { lifecycle, user } = createConnection();
    await flushAsyncWork();
    const first = FakeWebSocket.instances[0];
    first.onopen();
    first.onmessage({ data: JSON.stringify({ type: "state", data: {} }) });
    first.onclose({ code: 1011 });
    expect(FakeWebSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    await flushAsyncWork();
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(user.getIdToken).toHaveBeenCalledTimes(2);
    lifecycle.stop();
  });

  it("stops retrying after an authentication close", async () => {
    const onStatus = vi.fn();
    const { lifecycle } = createConnection({ onStatus });
    await flushAsyncWork();
    FakeWebSocket.instances[0].onclose({ code: 1008 });
    await vi.advanceTimersByTimeAsync(60000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onStatus).toHaveBeenLastCalledWith("failed");
    lifecycle.stop();
  });

  it("stops retrying and notifies the owner after a terminal close", async () => {
    const onStatus = vi.fn();
    const onError = vi.fn();
    const { lifecycle } = createConnection({ onStatus, onError });
    await flushAsyncWork();
    FakeWebSocket.instances[0].onclose({ code: 4000, reason: "Realtime session ended." });
    await vi.advanceTimersByTimeAsync(60000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onStatus).toHaveBeenLastCalledWith("ended");
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ connectionType: "terminal", closeCode: 4000 }),
    );
    lifecycle.stop();
  });

  it("does not create a socket when token refresh fails", async () => {
    const onError = vi.fn();
    const { user, lifecycle } = createConnection({ onError });
    user.getIdToken.mockRejectedValueOnce(new Error("refresh failed"));
    await flushAsyncWork();

    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ connectionType: "token" }));
    lifecycle.stop();
  });

  it("cancels pending retries and ignores stale callbacks during cleanup", async () => {
    const onMessage = vi.fn();
    const { lifecycle } = createConnection({ onMessage });
    await flushAsyncWork();
    const first = FakeWebSocket.instances[0];
    first.onclose({ code: 1011 });
    lifecycle.stop();
    first.onmessage({ data: JSON.stringify({ type: "state", data: { stale: true } }) });
    await vi.advanceTimersByTimeAsync(60000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("stops after the configured retry maximum", async () => {
    const onStatus = vi.fn();
    const { lifecycle } = createConnection({ maxAttempts: 2, onStatus });
    await flushAsyncWork();
    FakeWebSocket.instances[0].onclose({ code: 1011 });
    await vi.advanceTimersByTimeAsync(500);
    await flushAsyncWork();
    FakeWebSocket.instances[1].onclose({ code: 1011 });
    await vi.advanceTimersByTimeAsync(1000);
    await flushAsyncWork();
    FakeWebSocket.instances[2].onclose({ code: 1011 });
    await flushAsyncWork();

    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(onStatus).toHaveBeenLastCalledWith("failed");
    lifecycle.stop();
  });
});
