// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { uid: "t1", email: "t1@ama.edu.ph", providerData: [{ providerId: "password" }] },
  role: "teacher",
  authenticatedFetch: vi.fn(),
  reauthenticate: vi.fn(async () => {}),
  updatePassword: vi.fn(async () => {}),
}));

vi.mock("../../services/firebase.js", () => ({
  auth: { currentUser: null },
  getIdTokenResult: vi.fn(async () => ({ claims: { role: mocks.role } })),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    queueMicrotask(() => callback(mocks.user));
    return vi.fn();
  }),
  EmailAuthProvider: { credential: (email, password) => ({ email, password }) },
  reauthenticateWithCredential: (...args) => mocks.reauthenticate(...args),
  updatePassword: (...args) => mocks.updatePassword(...args),
}));
vi.mock("../../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));
vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ title, children }) => <main><h1>{title}</h1>{children}</main>,
}));

import ActivityCalendar, { manilaDateKey } from "../../components/calendar/ActivityCalendar.jsx";
import TeacherCalendar from "./Calendar.jsx";
import TeacherAttendance, { manilaToday } from "./Attendance.jsx";
import FacultyLoad from "./FacultyLoad.jsx";
import PasswordPage from "./Password.jsx";

const json = (status, data) => ({ ok: status < 300, status, json: async () => data });

const classes = [
  {
    id: "7a",
    grade_level: "Grade 7",
    section: "A",
    is_adviser: true,
    school_year: "2026-2027",
    student_count: 2,
    assigned_subjects: [{ id: "math", name: "Math", code: "MATH" }],
    schedule: [
      { id: "s1", day: "Monday", start_time: "08:00", end_time: "09:30", subject_id: "math", teacher_uid: "t1" },
      { id: "s2", day: "Wednesday", start_time: "08:00", end_time: "09:00", subject_id: "math", teacher_uid: "t1" },
    ],
  },
];

function route(handlers) {
  mocks.authenticatedFetch.mockImplementation(async (_user, endpoint, options = {}) => {
    for (const [match, handler] of handlers) {
      if (endpoint.startsWith(match) && (handler.method ?? "GET") === (options.method ?? "GET")) {
        return handler.respond(endpoint, options);
      }
    }
    throw new Error(`Unexpected request ${options.method ?? "GET"} ${endpoint}`);
  });
}

beforeEach(() => {
  mocks.authenticatedFetch.mockReset();
  mocks.reauthenticate.mockClear();
  mocks.updatePassword.mockClear();
  mocks.role = "teacher";
});
afterEach(() => cleanup());

