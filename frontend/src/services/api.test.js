import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: {
    currentUser: null,
    authStateReady: vi.fn(),
  },
}));

vi.mock("./firebase.js", () => ({ auth: mocks.auth }));

import { authenticatedFetch } from "./api.js";

const success = { status: 200, ok: true };
const unauthorized = { status: 401, ok: false };

function createUser(uid = "user-1") {
  const user = {
    uid,
    getIdToken: vi.fn().mockResolvedValue("initial-token"),
  };
  mocks.auth.currentUser = user;
  return user;
}

beforeEach(() => {
  mocks.auth.currentUser = null;
  mocks.auth.authStateReady.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(success));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("authenticatedFetch", () => {
  it("waits for Firebase initialization and sends the current user's token", async () => {
    const user = createUser();
    const fetchMock = vi.mocked(fetch);

    await authenticatedFetch(user, "/api/lessons");

    expect(mocks.auth.authStateReady).toHaveBeenCalledOnce();
    expect(user.getIdToken).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0][0];
    expect(request).toBeInstanceOf(Request);
    expect(request.url).toBe("http://127.0.0.1:8000/api/lessons");
    expect(request.headers.get("Authorization")).toBe("Bearer initial-token");
  });

  it("does not obtain a token or send the request before auth initialization", async () => {
    const user = createUser();
    let finishInitialization;
    mocks.auth.authStateReady.mockReturnValue(
      new Promise((resolve) => {
        finishInitialization = resolve;
      }),
    );

    const request = authenticatedFetch(user, "/api/lessons");
    await Promise.resolve();

    expect(user.getIdToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    finishInitialization();
    await request;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not send a request if the supplied user is no longer current", async () => {
    const user = createUser();
    mocks.auth.currentUser = { uid: "other-user" };

    await expect(authenticatedFetch(user, "/api/lessons")).rejects.toThrow(
      "Your session changed.",
    );
    expect(user.getIdToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refreshes and retries once after a 401", async () => {
    const user = createUser();
    user.getIdToken
      .mockResolvedValueOnce("initial-token")
      .mockResolvedValueOnce("refreshed-token");
    vi.mocked(fetch)
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(success);

    const response = await authenticatedFetch(user, "/api/admin/users");

    expect(response).toBe(success);
    expect(user.getIdToken).toHaveBeenNthCalledWith(1);
    expect(user.getIdToken).toHaveBeenNthCalledWith(2, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1][0].headers.get("Authorization")).toBe(
      "Bearer refreshed-token",
    );
  });

  it("stops after the single retry also returns 401", async () => {
    const user = createUser();
    user.getIdToken
      .mockResolvedValueOnce("initial-token")
      .mockResolvedValueOnce("refreshed-token");
    vi.mocked(fetch)
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(unauthorized);

    const response = await authenticatedFetch(user, "/api/admin/users");

    expect(response.status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(user.getIdToken).toHaveBeenCalledTimes(2);
  });

  it.each([403, 404, 422, 500])(
    "does not refresh or retry a %i response",
    async (status) => {
      const user = createUser();
      const failure = { status, ok: false };
      vi.mocked(fetch).mockResolvedValueOnce(failure);

      const response = await authenticatedFetch(user, "/api/admin/users");

      expect(response).toBe(failure);
      expect(fetch).toHaveBeenCalledOnce();
      expect(user.getIdToken).toHaveBeenCalledOnce();
    },
  );

  it("surfaces token refresh failures", async () => {
    const user = createUser();
    const refreshError = new Error("Refresh token is no longer valid.");
    user.getIdToken
      .mockResolvedValueOnce("initial-token")
      .mockRejectedValueOnce(refreshError);
    vi.mocked(fetch).mockResolvedValueOnce(unauthorized);

    await expect(
      authenticatedFetch(user, "/api/admin/users"),
    ).rejects.toBe(refreshError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not retry after sign-out or an account switch during refresh", async () => {
    for (const nextUser of [null, { uid: "other-user" }]) {
      const user = createUser();
      user.getIdToken.mockImplementation(async (forceRefresh) => {
        if (forceRefresh) mocks.auth.currentUser = nextUser;
        return forceRefresh ? "refreshed-token" : "initial-token";
      });
      vi.mocked(fetch).mockResolvedValueOnce(unauthorized);

      await expect(
        authenticatedFetch(user, "/api/admin/users"),
      ).rejects.toThrow("Your session changed.");
      expect(fetch).toHaveBeenCalledOnce();
      vi.mocked(fetch).mockClear();
    }
  });

  it("shares a simultaneous token refresh between requests for the same user", async () => {
    const user = createUser();
    let resolveRefresh;
    const refreshedToken = new Promise((resolve) => {
      resolveRefresh = resolve;
    });
    user.getIdToken.mockImplementation((forceRefresh) =>
      forceRefresh ? refreshedToken : Promise.resolve("initial-token"),
    );
    let requestCount = 0;
    vi.mocked(fetch).mockImplementation(async () => {
      requestCount += 1;
      return requestCount <= 2 ? unauthorized : success;
    });

    const first = authenticatedFetch(user, "/api/admin/users");
    const second = authenticatedFetch(user, "/api/admin/classes");
    await vi.waitFor(() =>
      expect(user.getIdToken).toHaveBeenCalledWith(true),
    );
    expect(user.getIdToken.mock.calls.filter(([force]) => force)).toHaveLength(
      1,
    );

    resolveRefresh("refreshed-token");
    await expect(Promise.all([first, second])).resolves.toEqual([
      success,
      success,
    ]);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each(["POST", "PATCH", "DELETE"])(
    "preserves %s method, body, and custom headers on retry",
    async (method) => {
      const user = createUser();
      user.getIdToken
        .mockResolvedValueOnce("initial-token")
        .mockResolvedValueOnce("refreshed-token");
      vi.mocked(fetch)
        .mockResolvedValueOnce(unauthorized)
        .mockResolvedValueOnce(success);

      await authenticatedFetch(user, "/api/admin/users/user-1", {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": "request-123",
        },
        body: JSON.stringify({ enabled: false }),
      });

      const retryRequest = vi.mocked(fetch).mock.calls[1][0];
      expect(retryRequest.method).toBe(method);
      expect(await retryRequest.text()).toBe('{"enabled":false}');
      expect(retryRequest.headers.get("Content-Type")).toBe("application/json");
      expect(retryRequest.headers.get("X-Request-ID")).toBe("request-123");
      expect(retryRequest.headers.get("Authorization")).toBe(
        "Bearer refreshed-token",
      );
    },
  );

  it("allows another refresh after a previous refresh fails", async () => {
    const user = createUser();
    user.getIdToken
      .mockResolvedValueOnce("initial-token")
      .mockRejectedValueOnce(new Error("Temporary refresh failure."))
      .mockResolvedValueOnce("initial-token")
      .mockResolvedValueOnce("refreshed-token");
    vi.mocked(fetch)
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(success);

    await expect(
      authenticatedFetch(user, "/api/admin/users"),
    ).rejects.toThrow("Temporary refresh failure.");
    await expect(
      authenticatedFetch(user, "/api/admin/users"),
    ).resolves.toBe(success);
    expect(user.getIdToken.mock.calls.filter(([force]) => force)).toHaveLength(
      2,
    );
  });
});
