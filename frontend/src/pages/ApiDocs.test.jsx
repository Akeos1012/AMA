// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  auth: {
    currentUser: null,
    authStateReady: vi.fn(),
  },
  swaggerProps: null,
}));

vi.mock("../services/firebase.js", () => ({ auth: mocks.auth }));
vi.mock("swagger-ui-react", () => ({
  default: (props) => {
    mocks.swaggerProps = props;
    return null;
  },
}));

import ApiDocs, { firebaseAuthRequestInterceptor } from "./ApiDocs.jsx";
import { API_BASE_URL } from "../services/api.js";

const apiOrigin = new URL(API_BASE_URL).origin;

beforeEach(() => {
  mocks.auth.currentUser = null;
  mocks.auth.authStateReady.mockResolvedValue(undefined);
  mocks.swaggerProps = null;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ info: { title: "AMA LMS API" }, paths: {} }),
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("firebaseAuthRequestInterceptor", () => {
  it("adds the current user's token only to configured backend API requests", async () => {
    const user = {
      uid: "teacher-1",
      getIdToken: vi.fn().mockResolvedValue("live-id-token"),
    };
    mocks.auth.currentUser = user;
    const request = {
      url: `${apiOrigin}/api/lessons`,
      headers: {},
    };

    await expect(firebaseAuthRequestInterceptor(request)).resolves.toBe(request);

    expect(mocks.auth.authStateReady).toHaveBeenCalledOnce();
    expect(user.getIdToken).toHaveBeenCalledOnce();
    expect(request.headers.Authorization).toBe("Bearer live-id-token");
  });

  it.each([
    ["another origin", `https://attacker.example/api/lessons`],
    ["a non-API path", `${apiOrigin}/openapi.json`],
    ["an API path prefix lookalike", `${apiOrigin}/apiary/lessons`],
  ])("does not add a token for %s", async (_label, url) => {
    const user = {
      uid: "teacher-1",
      getIdToken: vi.fn().mockResolvedValue("live-id-token"),
    };
    mocks.auth.currentUser = user;
    const request = { url, headers: {} };

    await firebaseAuthRequestInterceptor(request);

    expect(user.getIdToken).not.toHaveBeenCalled();
    expect(mocks.auth.authStateReady).not.toHaveBeenCalled();
    expect(request.headers.Authorization).toBeUndefined();
  });

  it("removes stale or manually supplied auth when signed out", async () => {
    const request = {
      url: `${apiOrigin}/api/lessons`,
      headers: { authorization: "Bearer old-token" },
    };

    await firebaseAuthRequestInterceptor(request);

    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers.Authorization).toBeUndefined();
  });

  it("stops if the Firebase account changes while obtaining a token", async () => {
    const nextUser = { uid: "student-2" };
    const user = {
      uid: "teacher-1",
      getIdToken: vi.fn().mockImplementation(async () => {
        mocks.auth.currentUser = nextUser;
        return "teacher-token";
      }),
    };
    mocks.auth.currentUser = user;
    const request = {
      url: `${apiOrigin}/api/lessons`,
      headers: {},
    };

    await expect(firebaseAuthRequestInterceptor(request)).rejects.toThrow(
      "Your Firebase session changed.",
    );
    expect(request.headers.Authorization).toBeUndefined();
  });
});

it("loads OpenAPI with the configured server and disables authorization persistence", async () => {
  render(<ApiDocs />);

  await waitFor(() => expect(mocks.swaggerProps?.spec).toBeDefined());

  const apiBase = API_BASE_URL.replace(/\/+$/, "");
  expect(fetch).toHaveBeenCalledWith(`${apiBase}/openapi.json`);
  expect(mocks.swaggerProps.spec.servers).toEqual([{ url: apiBase }]);
  expect(mocks.swaggerProps.persistAuthorization).toBe(false);
  expect(mocks.swaggerProps.requestInterceptor).toBe(
    firebaseAuthRequestInterceptor,
  );
});
