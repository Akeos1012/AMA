// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudentLessons from "./StudentLessons.jsx";

const lessonStyles = readFileSync(
  resolve(process.cwd(), "src/pages/student/StudentLessons.css"),
  "utf8",
);

const mocks = vi.hoisted(() => ({
  user: { uid: "student-1" },
  authenticatedFetch: vi.fn(),
  assign: vi.fn(),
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

const availableLessons = [
  {
    id: "geology-1",
    title: "Geology",
    topic: "Earth Science",
    subject_id: "earth-science",
    published_at: "2026-10-01T00:00:00Z",
  },
];

const lessonDetail = {
  ...availableLessons[0],
  learning_objectives: ["Describe the layers of Earth materials."],
  content: {
    blocks: [
      { type: "heading", level: 2, text: "Earth Materials" },
      { type: "paragraph", text: "Earth materials form layers." },
      { type: "bullet_list", items: ["Rocks", "Minerals"] },
    ],
  },
};

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function configureRequests({
  listResponse = response(200, availableLessons),
  detailResponse = response(200, lessonDetail),
} = {}) {
  mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
    if (endpoint === "/api/lessons") return Promise.resolve(listResponse);
    if (endpoint === "/api/lessons/geology-1") {
      return Promise.resolve(detailResponse);
    }
    return Promise.resolve(response(404, { detail: "Not found" }));
  });
}

beforeEach(() => {
  mocks.user = { uid: "student-1" };
  mocks.authenticatedFetch.mockReset();
  mocks.assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign: mocks.assign, search: "" });
  configureRequests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("student lessons", () => {
  it("groups lessons under published module headings", async () => {
    const lessonsWithModules = [
      { ...availableLessons[0], module_id: "module-1" },
      {
        id: "rocks-2",
        title: "Rocks",
        topic: "Rock cycle",
        subject_id: "earth-science",
        published_at: "2026-10-02T00:00:00Z",
        module_id: null,
      },
    ];
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/lessons") {
        return Promise.resolve(response(200, lessonsWithModules));
      }
      if (endpoint === "/api/modules") {
        return Promise.resolve(
          response(200, [
            { id: "module-1", title: "Module 1: Earth", description: "Start here." },
          ]),
        );
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });
    render(<StudentLessons />);

    const moduleSection = await screen.findByRole("region", { name: "Module 1: Earth" });
    expect(within(moduleSection).getByRole("heading", { name: "Geology" })).toBeTruthy();
    expect(within(moduleSection).queryByRole("heading", { name: "Rocks" })).toBeNull();
    expect(
      within(moduleSection).getByRole("link", { name: "View module checkpoint" }).getAttribute("href"),
    ).toBe("/student/quizzes?module=module-1");
    expect(screen.getByText("Start here.")).toBeTruthy();
    const otherSection = screen.getByRole("region", { name: "Other lessons" });
    expect(within(otherSection).getByRole("heading", { name: "Rocks" })).toBeTruthy();
  });

  it("falls back to a flat list when modules cannot be loaded", async () => {
    render(<StudentLessons />);

    expect(await screen.findByRole("heading", { name: "Geology" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Other lessons" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows only the lessons returned by the authenticated lesson endpoint", async () => {
    render(<StudentLessons />);

    expect(await screen.findByRole("heading", { name: "Geology" })).toBeTruthy();
    expect(screen.getByText("Earth Science")).toBeTruthy();
    expect(screen.getByText("earth-science")).toBeTruthy();
    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(
      mocks.user,
      "/api/lessons",
    );
    expect(screen.getByRole("button", { name: "Read Lesson" })).toBeTruthy();
  });

  it("shows an empty state when no lessons are available", async () => {
    configureRequests({ listResponse: response(200, []) });
    render(<StudentLessons />);

    expect(await screen.findByText("No lessons are available right now.")).toBeTruthy();
  });

  it("shows and retries a lesson-list API failure", async () => {
    configureRequests({
      listResponse: response(500, { detail: "Service unavailable." }),
    });
    const user = userEvent.setup();
    render(<StudentLessons />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Unable to load available lessons. Please try again.")).toBeTruthy();
    configureRequests();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Geology" })).toBeTruthy();
  });

  it("loads and renders lesson content in order, then returns to lessons", async () => {
    const user = userEvent.setup();
    render(<StudentLessons />);
    await user.click(await screen.findByRole("button", { name: "Read Lesson" }));

    const reader = await screen.findByRole("article", { name: "Lesson content" });
    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(
      mocks.user,
      "/api/lessons/geology-1",
    );
    expect(reader.textContent.indexOf("Earth Materials"))
      .toBeLessThan(reader.textContent.indexOf("Earth materials form layers."));
    expect(reader.textContent.indexOf("Earth materials form layers."))
      .toBeLessThan(reader.textContent.indexOf("Rocks"));
    expect(screen.getByText("Describe the layers of Earth materials.")).toBeTruthy();
    expect(screen.getByText("Minerals")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Back to Lessons" }));
    expect(await screen.findByRole("button", { name: "Read Lesson" })).toBeTruthy();
  });

  it("creates and opens a lesson practice quiz", async () => {
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/lessons") return Promise.resolve(response(200, availableLessons));
      if (endpoint === "/api/lessons/geology-1") return Promise.resolve(response(200, lessonDetail));
      if (endpoint === "/api/student/lessons/geology-1/practice") {
        return Promise.resolve(response(200, { quiz_id: "practice-quiz", version: 1 }));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });
    const user = userEvent.setup();
    render(<StudentLessons />);
    await user.click(await screen.findByRole("button", { name: "Read Lesson" }));
    await user.click(await screen.findByRole("button", { name: "Start Test Your Skills" }));

    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(
      mocks.user,
      "/api/student/lessons/geology-1/practice",
      { method: "POST" },
    );
    expect(mocks.assign).toHaveBeenCalledWith("/student/quizzes?quiz=practice-quiz");
  });

  it("preserves line breaks in paragraph sections and bullet symbols", async () => {
    const formattedText = [
      "What Is a Rock?",
      "",
      "Rocks are natural, solid materials.",
      "Geologists divide rocks into three groups:",
      "",
      "1. Igneous Rocks (Fire Rocks)",
      "• How they form: Melted rock cools and hardens.",
      "• Examples: Granite and basalt.",
      "",
      "2. Sedimentary Rocks (Layered Rocks)",
      "• How they form: Sediment piles up in layers.",
    ].join("\n");
    configureRequests({
      detailResponse: response(200, {
        ...lessonDetail,
        content: {
          blocks: [{ type: "paragraph", text: formattedText }],
        },
      }),
    });
    const user = userEvent.setup();
    render(<StudentLessons />);
    await user.click(await screen.findByRole("button", { name: "Read Lesson" }));

    const paragraph = await screen.findByText(/What Is a Rock/);
    expect(paragraph.textContent).toBe(formattedText);
    expect(paragraph.textContent).toContain("\n\n1. Igneous Rocks (Fire Rocks)");
    expect(paragraph.textContent).toContain("• How they form:");
    expect(paragraph.className).toContain("student-lesson-paragraph");
    expect(lessonStyles).toMatch(
      /\.page-student-lessons \.student-lesson-paragraph\s*\{\s*white-space:\s*pre-line;/,
    );
  });

  it("shows safe empty content when lesson content is missing", async () => {
    configureRequests({
      detailResponse: response(200, { ...lessonDetail, content: null }),
    });
    const user = userEvent.setup();
    render(<StudentLessons />);
    await user.click(await screen.findByRole("button", { name: "Read Lesson" }));

    expect(await screen.findByText("No lesson content is available.")).toBeTruthy();
  });

  it("shows an access error when a lesson is unavailable", async () => {
    configureRequests({
      detailResponse: response(404, { detail: "Lesson not found." }),
    });
    const user = userEvent.setup();
    render(<StudentLessons />);
    await user.click(await screen.findByRole("button", { name: "Read Lesson" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(
      screen.getByText(
        "This lesson is unavailable or you no longer have permission to view it.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to Lessons" })).toBeTruthy();
  });

  it("shows loading states while list and detail requests are pending", async () => {
    let resolveList;
    let resolveDetail;
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/lessons") {
        return new Promise((resolve) => {
          resolveList = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveDetail = resolve;
      });
    });
    render(<StudentLessons />);
    expect(await screen.findByRole("status")).toBeTruthy();
    resolveList(response(200, availableLessons));
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Read Lesson" });
    await user.click(screen.getByRole("button", { name: "Read Lesson" }));
    expect(screen.getByText("Loading lesson...")).toBeTruthy();
    resolveDetail(response(200, lessonDetail));
    expect(await screen.findByRole("article", { name: "Lesson content" })).toBeTruthy();
  });
});
