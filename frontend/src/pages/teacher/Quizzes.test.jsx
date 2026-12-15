// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TeacherQuizzes from "./Quizzes.jsx";
import DraftReview from "./quizzes/QuizDraftReview.jsx";
import StudentSection from "../student/Section.jsx";

const mocks = vi.hoisted(() => ({
  user: null,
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
  API_BASE_URL: "",
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));

const lesson = {
  id: "lesson-1",
  title: "Cell Energy",
  topic: "ATP",
  status: "draft",
  class_id: "class-1",
  subject_id: "subject-1",
  content: {
    schema_version: 1,
    blocks: [
      { type: "paragraph", text: "ATP stores usable energy for cell processes." },
      { type: "paragraph", text: "ATP transfers energy between cellular processes." },
      { type: "paragraph", text: "ATP stores usable energy." },
    ],
  },
};

const draft = {
  id: "quiz-1",
  lesson_id: lesson.id,
  class_id: "class-1",
  subject_id: "subject-1",
  teacher_id: "teacher-1",
  title: "Cell Energy Review",
  description: "Review cell energy concepts.",
  student_instructions: "Answer every question.",
  time_limit_minutes: 20,
  passing_score_percentage: 70,
  difficulty: "medium",
  status: "draft",
  model_id: "test-model",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  published_at: null,
  questions: [
    {
      type: "multiple_choice",
      prompt: "What molecule stores energy?",
      options: ["ATP", "DNA", "RNA", "Water"],
      correct_answer: "ATP",
      explanation: "The lesson identifies ATP as the energy carrier.",
      evidence: { quote: "ATP stores usable energy.", block_index: 1 },
    },
    {
      type: "true_false",
      prompt: "ATP stores usable energy.",
      correct_answer: true,
      explanation: "The lesson states that ATP stores usable energy.",
      evidence: { quote: "ATP stores usable energy.", block_index: 1 },
    },
    {
      type: "identification",
      prompt: "Name the energy-carrying molecule.",
      correct_answer: "ATP",
      accepted_alternatives: ["adenosine triphosphate"],
      explanation: "The abbreviation is given in the lesson.",
      evidence: { quote: "ATP is adenosine triphosphate.", block_index: 2 },
    },
    {
      type: "essay",
      prompt: "Explain the role of ATP.",
      rubric: ["Describe energy storage."],
      sample_solution: "ATP stores usable energy for cell processes.",
      explanation: "The lesson describes ATP's role.",
      evidence: { quote: "ATP stores usable energy.", block_index: 1 },
    },
  ],
  validation_report: {
    status: "passed",
    is_valid: true,
    grounding_passed: true,
    correctness_passed: true,
    question_reports: [
      {
        question_index: 0,
        status: "passed",
        schema_valid: true,
        quote_valid: true,
        block_reference_valid: true,
        evidence_supported: "passed",
        answer_correct: "passed",
        grounding_passed: true,
        correctness_passed: true,
        issues: [],
      },
    ],
    general_issues: [
      {
        severity: "warning",
        stage: "grounding",
        message: "Review the evidence for clarity.",
      },
    ],
  },
};

const setupDraft = {
  ...draft,
  questions: [],
  validation_report: null,
  model_id: null,
};

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function configureRequests({
  drafts = [],
  draftList,
  lessonRecord = lesson,
  lessons = [lessonRecord],
  modules = [],
  generation = response(201, draft),
  regenerate = response(200, {
    question: draft.questions[0],
    question_index: 0,
  }),
  save = response(200, draft),
  createDraft = response(201, setupDraft),
  createRealtimeSession = response(201, {
    session_id: "session-1",
    quiz_id: "quiz-realtime",
    title: "Live Science",
    room_code: "ABC123",
    status: "waiting",
    participant_count: 0,
    current_question_index: -1,
    question_count: 1,
    participants: [],
    leaderboard: [],
  }),
  recoverRealtimeSession = response(404, { detail: "No recoverable Realtime session exists for this quiz." }),
  realtimeSessionHistory = response(200, []),
  classes = [
    {
      id: "class-1",
      grade_level: "Grade 1",
      section: "A",
      assigned_subjects: [{ id: "subject-1", name: "Biology" }],
    },
  ],
  published = [],
  resultsSummary = response(200, {
    quiz_id: "quiz-1",
    title: "Cell Energy Review",
    target_grade: "Grade 1",
    target_section: "A",
    total_students_assigned: 1,
    students_submitted: 1,
    completion_percentage: 100,
    students: [],
  }),
  studentResult = response(404, { detail: "Not found" }),
  gradedResult = response(404, { detail: "Not found" }),
  publish = response(200, { ...draft, status: "published" }),
  unpublish = response(200, { ...draft, status: "draft" }),
  remove = response(204, null),
} = {}) {
  let savedDrafts = Array.isArray(drafts) ? [...drafts] : [];
  let savedPublishedQuizzes = [...published];
  mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
    if (endpoint === "/api/lessons") {
      return Promise.resolve(response(200, lessons));
    }
    if (endpoint === "/api/modules") {
      return Promise.resolve(response(200, modules));
    }
    if (endpoint === "/api/teacher/classes?include_students=false") {
      return Promise.resolve(response(200, classes));
    }
    if (endpoint === "/api/quizzes/published") {
      return Promise.resolve(response(200, savedPublishedQuizzes));
    }
    if (options.method === "PUT" && endpoint.endsWith("/grade")) {
      return Promise.resolve(
        typeof gradedResult === "function" ? gradedResult() : gradedResult,
      );
    }
    if (endpoint.includes("/results/")) {
      return Promise.resolve(
        typeof studentResult === "function" ? studentResult() : studentResult,
      );
    }
    if (endpoint.endsWith("/results")) {
      return Promise.resolve(
        typeof resultsSummary === "function" ? resultsSummary() : resultsSummary,
      );
    }
    if (endpoint === "/api/quizzes" && !options.method) {
      const currentDrafts =
        typeof drafts === "function" ? drafts() : savedDrafts;
      const currentResponse =
        typeof draftList === "function"
          ? draftList()
          : draftList || response(200, currentDrafts);
      return Promise.resolve(currentResponse);
    }
    if (endpoint === "/api/quizzes" && options.method === "POST") {
      return Promise.resolve(typeof createDraft === "function" ? createDraft() : createDraft);
    }
    if (endpoint.endsWith("/realtime-sessions/current") && !options.method) {
      return Promise.resolve(
        typeof recoverRealtimeSession === "function" ? recoverRealtimeSession() : recoverRealtimeSession,
      );
    }
    if (endpoint.endsWith("/realtime-sessions") && !options.method) {
      return Promise.resolve(
        typeof realtimeSessionHistory === "function" ? realtimeSessionHistory() : realtimeSessionHistory,
      );
    }
    if (
      options.method === "POST" &&
      endpoint.endsWith("/realtime-sessions")
    ) {
      return Promise.resolve(
        typeof createRealtimeSession === "function"
          ? createRealtimeSession()
          : createRealtimeSession,
      );
    }
    if (options.method === "DELETE" && endpoint.startsWith("/api/quizzes/")) {
      const currentRemove = typeof remove === "function" ? remove() : remove;
      return Promise.resolve(currentRemove).then((result) => {
        if (result.ok) {
          const quizId = decodeURIComponent(endpoint.split("/").pop());
          savedDrafts = savedDrafts.filter((savedDraft) => savedDraft.id !== quizId);
        }
        return result;
      });
    }
    if (endpoint.endsWith("/generate-quiz")) {
      return Promise.resolve(typeof generation === "function" ? generation() : generation);
    }
    if (options.method === "POST" && endpoint.endsWith("/regenerate")) {
      return Promise.resolve(typeof regenerate === "function" ? regenerate() : regenerate);
    }
    if (options.method === "PATCH") {
      return Promise.resolve(typeof save === "function" ? save() : save);
    }
    if (options.method === "POST" && endpoint.endsWith("/publish")) {
      return Promise.resolve(typeof publish === "function" ? publish() : publish);
    }
    if (options.method === "POST" && endpoint.endsWith("/unpublish")) {
      const currentUnpublish =
        typeof unpublish === "function" ? unpublish() : unpublish;
      return Promise.resolve(currentUnpublish).then((result) => {
        if (result.ok) {
          const quizId = decodeURIComponent(endpoint.split("/").slice(-2)[0]);
          const quiz = savedPublishedQuizzes.find((item) => item.id === quizId);
          savedPublishedQuizzes = savedPublishedQuizzes.filter(
            (item) => item.id !== quizId,
          );
          if (quiz) savedDrafts = [...savedDrafts, { ...quiz, status: "draft" }];
        }
        return result;
      });
    }
    return Promise.resolve(response(404, { detail: "Not found" }));
  });
}

async function openTeacherPage() {
  render(<TeacherQuizzes />);
  await screen.findByRole("combobox", { name: "Subject" });
  await screen.findByRole("option", { name: "Biology" });
}

