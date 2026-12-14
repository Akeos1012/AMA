import React, { useCallback, useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../../../services/api.js";
import Spinner from "../../../components/Spinner.jsx";
import "./QuizResults.css";

function answerLabel(value) {
  if (value === true) return "True";
  if (value === false) return "False";
  if (value === null || value === undefined || value === "") return "No answer";
  return String(value);
}

function correctnessLabel(value) {
  return {
    correct: "Correct",
    incorrect: "Incorrect",
    partially_correct: "Partially correct",
    pending: "Awaiting essay grading",
    not_submitted: "Not submitted",
  }[value] || "Unavailable";
}

function scoreLabel(score) {
  if (!score) return "Not submitted";
  const points = `${score.earned_points} / ${score.possible_points} points`;
  if (!score.is_final) {
    return `${points} — provisional; ${score.pending_essay_count} essay question(s) pending`;
  }
  const result = typeof score.passed !== "boolean"
    ? ""
    : score.passed
      ? " — Passed"
      : " — Below passing score";
  return `${points} (${score.percentage}%)${result}`;
}

async function responseError(response, fallback) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (typeof payload?.detail === "string") return payload.detail;
  if (response.status === 401 || response.status === 403) {
    return "Your teacher access could not be verified.";
  }
  return fallback;
}

