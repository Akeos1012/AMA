// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Subjects from "./Subjects.jsx";

const mocks = vi.hoisted(() => ({
  user: { uid: "admin-1" },
  authenticatedFetch: vi.fn(),
}));

vi.mock("../../services/firebase.js", () => ({
  auth: { currentUser: mocks.user },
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

vi.mock("./subjects/SubjectFormDialog.jsx", () => ({
  default: () => null,
}));

const subjects = [
  {
    id: "subject-history",
    name: "History",
    code: "HIS",
    description: "Local history",
    grade_levels: ["Grade 6", "Grade 2", "Grade 1", "Grade 4"],
    status: "active",
    teacher_ids: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-02-01T00:00:00Z",
  },
  {
    id: "subject-math",
    name: "Math",
    code: "MAT",
    description: "",
    grade_levels: ["Grade 1", "Grade 2", "Grade 3"],
    status: "active",
    teacher_ids: [],
  },
];

const classes = [
  {
    id: "class-1",
    grade_level: "Grade 1",
    section: "A",
    status: "active",
  },
];

const assignments = [
  {
    id: "assignment-1",
    class_id: "class-1",
    subject_id: "subject-history",
    teacher_uid: "teacher-1",
    status: "active",
  },
];

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function configureApi() {
  let currentSubjects = subjects;
  mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
    if (endpoint === "/api/admin/subjects" && options.method === "PATCH") {
      const { status } = JSON.parse(options.body);
      currentSubjects = currentSubjects.map((subject) =>
        subject.id === endpoint.split("/").pop()
          ? { ...subject, status }
          : subject,
      );
      return Promise.resolve(response({}));
    }
    if (endpoint.startsWith("/api/admin/subjects/")) {
      const { status } = JSON.parse(options.body);
      const id = endpoint.split("/").pop();
      currentSubjects = currentSubjects.map((subject) =>
        subject.id === id ? { ...subject, status } : subject,
      );
      return Promise.resolve(response({}));
    }
    if (endpoint === "/api/admin/subjects") {
      return Promise.resolve(response(currentSubjects));
    }
    if (endpoint === "/api/admin/users") {
      return Promise.resolve(
        response([
          {
            uid: "teacher-1",
            role: "teacher",
            display_name: "Taylor Teacher",
            profile_status: "active",
          },
        ]),
      );
    }
    if (endpoint === "/api/admin/classes") {
      return Promise.resolve(response(classes));
    }
    if (endpoint === "/api/admin/teacher-assignments") {
      return Promise.resolve(response(assignments));
    }
    throw new Error(`Unexpected API request: ${endpoint}`);
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/admin/subjects");
  configureApi();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Admin Subjects", () => {
  it("sorts by code and displays grades in sorted, collapsed ranges", async () => {
    render(<Subjects />);

    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows[1].textContent).toContain("History");
    expect(rows[1].textContent).toContain("Grades 1-2, 4, 6");
    expect(rows[2].textContent).toContain("Grades 1-3");
    expect(screen.getByText(/2\s+subjects/)).toBeTruthy();

    expect(
      within(table)
        .getByRole("columnheader", { name: /code/i })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    await userEvent.click(screen.getByRole("button", { name: "Code" }));
    expect(within(table).getAllByRole("row")[1].textContent).toContain("Math");
    await userEvent.click(screen.getByRole("button", { name: "Subject" }));
    expect(
      within(table)
        .getByRole("columnheader", { name: /subject/i })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    expect(within(table).getAllByRole("row")[1].textContent).toContain("History");
  });

  it("persists row selection and shows active section assignments", async () => {
    render(<Subjects />);

    expect(
      await screen.findByText("Select a subject to see details."),
    ).toBeTruthy();
    const historyRow = screen.getByRole("row", { name: /History HIS/ });
    await userEvent.click(historyRow);

    expect(window.location.search).toContain("subject=subject-history");
    expect(screen.getByText("Sections offering this subject")).toBeTruthy();
    expect(screen.getByText("Taylor Teacher")).toBeTruthy();
    expect(screen.getByText("Grade 1 · A")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Go to the Teachers tab" }).getAttribute("href"),
    ).toBe("/admin/teachers");
    const mathRow = screen.getByRole("row", { name: /Math MAT/ });
    mathRow.focus();
    await userEvent.keyboard("{Enter}");
    expect(window.location.search).toContain("subject=subject-math");
    expect(screen.getByText("No description")).toBeTruthy();

    window.history.replaceState(null, "", "/admin/subjects?subject=subject-history");
    cleanup();
    render(<Subjects />);
    expect(await screen.findByText("Local history")).toBeTruthy();
  });

  it("requires confirmation before deactivating a subject", async () => {
    render(<Subjects />);

    await screen.findByRole("table");
    await userEvent.click(
      document.querySelector('summary[aria-label="More actions for History"]'),
    );
    const historyRow = screen.getByRole("row", { name: /History HIS/ });
    await userEvent.click(
      within(historyRow).getByRole("button", { name: "Deactivate" }),
    );
    expect(
      screen.getByRole("alertdialog", { name: "Deactivate subject?" }).textContent,
    ).toContain("History");
    expect(
      mocks.authenticatedFetch.mock.calls.some(
        ([, endpoint, options]) =>
          endpoint === "/api/admin/subjects/subject-history" &&
          options?.method === "PATCH",
      ),
    ).toBe(false);

    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Deactivate",
      }),
    );
    await waitFor(() => {
      expect(
        mocks.authenticatedFetch.mock.calls.some(
          ([, endpoint, options]) =>
            endpoint === "/api/admin/subjects/subject-history" &&
            options?.method === "PATCH",
        ),
      ).toBe(true);
    });
  });

  it("shows a clearable empty state when search has no matches", async () => {
    render(<Subjects />);

    await screen.findByRole("table");
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search" }),
      "not a subject",
    );
    expect(await screen.findByText("No subjects match your filters.")).toBeTruthy();
    await userEvent.click(
      screen.getAllByRole("button", { name: "Clear filters" }).at(-1),
    );
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});