describe("ActivityCalendar", () => {
  it("files events under the Philippine date, not the UTC date", () => {
    // 17:00 UTC on Dec 14 is 01:00 on Dec 15 in Manila.
    expect(manilaDateKey("2026-12-14T17:00:00Z")).toBe("2026-12-15");
    render(
      <ActivityCalendar
        now={new Date("2026-12-10T00:00:00Z")}
        events={[{ id: "q1", title: "Fractions Quiz", at: "2026-12-14T17:00:00Z", kind: "due" }]}
      />,
    );
    const cell = screen.getByRole("gridcell", { name: /December 15, 1 item/ });
    expect(within(cell).getByText(/Fractions Quiz/)).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Upcoming due dates" })).getByText("Fractions Quiz")).toBeTruthy();
  });

  it("moves between months", async () => {
    render(<ActivityCalendar now={new Date("2026-12-10T00:00:00Z")} events={[]} />);
    expect(screen.getByRole("heading", { name: "December 2026" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByRole("heading", { name: "January 2027" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("heading", { name: "December 2026" })).toBeTruthy();
  });
});

describe("Teacher calendar page", () => {
  it("shows published quizzes on their opening and due dates with sections", async () => {
    const soon = new Date(Date.now() + 2 * 86400000).toISOString();
    const later = new Date(Date.now() + 3 * 86400000).toISOString();
    route([
      ["/api/quizzes/published", { respond: () => json(200, [
        { id: "q1", title: "Draft title", published_title: "Fractions Quiz", opening_at: soon, closing_at: later, target_class_id: "7a", target_class_ids: ["7a"] },
      ]) }],
      ["/api/teacher/classes", { respond: () => json(200, classes) }],
    ]);
    render(<TeacherCalendar />);
    const upcoming = await screen.findByRole("region", { name: "Upcoming due dates" });
    expect(within(upcoming).getByText("Fractions Quiz")).toBeTruthy();
    expect(within(upcoming).getByText("Quiz · Grade 7 - A")).toBeTruthy();
  });
});

describe("Attendance (HRIS)", () => {
  it("marks unmarked students present and saves the whole day", async () => {
    const today = manilaToday();
    let saved;
    route([
      ["/api/teacher/classes", { respond: () => json(200, classes) }],
      ["/api/teacher/attendance?", { respond: () => json(200, {
        class_id: "7a", subject_id: "math", attendance_date: today, recorded: false,
        students: [
          { student_uid: "s2", name: "Ana", status: null, remarks: null },
          { student_uid: "s1", name: "Ben", status: null, remarks: null },
        ],
      }) }],
      ["/api/teacher/attendance", { method: "PUT", respond: (_endpoint, options) => {
        saved = JSON.parse(options.body);
        return json(200, { class_id: "7a", subject_id: "math", attendance_date: today, recorded: true,
          students: saved.records.map((record) => ({ ...record, name: record.student_uid })) });
      } }],
    ]);
    const user = userEvent.setup();
    render(<TeacherAttendance />);

    await screen.findByText("Not recorded yet for this day.");
    await user.click(screen.getByRole("button", { name: "Save attendance" }));
    expect(screen.getByRole("alert").textContent).toContain("2 still unmarked");

    await user.click(within(screen.getByRole("radiogroup", { name: "Status for Ben" })).getByLabelText("Late"));
    await user.type(screen.getByLabelText("Remarks for Ben"), "Traffic");
    await user.click(screen.getByRole("button", { name: "Mark unmarked as present" }));
    await user.click(screen.getByRole("button", { name: "Save attendance" }));

    expect(await screen.findByText("Attendance saved.")).toBeTruthy();
    expect(saved).toEqual({
      class_id: "7a",
      subject_id: "math",
      attendance_date: today,
      records: [
        { student_uid: "s2", status: "present", remarks: null },
        { student_uid: "s1", status: "late", remarks: "Traffic" },
      ],
    });
  });
});

describe("Faculty Load", () => {
  it("totals weekly hours from the teacher's own time slots", async () => {
    route([["/api/teacher/classes", { respond: () => json(200, classes) }]]);
    render(<FacultyLoad />);
    const summary = await screen.findByLabelText("Faculty load summary");
    expect(within(summary).getByText("2.5 hrs")).toBeTruthy();
    expect(within(summary).getByText("Grade 7 - A")).toBeTruthy();
    expect(screen.getByText("08:00–09:30 Math (Grade 7 - A)")).toBeTruthy();
  });
});

describe("Password", () => {
  it("validates, re-authenticates, then updates the password", async () => {
    const user = userEvent.setup();
    render(<PasswordPage />);
    await screen.findByLabelText("Current password");
    await user.type(screen.getByLabelText("Current password"), "old-pass-1");
    await user.type(screen.getByLabelText("New password"), "new-pass-1");
    await user.type(screen.getByLabelText("Confirm new password"), "new-pass-2");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByRole("alert").textContent).toBe("The new passwords do not match.");
    expect(mocks.updatePassword).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "new-pass-1");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("Your password was changed.")).toBeTruthy();
    expect(mocks.reauthenticate).toHaveBeenCalledWith(mocks.user, { email: "t1@ama.edu.ph", password: "old-pass-1" });
    expect(mocks.updatePassword).toHaveBeenCalledWith(mocks.user, "new-pass-1");
  });

  it("explains that Google-only accounts have no password here", async () => {
    mocks.user = { ...mocks.user, providerData: [{ providerId: "google.com" }] };
    render(<PasswordPage />);
    expect(await screen.findByText(/You sign in with Google/)).toBeTruthy();
    mocks.user = { ...mocks.user, providerData: [{ providerId: "password" }] };
  });
});
