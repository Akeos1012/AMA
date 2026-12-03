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
import Classes from "./Classes.jsx";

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

vi.mock("./classes/ClassFormDialog.jsx", () => ({ default: () => null }));
vi.mock("./classes/ClassScheduleDialog.jsx", () => ({ default: () => null }));

const accounts = [
  {
    uid: "student-alice",
    display_name: "Alice Adams",
    email: "alice@example.test",
    student_id: "S-100",
    role: "student",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 1",
  },
  {
    uid: "student-bob",
    display_name: "Bob Brown",
    email: "bob@example.test",
    student_id: "S-101",
    role: "student",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 1",
  },
  {
    uid: "student-enrolled",
    display_name: "Chris Current",
    email: "chris@example.test",
    student_id: "S-102",
    role: "student",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 1",
  },
  {
    uid: "student-other-class",
    display_name: "Drew Elsewhere",
    email: "drew@example.test",
    student_id: "S-103",
    role: "student",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 1",
  },
  {
    uid: "student-disabled",
    display_name: "Evan Disabled",
    email: "evan@example.test",
    student_id: "S-104",
    role: "student",
    disabled: true,
    profile_status: "active",
    grade_level: "Grade 1",
  },
  {
    uid: "student-inactive",
    display_name: "Fran Inactive",
    email: "fran@example.test",
    student_id: "S-105",
    role: "student",
    disabled: false,
    profile_status: "inactive",
    grade_level: "Grade 1",
  },
  {
    uid: "student-other-grade",
    display_name: "Gray Grade",
    email: "gray@example.test",
    student_id: "S-106",
    role: "student",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 2",
  },
  {
    uid: "teacher-1",
    display_name: "Taylor Teacher",
    email: "teacher@example.test",
    role: "teacher",
    disabled: false,
    profile_status: "active",
    grade_level: "Grade 1",
  },
];

const classRecords = [
  {
    id: "class-1",
    name: "Grade 1 - A",
    grade_level: "Grade 1",
    section: "A",
    status: "active",
    lead_teacher_uid: null,
    schedule: [],
  },
  {
    id: "class-2",
    name: "Grade 1 - B",
    grade_level: "Grade 1",
    section: "B",
    status: "active",
    lead_teacher_uid: null,
    schedule: [],
  },
];

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function configureApi({
  classStatus = "active",
  accountResponse = response(200, accounts),
  failUid = "",
  pendingUid = "",
  classes: records = classRecords,
} = {}) {
  const memberships = new Map([
    ["class-1", new Set(["student-enrolled"])],
    ["class-2", new Set(["student-other-class"])],
  ]);
  const requests = [];
  const statusChanges = [];
  let currentClassStatus = classStatus;
  let resolvePending;
  mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
    if (endpoint === "/api/admin/users") return Promise.resolve(accountResponse);
    if (endpoint === "/api/admin/subjects") return Promise.resolve(response(200, []));
    if (endpoint === "/api/admin/teacher-assignments") {
      return Promise.resolve(response(200, []));
    }
    if (endpoint === "/api/admin/classes") {
      return Promise.resolve(
        response(
          200,
          records.map((record) =>
            record.id === "class-1"
              ? { ...record, status: currentClassStatus }
              : record,
          ),
        ),
      );
    }

    const classMatch = endpoint.match(/^\/api\/admin\/classes\/([^/]+)$/);
    if (classMatch && options.method === "PATCH") {
      const body = JSON.parse(options.body);
      statusChanges.push({ id: classMatch[1], status: body.status });
      currentClassStatus = body.status;
      const record = records.find((item) => item.id === classMatch[1]);
      return Promise.resolve(
        response(200, { ...record, status: body.status }),
      );
    }

    const membershipMatch = endpoint.match(
      /^\/api\/admin\/classes\/([^/]+)\/memberships$/,
    );
    if (membershipMatch && options.method === "POST") {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (body.student_uid === pendingUid) {
        return new Promise((resolve) => {
          resolvePending = () => {
            memberships.get(body.class_id).add(body.student_uid);
            resolve(
              response(200, {
                id: `membership-${body.student_uid}`,
                class_id: body.class_id,
                student_uid: body.student_uid,
                status: "active",
                created_at: "2026-01-01T00:00:00Z",
                updated_at: "2026-01-01T00:00:00Z",
              }),
            );
          };
        });
      }
      if (body.student_uid === failUid) {
        return Promise.resolve(response(403, { detail: "Not eligible." }));
      }
      memberships.get(body.class_id).add(body.student_uid);
      return Promise.resolve(
        response(200, {
          id: `membership-${body.student_uid}`,
          class_id: body.class_id,
          student_uid: body.student_uid,
          status: "active",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        }),
      );
    }
    if (membershipMatch) {
      const classId = decodeURIComponent(membershipMatch[1]);
      return Promise.resolve(
        response(
          200,
          [...(memberships.get(classId) ?? [])].map((studentUid) => ({
            id: `membership-${studentUid}`,
            class_id: classId,
            student_uid: studentUid,
            status: "active",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          })),
        ),
      );
    }
    return Promise.resolve(response(404, { detail: "Not found." }));
  });
  return {
    requests,
    statusChanges,
    resolvePending: () => resolvePending?.(),
  };
}

