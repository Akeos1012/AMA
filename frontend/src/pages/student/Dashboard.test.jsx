// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudentDashboard from "./Dashboard.jsx";

const mocks = vi.hoisted(() => ({
  user: { uid: "student-1" },
  authenticatedFetch: vi.fn(),
}));

vi.mock("../../services/firebase.js", () => ({
  auth: {},
  getIdTokenResult: vi.fn(async () => ({ claims: { role: "student" } })),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    queueMicrotask(() => callback(mocks.user));
    return vi.fn();
  }),
}));

vi.mock("../../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));

vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ children, title }) => <main><h1>{title}</h1>{children}</main>,
}));

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

beforeEach(() => {
  mocks.authenticatedFetch.mockReset();
  mocks.authenticatedFetch.mockResolvedValue(
    response(200, [{ id: "lesson-1" }, { id: "lesson-2" }]),
  );
});

afterEach(() => cleanup());

describe("student dashboard", () => {
  it("shows a loading value then the available lesson count", async () => {
    let resolveLessons;
    mocks.authenticatedFetch.mockImplementation(
      () => new Promise((resolve) => {
        resolveLessons = resolve;
      }),
    );
    render(<StudentDashboard />);

    expect(screen.getByText("Loading...")).toBeTruthy();
    await waitFor(() => expect(resolveLessons).toBeTypeOf("function"));
    resolveLessons(response(200, [{ id: "lesson-1" }, { id: "lesson-2" }]));
    expect(await screen.findByText("2")).toBeTruthy();
    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(
      mocks.user,
      "/api/lessons",
    );
  });

  it("shows an unavailable count and error when lesson loading fails", async () => {
    mocks.authenticatedFetch.mockResolvedValue(
      response(500, { detail: "Service unavailable." }),
    );
    render(<StudentDashboard />);

    expect(await screen.findByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Unable to load available lessons.")).toBeTruthy();
  });
});
