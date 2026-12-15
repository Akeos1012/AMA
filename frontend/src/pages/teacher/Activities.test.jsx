// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { uid: "u1" },
  role: "teacher",
  authenticatedFetch: vi.fn(),
}));

vi.mock("../../services/firebase.js", () => ({
  auth: {},
  getIdTokenResult: vi.fn(async () => ({ claims: { role: mocks.role } })),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    queueMicrotask(() => callback(mocks.user));
    return vi.fn();
  }),
}));
vi.mock("../../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));
vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ title, headerAction, children }) => <main><h1>{title}</h1>{headerAction}{children}</main>,
}));

import TeacherActivities from "./Activities.jsx";
import StudentActivities from "../student/StudentActivities.jsx";

const json = (status, data) => ({ ok: status < 300, status, json: async () => data });
const classes = [
  { id: "7a", grade_level: "Grade 7", section: "A", assigned_subjects: [{ id: "sci", name: "Science" }] },
  { id: "7b", grade_level: "Grade 7", section: "B", assigned_subjects: [{ id: "sci", name: "Science" }] },
];
const activity = {
  id: "act-1", teacher_id: "u1", subject_id: "sci", class_id: "7a", class_ids: ["7a", "7b"], module_id: null,
  title: "Lab Report", instructions: "Upload it.", due_at: "2030-01-10T09:00:00Z", points: 50,
  allow_late_submissions: false, status: "published", published_at: null,
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  attachments: [], submitted_count: 1, graded_count: 0,
};

function route(handlers) {
  mocks.authenticatedFetch.mockImplementation(async (_user, endpoint, options = {}) => {
    const method = options.method ?? "GET";
    const handler = handlers[`${method} ${endpoint}`];
    if (!handler) throw new Error(`Unexpected request ${method} ${endpoint}`);
    return handler(options);
  });
}

beforeEach(() => {
  mocks.authenticatedFetch.mockReset();
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Teacher activities", () => {
  it("creates an activity for two sections with a Manila due date", async () => {
    mocks.role = "teacher";
    let body;
    route({
      "GET /api/teacher/classes?include_students=false": () => json(200, classes),
      "GET /api/modules": () => json(200, []),
      "GET /api/activities": () => json(200, []),
      "POST /api/activities": (options) => {
        body = JSON.parse(options.body);
        return json(201, { ...activity, ...body, status: "draft", submitted_count: 0 });
      },
    });
    const user = userEvent.setup();
    render(<TeacherActivities />);
    await screen.findByText(/No activities yet/);

    await user.click(screen.getByRole("button", { name: "Create activity" }));
    await user.type(screen.getByLabelText("Activity title"), "Lab Report");
    await user.click(within(screen.getByRole("group", { name: "Sections" })).getByRole("checkbox", { name: "Grade 7 - B" }));
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2030-01-10T17:00" } });
    await user.clear(screen.getByLabelText("Points"));
    await user.type(screen.getByLabelText("Points"), "50");
    await user.click(within(screen.getByRole("region", { name: "Create activity" })).getByRole("button", { name: "Create activity" }));

    expect(await screen.findByText(/Activity created as a draft/)).toBeTruthy();
    expect(body).toMatchObject({
      title: "Lab Report",
      subject_id: "sci",
      class_id: "7a",
      class_ids: ["7a", "7b"],
      due_at: "2030-01-10T09:00:00.000Z",
      points: 50,
      allow_late_submissions: false,
    });
    expect(screen.getByLabelText("Attach files")).toBeTruthy();
  });

  it("grades in SpeedGrader: previews the PDF, saves, and moves to the next student", async () => {
    mocks.role = "teacher";
    const grades = [];
    const pdf = { id: "f1", original_name: "report.pdf", content_type: "application/pdf", size_bytes: 2048, created_at: "2030-01-09T01:00:00Z" };
    const submission = (text, files) => ({
      id: `sub-${text}`, text_response: text, submitted_at: "2030-01-09T01:00:00Z", late: false,
      files, score: null, feedback: null, graded_at: null,
    });
    const rows = [
      { student_uid: "ana", name: "Ana", class_id: "7a", section: "A", state: "submitted", submission: submission("Ana answer", [pdf]) },
      { student_uid: "ben", name: "Ben", class_id: "7b", section: "B", state: "missing", submission: null },
      { student_uid: "cara", name: "Cara", class_id: "7b", section: "B", state: "submitted", submission: submission("Cara answer", []) },
    ];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
    route({
      "GET /api/teacher/classes?include_students=false": () => json(200, classes),
      "GET /api/modules": () => json(200, []),
      "GET /api/activities": () => json(200, [activity]),
      "GET /api/activities/act-1/submissions": () => json(200, { activity, students: rows }),
      "GET /api/files/f1": () => ({ ok: true, status: 200, blob: async () => new Blob(["%PDF"], { type: "application/pdf" }) }),
      "PUT /api/activities/act-1/submissions/ana/grade": (options) => {
        grades.push(JSON.parse(options.body));
        return json(200, { ...rows[0], state: "graded", submission: { ...rows[0].submission, score: 45, feedback: "Good", graded_at: "2030-01-11T00:00:00Z" } });
      },
    });
    const user = userEvent.setup();
    render(<TeacherActivities />);
    const card = await screen.findByRole("article", { name: "Activity Lab Report" });
    await user.click(within(card).getByRole("button", { name: "Submissions" }));

    const grader = await screen.findByRole("region", { name: /Grading · Lab Report/ });
    // Opens on the first student with work to grade, with the PDF previewed inline.
    expect(within(grader).getByText("Ana answer")).toBeTruthy();
    expect(await within(grader).findByTitle("Preview of report.pdf")).toBeTruthy();

    await user.type(within(grader).getByLabelText("Score for Ana"), "60");
    await user.click(within(grader).getByRole("button", { name: "Save & next" }));
    expect(within(grader).getByRole("alert").textContent).toBe("Enter a score from 0 to 50.");

    await user.clear(within(grader).getByLabelText("Score for Ana"));
    await user.type(within(grader).getByLabelText("Score for Ana"), "45");
    await user.type(within(grader).getByLabelText("Feedback for Ana"), "Good");
    await user.click(within(grader).getByRole("button", { name: "Save & next" }));

    // Skips Ben (nothing submitted) and lands on Cara.
    expect(await within(grader).findByText("Cara answer")).toBeTruthy();
    expect(grades).toEqual([{ score: 45, feedback: "Good" }]);
    expect(within(grader).getByRole("combobox", { name: "Student" }).value).toBe("cara");

    await user.click(within(grader).getByRole("checkbox", { name: "Only show work to grade" }));
    const options = [...within(grader).getByRole("combobox", { name: "Student" }).options].map((option) => option.value);
    expect(options).toEqual(["cara"]);
  });
});