async function openStudentsDialog() {
  render(<Classes />);
  const openButton = await screen.findByRole("button", {
    name: "Manage students",
  });
  await userEvent.setup().click(openButton);
  return screen.findByRole("button", { name: "Add Students" });
}

beforeEach(() => {
  window.history.replaceState({}, "", "/admin/classes?class=class-1");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("admin class student assignment", () => {
  it("only offers Add Students for an active class", async () => {
    configureApi({ classStatus: "inactive" });
    render(<Classes />);
    await userEvent.setup().click(
      await screen.findByRole("button", { name: "Manage students" }),
    );

    expect(
      screen.queryByRole("button", { name: "Add Students" }),
    ).toBeNull();
  });

  it("filters eligible students by status, grade, role, and active memberships", async () => {
    configureApi();
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });

    expect(await within(addStudents).findByText("Alice Adams")).toBeTruthy();
    expect(within(addStudents).getByText("Bob Brown")).toBeTruthy();
    expect(
      within(addStudents).getByRole("button", {
        name: "Confirm Assignment",
      }),
    ).toHaveProperty("disabled", true);
    for (const excludedName of [
      "Chris Current",
      "Drew Elsewhere",
      "Evan Disabled",
      "Fran Inactive",
      "Gray Grade",
      "Taylor Teacher",
    ]) {
      expect(within(addStudents).queryByText(excludedName)).toBeNull();
    }
  });

  it("searches eligible students and allows selecting multiple students", async () => {
    configureApi();
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });
    await within(addStudents).findByText("Alice Adams");

    await user.type(
      within(addStudents).getByRole("searchbox", {
        name: "Search eligible students",
      }),
      "bob@",
    );
    expect(within(addStudents).getByText("Bob Brown")).toBeTruthy();
    expect(within(addStudents).queryByText("Alice Adams")).toBeNull();
    await user.click(
      within(addStudents).getByRole("checkbox", { name: /Bob Brown/ }),
    );
    expect(screen.getByText("1 student selected")).toBeTruthy();

    await user.clear(
      within(addStudents).getByRole("searchbox", {
        name: "Search eligible students",
      }),
    );
    await user.click(
      within(addStudents).getByRole("checkbox", {
        name: "Select all eligible students",
      }),
    );
    expect(screen.getByText("2 students selected")).toBeTruthy();
  });

  it("assigns selected students once and refreshes the roster", async () => {
    const api = configureApi({ pendingUid: "student-alice" });
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });
    await within(addStudents).findByText("Alice Adams");
    await user.click(
      within(addStudents).getByRole("checkbox", { name: /Alice Adams/ }),
    );
    const confirmButton = within(addStudents).getByRole("button", {
      name: "Confirm Assignment",
    });

    await user.click(confirmButton);
    expect(
      within(addStudents).getByRole("button", { name: "Assigning..." }),
    ).toHaveProperty("disabled", true);
    await user.click(confirmButton);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toEqual({
      class_id: "class-1",
      student_uid: "student-alice",
      status: "active",
    });
    api.resolvePending();

    expect(
      await screen.findByText(/Assigned 1 of 1 selected student/),
    ).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: /Students/ });
    expect(within(dialog).getByText("2 students in this section")).toBeTruthy();
    expect(within(dialog).getByText("Alice Adams")).toBeTruthy();
    expect(within(dialog).getByText("Chris Current")).toBeTruthy();
  });

  it("reports partial failures and refreshes successful memberships", async () => {
    const api = configureApi({ failUid: "student-bob" });
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });
    await within(addStudents).findByText("Alice Adams");
    await user.click(
      within(addStudents).getByRole("checkbox", {
        name: "Select all eligible students",
      }),
    );
    await user.click(
      within(addStudents).getByRole("button", {
        name: "Confirm Assignment",
      }),
    );

    expect(
      await screen.findByText(/Assigned 1 of 2 selected students/),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Bob Brown: Not eligible.",
    );
    const dialog = screen.getByRole("dialog", { name: /Students/ });
    expect(within(dialog).getByText("2 students in this section")).toBeTruthy();
    await waitFor(() => {
      expect(within(addStudents).queryByText("Alice Adams")).toBeNull();
    });
    expect(within(dialog).getByText("Alice Adams")).toBeTruthy();
    expect(within(addStudents).getByText("Bob Brown")).toBeTruthy();
    expect(api.requests).toHaveLength(2);
  });

  it("shows account retrieval errors and allows retry", async () => {
    configureApi({
      accountResponse: response(503, { detail: "Accounts unavailable." }),
    });
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });

    expect(
      await within(addStudents).findByText(
        /Unable to load student accounts\. Please try again\./,
      ),
    ).toBeTruthy();
    expect(within(addStudents).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows an empty state when no eligible accounts exist", async () => {
    configureApi({ accountResponse: response(200, []) });
    const user = userEvent.setup();
    await openStudentsDialog();
    await user.click(screen.getByRole("button", { name: "Add Students" }));
    const addStudents = screen.getByRole("region", { name: "Add Students" });

    expect(
      await within(addStudents).findByText(
        "No eligible students are available for this class.",
      ),
    ).toBeTruthy();
    expect(
      within(addStudents).getByRole("button", {
        name: "Confirm Assignment",
      }),
    ).toHaveProperty("disabled", true);
  });
});

