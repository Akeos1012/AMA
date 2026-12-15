// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudentQuizzes from "./StudentQuizzes.jsx";

const mocks = vi.hoisted(() => ({
  user: { uid: "student-1", getIdToken: vi.fn(async () => "token") },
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
  API_BASE_URL: "",
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));

vi.mock("../../components/PortalLayout.jsx", () => ({
  default: ({ children, title }) => <main><h1>{title}</h1>{children}</main>,
}));

const listedQuizzes = [
  { id: "scheduled", title: "Scheduled Quiz", status: "scheduled", opening_at: "2030-01-01T02:00:00Z", closing_at: "2030-01-02T02:00:00Z" },
  { id: "open", title: "Open Quiz", status: "open", opening_at: "2020-01-01T02:00:00Z", closing_at: "2030-01-02T02:00:00Z", grade_level: "Grade 1", section: "A" },
  { id: "closed", title: "Closed Quiz", status: "closed", opening_at: "2020-01-01T02:00:00Z", closing_at: "2020-01-02T02:00:00Z" },
  { id: "answered", title: "Answered Quiz", status: "answered" },
];

const quizDetail = {
  id: "open",
  title: "Open Quiz",
  description: "Answer without seeing the key.",
  questions: [
    {
      id: 0,
      type: "multiple_choice",
      prompt: "Which organelle generates ATP?",
      options: ["Mitochondria", "Ribosome", "Nucleus", "Vacuole"],
    },
    { id: 1, type: "essay", prompt: "Explain cellular energy." },
  ],
};

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function configureRequests({ submitResponse = response(200, { id: "open", status: "answered" }) } = {}) {
  let answered = false;
  mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
    if (endpoint === "/api/student/quizzes") {
      const quizzes = listedQuizzes.map((quiz) =>
        quiz.id === "open" && answered ? { ...quiz, status: "answered" } : quiz,
      );
      return Promise.resolve(response(200, quizzes));
    }
    if (endpoint === "/api/student/quizzes/open" && !options.method) {
      return Promise.resolve(response(200, quizDetail));
    }
    if (endpoint === "/api/student/quizzes/open/submit") {
      if (submitResponse.ok) answered = true;
      return Promise.resolve(submitResponse);
    }
    return Promise.resolve(response(404, { detail: "Not found" }));
  });
}