async function navigateToPhase(user, labelPattern) {
  const phaseNavigation = screen.getByRole("navigation", { name: "Quiz creation phases" });
  await user.click(within(phaseNavigation).getByRole("button", { name: labelPattern }));
}

async function openQuizRecords(user = userEvent.setup()) {
  await openTeacherPage();
  await navigateToPhase(user, /Quiz records/i);
  await screen.findByRole("heading", { name: "Quiz Records" });
  return user;
}

async function setupQuiz(user = userEvent.setup()) {
  await openTeacherPage();
  await user.type(screen.getByRole("textbox", { name: "Quiz name" }), "Cell Energy Review");
  await user.selectOptions(screen.getByRole("combobox", { name: "Subject" }), "subject-1");
  await user.selectOptions(screen.getByRole("combobox", { name: "Lesson" }), lesson.id);
  await user.click(screen.getByRole("button", { name: "Save and Continue" }));
  await screen.findByRole("button", { name: "Generate Questions" });
  return user;
}

async function requestDraft() {
  const user = await setupQuiz();
  await user.click(screen.getByRole("button", { name: "Generate Questions" }));
  const continueButton = await screen.findByRole("button", {
    name: "Continue to Quiz Records",
  });
  if (!continueButton.disabled) await user.click(continueButton);
  await navigateToPhase(user, /Quiz Maker/i);
  return user;
}