describe("admin Classes page controls", () => {
  it("keeps the selected class and query-backed page state after refresh", async () => {
    configureApi();
    window.history.replaceState(
      {},
      "",
      "/admin/classes?q=grade&year=all&grade=Grade+1&status=Active&sort=section&dir=desc&class=class-2&page=1",
    );
    render(<Classes />);

    const selectedRow = await screen.findByRole("row", {
      name: /Grade 1 B/,
    });
    expect(selectedRow.getAttribute("aria-selected")).toBe("true");
    expect(
      screen.getByRole("heading", { name: "Grade 1 - B" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(window.location.search).toContain("class=class-2");
      expect(window.location.search).toContain("sort=section");
      expect(window.location.search).toContain("dir=desc");
      expect(window.location.search).toContain("grade=Grade");
      expect(window.location.search).toContain("status=Active");
      expect(window.location.search).toContain("q=grade");
    });
  });

  it("sorts table headers and supports keyboard row selection", async () => {
    configureApi();
    const user = userEvent.setup();
    render(<Classes />);

    const sectionHeader = await screen.findByRole("columnheader", {
      name: "Section",
    });
    expect(
      screen
        .getByRole("columnheader", { name: "Grade Level" })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    await user.click(within(sectionHeader).getByRole("button"));
    expect(sectionHeader.getAttribute("aria-sort")).toBe("ascending");
    await user.click(within(sectionHeader).getByRole("button"));
    expect(sectionHeader.getAttribute("aria-sort")).toBe("descending");

    const sectionBRow = screen.getByRole("row", { name: /Grade 1 B/ });
    sectionBRow.focus();
    await user.keyboard("{Enter}");
    expect(sectionBRow.getAttribute("aria-selected")).toBe("true");
    expect(
      screen.getByRole("heading", { name: "Grade 1 - B" }),
    ).toBeTruthy();
  });

  it("debounces search and clears the active filters", async () => {
    configureApi();
    const user = userEvent.setup();
    render(<Classes />);

    const search = await screen.findByRole("searchbox", {
      name: "Search",
    });
    await user.type(search, "B");
    expect(
      screen.getByRole("button", { name: "Clear filters" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("row", { name: /Grade 1 A/ }),
    ).toBeTruthy();

    await waitFor(() => {
      expect(screen.queryByRole("row", { name: /Grade 1 A/ })).toBeNull();
      expect(screen.getByRole("row", { name: /Grade 1 B/ })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => {
      expect(screen.getByRole("row", { name: /Grade 1 A/ })).toBeTruthy();
      expect(screen.getByRole("row", { name: /Grade 1 B/ })).toBeTruthy();
    });
  });

  it("requires confirmation before deactivating a class and returns focus on cancel", async () => {
    const api = configureApi();
    const user = userEvent.setup();
    render(<Classes />);

    const overflowButton = await screen.findByRole("button", {
      name: "More actions for Grade 1 Section A",
    });
    await user.click(overflowButton);
    await user.click(screen.getByRole("menuitem", { name: "Deactivate" }));
    const dialog = screen.getByRole("alertdialog", {
      name: "Deactivate Grade 1 - A?",
    });
    expect(dialog.textContent).toContain("1 enrolled student");
    expect(api.statusChanges).toHaveLength(0);
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBe(document.activeElement);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(document.activeElement).toBe(overflowButton);

    await user.click(overflowButton);
    await user.click(screen.getByRole("menuitem", { name: "Deactivate" }));
    const confirmDialog = screen.getByRole("alertdialog", {
      name: "Deactivate Grade 1 - A?",
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Deactivate" }),
    );
    await waitFor(() => {
      expect(api.statusChanges).toEqual([
        { id: "class-1", status: "inactive" },
      ]);
    });
    expect(
      await screen.findByRole("button", { name: "Activate" }),
    ).toBeTruthy();
  });

  it("shows a first-class empty state when there are no classes", async () => {
    configureApi({ classes: [] });
    render(<Classes />);

    expect(await screen.findByText("No classes yet.")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "+ Create Class" }),
    ).toHaveLength(2);
  });
});
