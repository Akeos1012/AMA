// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  usePortalUser: vi.fn(() => ({ user: { uid: "teacher-1" }, status: "ready" })),
}));

vi.mock("../../services/usePortalUser.js", () => ({
  fetchJson: (...args) => mocks.fetchJson(...args),
  usePortalUser: (...args) => mocks.usePortalUser(...args),
}));
vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ title, children }) => <main><h1>{title}</h1>{children}</main>,
}));

import TeacherDashboard from "./Dashboard.jsx";

const dataByEndpoint = {
  "/api/teacher/classes?include_students=false": [
    { id: "class-1", student_count: 3 },
    { id: "class-2", student_count: 2 },
  ],
  "/api/lessons": [
    {
      id: "lesson-1",
      title: "Fractions",
      status: "published",
      created_at: "2026-12-10T08:00:00Z",
      published_at: "2026-12-10T09:00:00Z",
    },
  ],
  "/api/quizzes": [
    { id: "quiz-draft", title: "Draft Quiz", status: "draft", created_at: "2026-12-11T08:00:00Z" },
  ],
  "/api/quizzes/published": [
    {
      id: "quiz-published",
      title: "Published Quiz",
      status: "published",
      created_at: "2026-12-12T08:00:00Z",
      published_at: "2026-12-12T09:00:00Z",
    },
  ],
  "/api/activities": [
    {
      id: "activity-1",
      title: "Homework",
      status: "published",
      created_at: "2026-12-13T08:00:00Z",
      published_at: "2026-12-13T09:00:00Z",
    },
  ],
};

beforeEach(() => {
  mocks.fetchJson.mockReset();
  mocks.usePortalUser.mockReturnValue({ user: { uid: "teacher-1" }, status: "ready" });
  mocks.fetchJson.mockImplementation(async (_user, endpoint) => {
    if (!(endpoint in dataByEndpoint)) throw new Error(`Unexpected endpoint: ${endpoint}`);
    return dataByEndpoint[endpoint];
  });
});

afterEach(() => cleanup());

describe("Teacher Dashboard", () => {
  it("loads counts and recent content from teacher endpoints", async () => {
    render(<TeacherDashboard />);

    const classesCard = (await screen.findByRole("heading", { name: "Classes" })).parentElement;
    const studentsCard = screen.getByRole("heading", { name: "Students" }).parentElement;
    const lessonsCard = screen.getByRole("heading", { name: "Lessons" }).parentElement;
    const quizzesCard = screen.getByRole("heading", { name: "Quizzes" }).parentElement;

    expect(within(classesCard).getByText("2")).toBeTruthy();
    expect(within(studentsCard).getByText("5")).toBeTruthy();
    expect(within(lessonsCard).getByText("1")).toBeTruthy();
    expect(within(quizzesCard).getByText("2")).toBeTruthy();

    const activityItems = screen.getByRole("list").querySelectorAll("li");
    expect([...activityItems].map((item) => item.querySelector("strong").textContent)).toEqual([
      "Homework",
      "Published Quiz",
      "Draft Quiz",
      "Fractions",
    ]);

    expect(mocks.fetchJson).toHaveBeenCalledTimes(5);
  });

  it("shows an error instead of misleading zero counts when an endpoint fails", async () => {
    mocks.fetchJson.mockImplementation(async (_user, endpoint) => {
      if (endpoint === "/api/lessons") throw new Error("Backend unavailable");
      return dataByEndpoint[endpoint];
    });

    render(<TeacherDashboard />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getAllByText("Unavailable")).toHaveLength(4);
    expect(screen.getByText("Unable to load recent activity.")).toBeTruthy();
    expect(screen.queryByText("No recent activity.")).toBeNull();
  });
});