beforeEach(() => {
  mocks.user = { uid: "teacher-1", getIdToken: vi.fn() };
  mocks.role = "teacher";
  mocks.authenticatedFetch.mockReset();
  configureRequests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("teacher quiz review", () => {
  it("does not show the interface to unauthenticated or non-teacher users", async () => {
    mocks.user = null;
    render(<TeacherQuizzes />);
    expect(await screen.findByText("Sign in to access teacher quiz generation.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Generate Questions" })).toBeNull();

    cleanup();
    mocks.user = { uid: "student-1" };
    mocks.role = "student";
    render(<TeacherQuizzes />);
    expect(
      await screen.findByText("Teacher access is required to generate and review quizzes."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Generate Questions" })).toBeNull();
    expect(mocks.authenticatedFetch).not.toHaveBeenCalled();
  });

  it("navigates between Quiz Setup and Quiz Records", async () => {
    render(<TeacherQuizzes />);
    await screen.findByRole("combobox", { name: "Subject" });
    const user = userEvent.setup();
    await navigateToPhase(user, /Quiz records/i);
    expect(await screen.findByRole("heading", { name: "Quiz Records" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Quiz Setup/i }));
    expect(screen.getByRole("combobox", { name: "Subject" })).toBeTruthy();
  });

  it("saves Realtime delivery settings with the quiz setup", async () => {
    const savedRealtimeDraft = {
      ...setupDraft,
      delivery_mode: "realtime",
      question_timer_seconds: 35,
      max_participants: 24,
      randomize_questions: true,
      randomize_answers: true,
      display_leaderboard: true,
      show_correct_answers: true,
      allow_late_joining: true,
      auto_advance: true,
    };
    configureRequests({ createDraft: response(201, savedRealtimeDraft) });
    const user = userEvent.setup();
    await openTeacherPage();
    await user.type(screen.getByRole("textbox", { name: "Quiz name" }), "Live Science");
    await user.selectOptions(screen.getByRole("combobox", { name: "Subject" }), "subject-1");
    await user.selectOptions(screen.getByRole("combobox", { name: "Lesson" }), lesson.id);
    await user.click(screen.getByRole("radio", { name: /Realtime/ }));
    await user.clear(screen.getByRole("spinbutton", { name: "Question timer" }));
    await user.type(screen.getByRole("spinbutton", { name: "Question timer" }), "35");
    await user.type(screen.getByRole("spinbutton", { name: "Maximum participants" }), "24");
    await user.click(screen.getByLabelText("Randomize question order"));
    await user.click(screen.getByLabelText("Randomize answer choices"));
    await user.click(screen.getByLabelText("Reveal correct answers after each question"));
    await user.click(screen.getByLabelText("Allow students to join after start"));
    await user.click(screen.getByLabelText("Automatically advance when timer expires"));
    await user.click(screen.getByRole("button", { name: "Save and Continue" }));

    await screen.findByRole("button", { name: "Generate Questions" });
    const createCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1] === "/api/quizzes" && call[2]?.method === "POST",
    );
    expect(JSON.parse(createCall[2].body)).toMatchObject({
      delivery_mode: "realtime",
      question_timer_seconds: 35,
      max_participants: 24,
      randomize_questions: true,
      randomize_answers: true,
      display_leaderboard: true,
      show_correct_answers: true,
      allow_late_joining: true,
      auto_advance: true,
    });
  });

  it("opens the teacher hosting view after creating a realtime room", async () => {
    const realtimeDraft = {
      ...draft,
      id: "quiz-realtime",
      title: "Live Science",
      delivery_mode: "realtime",
      questions: [
        {
          type: "multiple_choice",
          prompt: "Which organelle generates ATP?",
          options: ["Mitochondria", "Ribosome", "Nucleus", "Vacuole"],
          correct_answer: "Mitochondria",
        },
      ],
    };
    configureRequests({ drafts: [realtimeDraft] });
    vi.stubGlobal("WebSocket", class {
      constructor() {
        this.readyState = 1;
      }

      send() {}
      close() {}
    });
    WebSocket.CLOSING = 2;
    await openQuizRecords();
    await userEvent.setup().click(
      await screen.findByRole("button", { name: "Host live quiz" }),
    );

    expect(await screen.findByRole("heading", { name: "Live Science" })).toBeTruthy();
    expect(screen.getByLabelText("Room code").textContent).toBe("ABC123");
    expect(
      mocks.authenticatedFetch.mock.calls.some(
        (call) =>
          call[1] === "/api/quizzes/quiz-realtime/realtime-sessions/current" &&
          !call[2]?.method,
      ),
    ).toBe(true);
    expect(
      mocks.authenticatedFetch.mock.calls.some(
        (call) =>
          call[1] === "/api/quizzes/quiz-realtime/realtime-sessions" &&
          call[2]?.method === "POST",
      ),
    ).toBe(true);
  });

  it("reopens an existing active Realtime session instead of creating another room", async () => {
    const realtimeDraft = {
      ...draft,
      id: "quiz-realtime",
      title: "Live Science",
      delivery_mode: "realtime",
      questions: [{ type: "multiple_choice", prompt: "Question?", options: ["A", "B"], correct_answer: "A" }],
    };
    configureRequests({
      drafts: [realtimeDraft],
      recoverRealtimeSession: response(200, {
        session_id: "existing-session",
        quiz_id: "quiz-realtime",
        title: "Live Science",
        room_code: "OLD123",
        status: "active",
        participant_count: 2,
        current_question_index: 0,
        question_count: 1,
        participants: [],
        leaderboard: [],
      }),
    });
    vi.stubGlobal("WebSocket", class {
      constructor() { this.readyState = 1; }
      send() {}
      close() {}
    });
    WebSocket.CLOSING = 2;
    await openQuizRecords();
    await userEvent.setup().click(await screen.findByRole("button", { name: "Host live quiz" }));

    expect(await screen.findByRole("heading", { name: "Live Science" })).toBeTruthy();
    expect(screen.getByLabelText("Room code").textContent).toBe("OLD123");
    expect(mocks.authenticatedFetch.mock.calls.some((call) => call[1] === "/api/quizzes/quiz-realtime/realtime-sessions" && call[2]?.method === "POST")).toBe(false);
  });

  it("keeps completed Realtime session history available", async () => {
    const realtimeDraft = {
      ...draft,
      id: "quiz-realtime",
      title: "Live Science",
      delivery_mode: "realtime",
      questions: [{ type: "multiple_choice", prompt: "Question?", options: ["A", "B"], correct_answer: "A" }],
    };
    configureRequests({
      drafts: [realtimeDraft],
      realtimeSessionHistory: response(200, [{ session_id: "finished-1", quiz_id: "quiz-realtime", title: "Live Science", status: "completed", participant_count: 3, completed_at: "2026-12-01T00:00:00Z" }]),
    });
    await openQuizRecords();
    await userEvent.setup().click(await screen.findByRole("button", { name: "Session history" }));
    expect(await screen.findByText("Completed Realtime sessions")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View results" })).toBeTruthy();
  });

  it("loads and displays saved drafts through the authenticated teacher endpoint", async () => {
    const savedDraft = {
      ...draft,
      id: "saved-quiz-1",
      title: "Previously Saved Quiz",
      updated_at: "2026-02-01T12:00:00Z",
    };
    configureRequests({ drafts: [savedDraft] });

    await openQuizRecords();
    expect(await screen.findByText("Previously Saved Quiz")).toBeTruthy();
    expect(screen.getByText("Grade 1 · Section A")).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Biology" })).toBeTruthy();

    const listCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1] === "/api/quizzes",
    );
    expect(listCall[0]).toBe(mocks.user);
  });

  it("shows a Remove action for saved drafts and confirms permanent deletion", async () => {
    configureRequests({ drafts: [draft] });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const user = userEvent.setup();

    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: `Remove quiz ${draft.title}` }));

    expect(confirm).toHaveBeenCalledWith(
      `Permanently delete "${draft.title}"? This action cannot be undone.`,
    );
    expect(
      mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "DELETE"),
    ).toBe(false);
    expect(screen.getByText(draft.title)).toBeTruthy();
  });

  it("confirms and deletes the correct draft, then refreshes the list", async () => {
    configureRequests({ drafts: [draft] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();

    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: `Remove quiz ${draft.title}` }));

    expect(
      await screen.findByText(`"${draft.title}" was permanently deleted.`),
    ).toBeTruthy();
    const deleteCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "DELETE",
    );
    expect(deleteCall[0]).toBe(mocks.user);
    expect(deleteCall[1]).toBe(`/api/quizzes/${draft.id}`);
    expect(
      await screen.findByText("You have no quiz records yet."),
    ).toBeTruthy();
  });

  it("preserves the draft and displays an API error when deletion fails", async () => {
    configureRequests({
      drafts: [draft],
      remove: response(409, { detail: "Only quiz drafts can be deleted." }),
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();

    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: `Remove quiz ${draft.title}` }));

    expect(
      await screen.findByText("Only quiz drafts can be deleted."),
    ).toBeTruthy();
    expect(screen.getByText(draft.title)).toBeTruthy();
    expect(screen.getByRole("button", { name: `Remove quiz ${draft.title}` })).toBeTruthy();
  });

  it("prevents repeated deletion requests while one is pending", async () => {
    let resolveRemove;
    configureRequests({
      drafts: [draft],
      remove: () =>
        new Promise((resolve) => {
          resolveRemove = resolve;
        }),
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();

    await openQuizRecords(user);
    const removeButton = await screen.findByRole("button", { name: `Remove quiz ${draft.title}` });
    await user.click(removeButton);

    const removingButton = screen.getByRole("button", {
      name: `Remove quiz ${draft.title}`,
    });
    expect(removingButton.disabled).toBe(true);
    fireEvent.click(removingButton);
    expect(
      mocks.authenticatedFetch.mock.calls.filter(
        (call) => call[2]?.method === "DELETE",
      ),
    ).toHaveLength(1);

    resolveRemove(response(204, null));
    await screen.findByText("You have no quiz records yet.");
  });

  it("clears the editor and publication dialog after deleting the open draft", async () => {
    configureRequests({ drafts: [draft] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();

    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect(screen.getByRole("heading", { name: draft.title, level: 2 })).toBeTruthy();
    await navigateToPhase(user, /Quiz records/i);
    await user.click(screen.getByRole("button", { name: "Publish Quiz" }));
    expect(
      screen.getByRole("dialog", { name: "Configure publication" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: `Remove quiz ${draft.title}` }),
    );

    expect(await screen.findByText("You have no quiz records yet.")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: draft.title, level: 2 }),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Configure publication" }),
    ).toBeNull();
  });

  it("opens the selected saved draft in Quiz Maker", async () => {
    const savedDraft = {
      ...draft,
      id: "saved-quiz-2",
      title: "Saved Quiz to Reopen",
    };
    configureRequests({ drafts: [savedDraft] });
    const user = userEvent.setup();

    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Open" }));

    expect(screen.getByRole("heading", { name: "Saved Quiz to Reopen", level: 2 })).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "Mark option A correct for question 1" }).checked,
    ).toBe(true);
    await navigateToPhase(user, /Quiz records/i);
    expect(
      within(screen.getByRole("navigation", { name: "Quiz creation phases" }))
        .getByRole("button", { name: /Quiz records/i })
        .getAttribute("aria-current"),
    ).toBe("step");
  });

  it("shows publishing for saved drafts and validates publication details", async () => {
    configureRequests({ drafts: [draft] });
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Publish Quiz" }));

    expect(await screen.findByRole("dialog", { name: "Configure publication" })).toBeTruthy();
    expect(screen.getByText("4 questions will be included.")).toBeTruthy();
    await user.clear(screen.getByRole("textbox", { name: "Publication title" }));
    await user.click(screen.getByRole("button", { name: "Confirm and Publish" }));

    expect(await screen.findByText("Quiz title is required.")).toBeTruthy();
    expect(screen.getByText("Select at least one section you are authorized to manage.")).toBeTruthy();
    expect(screen.getByText("Opening date and time are required.")).toBeTruthy();
    expect(
      mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "POST"),
    ).toBe(false);
  });

  it("publishes a draft to several sections of the same grade", async () => {
    configureRequests({
      drafts: [draft],
      classes: [
        { id: "class-1", grade_level: "Grade 1", section: "A", assigned_subjects: [{ id: "subject-1", name: "Biology" }] },
        { id: "class-2", grade_level: "Grade 1", section: "B", assigned_subjects: [{ id: "subject-1", name: "Biology" }] },
        { id: "class-3", grade_level: "Grade 1", section: "C", assigned_subjects: [{ id: "subject-9", name: "Other" }] },
      ],
    });
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Publish Quiz" }));

    await user.selectOptions(screen.getByRole("combobox", { name: "Grade level" }), "Grade 1");
    // Section C does not teach this quiz's subject, so it is not offered.
    expect(screen.queryByRole("checkbox", { name: "Section C" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Section B" }));
    await user.click(screen.getByRole("checkbox", { name: "Section A" }));
    fireEvent.change(screen.getByLabelText("Opening date and time"), {
      target: { value: "2030-01-01T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Closing date and time"), {
      target: { value: "2030-01-02T10:00" },
    });
    await user.click(screen.getByRole("button", { name: "Confirm and Publish" }));

    await screen.findByText(/was published\./);
    expect(confirm).toHaveBeenCalledWith("Publish this quiz to 2 sections: B, A?");
    const publishCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "POST" && call[1].endsWith("/publish"),
    );
    const body = JSON.parse(publishCall[2].body);
    expect(body.target_class_id).toBe("class-2");
    expect(body.target_class_ids).toEqual(["class-2", "class-1"]);
  });

  it("filters multi-section quiz results by section", async () => {
    const publishedQuiz = {
      ...draft,
      status: "published",
      published_title: "Shared Quiz",
      published_grade_level: "Grade 1",
      published_section: "A",
      target_class_id: "class-1",
      target_class_ids: ["class-1", "class-2"],
      availability_status: "closed",
    };
    configureRequests({
      published: [publishedQuiz],
      classes: [
        { id: "class-1", grade_level: "Grade 1", section: "A", assigned_subjects: [{ id: "subject-1", name: "Biology" }] },
        { id: "class-2", grade_level: "Grade 1", section: "B", assigned_subjects: [{ id: "subject-1", name: "Biology" }] },
      ],
      resultsSummary: response(200, {
        quiz_id: publishedQuiz.id,
        title: "Shared Quiz",
        target_grade: "Grade 1",
        target_section: "A",
        total_students_assigned: 3,
        students_submitted: 1,
        completion_percentage: 33.33,
        sections: [
          { class_id: "class-1", grade_level: "Grade 1", section: "A" },
          { class_id: "class-2", grade_level: "Grade 1", section: "B" },
        ],
        students: [
          { student_uid: "s-a1", name: "Ana", submitted: false, class_id: "class-1", section: "A" },
          { student_uid: "s-b1", name: "Ben", submitted: true, class_id: "class-2", section: "B",
            score: { earned_points: 1, possible_points: 1, percentage: 100, is_final: true, pending_essay_count: 0 } },
          { student_uid: "s-b2", name: "Bea", submitted: false, class_id: "class-2", section: "B" },
        ],
      }),
    });
    const user = userEvent.setup();
    await openQuizRecords(user);
    expect(await screen.findByText(/Sections A, B/)).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "View Results" }));

    expect(await screen.findByText("Ana")).toBeTruthy();
    expect(screen.getByText("Ben")).toBeTruthy();
    const summary = screen.getByLabelText("Quiz completion summary");
    expect(within(summary).getByText("3")).toBeTruthy();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Filter results by section" }),
      "class-2",
    );
    expect(screen.queryByText("Ana")).toBeNull();
    expect(screen.getByText("Ben")).toBeTruthy();
    expect(screen.getByText("Bea")).toBeTruthy();
    expect(within(summary).getByText("2")).toBeTruthy();
    expect(within(summary).getByText(/50%/)).toBeTruthy();
  });

  it("publishes a selected draft to the chosen grade and section with Manila times", async () => {
    configureRequests({ drafts: [draft] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Publish Quiz" }));

    await user.clear(screen.getByRole("textbox", { name: "Publication title" }));
    await user.type(screen.getByRole("textbox", { name: "Publication title" }), "Published copy");
    await user.selectOptions(screen.getByRole("combobox", { name: "Grade level" }), "Grade 1");
    await user.click(screen.getByRole("checkbox", { name: "Section A" }));
    fireEvent.change(screen.getByLabelText("Opening date and time"), {
      target: { value: "2030-01-01T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Closing date and time"), {
      target: { value: "2030-01-02T10:00" },
    });
    await user.click(screen.getByRole("button", { name: "Confirm and Publish" }));

    expect(await screen.findByText('"Published copy" was published.')).toBeTruthy();
    const publishCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "POST" && call[1].endsWith("/publish"),
    );
    expect(publishCall).toBeTruthy();
    const body = JSON.parse(publishCall[2].body);
    expect(body.title).toBe("Published copy");
    expect(body.target_class_id).toBe("class-1");
    expect(body.target_class_ids).toEqual(["class-1"]);
    expect(body.opening_at).toBe("2030-01-01T02:00:00.000Z");
    expect(body.closing_at).toBe("2030-01-02T02:00:00.000Z");
    expect(body.teacher_id).toBeUndefined();
  });

  it("rejects closing times that are not later than opening times", async () => {
    configureRequests({ drafts: [draft] });
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Publish Quiz" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Grade level" }), "Grade 1");
    await user.click(screen.getByRole("checkbox", { name: "Section A" }));
    fireEvent.change(screen.getByLabelText("Opening date and time"), {
      target: { value: "2030-01-02T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Closing date and time"), {
      target: { value: "2030-01-01T10:00" },
    });
    await user.click(screen.getByRole("button", { name: "Confirm and Publish" }));
    expect(await screen.findByText("Closing time must be later than opening time.")).toBeTruthy();
    expect(mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "POST")).toBe(false);
  });

  it("displays published quizzes with target and server-calculated schedule status", async () => {
    configureRequests({
      published: [{
        ...draft,
        status: "published",
        published_title: "Scheduled ATP Quiz",
        published_grade_level: "Grade 1",
        published_section: "A",
        opening_at: "2030-01-01T02:00:00Z",
        closing_at: "2030-01-02T02:00:00Z",
        availability_status: "scheduled",
      }],
    });
    await openQuizRecords();
    expect(await screen.findByText("Scheduled ATP Quiz")).toBeTruthy();
    expect(screen.getByText("Grade 1 · Section A")).toBeTruthy();
    expect(screen.getByText("scheduled")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Results" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpublish" })).toBeTruthy();
  });

  it("requires confirmation before unpublishing a published quiz", async () => {
    const published = { ...draft, status: "published", published_title: "Published copy" };
    configureRequests({ published: [published] });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const user = await openQuizRecords();

    await user.click(await screen.findByRole("button", { name: "Unpublish" }));

    expect(confirm).toHaveBeenCalledWith(
      'Unpublish "Published copy"? Students will no longer be able to access it.',
    );
    expect(
      mocks.authenticatedFetch.mock.calls.some((call) =>
        call[1].endsWith("/unpublish"),
      ),
    ).toBe(false);
    expect(
      within(screen.getByRole("row", { name: /Published copy/ })).getByText(
        "Published",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Results" })).toBeTruthy();
  });

  it("unpublishes after confirmation and refreshes records only on success", async () => {
    const published = { ...draft, status: "published", published_title: "Published copy" };
    configureRequests({ published: [published] });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = await openQuizRecords();

    await user.click(await screen.findByRole("button", { name: "Unpublish" }));

    expect(await screen.findByText('"Published copy" was unpublished.')).toBeTruthy();
    expect(
      within(await screen.findByRole("row", { name: /Cell Energy Review/ })).getByText(
        "Draft",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View Results" })).toBeNull();
    expect(screen.getByRole("button", { name: "Publish Quiz" })).toBeTruthy();
    const unpublishCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1].endsWith("/unpublish"),
    );
    expect(unpublishCall[0]).toBe(mocks.user);
    expect(unpublishCall[1]).toBe(`/api/quizzes/${published.id}/unpublish`);
    expect(unpublishCall[2]).toEqual({ method: "POST" });
    expect(
      mocks.authenticatedFetch.mock.calls.filter(
        (call) => call[1] === "/api/quizzes/published",
      ),
    ).toHaveLength(2);
  });

  it("keeps a published record and View Results available when unpublish fails", async () => {
    const published = { ...draft, status: "published", published_title: "Published copy" };
    configureRequests({
      published: [published],
      unpublish: response(409, {
        detail: "A quiz with submitted student attempts cannot be unpublished.",
      }),
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = await openQuizRecords();

    await user.click(await screen.findByRole("button", { name: "Unpublish" }));

    expect(
      await screen.findByText(
        "A quiz with submitted student attempts cannot be unpublished.",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("row", { name: /Published copy/ })).getByText(
        "Published",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Results" })).toBeTruthy();
    expect(screen.queryByText('"Published copy" was unpublished.')).toBeNull();
    expect(
      mocks.authenticatedFetch.mock.calls.filter(
        (call) => call[1] === "/api/quizzes/published",
      ),
    ).toHaveLength(1);
  });

  it("opens quiz results, displays student answers, and saves manual essay grading", async () => {
    const publishedQuiz = {
      ...draft,
      status: "published",
      published_title: "Published ATP Quiz",
      published_grade_level: "Grade 1",
      published_section: "A",
      availability_status: "closed",
    };
    const resultsSummary = {
      quiz_id: publishedQuiz.id,
      title: publishedQuiz.published_title,
      target_grade: "Grade 1",
      target_section: "A",
      total_students_assigned: 2,
      students_submitted: 1,
      completion_percentage: 50,
      students: [
        {
          student_uid: "student-1",
          name: "Student One",
          submitted: true,
          score: {
            earned_points: 1,
            possible_points: 2,
            percentage: 50,
            is_final: false,
            pending_essay_count: 1,
          },
        },
        {
          student_uid: "student-2",
          name: "Student Two",
          submitted: false,
          score: null,
        },
      ],
    };
    const pendingDetail = {
      quiz_id: publishedQuiz.id,
      title: publishedQuiz.published_title,
      student: resultsSummary.students[0],
      questions: [
        {
          question_id: 0,
          question_type: "multiple_choice",
          prompt: "What molecule stores energy?",
          student_answer: "ATP",
          correct_answer: "ATP",
          correctness: "correct",
          earned_points: 1,
          possible_points: 1,
          rubric: [],
        },
        {
          question_id: 1,
          question_type: "essay",
          prompt: "Explain the role of ATP.",
          student_answer: "ATP stores usable energy.",
          correct_answer: "ATP stores usable energy for cell processes.",
          correctness: "pending",
          earned_points: 0,
          possible_points: 1,
          rubric: [{ criterion: "Describe energy storage.", met: null }],
        },
      ],
    };
    const gradedDetail = {
      ...pendingDetail,
      student: {
        ...resultsSummary.students[0],
        score: {
          earned_points: 2,
          possible_points: 2,
          percentage: 100,
          is_final: true,
          pending_essay_count: 0,
        },
      },
      questions: pendingDetail.questions.map((question) =>
        question.question_type === "essay"
          ? {
              ...question,
              correctness: "correct",
              earned_points: 1,
              rubric: [{ criterion: "Describe energy storage.", met: true }],
            }
          : question,
      ),
    };
    configureRequests({
      published: [publishedQuiz],
      resultsSummary: response(200, resultsSummary),
      studentResult: response(200, pendingDetail),
      gradedResult: response(200, gradedDetail),
    });
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "View Results" }));

    expect(await screen.findByText("Total students assigned:")).toBeTruthy();
    expect(screen.getByText("Student Two")).toBeTruthy();
    expect(screen.getByText(/provisional/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "View answers" }));
    expect(await screen.findAllByText("Student answer:")).toHaveLength(2);
    expect(screen.getByText(/Awaiting essay grading/)).toBeTruthy();
    await user.click(
      screen.getByRole("checkbox", {
        name: "Question 2: Describe energy storage.",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save essay grading" }));
    expect(await screen.findByText("Essay grading saved.")).toBeTruthy();
    expect(screen.getByText(/100%/)).toBeTruthy();

    const gradeCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "PUT",
    );
    expect(gradeCall[0]).toBe(mocks.user);
    expect(gradeCall[1]).toBe(`/api/quizzes/${publishedQuiz.id}/results/student-1/grade`);
    expect(JSON.parse(gradeCall[2].body)).toEqual({
      essay_grades: [{ question_id: 1, rubric_scores: [true] }],
    });

    await user.click(screen.getByRole("button", { name: "Back to Published Quizzes" }));
    expect(await screen.findByText("Published ATP Quiz")).toBeTruthy();
  });

  it("shows a publishing API error without removing the saved draft", async () => {
    configureRequests({
      drafts: [draft],
      publish: response(403, { detail: "Not authorized for that class." }),
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();
    await openQuizRecords(user);
    await user.click(await screen.findByRole("button", { name: "Publish Quiz" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Grade level" }), "Grade 1");
    await user.click(screen.getByRole("checkbox", { name: "Section A" }));
    fireEvent.change(screen.getByLabelText("Opening date and time"), {
      target: { value: "2030-01-01T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Closing date and time"), {
      target: { value: "2030-01-02T10:00" },
    });
    await user.click(screen.getByRole("button", { name: "Confirm and Publish" }));

    expect(await screen.findByText("Not authorized for that class.")).toBeTruthy();
    expect(screen.getByRole("row", { name: /Cell Energy Review/ })).toBeTruthy();
  });

  it("shows published quizzes as read-only records", async () => {
    const published = { ...draft, status: "published", published_title: "Published copy" };
    configureRequests({
      published: [published],
    });

    const user = await openQuizRecords();
    expect(await screen.findByText("Published copy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish Quiz" })).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Remove Published copy (published quizzes cannot be removed)",
      }).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("heading", { name: "Published copy", level: 2 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate Questions" }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Back to setup" }).disabled).toBe(true);
  });

  it("shows loading, empty, and retryable error states for saved drafts", async () => {
    let resolveDraftList;
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/quizzes") {
        return new Promise((resolve) => {
          resolveDraftList = resolve;
        });
      }
      if (endpoint === "/api/teacher/classes?include_students=false") {
        return Promise.resolve(
          response(200, [
            {
              id: "class-1",
              grade_level: "Grade 1",
              section: "A",
              assigned_subjects: [{ id: "subject-1", name: "Biology" }],
            },
          ]),
        );
      }
      if (endpoint === "/api/quizzes/published") {
        return Promise.resolve(response(200, []));
      }
      return Promise.resolve(response(200, [lesson]));
    });

    const user = userEvent.setup();
    await openQuizRecords(user);
    expect(screen.getByText("Loading quiz records...")).toBeTruthy();
    resolveDraftList(response(200, []));
    expect(await screen.findByText("You have no quiz records yet.")).toBeTruthy();

    let retryCount = 0;
    configureRequests({
      draftList: () => {
        retryCount += 1;
        return retryCount === 1
          ? response(503, { detail: "unavailable" })
          : response(200, []);
      },
    });
    cleanup();
    await openQuizRecords();
    expect(
      await screen.findByText("Unable to load your quiz drafts right now. Please try again."),
    ).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry drafts" }));
    expect(await screen.findByText("You have no quiz records yet.")).toBeTruthy();
  });

  it("combines title search, subject, and status filters", async () => {
    const biology = {
      ...draft,
      id: "biology-draft",
      title: "Biology Draft",
      subject_id: "subject-1",
    };
    const chemistry = {
      ...draft,
      id: "chemistry-draft",
      title: "Chemistry Draft",
      subject_id: "subject-2",
    };
    const published = {
      ...draft,
      id: "chemistry-published",
      status: "published",
      subject_id: "subject-2",
      published_title: "Chemistry Published",
    };
    const classes = [{
      id: "class-1",
      grade_level: "Grade 1",
      section: "A",
      assigned_subjects: [
        { id: "subject-1", name: "Biology" },
        { id: "subject-2", name: "Chemistry" },
      ],
    }];
    configureRequests({ drafts: [biology, chemistry], published: [published], classes });
    const user = await openQuizRecords();

    await user.type(
      screen.getByRole("searchbox", { name: "Search quizzes by title" }),
      "Chemistry",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Filter quizzes by subject" }),
      "subject-2",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Filter quizzes by status" }),
      "draft",
    );

    expect(screen.getByText("Chemistry Draft")).toBeTruthy();
    expect(screen.queryByText("Chemistry Published")).toBeNull();
    expect(screen.queryByText("Biology Draft")).toBeNull();
    expect(screen.getByText("Showing 1–1 of 1 records")).toBeTruthy();
  });

  it("paginates eight records at a time and resets pagination after filtering", async () => {
    const records = Array.from({ length: 10 }, (_, index) => ({
      ...draft,
      id: `page-quiz-${index + 1}`,
      title: `Page Quiz ${index + 1}`,
      updated_at: new Date(Date.UTC(2026, 0, 10 - index)).toISOString(),
    }));
    configureRequests({ drafts: records });
    const user = await openQuizRecords();

    expect(screen.getByText("Showing 1–8 of 10 records")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe(
      "page",
    );
    await user.click(screen.getByRole("button", { name: "Page 2" }));
    expect(screen.getByText("Showing 9–10 of 10 records")).toBeTruthy();
    expect(screen.getByText("Page Quiz 9")).toBeTruthy();

    const search = screen.getByRole("searchbox", { name: "Search quizzes by title" });
    await user.type(search, "Page Quiz 10");
    expect(screen.getByText("Showing 1–1 of 1 records")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe(
      "page",
    );
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Showing 1–8 of 10 records")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("shows lesson-based question-count defaults that teachers can edit", async () => {
    await setupQuiz();
    expect(screen.getByRole("combobox", { name: "Difficulty" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Optional focus instructions" })).toBeTruthy();
    expect(screen.getByText("5 requested")).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "Multiple-choice count" }).value).toBe("3");
    expect(screen.getByRole("spinbutton", { name: "True/false count" }).value).toBe("1");
    expect(screen.getByRole("spinbutton", { name: "Identification count" }).value).toBe("1");
    expect(screen.getByRole("spinbutton", { name: "Essay count" }).value).toBe("0");
  });

  it("uses the authenticated teacher and the lesson generation endpoint", async () => {
    const user = await requestDraft();

    await waitFor(() => {
      expect(screen.getByText("Cell Energy Review")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: "Generation settings" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Difficulty" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Optional focus instructions" })).toBeTruthy();
    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(generationCall[0]).toBe(mocks.user);
    expect(generationCall[1]).toBe("/api/lessons/lesson-1/generate-quiz");
    expect(generationCall[2].method).toBe("POST");
    expect(JSON.parse(generationCall[2].body)).toEqual({
      question_counts: {
        multiple_choice: 3,
        true_false: 1,
        identification: 1,
        essay: 0,
      },
      instructions: null,
      difficulty: "medium",
      draft_id: "quiz-1",
    });
    expect(user).toBeTruthy();
  });

  it("sends the teacher-selected question mix to the lesson generation endpoint", async () => {
    const user = await setupQuiz();
    const multipleChoice = screen.getByRole("spinbutton", {
      name: "Multiple-choice count",
    });
    const trueFalse = screen.getByRole("spinbutton", { name: "True/false count" });
    await user.clear(multipleChoice);
    await user.type(multipleChoice, "2");
    await user.clear(trueFalse);
    await user.type(trueFalse, "2");
    await user.click(screen.getByRole("button", { name: "Generate Questions" }));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });

    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(JSON.parse(generationCall[2].body).question_counts).toEqual({
      multiple_choice: 2,
      true_false: 2,
      identification: 1,
      essay: 0,
    });
  });

  it("shows grade level and objectives for every selected source lesson", async () => {
    const primaryLesson = {
      ...lesson,
      learning_objectives: ["Explain how ATP stores usable energy."],
    };
    const additionalLesson = {
      ...lesson,
      id: "lesson-2",
      title: "Cell Functions",
      learning_objectives: ["Compare the roles of ATP and ADP."],
    };
    configureRequests({
      lessonRecord: primaryLesson,
      lessons: [primaryLesson, additionalLesson],
    });
    const user = await setupQuiz();

    await user.click(
      screen.getByRole("radio", { name: "This lesson plus selected lessons" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Cell Functions/ }),
    );

    expect(screen.getByText("Grade 1 — Section A")).toBeTruthy();
    expect(screen.getByText("Explain how ATP stores usable energy.")).toBeTruthy();
    expect(screen.getByText("Compare the roles of ATP and ADP.")).toBeTruthy();
  });

  it("sends the selected same-class lessons as AI sources", async () => {
    const additionalLesson = {
      ...lesson,
      id: "lesson-2",
      title: "Cell Functions",
      topic: "Cell functions",
    };
    const sourceSpecificDraft = {
      ...draft,
      source_lesson_ids: [lesson.id, additionalLesson.id],
      source_module_id: null,
      questions: [
        {
          ...draft.questions[0],
          evidence: {
            ...draft.questions[0].evidence,
            source_lesson_id: additionalLesson.id,
          },
        },
      ],
    };
    configureRequests({
      lessons: [lesson, additionalLesson],
      generation: response(201, sourceSpecificDraft),
    });
    const user = await setupQuiz();
    await user.click(
      screen.getByRole("radio", { name: "This lesson plus selected lessons" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Cell Functions/ }),
    );
    await user.click(screen.getByRole("button", { name: "Generate Questions" }));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });

    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(JSON.parse(generationCall[2].body).source_lesson_ids).toEqual([
      "lesson-1",
      "lesson-2",
    ]);
    expect(screen.getByText("Source lesson: Cell Functions")).toBeTruthy();
  });

  it("sends a module ID so the server can snapshot all assigned module lessons", async () => {
    const moduleLesson = {
      ...lesson,
      module_id: "module-1",
    };
    const additionalLesson = {
      ...lesson,
      id: "lesson-2",
      title: "Cell Functions",
      topic: "Cell functions",
      module_id: "module-1",
    };
    configureRequests({
      lessonRecord: moduleLesson,
      lessons: [moduleLesson, additionalLesson],
      modules: [
        {
          id: "module-1",
          title: "Cell Biology",
          class_id: "class-1",
          class_ids: ["class-1"],
          subject_id: "subject-1",
        },
      ],
    });
    const user = await setupQuiz();
    await user.click(screen.getByRole("radio", { name: "All lessons in a module" }));
    await user.click(screen.getByRole("button", { name: "Generate Questions" }));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });

    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(JSON.parse(generationCall[2].body).source_module_id).toBe("module-1");
  });

  it("creates a teacher-reviewed module checkpoint using the module source", async () => {
    const moduleLesson = { ...lesson, module_id: "module-1" };
    const moduleData = {
      id: "module-1",
      title: "Cell Biology",
      class_id: "class-1",
      class_ids: ["class-1"],
      subject_id: "subject-1",
    };
    configureRequests({
      lessonRecord: moduleLesson,
      lessons: [moduleLesson],
      modules: [moduleData],
      createDraft: response(201, {
        ...setupDraft,
        assessment_kind: "module_checkpoint",
      }),
    });
    const user = userEvent.setup();
    await openTeacherPage();
    await user.type(screen.getByRole("textbox", { name: "Quiz name" }), "Module Checkpoint");
    await user.selectOptions(screen.getByRole("combobox", { name: "Subject" }), "subject-1");
    await user.selectOptions(screen.getByRole("combobox", { name: "Lesson" }), moduleLesson.id);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Assessment type" }),
      "module_checkpoint",
    );
    expect(screen.getByRole("radio", { name: /Realtime/ }).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save and Continue" }));
    await screen.findByRole("button", { name: "Generate Questions" });
    expect(screen.getByRole("radio", { name: "All lessons in a module" }).checked).toBe(true);

    const createCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1] === "/api/quizzes" && call[2]?.method === "POST",
    );
    expect(JSON.parse(createCall[2].body).assessment_kind).toBe("module_checkpoint");

    await user.click(screen.getByRole("button", { name: "Generate Questions" }));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });
    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(JSON.parse(generationCall[2].body).source_module_id).toBe("module-1");
  });

  it("regenerates one question in place and preserves its points and other questions", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    const existingQuestions = [
      { ...draft.questions[0], points: 3 },
      ...draft.questions.slice(1),
    ];
    const generatedDraft = { ...draft, questions: existingQuestions };
    const replacementQuestion = {
      ...draft.questions[0],
      prompt: "Which molecule transfers energy between cellular processes?",
      evidence: {
        ...draft.questions[0].evidence,
        quote: "ATP transfers energy between cellular processes.",
      },
    };
    const savedDraft = {
      ...generatedDraft,
      validation_report: null,
      questions: [replacementQuestion, ...existingQuestions.slice(1)],
    };
    configureRequests({
      generation: response(201, generatedDraft),
      regenerate: response(200, {
        question: replacementQuestion,
        question_index: 0,
      }),
      save: response(200, savedDraft),
    });
    const user = await requestDraft();

    await user.click(
      screen.getByRole("button", { name: "Regenerate question 1 with AI" }),
    );

    expect(
      (await screen.findByRole("textbox", { name: "Question 1 text" })).value,
    ).toBe(replacementQuestion.prompt);
    expect(screen.getByRole("spinbutton", { name: "Question 1 points" }).value).toBe("3");
      expect(screen.getByText("Validation has not run")).toBeTruthy();
    expect(window.confirm).toHaveBeenCalled();

    const regenerateCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1] === "/api/quizzes/quiz-1/questions/0/regenerate",
    );
    expect(regenerateCall[2].method).toBe("POST");
    expect(JSON.parse(regenerateCall[2].body)).toEqual({
      question_type: "multiple_choice",
      existing_prompts: existingQuestions.slice(1).map((question) => question.prompt),
    });

    await waitFor(() => {
      const saveCall = mocks.authenticatedFetch.mock.calls.find(
        (call) => call[1] === "/api/quizzes/quiz-1" && call[2]?.method === "PATCH",
      );
      expect(saveCall).toBeTruthy();
      const savedQuestions = JSON.parse(saveCall[2].body).questions;
      expect(savedQuestions).toHaveLength(existingQuestions.length);
      expect(savedQuestions[0].prompt).toBe(replacementQuestion.prompt);
      expect(savedQuestions[0].points).toBe(3);
      expect(savedQuestions[1].prompt).toBe(existingQuestions[1].prompt);
    });
  });

  it("prevents duplicate submissions while generation is in progress", async () => {
    let resolveGeneration;
    configureRequests({
      generation: new Promise((resolve) => {
        resolveGeneration = resolve;
      }),
    });
    const user = await setupQuiz();
    const button = screen.getByRole("button", { name: "Generate Questions" });
    await user.click(button);
    expect(await screen.findByText(/Generating and validating questions/)).toBeTruthy();
    await user.click(button);
    expect(
      mocks.authenticatedFetch.mock.calls.filter((call) =>
        call[1].endsWith("/generate-quiz"),
      ),
    ).toHaveLength(1);

    resolveGeneration(response(201, draft));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });
  });

  it("allocates an essay question when the lesson supports open-ended assessment", async () => {
    configureRequests({
      lessonRecord: {
        ...lesson,
        content: {
          ...lesson.content,
          blocks: [
            {
              type: "paragraph",
              text: "Cellular energy is a central concept in biology. ATP stores energy and transfers it between cellular processes. Compare the ways organisms use energy for growth and repair. Explain why energy transfer matters when cells respond to changing conditions. These processes connect storage, transfer, and use of energy. As a result, students can analyze how ATP supports life. The lesson describes evidence, examples, and relationships among these ideas in detail. Learners can support answers using the lesson's examples and connect observations to underlying changes within cells across different organisms.",
            },
          ],
        },
      },
    });
    const user = await setupQuiz();
    await user.click(screen.getByRole("button", { name: "Generate Questions" }));
    await screen.findByRole("button", { name: "Continue to Quiz Records" });

    const generationCall = mocks.authenticatedFetch.mock.calls.find((call) =>
      call[1].endsWith("/generate-quiz"),
    );
    expect(JSON.parse(generationCall[2].body).question_counts).toEqual({
      multiple_choice: 2,
      true_false: 1,
      identification: 1,
      essay: 1,
    });
  });

  it("shows a clear message when the generated request fails validation", async () => {
    configureRequests({
      generation: response(422, {
          detail: [
            {
              loc: ["body", "question_counts", "multiple_choice"],
              msg: "invalid count",
            },
          ],
        }),
    });
    await requestDraft();

    expect(
      await screen.findByText(
        "Generation failed validation. Check the selected source content and try again.",
      ),
    ).toBeTruthy();
  });

  it("does not expose provider details or secrets in error states", async () => {
    configureRequests({
      generation: response(502, {
        detail: "private provider token: secret-value; stack trace",
      }),
    });
    await requestDraft();

    expect(
      await screen.findByText(
        "The AI generation service is unavailable right now. Please try again later.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/secret-value|stack trace/)).toBeNull();
  });

  it("renders each question type, teacher answers, evidence and validation warnings", async () => {
    const user = await requestDraft();

    expect(await screen.findByText("Cell Energy Review")).toBeTruthy();
    expect(screen.getByText("Draft — teacher review required")).toBeTruthy();
    expect(screen.getAllByText("multiple choice")).toHaveLength(2);
    expect(screen.getByText("true false")).toBeTruthy();
    expect(screen.getByText("identification")).toBeTruthy();
    expect(screen.getByText("essay")).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "Mark option A correct for question 1" }).checked,
    ).toBe(true);
    expect(screen.getByRole("textbox", { name: "Question 1 option 4" }).value).toBe("Water");
    expect(
      screen.getByText("The lesson identifies ATP as the energy carrier."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        (_, element) =>
          element.classList.contains("quiz-question-validation") &&
          element.textContent.includes("Question validation: passed"),
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("ATP stores usable energy.").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Question 3, Needs review" }));
    expect(
      screen.getByRole("combobox", { name: "Question 3 evidence block" }).value,
    ).toBe("2");
    expect(
      screen.getByRole("textbox", { name: "Question 3 accepted alternatives" }).value,
    ).toBe("adenosine triphosphate");
    await user.click(screen.getByRole("button", { name: "Question 4, Needs review" }));
    expect(screen.getByRole("textbox", { name: "Question 4 rubric item 1" }).value).toBe(
      "Describe energy storage.",
    );
    expect(
      screen.getByRole("textbox", { name: "Question 4 sample solution" }).value,
    ).toBe("ATP stores usable energy for cell processes.");
    expect(screen.getByText(/Review the evidence for clarity/)).toBeTruthy();
  });

  it("lets a teacher set per-question points and saves the weighted total", async () => {
    const user = await requestDraft();
    const points = await screen.findByRole("spinbutton", {
      name: "Question 1 points",
    });
    await user.clear(points);
    await user.type(points, "3");
    expect(screen.getByText("6", { selector: "strong" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save Draft" }));

    await waitFor(() => {
      const saveCall = mocks.authenticatedFetch.mock.calls.find(
        (call) =>
          call[1] === "/api/quizzes/quiz-1" && call[2]?.method === "PATCH",
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[2].body).questions[0].points).toBe(3);
    });
  });

  it("previews the full quiz without answers, validation, or teacher review controls", async () => {
    const user = await requestDraft();
    const saveButton = screen.getByRole("button", { name: "Save Draft" });
    const previewButton = screen.getByRole("button", { name: "Student Preview" });
    expect(
      Boolean(saveButton.compareDocumentPosition(previewButton) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    await user.click(previewButton);

    for (const question of draft.questions) {
      expect(screen.getByText(question.prompt)).toBeTruthy();
    }
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("Draft — teacher review required")).toBeNull();
    expect(screen.queryByText(/Validation details/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Question 1,/ })).toBeNull();
    expect(screen.queryByText("Add question")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Exit Student Preview" }).getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(screen.getByRole("button", { name: "Exit Student Preview" }));
    expect(screen.getByText("Draft — teacher review required")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Mark option A correct for question 1" })).toBeTruthy();
  });

  it("dismisses the notice through question selection and autosave without changing review state", async () => {
    const user = await requestDraft();

    expect(screen.getByText("Draft — teacher review required")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Question 1, Checks passed" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Question 2, Needs review" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to Quiz Records" }).disabled).toBe(
      false,
    );
    await user.click(screen.getByRole("button", { name: "Dismiss draft review notice" }));

    expect(screen.queryByText("Draft — teacher review required")).toBeNull();
    expect(
      mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "PATCH"),
    ).toBe(false);
    await user.click(screen.getByRole("button", { name: "Question 2, Needs review" }));
    expect(screen.queryByText("Draft — teacher review required")).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Question 2 text" }), {
      target: { value: "Autosaved edit with notice dismissed." },
    });
    await screen.findByText("Draft changes saved.", {}, { timeout: 3000 });

    expect(screen.queryByText("Draft — teacher review required")).toBeNull();
    expect(screen.getByRole("button", { name: "Question 2, Needs review" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to Quiz Records" }).disabled).toBe(
      false,
    );
    const saveCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "PATCH",
    );
    expect(JSON.parse(saveCall[2].body)).not.toHaveProperty("review_notice_dismissed");
  });

  it("shows the notice again when a different saved draft is opened", async () => {
    const otherSavedDraft = {
      ...draft,
      id: "saved-quiz-notice-reset",
      title: "Another Quiz Draft",
    };
    configureRequests({ drafts: [otherSavedDraft] });
    const user = await requestDraft();
    await user.click(screen.getByRole("button", { name: "Dismiss draft review notice" }));

    expect(screen.queryByText("Draft — teacher review required")).toBeNull();
    await navigateToPhase(user, /Quiz records/i);
    await user.click(screen.getByRole("button", { name: "Open" }));

    expect(
      screen.getByRole("heading", { name: "Another Quiz Draft", level: 2 }),
    ).toBeTruthy();
    expect(screen.getByText("Draft — teacher review required")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss draft review notice" })).toBeTruthy();
  });

  it("uses a typed question navigator and preserves edits when switching questions", async () => {
    const user = await requestDraft();

    expect(screen.getAllByText("multiple choice")).toHaveLength(2);
    const questionText = screen.getByRole("textbox", { name: "Question 1 text" });
    await user.clear(questionText);
    await user.type(questionText, "Keep this edit while navigating.");
    await user.click(screen.getByRole("button", { name: /Question 2,/ }));
    expect(screen.getByRole("textbox", { name: "Question 2 text" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Question 1,/ }));

    expect(screen.getByRole("textbox", { name: "Question 1 text" }).value).toBe(
      "Keep this edit while navigating.",
    );
    const questionDetails = screen.getByText("Explanation and lesson evidence");
    expect(questionDetails.closest("details").open).toBe(false);
    await user.click(questionDetails);
    expect(screen.getByRole("textbox", { name: "Question 1 evidence quote" })).toBeTruthy();
  });

  it("deletes the active first question and selects the next question", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = await requestDraft();

    await user.click(screen.getByRole("button", { name: "Delete question 1" }));

    expect(window.confirm).toHaveBeenCalledWith(
      "Delete question 1? This cannot be undone.",
    );
    expect(screen.getByRole("textbox", { name: "Question 1 text" }).value).toBe(
      "ATP stores usable energy.",
    );
    expect(screen.getByRole("button", { name: "Question 1, Needs review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete question 4" })).toBeNull();
  });

  it("deletes a middle question, preserves edits, and autosaves the remaining draft", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = await requestDraft();
    await user.click(screen.getByRole("button", { name: /Question 4,/ }));

    const essayPrompt = screen.getByRole("textbox", { name: "Question 4 text" });
    fireEvent.change(essayPrompt, { target: { value: "Keep this essay edit." } });
    await user.click(screen.getByRole("button", { name: "Delete question 2" }));

    expect(screen.getByRole("textbox", { name: "Question 3 text" }).value).toBe(
      "Keep this essay edit.",
    );
    await screen.findByText("Draft changes saved.", {}, { timeout: 3000 });

    const saveCall = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[2]?.method === "PATCH",
    );
    expect(saveCall).toBeTruthy();
    const savedQuestions = JSON.parse(saveCall[2].body).questions;
    expect(savedQuestions).toHaveLength(3);
    expect(savedQuestions.map((question) => question.type)).toEqual([
      "multiple_choice",
      "identification",
      "essay",
    ]);
    expect(savedQuestions[2].prompt).toBe("Keep this essay edit.");
  });

  it("deletes the last navigator question and supports removing the final remaining question", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = await requestDraft();

    await user.click(screen.getByRole("button", { name: "Delete question 4" }));
    expect(screen.getByRole("textbox", { name: "Question 1 text" }).value).toBe(
      "What molecule stores energy?",
    );
    await user.click(screen.getByRole("button", { name: "Delete question 3" }));
    await user.click(screen.getByRole("button", { name: "Delete question 2" }));
    await user.click(screen.getByRole("button", { name: "Delete question 1" }));

    expect(screen.getByText(/No questions yet\. Add one manually/)).toBeTruthy();
    expect(screen.getByText("Add question")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to Quiz Records" }).disabled).toBe(
      true,
    );
  });

  it("does not delete or navigate when question deletion is canceled", async () => {
    vi.stubGlobal("confirm", vi.fn(() => false));
    const user = await requestDraft();

    await user.click(screen.getByRole("button", { name: "Delete question 2" }));

    expect(window.confirm).toHaveBeenCalledWith(
      "Delete question 2? This cannot be undone.",
    );
    expect(screen.getByRole("textbox", { name: "Question 1 text" }).value).toBe(
      "What molecule stores energy?",
    );
    expect(screen.getByRole("button", { name: /Question 2,/ })).toBeTruthy();
    expect(
      mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "PATCH"),
    ).toBe(false);
  });

  it("keeps edits local and never changes draft status or publishes", async () => {
    const user = await requestDraft();
    const correctAnswer = await screen.findByRole("radio", {
      name: "Mark option B correct for question 1",
    });
    await user.click(correctAnswer);

    expect(correctAnswer.checked).toBe(true);
    expect(screen.getByText("Draft — teacher review required")).toBeTruthy();
    expect(
      screen.getByText(/Review every question before using it with students/),
    ).toBeTruthy();
    await screen.findByText("Draft changes saved.");
    expect(mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "PATCH")).toBe(true);
    expect(mocks.authenticatedFetch.mock.calls.some((call) => call[2]?.method === "PUT")).toBe(
      false,
    );
  });

  it("edits a question and quiz title and sends PATCH with updated questions and supported metadata", async () => {
    const updatedDraft = {
      ...draft,
      title: "Updated Cell Energy Quiz",
      questions: [
        {
          ...draft.questions[0],
          options: ["Changed ATP", ...draft.questions[0].options.slice(1)],
          correct_answer: "Changed ATP",
        },
        ...draft.questions.slice(1),
      ],
      updated_at: "2026-02-01T00:00:00Z",
    };
    const setupDraft = { ...draft, title: "Updated Cell Energy Quiz" };

    let setupSaveCount = 0;
    configureRequests({
      save: () => {
        setupSaveCount += 1;
        return response(200, setupSaveCount === 1 ? setupDraft : updatedDraft);
      },
    });

    const user = await requestDraft();
    expect(document.getElementById("quiz-maker-title").textContent).toBe("Cell Energy Review");
    const quizMetadata = screen.getByRole("group", { name: "Quiz information" });
    expect(quizMetadata.textContent).toContain("4 Questions");
    expect(quizMetadata.textContent).toContain("Time: 20 min");
    expect(quizMetadata.textContent).toContain("Passing: 70%");
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Review draft" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Quiz setup/ }));
    const titleInput = await screen.findByRole("textbox", { name: "Quiz name" });
    await user.clear(titleInput);
    await user.type(titleInput, "Updated Cell Energy Quiz");
    await user.click(screen.getByRole("button", { name: "Save and Continue" }));
    await screen.findByRole("button", { name: "Generate Questions" });

    await user.click(screen.getByRole("button", { name: "Question 1, Checks passed" }));
    const option = screen.getByRole("textbox", { name: "Question 1 option 1" });
    await user.clear(option);
    await user.type(option, "Changed ATP");

    const saveButton = screen.getByRole("button", { name: "Save Draft" });
    await user.click(saveButton);

    await waitFor(() => {
      expect(screen.getByText("Draft changes saved.")).toBeTruthy();
    });

    const patchCall = mocks.authenticatedFetch.mock.calls.find(
      (call) =>
        call[2]?.method === "PATCH" &&
        Array.isArray(JSON.parse(call[2].body).questions),
    );
    expect(patchCall).toBeTruthy();
    expect(patchCall[0]).toBe(mocks.user);
    expect(patchCall[1]).toBe("/api/quizzes/quiz-1");

    const parsedBody = JSON.parse(patchCall[2].body);
    expect(parsedBody.title).toBe("Updated Cell Energy Quiz");
    expect(parsedBody.questions[0].options[0]).toBe("Changed ATP");
    expect(parsedBody.questions[0].correct_answer).toBe("Changed ATP");
    expect(parsedBody.questions).toHaveLength(4);
    expect(parsedBody.questions[1].type).toBe("true_false");
    expect(parsedBody.questions[1].correct_answer).toBe(true);
    expect(parsedBody.questions[2].type).toBe("identification");
    expect(parsedBody.questions[2].accepted_alternatives).toEqual(["adenosine triphosphate"]);
    expect(parsedBody.questions[3].type).toBe("essay");
    expect(parsedBody.questions[3].rubric).toEqual(["Describe energy storage."]);
    expect(parsedBody.questions[3].sample_solution).toBe(
      "ATP stores usable energy for cell processes.",
    );

    // Verify immutable and server-controlled fields are not sent
    expect(parsedBody.id).toBeUndefined();
    expect(parsedBody.lesson_id).toBeUndefined();
    expect(parsedBody.class_id).toBeUndefined();
    expect(parsedBody.subject_id).toBeUndefined();
    expect(parsedBody.teacher_id).toBeUndefined();
    expect(parsedBody.status).toBeUndefined();
    expect(parsedBody.validation_report).toBeUndefined();
    expect(parsedBody.model_id).toBeUndefined();
    expect(parsedBody.created_at).toBeUndefined();
    expect(parsedBody.updated_at).toBeUndefined();
    expect(parsedBody.published_at).toBeUndefined();
  });

  it("updates the local draft with the successfully saved server response", async () => {
    const serverSavedDraft = {
      ...draft,
      title: "Server Verified Quiz Title",
      questions: [
        {
          ...draft.questions[0],
          prompt: "Server verified question prompt?",
        },
        ...draft.questions.slice(1),
      ],
      updated_at: "2026-02-01T00:00:00Z",
    };

    configureRequests({ save: response(200, serverSavedDraft) });

    const user = await requestDraft();
    const saveButton = await screen.findByRole("button", { name: "Save Draft" });
    await user.click(saveButton);

    await waitFor(() => {
      expect(screen.getByText("Draft changes saved.")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: "Server Verified Quiz Title" })).toBeTruthy();
    expect(screen.getByDisplayValue("Server verified question prompt?")).toBeTruthy();
  });

  it("refreshes Quiz Records after a successful save", async () => {
    let savedDrafts = [];
    const updatedDraft = {
      ...draft,
      title: "Updated Saved Draft",
      updated_at: "2026-03-01T00:00:00Z",
    };
    configureRequests({
      drafts: () => savedDrafts,
      save: () => {
        savedDrafts = [updatedDraft];
        return response(200, updatedDraft);
      },
    });

    const user = await requestDraft();
    const draftListCallsBeforeSave = mocks.authenticatedFetch.mock.calls.filter(
      (call) => call[1] === "/api/quizzes",
    ).length;
    await user.click(await screen.findByRole("button", { name: "Save Draft" }));
    await screen.findByText("Draft changes saved.");
    await navigateToPhase(user, /Quiz records/i);

    expect(await screen.findByText("Updated Saved Draft")).toBeTruthy();
    expect(
      mocks.authenticatedFetch.mock.calls.filter((call) => call[1] === "/api/quizzes"),
    ).toHaveLength(draftListCallsBeforeSave + 1);
  });

  it("preserves local edits and displays error message when save fails", async () => {
    configureRequests({
      save: response(500, { detail: "Failed to save quiz draft." }),
    });

    const user = await requestDraft();
    const answer = await screen.findByRole("textbox", {
      name: "Question 1 option 1",
    });
    await user.clear(answer);
    await user.type(answer, "My Unsaved Edit");

    const saveButton = screen.getByRole("button", { name: "Save Draft" });
    await user.click(saveButton);

    await waitFor(() => {
      expect(
        screen.getByText("Unable to save this quiz draft right now. Please try again."),
      ).toBeTruthy();
    });
    expect(screen.getByDisplayValue("My Unsaved Edit")).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "Mark option A correct for question 1" }).checked,
    ).toBe(true);
  });

  it("prevents duplicate save submissions while a save is in progress", async () => {
    let resolveSave;
    configureRequests({
      save: new Promise((resolve) => {
        resolveSave = resolve;
      }),
    });

    const user = await requestDraft();
    const saveButton = await screen.findByRole("button", { name: "Save Draft" });
    await user.click(saveButton);

    expect(screen.getByText("Saving draft...")).toBeTruthy();
    expect(saveButton.disabled).toBe(true);

    await user.click(saveButton);

    const patchCalls = mocks.authenticatedFetch.mock.calls.filter(
      (call) => call[2]?.method === "PATCH",
    );
    expect(patchCalls).toHaveLength(1);

    resolveSave(response(200, draft));
    await waitFor(() => {
      expect(screen.getByText("Draft changes saved.")).toBeTruthy();
    });
    expect(saveButton.disabled).toBe(false);
  });

  it("disables saving if the quiz has already been published", async () => {
    const publishedDraft = {
      ...draft,
      status: "published",
      published_at: "2026-01-02T00:00:00Z",
    };

    configureRequests({ generation: response(201, publishedDraft) });

    const user = await requestDraft();
    const saveButton = screen.getByRole("button", { name: "Save Draft" });
    expect(saveButton.disabled).toBe(true);

    await user.click(saveButton);

    const patchCalls = mocks.authenticatedFetch.mock.calls.filter(
      (call) => call[2]?.method === "PATCH",
    );
    expect(patchCalls).toHaveLength(0);
  });

  it("disables Save Draft when DraftReview renders a published draft directly", async () => {
    const publishedDraft = {
      ...draft,
      status: "published",
      published_at: "2026-01-02T00:00:00Z",
    };
    render(
      <DraftReview
        draft={publishedDraft}
        lesson={lesson}
        setDraft={vi.fn()}
        user={mocks.user}
      />,
    );

    const saveButton = screen.getByRole("button", { name: "Save Draft" });
    expect(saveButton.disabled).toBe(true);
    expect(screen.getByRole("textbox", { name: "Quiz title" }).disabled).toBe(true);
    expect(screen.getByRole("textbox", { name: "Question 1 text" }).disabled).toBe(true);
    expect(
      screen.getByRole("radio", { name: "Mark option A correct for question 1" }).disabled,
    ).toBe(true);

    const user = userEvent.setup();
    await user.click(saveButton);
    expect(mocks.authenticatedFetch).not.toHaveBeenCalled();
  });

  it("does not show teacher answers in the student-facing section", () => {
    render(<StudentSection />);
    expect(screen.getByText("This section is not available yet.")).toBeTruthy();
    expect(screen.queryByText("The lesson identifies ATP as the energy carrier.")).toBeNull();
    expect(screen.queryByText("ATP")).toBeNull();
  });
});