export default function QuizResults({ quiz, user, onBack }) {
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedUid, setSelectedUid] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [rubricScores, setRubricScores] = useState({});
  const [savingGrade, setSavingGrade] = useState(false);
  const [gradeMessage, setGradeMessage] = useState("");
  const [gradeError, setGradeError] = useState("");
  const [selectedAttemptId, setSelectedAttemptId] = useState("");
  const [resultsReleased, setResultsReleased] = useState(quiz.results_released === true);
  const [answerKeyReleased, setAnswerKeyReleased] = useState(quiz.answer_key_released === true);
  const [visibilitySaving, setVisibilitySaving] = useState(false);
  const [visibilityMessage, setVisibilityMessage] = useState("");
  const [visibilityError, setVisibilityError] = useState("");
  // "" shows every section; otherwise a class id from results.sections.
  const [sectionFilter, setSectionFilter] = useState("");
  const detailRequestId = useRef(0);

  const loadResults = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(quiz.id)}/results`,
      );
      if (!response.ok) {
        setError(await responseError(response, "Unable to load quiz results."));
        setResults(null);
        return;
      }
      const payload = await response.json();
      if (!payload || !Array.isArray(payload.students)) {
        throw new Error("The quiz results response was invalid.");
      }
      setResults(payload);
    } catch (requestError) {
      console.error("Could not load quiz results:", requestError);
      setError("Unable to load quiz results. Please try again.");
      setResults(null);
    } finally {
      setLoading(false);
    }
  }, [quiz.id, user]);

  useEffect(() => {
    loadResults();
    return () => {
      detailRequestId.current += 1;
    };
  }, [loadResults]);

  const loadStudentDetail = async (studentUid) => {
    const requestId = detailRequestId.current + 1;
    detailRequestId.current = requestId;
    setSelectedUid(studentUid);
    setSelectedAttemptId("");
    setDetail(null);
    setDetailError("");
    setGradeError("");
    setGradeMessage("");
    setDetailLoading(true);
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(quiz.id)}/results/${encodeURIComponent(studentUid)}`,
      );
      if (!response.ok) {
        const message = await responseError(
          response,
          "This submission is no longer available.",
        );
        if (detailRequestId.current === requestId) setDetailError(message);
        return;
      }
      const payload = await response.json();
      if (!Array.isArray(payload?.questions)) {
        throw new Error("The student results response was invalid.");
      }
      if (detailRequestId.current !== requestId) return;
      setDetail(payload);
      setSelectedAttemptId(payload.attempt_id || "");
      setRubricScores(
        Object.fromEntries(
          payload.questions
            .filter((question) => question.question_type === "essay")
            .map((question) => [
              question.question_id,
              question.rubric.map((criterion) => criterion.met === true),
            ]),
        ),
      );
    } catch (requestError) {
      console.error("Could not load student quiz results:", requestError);
      if (detailRequestId.current === requestId) {
        setDetailError("Unable to load this submission. Please try again.");
      }
    } finally {
      if (detailRequestId.current === requestId) setDetailLoading(false);
    }
  };

  const loadAttemptDetail = async (studentUid, attemptId) => {
    setSelectedAttemptId(attemptId);
    const requestId = detailRequestId.current + 1;
    detailRequestId.current = requestId;
    setSelectedUid(studentUid);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(quiz.id)}/results/${encodeURIComponent(studentUid)}?attempt_id=${encodeURIComponent(attemptId)}`,
      );
      if (!response.ok) {
        const message = await responseError(response, "This attempt is no longer available.");
        if (detailRequestId.current === requestId) setDetailError(message);
        return;
      }
      const payload = await response.json();
      if (!Array.isArray(payload?.questions)) {
        throw new Error("The student results response was invalid.");
      }
      if (detailRequestId.current !== requestId) return;
      setDetail(payload);
      setRubricScores(
        Object.fromEntries(
          payload.questions
            .filter((question) => question.question_type === "essay")
            .map((question) => [
              question.question_id,
              question.rubric.map((criterion) => criterion.met === true),
            ]),
        ),
      );
    } catch (requestError) {
      console.error("Could not load selected quiz attempt:", requestError);
      if (detailRequestId.current === requestId) {
        setDetailError("Unable to load this attempt. Please try again.");
      }
    } finally {
      if (detailRequestId.current === requestId) setDetailLoading(false);
    }
  };

  const saveVisibility = async () => {
    if (visibilitySaving || (answerKeyReleased && !resultsReleased)) return;
    setVisibilitySaving(true);
    setVisibilityError("");
    setVisibilityMessage("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(quiz.id)}/results/visibility`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            results_released: resultsReleased,
            answer_key_released: answerKeyReleased,
          }),
        },
      );
      if (!response.ok) {
        setVisibilityError(await responseError(response, "Unable to update result visibility."));
        return;
      }
      setVisibilityMessage("Student result visibility saved.");
    } catch (requestError) {
      console.error("Could not update quiz result visibility:", requestError);
      setVisibilityError("Unable to update result visibility. Please try again.");
    } finally {
      setVisibilitySaving(false);
    }
  };

  const saveEssayGrades = async (event) => {
    event.preventDefault();
    if (!detail || savingGrade) return;
    setSavingGrade(true);
    setGradeError("");
    setGradeMessage("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(quiz.id)}/results/${encodeURIComponent(selectedUid)}/grade`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            attempt_id: detail.attempt_id,
            essay_grades: detail.questions
              .filter((question) => question.question_type === "essay")
              .map((question) => ({
                question_id: question.question_id,
                rubric_scores: rubricScores[question.question_id],
              })),
          }),
        },
      );
      if (!response.ok) {
        setGradeError(await responseError(response, "Unable to save essay grades."));
        return;
      }
      const payload = await response.json();
      setDetail(payload);
      setRubricScores(
        Object.fromEntries(
          payload.questions
            .filter((question) => question.question_type === "essay")
            .map((question) => [
              question.question_id,
              question.rubric.map((criterion) => criterion.met === true),
            ]),
        ),
      );
      setGradeMessage("Essay grading saved.");
      await loadResults();
    } catch (requestError) {
      console.error("Could not save essay grades:", requestError);
      setGradeError("Unable to save essay grades. Please try again.");
    } finally {
      setSavingGrade(false);
    }
  };

  return (
    <section className="quiz-results" aria-labelledby="quiz-results-title">
      <header className="quiz-results-header">
        <div>
          <p className="quiz-eyebrow">Published quiz results</p>
          <h3 id="quiz-results-title">{quiz.published_title || quiz.title}</h3>
          <p>
            Target: {quiz.published_grade_level || "Unknown"} —{" "}
            {quiz.published_section || "Unknown"}
          </p>
          <p>
            {quiz.time_limit_minutes
              ? `Time limit: ${quiz.time_limit_minutes} minutes`
              : "No time limit"}
            {" · "}Passing score: {quiz.passing_score_percentage ?? 70}%
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={onBack}
          disabled={savingGrade}
        >
          Back to Published Quizzes
        </button>
      </header>

      <section className="quiz-results-visibility" aria-label="Student result visibility settings">
        <label>
          <input
            type="checkbox"
            checked={resultsReleased}
            onChange={(event) => {
              setResultsReleased(event.target.checked);
              if (!event.target.checked) setAnswerKeyReleased(false);
            }}
          />
          Release scores to students
        </label>
        <label>
          <input
            type="checkbox"
            checked={answerKeyReleased}
            disabled={!resultsReleased}
            onChange={(event) => setAnswerKeyReleased(event.target.checked)}
          />
          Release correct answers and explanations
        </label>
        <button
          type="button"
          className="secondary-button"
          disabled={visibilitySaving}
          onClick={saveVisibility}
        >
          {visibilitySaving ? "Saving visibility..." : "Save visibility"}
        </button>
        {visibilityMessage && <span role="status">{visibilityMessage}</span>}
        {visibilityError && <span role="alert">{visibilityError}</span>}
      </section>

      {loading ? (
        <Spinner inline label="Loading quiz results..." />
      ) : error ? (
        <div className="quiz-form-message error" role="alert">
          {error}
          <button type="button" className="secondary-button" onClick={loadResults}>
            Retry
          </button>
        </div>
      ) : results ? (() => {
        const sections = results.sections ?? [];
        const multiSection = sections.length > 1;
        const activeFilter = sections.some((item) => item.class_id === sectionFilter)
          ? sectionFilter
          : "";
        const visibleStudents = activeFilter
          ? results.students.filter((student) => student.class_id === activeFilter)
          : results.students;
        const visibleSubmitted = visibleStudents.filter((student) => student.submitted).length;
        const summary = activeFilter
          ? {
              total: visibleStudents.length,
              submitted: visibleSubmitted,
              completion: visibleStudents.length
                ? Math.round((visibleSubmitted / visibleStudents.length) * 10000) / 100
                : 0,
            }
          : {
              total: results.total_students_assigned,
              submitted: results.students_submitted,
              completion: results.completion_percentage,
            };
        return (
        <>
          {multiSection && (
            <label className="quiz-results-section-filter">
              Section
              <select
                aria-label="Filter results by section"
                value={activeFilter}
                onChange={(event) => setSectionFilter(event.target.value)}
              >
                <option value="">All sections ({sections.length})</option>
                {sections.map((item) => (
                  <option key={item.class_id} value={item.class_id}>
                    {[item.grade_level, item.section && `Section ${item.section}`]
                      .filter(Boolean)
                      .join(" · ") || item.class_id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="quiz-results-summary" aria-label="Quiz completion summary">
            <p><strong>Total students assigned:</strong> {summary.total}</p>
            <p><strong>Submitted:</strong> {summary.submitted}</p>
            <p><strong>Completion:</strong> {summary.completion}%</p>
          </div>

          {visibleStudents.length === 0 ? (
            <p className="quiz-empty-message">No active students are assigned to this class.</p>
          ) : (
            <div className="quiz-results-layout">
              <section aria-labelledby="quiz-results-students-title">
                <h4 id="quiz-results-students-title">Students</h4>
                <ul className="quiz-results-student-list">
                  {visibleStudents.map((student) => (
                    <li key={student.student_uid}>
                      <div>
                        <strong>{student.name}</strong>
                        {multiSection && student.section && (
                          <span className="quiz-results-section-tag">
                            Section {student.section}
                          </span>
                        )}
                        <span>{scoreLabel(student.score)}</span>
                        {student.submitted && (
                          <span>
                            {student.attempt_count || 1} attempt
                            {(student.attempt_count || 1) === 1 ? "" : "s"}
                            {student.best_attempt_number
                              ? ` · Best: attempt ${student.best_attempt_number}`
                              : ""}
                          </span>
                        )}
                      </div>
                      {student.submitted ? (
                        <button
                          type="button"
                          className="secondary-button"
                          aria-pressed={selectedUid === student.student_uid}
                          disabled={savingGrade}
                          onClick={() => loadStudentDetail(student.student_uid)}
                        >
                          {selectedUid === student.student_uid
                            ? "Selected"
                            : "View answers"}
                        </button>
                      ) : (
                        <span className="quiz-results-not-submitted">Not submitted</span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>

              <section
                className="quiz-results-detail"
                aria-labelledby="quiz-results-detail-title"
                aria-live="polite"
              >
                <h4 id="quiz-results-detail-title">Submitted answers</h4>
                {detailLoading && (
                  <Spinner inline label="Loading student answers..." />
                )}
                {detailError && <p className="quiz-form-message error" role="alert">{detailError}</p>}
                {!detail && !detailLoading && !detailError && (
                  <p className="quiz-empty-message">Select a submitted student to inspect answers.</p>
                )}
                {detail && (
                  <>
                    {detail.student.attempts?.length > 1 && (
                      <label className="quiz-results-attempt-select">
                        Attempt history
                        <select
                          aria-label="Select quiz attempt"
                          value={selectedAttemptId || detail.attempt_id}
                          onChange={(event) =>
                            loadAttemptDetail(selectedUid, event.target.value)
                          }
                        >
                          {detail.student.attempts.map((attempt) => (
                            <option key={attempt.attempt_id} value={attempt.attempt_id}>
                              Attempt {attempt.attempt_number}
                              {attempt.attempt_id === detail.student.best_attempt_id ? " · Best" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p className="quiz-results-final-score">
                      <strong>{detail.student.name}:</strong>{" "}
                      {scoreLabel(detail.student.score)}
                    </p>
                    <div className="quiz-result-question-list">
                      {detail.questions.map((question) => (
                        <article className="quiz-result-question" key={question.question_id}>
                          <h5>
                            Question {question.question_id + 1}: {question.prompt}
                          </h5>
                          <p><strong>Student answer:</strong> {answerLabel(question.student_answer)}</p>
                          <p><strong>Correct answer:</strong>{" "}
                            {question.question_type === "essay" && question.correct_answer === null
                              ? "No single sample answer; assess using the rubric."
                              : answerLabel(question.correct_answer)}
                          </p>
                          <p>
                            <strong>Result:</strong> {correctnessLabel(question.correctness)}
                            {" — "}{question.earned_points} / {question.possible_points} points
                          </p>
                          {question.rubric.length > 0 && (
                            <ul className="quiz-result-rubric">
                              {question.rubric.map((criterion, index) => (
                                <li key={`${question.question_id}-${index}`}>
                                  {criterion.criterion}
                                  {criterion.met === null ? " (not graded)" : criterion.met ? " (met)" : " (not met)"}
                                </li>
                              ))}
                            </ul>
                          )}
                        </article>
                      ))}
                    </div>

                    {detail.questions.some((question) => question.question_type === "essay") && (
                      <form className="quiz-results-grading" onSubmit={saveEssayGrades}>
                        <h4>Essay rubric grading</h4>
                        <p>
                          Each rubric criterion is worth one point. Check each criterion met;
                          unchecked criteria are scored as not met.
                        </p>
                        {detail.questions
                          .filter((question) => question.question_type === "essay")
                          .map((question) => (
                            <fieldset key={question.question_id}>
                              <legend>Question {question.question_id + 1}</legend>
                              {question.rubric.map((criterion, index) => (
                                <label key={`${question.question_id}-${index}`}>
                                  <input
                                    type="checkbox"
                                    aria-label={`Question ${question.question_id + 1}: ${criterion.criterion}`}
                                    checked={rubricScores[question.question_id]?.[index] === true}
                                    onChange={(event) =>
                                      setRubricScores((current) => ({
                                        ...current,
                                        [question.question_id]: current[question.question_id].map(
                                          (met, rubricIndex) =>
                                            rubricIndex === index
                                              ? event.target.checked
                                              : met,
                                        ),
                                      }))
                                    }
                                  />
                                  {criterion.criterion}
                                </label>
                              ))}
                            </fieldset>
                          ))}
                        {gradeError && <p className="quiz-form-message error" role="alert">{gradeError}</p>}
                        {gradeMessage && <p className="quiz-form-message success" role="status">{gradeMessage}</p>}
                        <button type="submit" className="primary-button" disabled={savingGrade}>
                          {savingGrade ? "Saving grades..." : "Save essay grading"}
                        </button>
                      </form>
                    )}
                  </>
                )}
              </section>
            </div>
          )}
        </>
        );
      })() : null}
    </section>
  );
}