describe("Student activities", () => {
  const studentActivity = {
    id: "act-1", title: "Lab Report", instructions: "Upload it.", subject_id: "sci", module_id: null,
    due_at: "2030-01-10T09:00:00Z", points: 50, allow_late_submissions: false,
    attachments: [{ id: "f0", original_name: "rubric.pdf", content_type: "application/pdf", size_bytes: 1024, created_at: "2026-12-01T00:00:00Z" }],
    state: "open", can_submit: true, submission: null,
  };

  it("turns in text and a file, and blocks disallowed files", async () => {
    mocks.role = "student";
    let sent;
    route({
      "GET /api/student/activities": () => json(200, [studentActivity]),
      "POST /api/student/activities/act-1/submission": (options) => {
        sent = options.body;
        return json(200, {
          ...studentActivity, state: "submitted",
          submission: { id: "s1", text_response: "Done", submitted_at: "2030-01-09T00:00:00Z", late: false,
            files: [{ id: "f9", original_name: "report.pdf", content_type: "application/pdf", size_bytes: 10, created_at: "2030-01-09T00:00:00Z" }],
            score: null, feedback: null, graded_at: null },
        });
      },
    });
    const user = userEvent.setup({ applyAccept: false });
    render(<StudentActivities />);
    const card = await screen.findByRole("article", { name: "Activity Lab Report" });
    expect(within(card).getByText("To do")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Open" }));
    expect(screen.getByRole("button", { name: "rubric.pdf" })).toBeTruthy();

    await user.upload(screen.getByLabelText("Attach files"), new File(["MZ"], "virus.exe"));
    await user.click(screen.getByRole("button", { name: "Turn in" }));
    expect(screen.getByRole("alert").textContent).toContain("not an allowed file type");
    expect(sent).toBeUndefined();

    await user.type(screen.getByLabelText("Your answer"), "Done");
    await user.upload(screen.getByLabelText("Attach files"), new File(["%PDF"], "report.pdf", { type: "application/pdf" }));
    await user.click(screen.getByRole("button", { name: "Turn in" }));

    expect(await screen.findByText("Submitted.")).toBeTruthy();
    expect(sent).toBeInstanceOf(FormData);
    expect(sent.get("text_response")).toBe("Done");
    expect(sent.getAll("files").map((file) => file.name)).toEqual(["report.pdf"]);
    expect(screen.getByRole("button", { name: "Update submission" })).toBeTruthy();
  });

  it("shows the grade and no form once graded", async () => {
    mocks.role = "student";
    route({
      "GET /api/student/activities": () => json(200, [{
        ...studentActivity, state: "graded", can_submit: false,
        submission: { id: "s1", text_response: null, submitted_at: "2030-01-09T00:00:00Z", late: false, files: [],
          score: 45, feedback: "Nice work", graded_at: "2030-01-11T00:00:00Z" },
      }]),
    });
    const user = userEvent.setup();
    render(<StudentActivities />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect(screen.getByText("45 / 50")).toBeTruthy();
    expect(screen.getByText("Feedback: Nice work")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Turn in|Update submission/ })).toBeNull();
  });
});