beforeEach(() => {
  mocks.user = { uid: "student-1", getIdToken: vi.fn(async () => "token") };
  mocks.authenticatedFetch.mockReset();
  configureRequests();
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("student published quizzes", () => {
  it("shows server statuses and only offers Start Quiz when open", async () => {
    render(<StudentQuizzes />);
    expect(await screen.findByText("Scheduled")).toBeTruthy();
    expect(screen.getByText("Open", { selector: ".student-quiz-status" })).toBeTruthy();
    expect(screen.getByText("Closed", { selector: ".student-quiz-status" })).toBeTruthy();
    expect(screen.getByText("Answered", { selector: ".student-quiz-status" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Start Quiz" })).toHaveLength(1);
    expect(screen.getByText("Grade 1 - A")).toBeTruthy();
  });

  it("labels formative assessments and opens a quiz requested by its URL", async () => {
    const practice = {
      id: "practice-1",
      title: "Test Your Skills: Geology",
      status: "open",
      assessment_kind: "lesson_practice",
      unlimited_attempts: true,
    };
    const checkpoint = {
      id: "checkpoint-1",
      title: "Module checkpoint",
      status: "open",
      assessment_kind: "module_checkpoint",
      source_module_id: "module-1",
      formative_version: 2,
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, [practice, checkpoint]));
      }
      if (endpoint === "/api/student/quizzes/practice-1") {
        return Promise.resolve(response(200, {
          ...quizDetail,
          id: "practice-1",
          title: practice.title,
          assessment_kind: "lesson_practice",
          questions: [quizDetail.questions[0]],
        }));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });
    window.history.replaceState({}, "", "/student/quizzes?quiz=practice-1");

    render(<StudentQuizzes />);
    expect(await screen.findByText("Test Your Skills · Unlimited attempts")).toBeTruthy();
    expect(screen.getByText("Module checkpoint · Version 2")).toBeTruthy();
    expect(await screen.findByText(/Which organelle generates ATP\?/)).toBeTruthy();
    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(
      mocks.user,
      "/api/student/quizzes/practice-1",
    );
  });

  it("opens and submits an available quiz, then displays Answered", async () => {
    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.click(await screen.findByRole("button", { name: "Start Quiz" }));

    expect(await screen.findByText(/Which organelle generates ATP\?/)).toBeTruthy();
    await user.click(screen.getByLabelText("Mitochondria"));
    await user.type(
      screen.getByRole("textbox", { name: "Answer question 2" }),
      "ATP stores usable energy.",
    );
    await user.click(screen.getByRole("button", { name: "Submit Quiz" }));

    await waitFor(() => {
      expect(screen.getAllByText("Answered", { selector: ".student-quiz-status" })).toHaveLength(2);
    });
    const submission = mocks.authenticatedFetch.mock.calls.find(
      (call) => call[1] === "/api/student/quizzes/open/submit",
    );
    expect(JSON.parse(submission[2].body)).toEqual({
      answers: [
        { question_id: 0, answer: "Mitochondria" },
        { question_id: 1, answer: "ATP stores usable energy." },
      ],
    });
    expect(screen.queryByText("correct_answer")).toBeNull();
  });

  it("shows formative score and explanations immediately after submission", async () => {
    const practice = {
      id: "practice-1",
      title: "Test Your Skills: Geology",
      status: "open",
      assessment_kind: "lesson_practice",
      unlimited_attempts: true,
    };
    const practiceDetail = {
      ...quizDetail,
      id: "practice-1",
      title: practice.title,
      assessment_kind: "lesson_practice",
      questions: [quizDetail.questions[0]],
    };
    const results = {
      title: practice.title,
      answer_key_released: true,
      best_attempt_id: "attempt-1",
      attempts: [{
        attempt_id: "attempt-1",
        attempt_number: 1,
        score: { earned_points: 1, possible_points: 1, percentage: 100, passed: true },
        questions: [{
          question_id: 0,
          prompt: "Which organelle generates ATP?",
          student_answer: "Mitochondria",
          correctness: "correct",
          correct_answer: "Mitochondria",
          explanation: "Mitochondria generate ATP.",
        }],
      }],
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/student/quizzes") return Promise.resolve(response(200, [practice]));
      if (endpoint === "/api/student/quizzes/practice-1") {
        return Promise.resolve(response(200, practiceDetail));
      }
      if (endpoint === "/api/student/quizzes/practice-1/submit") {
        return Promise.resolve(response(200, { id: "practice-1", status: "answered" }));
      }
      if (endpoint === "/api/student/quizzes/practice-1/results") {
        return Promise.resolve(response(200, results));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });

    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.click(await screen.findByRole("button", { name: "Start Quiz" }));
    await user.click(await screen.findByLabelText("Mitochondria"));
    await user.click(screen.getByRole("button", { name: "Submit Quiz" }));

    expect(await screen.findByRole("heading", {
      name: "Test Your Skills: Geology results",
    })).toBeTruthy();
    expect(screen.getByText(/Score: 1\/1 · 100% · Passed/)).toBeTruthy();
    expect(screen.getByText("Mitochondria generate ATP.")).toBeTruthy();
  });

  it("displays API errors when submission is rejected", async () => {
    configureRequests({
      submitResponse: response(404, { detail: "Quiz is closed." }),
    });
    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.click(await screen.findByRole("button", { name: "Start Quiz" }));
    await user.click(await screen.findByLabelText("Mitochondria"));
    await user.type(
      screen.getByRole("textbox", { name: "Answer question 2" }),
      "ATP",
    );
    await user.click(screen.getByRole("button", { name: "Submit Quiz" }));
    expect(await screen.findByText("Quiz is closed.")).toBeTruthy();
  });

  it("autosaves and restores an in-progress assignment attempt", async () => {
    let savedAnswers = [];
    const detailWithAttempt = {
      ...quizDetail,
      attempt_id: "attempt-1",
      attempt_number: 1,
      saved_answers: [],
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, listedQuizzes));
      }
      if (endpoint === "/api/student/quizzes/open" && !options.method) {
        return Promise.resolve(response(200, {
          ...detailWithAttempt,
          saved_answers: savedAnswers,
        }));
      }
      if (endpoint.endsWith("/attempts/attempt-1")) {
        savedAnswers = JSON.parse(options.body).answers;
        return Promise.resolve(response(200, {
          attempt_id: "attempt-1",
          saved_at: "2030-01-01T00:00:00Z",
        }));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });

    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.click(await screen.findByRole("button", { name: "Start Quiz" }));
    await user.click(await screen.findByLabelText("Mitochondria"));
    await waitFor(() => {
      expect(savedAnswers).toEqual([{ question_id: 0, answer: "Mitochondria" }]);
    });
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Start Quiz" }));
    expect((await screen.findByLabelText("Mitochondria")).checked).toBe(true);
  });

  it("joins a realtime quiz using the room-code endpoint", async () => {
    const realtimeSession = {
      session_id: "session-1",
      quiz_id: "quiz-1",
      title: "Live science quiz",
      status: "waiting",
      participant_count: 1,
      current_question_index: -1,
      question_count: 3,
      participants: [],
      leaderboard: [],
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint, options = {}) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, listedQuizzes));
      }
      if (endpoint === "/api/realtime/sessions/join") {
        expect(JSON.parse(options.body)).toEqual({ room_code: "ABC123" });
        return Promise.resolve(response(200, realtimeSession));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });
    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.type(await screen.findByLabelText("Realtime room code"), "abc123");
    await user.click(screen.getByRole("button", { name: "Join Quiz" }));
    expect(await screen.findByText("Live science quiz")).toBeTruthy();
    expect(await screen.findByText(/You are in the lobby/)).toBeTruthy();
  });

  it("restores an answered realtime question from the authoritative session state", async () => {
    vi.stubGlobal("WebSocket", class {
      static CLOSING = 2;
      readyState = 3;
      close() {}
    });
    const realtimeSession = {
      session_id: "session-1",
      quiz_id: "quiz-1",
      title: "Live science quiz",
      status: "active",
      participant_count: 1,
      current_question_index: 0,
      question_count: 2,
      question_deadline: "2030-01-01T00:01:00Z",
      current_question: {
        id: 0,
        type: "multiple_choice",
        prompt: "Which organelle generates ATP?",
        options: ["Mitochondria", "Ribosome"],
      },
      student_has_submitted: true,
      student_submitted_answer: "Mitochondria",
      participants: [],
      leaderboard: [],
      answer_revealed: false,
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, listedQuizzes));
      }
      if (endpoint === "/api/realtime/sessions/join") {
        return Promise.resolve(response(200, realtimeSession));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });

    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.type(await screen.findByLabelText("Realtime room code"), "abc123");
    await user.click(screen.getByRole("button", { name: "Join Quiz" }));

    const answer = await screen.findByLabelText("Mitochondria");
    expect(answer.checked).toBe(true);
    expect(screen.getByRole("button", { name: "Answer received" }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Submit answer" })).toBeNull();
  });

  it("keeps an unanswered realtime question submittable until its deadline", async () => {
    vi.stubGlobal("WebSocket", class {
      static CLOSING = 2;
      readyState = 3;
      close() {}
    });
    const realtimeSession = {
      session_id: "session-1",
      quiz_id: "quiz-1",
      title: "Live science quiz",
      status: "active",
      participant_count: 1,
      current_question_index: 0,
      question_count: 2,
      question_deadline: "2030-01-01T00:01:00Z",
      current_question: {
        id: 0,
        type: "multiple_choice",
        prompt: "Which organelle generates ATP?",
        options: ["Mitochondria", "Ribosome"],
      },
      student_has_submitted: false,
      student_submitted_answer: null,
      participants: [],
      leaderboard: [],
      answer_revealed: false,
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, listedQuizzes));
      }
      if (endpoint === "/api/realtime/sessions/join") {
        return Promise.resolve(response(200, realtimeSession));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });

    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.type(await screen.findByLabelText("Realtime room code"), "abc123");
    await user.click(screen.getByRole("button", { name: "Join Quiz" }));
    await user.click(await screen.findByLabelText("Mitochondria"));
    expect(screen.getByRole("button", { name: "Submit answer" }).disabled).toBe(false);
  });

  it("reconnects the same session and applies the latest authoritative snapshot", async () => {
    class ReconnectableWebSocket {
      static CLOSING = 2;
      static instances = [];
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.sent = [];
        ReconnectableWebSocket.instances.push(this);
      }
      send(message) { this.sent.push(message); }
      close() { this.readyState = ReconnectableWebSocket.CLOSING; }
    }
    vi.stubGlobal("WebSocket", ReconnectableWebSocket);
    const waitingSession = {
      session_id: "session-1",
      quiz_id: "quiz-1",
      title: "Live science quiz",
      status: "waiting",
      participant_count: 1,
      current_question_index: -1,
      question_count: 2,
      participants: [],
      leaderboard: [],
    };
    mocks.authenticatedFetch.mockImplementation((_user, endpoint) => {
      if (endpoint === "/api/student/quizzes") {
        return Promise.resolve(response(200, listedQuizzes));
      }
      if (endpoint === "/api/realtime/sessions/join") {
        return Promise.resolve(response(200, waitingSession));
      }
      return Promise.resolve(response(404, { detail: "Not found" }));
    });

    const user = userEvent.setup();
    render(<StudentQuizzes />);
    await user.type(await screen.findByLabelText("Realtime room code"), "abc123");
    await user.click(screen.getByRole("button", { name: "Join Quiz" }));
    await screen.findByText("Live science quiz");
    const first = ReconnectableWebSocket.instances[0];
    first.onopen();
    first.onmessage({ data: JSON.stringify({ type: "state", data: waitingSession }) });

    vi.useFakeTimers();
    first.onclose({ code: 1011 });
    await vi.advanceTimersByTimeAsync(500);
    await vi.runOnlyPendingTimersAsync();
    await Promise.resolve();
    await Promise.resolve();
    const second = ReconnectableWebSocket.instances[1];
    expect(second.url).toBe(first.url);
    second.onopen();
    await act(async () => {
      second.onmessage({ data: JSON.stringify({
        type: "state",
        data: {
          ...waitingSession,
          status: "active",
          current_question_index: 0,
          current_question: {
            id: 0,
            type: "multiple_choice",
            prompt: "Which organelle generates ATP?",
            options: ["Mitochondria", "Ribosome"],
          },
          question_deadline: "2030-01-01T00:01:00Z",
          student_has_submitted: true,
          student_submitted_answer: "Mitochondria",
        },
      }) });
    });

    expect(screen.getByRole("button", { name: "Answer received" })).toBeTruthy();
    expect(screen.getByLabelText("Mitochondria").checked).toBe(true);
  });
});
