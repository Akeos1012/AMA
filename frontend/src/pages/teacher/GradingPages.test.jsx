// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock("../../services/firebase.js", () => ({
  auth: {},
  getIdTokenResult: vi.fn(async () => ({ claims: { role: "teacher" } })),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    queueMicrotask(() => callback({ uid: "t1" }));
    return vi.fn();
  }),
}));
vi.mock("../../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));
vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ title, children }) => <main><h1>{title}</h1>{children}</main>,
}));

import GradeSetup from "./GradeSetup.jsx";
import GradingSheet from "./GradingSheet.jsx";
import Reports from "./Reports.jsx";

const json = (status, data) => ({ ok: status < 300, status, json: async () => data });
const classes = [{ id: "7a", grade_level: "Grade 7", section: "A", assigned_subjects: [{ id: "sci", name: "Science" }] }];
const items = [
  { item_type: "quiz", item_id: "q1", title: "Quiz 1", due_at: "2026-12-01T00:00:00Z", max_points: 2, component: "ww", past_due: true },
  { item_type: "activity", item_id: "a1", title: "Lab", due_at: "2026-12-02T00:00:00Z", max_points: 50, component: "pt", past_due: true },
];

function route(handlers) {
  mocks.authenticatedFetch.mockImplementation(async (_user, endpoint, options = {}) => {
    const key = `${options.method ?? "GET"} ${endpoint.split("?")[0]}`;
    if (!handlers[key]) throw new Error(`Unexpected ${key}`);
    return handlers[key](options);
  });
}

beforeEach(() => {
  mocks.authenticatedFetch.mockReset();
});
afterEach(() => cleanup());

describe("Grade Setup", () => {
  it("applies a preset, assigns components, and saves only when weights total 100", async () => {
    let saved;
    route({
      "GET /api/teacher/classes": () => json(200, classes),
      "GET /api/teacher/grading/setup": () => json(200, { class_id: "7a", subject_id: "sci", weights: { ww: 30, pt: 50, qa: 20 }, saved: false, items }),
      "PUT /api/teacher/grading/setup": (options) => {
        saved = JSON.parse(options.body);
        return json(200, { class_id: "7a", subject_id: "sci", weights: saved.weights, saved: true, items });
      },
    });
    const user = userEvent.setup();
    render(<GradeSetup />);
    expect(await screen.findByText(/default weights/)).toBeTruthy();

    await user.clear(screen.getByLabelText("Quarterly Assessment weight"));
    await user.type(screen.getByLabelText("Quarterly Assessment weight"), "30");
    expect(screen.getByText("Total: 110%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save grade setup" }).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: /Science, Math/ }));
    await user.selectOptions(screen.getByLabelText("Component for Quiz 1"), "qa");
    await user.click(screen.getByRole("button", { name: "Save grade setup" }));

    expect(await screen.findByText("Grade setup saved.")).toBeTruthy();
    expect(saved).toEqual({
      class_id: "7a",
      subject_id: "sci",
      weights: { ww: 40, pt: 40, qa: 20 },
      components: [
        { item_type: "quiz", item_id: "q1", component: "qa" },
        { item_type: "activity", item_id: "a1", component: "pt" },
      ],
    });
  });
});

describe("Grading Sheet", () => {
  it("shows scores, missing work as 0, component percentages and grades", async () => {
    route({
      "GET /api/teacher/classes": () => json(200, classes),
      "GET /api/teacher/grading/sheet": () => json(200, {
        class_id: "7a", subject_id: "sci", class_label: "Grade 7 - A", subject_label: "Science",
        weights: { ww: 30, pt: 50, qa: 20 }, items,
        students: [
          { student_uid: "ana", name: "Ana", components: { ww: 100, pt: 80, qa: null }, initial_grade: 87.5, transmuted_grade: 92, ungraded_count: 0,
            cells: { "quiz:q1": { status: "graded", score: 2, provisional: false }, "activity:a1": { status: "graded", score: 40, provisional: false } } },
          { student_uid: "ben", name: "Ben", components: { ww: 0, pt: null, qa: null }, initial_grade: 0, transmuted_grade: 60, ungraded_count: 1,
            cells: { "quiz:q1": { status: "missing", score: null, provisional: false }, "activity:a1": { status: "submitted", score: null, provisional: false } } },
        ],
      }),
    });
    render(<GradingSheet />);
    const ana = (await screen.findByRole("rowheader", { name: "Ana" })).closest("tr");
    expect([...ana.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["2", "40", "100%", "80%", "—", "87.5", "92"]);
    const ben = screen.getByRole("rowheader", { name: /Ben/ }).closest("tr");
    expect(within(ben).getByText("1 to grade")).toBeTruthy();
    expect([...ben.querySelectorAll("td")].map((cell) => cell.textContent).slice(0, 2)).toEqual(["0", "Submitted"]);
  });
});

describe("Reports", () => {
  it("lists compliance per item and who did not comply", async () => {
    const cell = (status) => ({ status, score: null, provisional: false });
    route({
      "GET /api/teacher/classes": () => json(200, classes),
      "GET /api/teacher/reports/compliance": () => json(200, {
        class_id: "7a", subject_id: "sci", class_label: "Grade 7 - A", subject_label: "Science",
        items: [{ ...items[1], complied: 1, not_complied: 1, pending: 0 }],
        students: [
          { student_uid: "ana", name: "Ana", complied: 1, missing: 0, cells: { "activity:a1": cell("late") } },
          { student_uid: "ben", name: "Ben", complied: 0, missing: 1, cells: { "activity:a1": cell("missing") } },
        ],
      }),
    });
    const user = userEvent.setup();
    render(<Reports />);
    await user.click(await screen.findByRole("button", { name: "Who?" }));
    const detail = screen.getByRole("region", { name: "Students for Lab" });
    expect(within(detail).getByText("Complied (1)")).toBeTruthy();
    expect(within(detail).getByText("Did not comply (1)")).toBeTruthy();
    expect(within(detail).getByText("Ben")).toBeTruthy();
    expect(within(detail).getByText(/Late/)).toBeTruthy();
  });
});
