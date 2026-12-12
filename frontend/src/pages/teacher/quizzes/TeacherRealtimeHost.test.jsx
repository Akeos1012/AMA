// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TeacherRealtimeHost from "./TeacherRealtimeHost.jsx";

const mocks = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock("../../../services/api.js", () => ({
  API_BASE_URL: "",
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));
vi.mock("../../../services/firebase.js", () => ({
  auth: { currentUser: null, authStateReady: vi.fn(async () => undefined) },
}));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "data:image/png;base64,stub") } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.authenticatedFetch.mockReset();
});

describe("teacher realtime final results", () => {
  it("shows class aggregates, participant details, question analytics, and the saved leaderboard", async () => {
    mocks.authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        class_average_score: 750,
        class_accuracy: 75,
        average_response_time_ms: 4200,
        leaderboard_visible: true,
        question_summaries: [{ question_number: 1, correct_count: 1, incorrect_count: 0, unanswered_count: 0, accuracy: 100 }],
        participants: [{ student_uid: "student-1", name: "Student One", rank: 1, score: 750, correct_count: 1, incorrect_count: 0, unanswered_count: 0, response_time_ms: 4200, average_response_time_ms: 4200, question_results: [{ question_number: 1, is_correct: true, unanswered: false, submitted_answer: "A", points_awarded: 750, response_time_ms: 4200 }] }],
        leaderboard: [{ student_uid: "student-1", name: "Student One", rank: 1, score: 750 }],
      }),
    });
    vi.stubGlobal("WebSocket", class { static CLOSING = 2; readyState = 3; close() {} });
    render(<TeacherRealtimeHost user={{ getIdToken: async () => "token" }} initialSession={{ session_id: "session-1", title: "Live quiz", status: "completed", participant_count: 1 }} onClose={() => {}} />);
    expect(await screen.findByText(/Class average: 750 points/)).toBeTruthy();
    expect(screen.getAllByText(/Student One/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Q1: 1 correct/)).toBeTruthy();
    expect(screen.getByText("Final leaderboard")).toBeTruthy();
  });

  it("reconnects the same session and restores the latest host state", async () => {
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
    const initialSession = {
      session_id: "session-1",
      title: "Live quiz",
      status: "active",
      participant_count: 1,
      current_question_index: 0,
      question_count: 2,
      current_question: { prompt: "Initial question", options: ["A", "B"] },
      participants: [],
      leaderboard: [],
    };
    const user = { uid: "teacher-1", getIdToken: vi.fn(async () => "token") };
    render(<TeacherRealtimeHost user={user} initialSession={initialSession} onClose={() => {}} />);
    await screen.findByText("Initial question");
    const first = ReconnectableWebSocket.instances[0];
    first.onopen();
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
          ...initialSession,
          current_question: { prompt: "Restored question", options: ["A", "B"] },
          participants: [{ student_uid: "student-1", name: "Student One", score: 10, correct_count: 1 }],
          leaderboard: [{ rank: 1, name: "Student One", score: 10 }],
        },
      }) });
    });

    expect(screen.getByText("Restored question")).toBeTruthy();
    expect(screen.getByText("Student One")).toBeTruthy();
    expect(user.getIdToken).toHaveBeenCalledTimes(2);
  });
});
