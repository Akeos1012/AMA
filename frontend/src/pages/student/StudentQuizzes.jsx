import React, { useEffect, useRef, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { authenticatedFetch } from "../../services/api.js";
import { createRealtimeWebSocketConnection } from "../../services/realtimeWebSocket.js";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import "./StudentQuizzes.css";
import { formatPoints } from "../teacher/quizzes/questionPoints.js";

async function parseResponse(response) {
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an unexpected response.");
  }

  if (!response.ok) {
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : `Request failed (${response.status}).`,
    );
  }
  return data;
}

function formatAvailability(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";

  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Manila",
  }).format(date);
}

function formatRemainingTime(value) {
  if (!Number.isInteger(value) || value < 0) return "";
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function QuizAvailability({ openingAt, closingAt }) {
  const opening = formatAvailability(openingAt);
  const closing = formatAvailability(closingAt);

  if (!opening && !closing) {
    return <p className="student-quiz-availability">Available now</p>;
  }

  return (
    <dl className="student-quiz-availability">
      {opening && (
        <div>
          <dt>Opens</dt>
          <dd>{opening}</dd>
        </div>
      )}
      {closing && (
        <div>
          <dt>Closes</dt>
          <dd>{closing}</dd>
        </div>
      )}
    </dl>
  );
}

export default function StudentQuizzes() {
  const [quizzes, setQuizzes] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [activeUser, setActiveUser] = useState(null);
  const [selectedQuiz, setSelectedQuiz] = useState(null);
  const [answers, setAnswers] = useState({});
  const [quizError, setQuizError] = useState("");
  const [isLoadingQuiz, setIsLoadingQuiz] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(null);
  const [isSavingAnswers, setIsSavingAnswers] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const [answersDirty, setAnswersDirty] = useState(false);
  const [roomCode, setRoomCode] = useState(
    () => new URLSearchParams(window.location.search).get("room")?.toUpperCase() || "",
  );
  const requestedAssessmentRef = useRef({
    quizId: new URLSearchParams(window.location.search).get("quiz"),
    moduleId: new URLSearchParams(window.location.search).get("module"),
  });
  const autoOpenedAssessmentRef = useRef(false);
  const [realtimeSession, setRealtimeSession] = useState(null);
  const [realtimeState, setRealtimeState] = useState(null);
  const [realtimeError, setRealtimeError] = useState("");
  const [realtimeAnswer, setRealtimeAnswer] = useState("");
  const [realtimeResults, setRealtimeResults] = useState(null);
  const [studentResults, setStudentResults] = useState(null);
  const [resultsError, setResultsError] = useState("");
  const [realtimeNow, setRealtimeNow] = useState(Date.now());
  const [realtimeConnectionStatus, setRealtimeConnectionStatus] = useState("Connecting");
  const realtimeConnectionRef = useRef(null);
  const realtimeAnswerSubmitted = realtimeState?.student_has_submitted === true;

  useEffect(() => {
    if (!selectedQuiz || !Number.isInteger(remainingSeconds) || remainingSeconds <= 0) {
      return undefined;
    }
    const timerId = window.setInterval(() => {
      setRemainingSeconds((remaining) =>
        Number.isInteger(remaining) && remaining > 0 ? remaining - 1 : 0,
      );
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [selectedQuiz]);

  useEffect(() => {
    if (!selectedQuiz?.attempt_id || !answersDirty || !activeUser || remainingSeconds === 0) {
      return undefined;
    }
    const timerId = window.setTimeout(async () => {
      setIsSavingAnswers(true);
      setSaveError("");
      try {
        const savedAnswers = selectedQuiz.questions
          .filter((question) => answers[question.id] !== "" && answers[question.id] !== undefined)
          .map((question) => ({
            question_id: question.id,
            answer:
              question.type === "true_false"
                ? answers[question.id] === "true"
                : answers[question.id],
          }));
        const response = await authenticatedFetch(
          activeUser,
          `/api/student/quizzes/${encodeURIComponent(selectedQuiz.id)}/attempts/${encodeURIComponent(selectedQuiz.attempt_id)}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ answers: savedAnswers }),
          },
        );
        await parseResponse(response);
        setAnswersDirty(false);
        setSavedAt(new Date().toLocaleTimeString());
      } catch (error) {
        console.error("Could not save quiz answers:", error);
        setSaveError(error.message || "Unable to save answers. Check your connection.");
      } finally {
        setIsSavingAnswers(false);
      }
    }, 650);
    return () => window.clearTimeout(timerId);
  }, [activeUser, answers, answersDirty, remainingSeconds, selectedQuiz]);

  useEffect(() => {
    if (!activeUser || !realtimeSession?.session_id) return undefined;
    const connection = createRealtimeWebSocketConnection({
      user: activeUser,
      sessionId: realtimeSession.session_id,
      onStatus: (status) => {
        const labels = {
          connecting: "Connecting",
          connected: "Connected",
          reconnecting: "Reconnecting",
          failed: "Connection failed",
        };
        setRealtimeConnectionStatus(labels[status] || status);
      },
      onMessage: (message) => {
        if (message.type === "state") setRealtimeState(message.data);
      },
      onError: (connectionError) => {
        if (connectionError.connectionType === "auth") {
          setRealtimeError("Authentication or live quiz access was denied. Please rejoin the quiz.");
        } else if (connectionError.connectionType === "token") {
          setRealtimeError("Unable to refresh Firebase authentication for the live quiz.");
        } else if (connectionError.connectionType === "retry-limit") {
          setRealtimeError("The live quiz connection could not be restored.");
        } else if (connectionError.connectionType === "protocol") {
          setRealtimeError("A live quiz update could not be read.");
        }
      },
    });
    realtimeConnectionRef.current = connection;
    return () => {
      connection.stop();
      if (realtimeConnectionRef.current === connection) {
        realtimeConnectionRef.current = null;
      }
    };
  }, [activeUser, realtimeSession?.session_id]);

  useEffect(() => {
    if (["completed", "closed"].includes(realtimeState?.status)) {
      realtimeConnectionRef.current?.stop();
    }
  }, [realtimeState?.status]);

  useEffect(() => {
    if (realtimeState?.student_has_submitted) {
      const submittedAnswer = realtimeState.student_submitted_answer;
      setRealtimeAnswer(
        typeof submittedAnswer === "boolean" ? String(submittedAnswer) : submittedAnswer || "",
      );
    } else {
      setRealtimeAnswer("");
    }
    setRealtimeResults(null);
  }, [realtimeState?.current_question_index, realtimeState?.student_has_submitted, realtimeState?.student_submitted_answer]);

  useEffect(() => {
    if (!realtimeSession) return undefined;
    const timerId = window.setInterval(() => setRealtimeNow(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, [realtimeSession]);

  useEffect(() => {
    let isMounted = true;

    const loadQuizzes = async (user) => {
      try {
        const tokenResult = await getIdTokenResult(user, true);
        if (tokenResult.claims.role !== "student") {
          window.location.replace("/login?notice=unconfigured");
          return;
        }

        if (isMounted) setActiveUser(user);
        const response = await authenticatedFetch(user, "/api/student/quizzes");
        const data = await parseResponse(response);
        if (!Array.isArray(data)) {
          throw new Error("The quizzes endpoint returned unexpected data.");
        }

        if (isMounted) {
          setQuizzes(data);
          setError("");
        }
      } catch (loadError) {
        console.error("Could not load student quizzes:", loadError);
        if (isMounted) {
          setError("Unable to load available quizzes. Please try again.");
        }
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (!user) {
        window.location.replace("/login");
        return;
      }

      if (isMounted) {
        setIsLoading(true);
        setError("");
      }
      loadQuizzes(user);
    }, (authError) => {
      console.error("Student authentication check failed:", authError);
      if (isMounted) {
        setIsLoading(false);
        setError("Unable to verify your account. Please sign in again.");
      }
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [retryCount]);

  const openQuiz = async (quizId) => {
    if (!activeUser || isLoadingQuiz) return;
    setIsLoadingQuiz(true);
    setQuizError("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/student/quizzes/${encodeURIComponent(quizId)}`,
      );
      const data = await parseResponse(response);
      setSelectedQuiz(data);
      setRemainingSeconds(data.time_remaining_seconds ?? null);
      const restored = Object.fromEntries(data.questions.map((question) => [question.id, ""]));
      for (const savedAnswer of data.saved_answers || []) {
        if (Number.isInteger(savedAnswer.question_id) && savedAnswer.question_id in restored) {
          restored[savedAnswer.question_id] =
            typeof savedAnswer.answer === "boolean"
              ? String(savedAnswer.answer)
              : savedAnswer.answer;
        }
      }
      setAnswers(restored);
      setAnswersDirty(false);
      setSavedAt("");
    } catch (loadError) {
      console.error("Could not open student quiz:", loadError);
      setQuizError("This quiz is no longer available. Refresh the list and try again.");
    } finally {
      setIsLoadingQuiz(false);
    }
  };

  useEffect(() => {
    const request = requestedAssessmentRef.current;
    if (
      autoOpenedAssessmentRef.current ||
      isLoading ||
      !activeUser ||
      isLoadingQuiz ||
      (!request.quizId && !request.moduleId)
    ) {
      return;
    }

    autoOpenedAssessmentRef.current = true;
    const quiz = request.quizId
      ? quizzes.find((item) => item.id === request.quizId)
      : quizzes
          .filter(
            (item) =>
              item.assessment_kind === "module_checkpoint" &&
              item.source_module_id === request.moduleId,
          )
          .sort((left, right) => right.formative_version - left.formative_version)[0];
    if (quiz) {
      openQuiz(quiz.id);
    } else {
      setQuizError(
        request.moduleId
          ? "There is no teacher-published checkpoint for this module yet."
          : "This assessment is not available to your account.",
      );
    }
  }, [activeUser, isLoading, isLoadingQuiz, openQuiz, quizzes]);

  const submitQuiz = async (event) => {
    event.preventDefault();
    if (!activeUser || !selectedQuiz || isSubmitting) return;
    if (remainingSeconds === 0) {
      setQuizError("The quiz time limit has expired.");
      return;
    }

    const incomplete = selectedQuiz.questions.some((question) => {
      const answer = answers[question.id];
      return answer === "" || answer === undefined || answer === null;
    });
    if (incomplete) {
      setQuizError("Answer every question before submitting.");
      return;
    }

    setIsSubmitting(true);
    setQuizError("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/student/quizzes/${encodeURIComponent(selectedQuiz.id)}/submit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            answers: selectedQuiz.questions.map((question) => ({
              question_id: question.id,
              answer:
                question.type === "true_false"
                  ? answers[question.id] === "true"
                  : answers[question.id],
            })),
            attempt_id: selectedQuiz.attempt_id,
          }),
        },
      );
      await parseResponse(response);
      if (
        selectedQuiz.assessment_kind === "lesson_practice" ||
        selectedQuiz.assessment_kind === "module_checkpoint"
      ) {
        await loadStudentResults(selectedQuiz);
      }
      setSelectedQuiz(null);
      setRemainingSeconds(null);
      setAnswers({});
      setAnswersDirty(false);
      setRetryCount((count) => count + 1);
    } catch (submitError) {
      console.error("Could not submit student quiz:", submitError);
      setQuizError(
        submitError.message ||
          "Unable to submit this quiz. It may have closed or already been submitted.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const joinRealtimeQuiz = async (event) => {
    event.preventDefault();
    if (!activeUser || !roomCode.trim()) return;
    setRealtimeError("");
    try {
      const response = await authenticatedFetch(activeUser, "/api/realtime/sessions/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_code: roomCode.trim().toUpperCase() }),
      });
      const session = await parseResponse(response);
      setRealtimeSession(session);
      setRealtimeState(session);
      setRoomCode("");
    } catch (error) {
      console.error("Could not join realtime quiz:", error);
      setRealtimeError(error.message || "Unable to join this live quiz.");
    }
  };

  const submitRealtimeAnswer = async (event) => {
    event.preventDefault();
    if (
      !activeUser ||
      !realtimeSession?.session_id ||
      !realtimeState?.current_question ||
      realtimeAnswerSubmitted
    ) return;
    setRealtimeError("");
    try {
      const question = realtimeState.current_question;
      const answer = question.type === "true_false"
        ? realtimeAnswer === "true"
        : realtimeAnswer;
      const response = await authenticatedFetch(
        activeUser,
        `/api/realtime/sessions/${encodeURIComponent(realtimeSession.session_id)}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answer }),
        },
      );
      await parseResponse(response);
      setRealtimeState((current) => current ? {
        ...current,
        student_has_submitted: true,
        student_submitted_answer: answer,
      } : current);
    } catch (error) {
      console.error("Could not submit realtime answer:", error);
      setRealtimeError(error.message || "Unable to submit your answer.");
    }
  };

  const loadStudentResults = async (quiz) => {
    if (!activeUser) return;
    setResultsError("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/student/quizzes/${encodeURIComponent(quiz.id)}/results`,
      );
      setStudentResults(await parseResponse(response));
    } catch (error) {
      console.error("Could not load student quiz results:", error);
      setResultsError(error.message || "Unable to load quiz results.");
    }
  };

  const loadRealtimeResults = async () => {
    if (!activeUser || !realtimeSession?.session_id) return;
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/realtime/sessions/${encodeURIComponent(realtimeSession.session_id)}/results`,
      );
      setRealtimeResults(await parseResponse(response));
    } catch (error) {
      console.error("Could not load realtime quiz results:", error);
      setRealtimeError(error.message || "Unable to load live quiz results.");
    }
  };

  const updateAnswer = (questionId, answer) => {
    setAnswers((current) => ({ ...current, [questionId]: answer }));
    setAnswersDirty(true);
  };

  return (
    <PortalLayout
      role="student"
      pageClassName="page-student-quizzes"
      title="Available Quizzes"
      description="Complete assignments or join a live quiz hosted by your teacher."
    >
      <section className="student-quizzes" aria-labelledby="student-quizzes-heading">
        <div className="section-header">
          <h3 id="student-quizzes-heading">Your quizzes</h3>
        </div>

        {isLoading ? (
          <Spinner inline label="Loading available quizzes..." />
        ) : error ? (
          <div className="student-quizzes-state" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="student-quizzes-retry"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Try again
            </button>
          </div>
        ) : quizzes.length === 0 ? (
          <p className="student-quizzes-state">
            No quizzes are available right now.
          </p>
        ) : (
          <div className="student-quiz-list">
            {quizzes.map((quiz) => (
              <article className="student-quiz-card" key={quiz.id}>
                <h4>{quiz.title}</h4>
                {quiz.assessment_kind === "lesson_practice" && (
                  <p className="student-quiz-settings">Test Your Skills · Unlimited attempts</p>
                )}
                {quiz.assessment_kind === "module_checkpoint" && (
                  <p className="student-quiz-settings">
                    Module checkpoint · Version {quiz.formative_version}
                  </p>
                )}
                {quiz.description ? (
                  <p className="student-quiz-description">{quiz.description}</p>
                ) : (
                  <p className="student-quiz-description muted">
                    No description provided.
                  </p>
                )}
                {quiz.time_limit_minutes && (
                  <p className="student-quiz-settings">
                    Time limit: {quiz.time_limit_minutes} minutes
                  </p>
                )}
                {typeof quiz.passing_score_percentage === "number" && (
                  <p className="student-quiz-settings">
                    Passing score: {quiz.passing_score_percentage}%
                  </p>
                )}
                <QuizAvailability
                  openingAt={quiz.opening_at}
                  closingAt={quiz.closing_at}
                />
                {(quiz.grade_level || quiz.section) && (
                  <p className="student-quiz-class">
                    {quiz.grade_level || "Grade"}{quiz.section ? ` - ${quiz.section}` : ""}
                  </p>
                )}
                <p className={`student-quiz-status status-${quiz.status}`} role="status">
                  {quiz.status.charAt(0).toUpperCase() + quiz.status.slice(1)}
                </p>
                {typeof quiz.attempts_remaining === "number" && (
                  <p className="student-quiz-settings">
                    Attempts used: {quiz.attempts_used ?? 0}
                    {quiz.attempts_remaining > 0
                      ? ` · ${quiz.attempts_remaining} remaining`
                      : ""}
                  </p>
                )}
                {quiz.status === "open" && (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={isLoadingQuiz}
                    onClick={() => openQuiz(quiz.id)}
                  >
                    {isLoadingQuiz
                      ? "Loading quiz..."
                      : quiz.has_in_progress_attempt
                        ? "Resume Quiz"
                        : "Start Quiz"}
                  </button>
                )}
                {quiz.status === "answered" && quiz.results_released && (
                  <button
                    type="button"
                    className="student-quizzes-retry"
                    onClick={() => loadStudentResults(quiz)}
                  >
                    View Results
                  </button>
                )}
              </article>
            ))}
          </div>
        )}

        <section className="student-realtime-join" aria-labelledby="student-realtime-title">
          <div>
            <h4 id="student-realtime-title">Join Realtime Quiz</h4>
            <p>Enter the six-character room code shared by your teacher.</p>
          </div>
          <form onSubmit={joinRealtimeQuiz}>
            <label>
              Room code
              <input
                aria-label="Realtime room code"
                autoCapitalize="characters"
                maxLength={6}
                value={roomCode}
                onChange={(event) => setRoomCode(event.target.value.toUpperCase())}
                placeholder="ABC123"
              />
            </label>
            <button type="submit" className="primary-button" disabled={!roomCode.trim()}>
              Join Quiz
            </button>
          </form>
        </section>

        {studentResults && (
          <section className="student-quiz-results" aria-labelledby="student-results-title">
            <header>
              <h4 id="student-results-title">{studentResults.title} results</h4>
              <button
                type="button"
                className="student-quizzes-retry"
                onClick={() => setStudentResults(null)}
              >
                Close results
              </button>
            </header>
            {studentResults.attempts.map((attempt) => (
              <article key={attempt.attempt_id}>
                <h5>
                  Attempt {attempt.attempt_number}
                  {attempt.attempt_id === studentResults.best_attempt_id ? " · Best" : ""}
                </h5>
                <p>
                  Score: {attempt.score.earned_points}/{attempt.score.possible_points}
                  {" · "}{attempt.score.percentage}%
                  {attempt.score.passed === null
                    ? ""
                    : attempt.score.passed
                      ? " · Passed"
                      : " · Not passed"}
                </p>
                <ol>
                  {attempt.questions.map((question) => (
                    <li key={question.question_id}>
                      <strong>{question.prompt}</strong>
                      <span>
                        {" "}Your answer: {question.student_answer || "No answer"}
                        {" · "}{question.correctness.replaceAll("_", " ")}
                      </span>
                      {studentResults.answer_key_released && question.correct_answer !== null && (
                        <span>Correct answer: {String(question.correct_answer)}</span>
                      )}
                      {question.explanation && <span>{question.explanation}</span>}
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </section>
        )}
        {resultsError && <p className="student-quizzes-state" role="alert">{resultsError}</p>}

        {realtimeError && <p className="student-quizzes-state" role="alert">{realtimeError}</p>}
        {quizError && <p className="student-quizzes-state" role="alert">{quizError}</p>}

        {realtimeSession && realtimeState && (
          <section className="student-realtime-session" aria-labelledby="student-realtime-session-title">
            <header>
              <div>
                <p className="student-realtime-eyebrow">Live quiz</p>
                <h4 id="student-realtime-session-title">{realtimeState.title}</h4>
                <p>
                  {realtimeState.participant_count} participant
                  {realtimeState.participant_count === 1 ? "" : "s"} ·{" "}
                  {realtimeState.status} Â· {realtimeConnectionStatus}
                </p>
              </div>
              <button
                type="button"
                className="student-quizzes-retry"
                onClick={() => {
                  realtimeConnectionRef.current?.stop();
                  setRealtimeSession(null);
                  setRealtimeState(null);
                  setRealtimeResults(null);
                }}
              >
                Leave view
              </button>
            </header>
            {realtimeState.status === "waiting" && (
              <p role="status">You are in the lobby. Your teacher will start the quiz soon.</p>
            )}
            {realtimeState.current_question && realtimeState.status === "active" && (
              <form className="student-realtime-question" onSubmit={submitRealtimeAnswer}>
                <p>
                  Question {realtimeState.current_question_index + 1} of {realtimeState.question_count}
                </p>
                {realtimeState.question_deadline && (
                  <p className="student-quiz-timer" role="timer">
                    Time left: {formatRemainingTime(Math.max(
                      0,
                      Math.ceil((new Date(realtimeState.question_deadline).getTime() - realtimeNow) / 1000),
                    ))}
                  </p>
                )}
                <h5>
                  {realtimeState.current_question.prompt}
                  {` · ${formatPoints(realtimeState.current_question.points)}`}
                </h5>
                {realtimeState.current_question.type === "multiple_choice" ? (
                  realtimeState.current_question.options.map((option) => (
                    <label key={option}>
                      <input
                        type="radio"
                        name="realtime-answer"
                        value={option}
                        checked={realtimeAnswer === option}
                        disabled={realtimeAnswerSubmitted}
                        onChange={(event) => setRealtimeAnswer(event.target.value)}
                      />
                      {option}
                    </label>
                  ))
                ) : realtimeState.current_question.type === "true_false" ? (
                  <select
                    aria-label="Realtime quiz answer"
                    value={realtimeAnswer}
                    disabled={realtimeAnswerSubmitted}
                    onChange={(event) => setRealtimeAnswer(event.target.value)}
                  >
                    <option value="">Select an answer</option>
                    <option value="true">True</option>
                    <option value="false">False</option>
                  </select>
                ) : (
                  <input
                    aria-label="Realtime quiz answer"
                    value={realtimeAnswer}
                    disabled={realtimeAnswerSubmitted}
                    onChange={(event) => setRealtimeAnswer(event.target.value)}
                  />
                )}
                <button
                  type="submit"
                  className="primary-button"
                  disabled={
                    realtimeAnswerSubmitted ||
                    !realtimeAnswer ||
                    (realtimeState.question_deadline &&
                      new Date(realtimeState.question_deadline).getTime() <= realtimeNow)
                  }
                >
                  {realtimeAnswerSubmitted ? "Answer received" : "Submit answer"}
                </button>
                {realtimeState.answer_revealed && (
                  <p role="status">
                    Correct answer: {String(realtimeState.correct_answer)}
                    {" · "}Correct: {realtimeState.correct_responses}
                    {" · "}Incorrect: {realtimeState.incorrect_responses}
                  </p>
                )}
              </form>
            )}
            {realtimeState.status === "paused" && <p role="status">The quiz is paused by your teacher.</p>}
            {["completed", "closed"].includes(realtimeState.status) && (
              <div>
                <p role="status">This live quiz has ended.</p>
                <button type="button" className="primary-button" onClick={loadRealtimeResults}>
                  View final results
                </button>
              </div>
            )}
            {realtimeState.leaderboard?.length > 0 && (
              <ol className="student-realtime-leaderboard">
                {realtimeState.leaderboard.map((participant, index) => (
                  <li key={`${participant.rank}-${index}`}>
                    <span>{participant.name}</span>
                    <strong>{participant.score} points</strong>
                  </li>
                ))}
              </ol>
            )}
            {realtimeResults && (
              <section className="student-realtime-results" aria-label="Final realtime quiz results">
                <h5>Your final results</h5>
                {realtimeResults.participants.map((participant, index) => (
                  <div key={`individual-${index}`}>
                    <p>{participant.score} points · {participant.correct_count} correct · {participant.incorrect_count} incorrect · {participant.unanswered_count} unanswered</p>
                    <p>Response time: {(participant.response_time_ms / 1000).toFixed(1)}s total · {(participant.average_response_time_ms / 1000).toFixed(1)}s average</p>
                    <ol>{participant.question_results.map((question) => (
                      <li key={question.question_number}>
                        <strong>Q{question.question_number}: {question.is_correct ? "Correct" : question.unanswered ? "Unanswered" : "Incorrect"}</strong>
                        <p>{question.prompt}</p>
                        <p>Your answer: {question.submitted_answer == null ? "—" : String(question.submitted_answer)} · {question.points_awarded} points · {(question.response_time_ms / 1000).toFixed(1)}s</p>
                        {realtimeResults.show_correct_answers && <p>Correct answer: {String(question.correct_answer)}{question.explanation ? ` · ${question.explanation}` : ""}</p>}
                      </li>
                    ))}</ol>
                  </div>
                ))}
                {realtimeResults.leaderboard_visible && realtimeResults.leaderboard?.length > 0 && (
                  <><h5>Final leaderboard</h5><ol>{realtimeResults.leaderboard.map((participant, index) => (
                    <li key={`${participant.rank}-${index}`}><span>{participant.name}</span><strong>#{participant.rank} · {participant.score} points</strong></li>
                  ))}</ol></>
                )}
              </section>
            )}
          </section>
        )}

        {selectedQuiz && (
          <section className="student-quiz-taking" aria-labelledby="student-quiz-taking-title">
            <header>
              <h4 id="student-quiz-taking-title">{selectedQuiz.title}</h4>
              <p>Submit once before the closing time. Answers cannot be changed after submission.</p>
              {Number.isInteger(remainingSeconds) && (
                <p className="student-quiz-timer" role="timer" aria-live="off">
                  Time remaining: {formatRemainingTime(remainingSeconds)}
                </p>
              )}
              {remainingSeconds === 0 && (
                <p className="student-quizzes-state" role="alert">
                  The quiz time limit has expired. Your answers can no longer be submitted.
                </p>
              )}
              {selectedQuiz.student_instructions && (
                <p className="student-quiz-instructions">
                  <strong>Instructions:</strong> {selectedQuiz.student_instructions}
                </p>
              )}
              <p className="student-quiz-settings">
                {selectedQuiz.time_limit_minutes
                  ? `Time limit: ${selectedQuiz.time_limit_minutes} minutes`
                  : "No time limit"}
                {" · "}Passing score: {selectedQuiz.passing_score_percentage ?? 70}%
              </p>
              <p className="student-quiz-save-status" role="status">
                {isSavingAnswers
                  ? "Saving answers..."
                  : saveError
                    ? saveError
                    : savedAt
                      ? `Saved at ${savedAt}`
                      : "Your answers save automatically."}
              </p>
            </header>
            <form onSubmit={submitQuiz}>
              {selectedQuiz.questions.map((question, index) => (
                <fieldset className="student-quiz-question" key={question.id}>
                  <legend>
                    {index + 1}. {question.prompt} · {formatPoints(question.points)}
                  </legend>
                  {question.type === "multiple_choice" ? (
                    question.options.map((option) => (
                      <label key={option}>
                        <input
                          type="radio"
                          name={`question-${question.id}`}
                          value={option}
                          checked={answers[question.id] === option}
                          disabled={remainingSeconds === 0}
                          onChange={(event) => updateAnswer(question.id, event.target.value)}
                        />
                        {option}
                      </label>
                    ))
                  ) : question.type === "true_false" ? (
                    <select
                      aria-label={`Answer question ${index + 1}`}
                      value={answers[question.id]}
                      disabled={remainingSeconds === 0}
                      onChange={(event) => updateAnswer(question.id, event.target.value)}
                    >
                      <option value="">Select an answer</option>
                      <option value="true">True</option>
                      <option value="false">False</option>
                    </select>
                  ) : question.type === "essay" ? (
                    <textarea
                      aria-label={`Answer question ${index + 1}`}
                      value={answers[question.id]}
                      disabled={remainingSeconds === 0}
                      onChange={(event) => updateAnswer(question.id, event.target.value)}
                    />
                  ) : (
                    <input
                      aria-label={`Answer question ${index + 1}`}
                      value={answers[question.id]}
                      disabled={remainingSeconds === 0}
                      onChange={(event) => updateAnswer(question.id, event.target.value)}
                    />
                  )}
                </fieldset>
              ))}
              <div className="student-quiz-actions">
                <button
                  type="submit"
                  className="primary-button"
                  disabled={isSubmitting || remainingSeconds === 0}
                >
                  {remainingSeconds === 0
                    ? "Time expired"
                    : isSubmitting
                      ? "Submitting..."
                      : "Submit Quiz"}
                </button>
                <button
                  type="button"
                  className="student-quizzes-retry"
                  disabled={isSubmitting}
                  onClick={() => setSelectedQuiz(null)}
                >
                  Close
                </button>
              </div>
            </form>
          </section>
        )}
      </section>
    </PortalLayout>
  );
}
