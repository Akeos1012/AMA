// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Teachers from "./Teachers.jsx";

const mocks = vi.hoisted(() => ({
  user: { uid: "admin-1" },
  authenticatedFetch: vi.fn(),
}));

vi.mock("../../services/firebase.js", () => ({
  auth: mocks,
  getIdTokenResult: vi.fn(async () => ({ claims: { role: "admin" } })),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    queueMicrotask(() => callback(mocks.user));
    return vi.fn();
  }),
}));

vi.mock("../../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));

vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ children, headerAction }) => (
    <main>
      {headerAction}
      {children}
    </main>
  ),
}));

function response(data) {
  return {
    ok: true,
    status: 200,
    json: async () => data,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
});

describe("admin Teachers query links", () => {
  it("opens a prefilled subject assignment from a class detail link", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/teachers?grade=Grade+1&class=class-1&subject=subject-1",
    );
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/admin/users") {
        return Promise.resolve(
          response([
            {
              uid: "teacher-1",
              role: "teacher",
              disabled: false,
              profile_status: "active",
              display_name: "Taylor Teacher",
              email: "taylor@example.test",
              employee_id: "T-1",
            },
          ]),
        );
      }
      if (endpoint === "/api/admin/classes") {
        return Promise.resolve(
          response([
            {
              id: "class-1",
              name: "Grade 1 - A",
              grade_level: "Grade 1",
              section: "A",
              status: "active",
            },
          ]),
        );
      }
      if (endpoint === "/api/admin/subjects") {
        return Promise.resolve(
          response([
            {
              id: "subject-1",
              name: "Mathematics",
              code: "MATH",
              status: "active",
              grade_levels: ["Grade 1"],
              teacher_ids: ["teacher-1"],
            },
          ]),
        );
      }
      if (endpoint === "/api/admin/teacher-assignments") {
        return Promise.resolve(response([]));
      }
      throw new Error(`Unexpected API endpoint: ${endpoint}`);
    });

    render(<Teachers />);
    await screen.findByRole("dialog", { name: "Assign Subject" });
    expect(
      screen.getByRole("combobox", { name: "Grade Level" }).value,
    ).toBe("Grade 1");
    expect(
      screen.getByRole("combobox", { name: "Class Section" }).value,
    ).toBe("class-1");
    expect(
      screen.getByRole("combobox", { name: "Subject" }).value,
    ).toBe("subject-1");

  });
});
