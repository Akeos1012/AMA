import React, { useRef, useState } from "react";
import { auth } from "../../../services/firebase.js";
import { authenticatedFetch } from "../../../services/api.js";
import { formatPoints, getQuestionPoints } from "./questionPoints.js";

function lessonBlockText(block) {
  if (typeof block?.text === "string") return block.text;
  if (Array.isArray(block?.items)) return block.items.join(" ");
  return "";
}

function updateQuestion(setDraft, questionIndex, field, value) {
  setDraft((current) => ({
    ...current,
    questions: current.questions.map((question, index) =>
      index === questionIndex ? { ...question, [field]: value } : question,
    ),
  }));
}

function formatQuizDraftUpdateRequest(draft) {
  const payload = {
    title: typeof draft.title === "string" ? draft.title.trim() : draft.title,
    questions: (draft.questions || []).map((question) => {
      const formatted = { ...question };
      formatted.points = getQuestionPoints(formatted);
      if (formatted.type === "essay" && typeof formatted.sample_solution === "string") {
        formatted.sample_solution = formatted.sample_solution.trim() || null;
      }
      return formatted;
    }),
  };

  if (draft.description !== undefined) {
    payload.description =
      typeof draft.description === "string"
        ? draft.description.trim() || null
        : draft.description;
  }
  payload.student_instructions = draft.student_instructions ?? null;
  payload.time_limit_minutes = draft.time_limit_minutes ?? null;
  payload.passing_score_percentage = draft.passing_score_percentage ?? 70;
  payload.difficulty = draft.difficulty ?? "medium";
  if (draft.opening_at !== undefined) {
    payload.opening_at = draft.opening_at;
  }
  if (draft.closing_at !== undefined) {
    payload.closing_at = draft.closing_at;
  }

  return payload;
}

function isValidQuizDraft(data) {
  return Boolean(
    data &&
      typeof data.id === "string" &&
      typeof data.title === "string" &&
      Array.isArray(data.questions) &&
      typeof data.status === "string",
  );
}

function ValidationIssues({ issues }) {
  if (!issues?.length) return null;
  return (
    <ul className="quiz-issues">
      {issues.map((issue, index) => (
        <li className={`quiz-issue quiz-issue-${issue.severity}`} key={`${issue.stage}-${index}`}>
          <strong>{issue.severity === "warning" ? "Warning" : "Issue"}:</strong>{" "}
          {issue.message}
        </li>
      ))}
    </ul>
  );
}

function Evidence({ evidence, lesson }) {
  if (!evidence) return null;
  const sourceReference =
    Number.isInteger(evidence.block_index) && evidence.block_index >= 0
      ? `content block ${evidence.block_index + 1}`
      : "lesson content";
  const sourceTitle =
    lesson?.title ||
    (evidence.source_lesson_id
      ? `Unavailable source lesson (${evidence.source_lesson_id})`
      : "Selected lesson");

  return (
    <div className="quiz-evidence">
      <blockquote>{evidence.quote}</blockquote>
      <p>
        Source: <strong>{sourceTitle}</strong>, {sourceReference}.
      </p>
      {evidence.context && <p>{evidence.context}</p>}
    </div>
  );
}

function QuestionReview({
  question,
  index,
  lesson,
  sourceLessons,
  setDraft,
  onEdit,
  validation,
  readOnly,
  previewMode,
  onDeleteQuestion,
  onMoveQuestion,
  onRegenerateQuestion,
  regenerating,
  compactSettings,
}) {
  const number = index + 1;
  const evidenceLesson =
    sourceLessons.find(
      (sourceLesson) => sourceLesson.id === question.evidence?.source_lesson_id,
    ) || (question.evidence?.source_lesson_id ? null : lesson);
  const edit = (field, value) => {
    if (readOnly) return;
    if (onEdit) {
      onEdit();
    }
    updateQuestion(setDraft, index, field, value);
  };
  const editFields = (fields) => {
    if (readOnly) return;
    onEdit?.();
    setDraft((current) => ({
      ...current,
      questions: current.questions.map((currentQuestion, questionIndex) =>
        questionIndex === index
          ? { ...currentQuestion, ...fields }
          : currentQuestion,
      ),
    }));
  };
  const validationStatus = validation?.status || "needs_review";
  const validationLabel = {
    passed: "Checks passed",
    needs_review: "Needs review",
    failed: "Has issue",
  }[validationStatus] || "Needs review";
  const questionSettings = (
    <>
      {question.explanation !== undefined && (
        <section className="quiz-editor-section">
          <h5>Explanation</h5>
          <label className="quiz-edit-field">
            Teacher explanation
            <textarea
              aria-label={`Question ${number} explanation`}
              rows="2"
              value={question.explanation}
              disabled={readOnly}
              onChange={(event) => edit("explanation", event.target.value)}
            />
          </label>
        </section>
      )}

      <section className="quiz-editor-section quiz-editor-evidence">
        <h5>Lesson Evidence</h5>
        {evidenceLesson?.content?.blocks?.length > 0 ? (
          <label className="quiz-edit-field">
            Source lesson: {evidenceLesson.title}
            <select
              aria-label={`Question ${number} evidence block`}
              value={question.evidence?.block_index ?? ""}
              disabled={readOnly}
              onChange={(event) => {
                const blockIndex = Number(event.target.value);
                const block = evidenceLesson.content.blocks[blockIndex];
                edit("evidence", {
                  ...question.evidence,
                  block_index: blockIndex,
                  quote: lessonBlockText(block),
                  source_lesson_id: evidenceLesson.id,
                });
              }}
            >
              {evidenceLesson.content.blocks.map((block, blockIndex) => (
                <option value={blockIndex} key={blockIndex}>
                  Block {blockIndex + 1}: {lessonBlockText(block).slice(0, 70)}
                </option>
              ))}
            </select>
            <textarea
              aria-label={`Question ${number} evidence quote`}
              rows="3"
              value={question.evidence?.quote ?? ""}
              disabled={readOnly}
              onChange={(event) =>
                edit("evidence", {
                  ...question.evidence,
                  quote: event.target.value,
                })
              }
            />
            <span className="quiz-help-text">
              Evidence must quote the selected lesson block exactly.
            </span>
          </label>
        ) : (
          <Evidence evidence={question.evidence} lesson={evidenceLesson} />
        )}
      </section>
    </>
  );

  return (
    <article className="quiz-question-card">
      <header className="quiz-question-heading">
        <div>
          <span className="quiz-type-badge">{question.type.replaceAll("_", " ")}</span>
          <h4>Question {number}</h4>
        </div>
        {!readOnly && !previewMode && (
          <div className="quiz-question-actions">
            {onMoveQuestion && (
              <>
                <button
                  type="button"
                  className="secondary-button"
                  aria-label={`Move question ${number} up`}
                  disabled={index === 0}
                  onClick={() => onMoveQuestion(index, -1)}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  aria-label={`Move question ${number} down`}
                  onClick={() => onMoveQuestion(index, 1)}
                >
                  Move down
                </button>
              </>
            )}
            {onRegenerateQuestion && (
              <button
                type="button"
                className="secondary-button"
                aria-label={`Regenerate question ${number} with AI`}
                disabled={regenerating}
                onClick={() => onRegenerateQuestion(index)}
              >
                {regenerating ? "Regenerating..." : "Regenerate"}
              </button>
            )}
            {onDeleteQuestion && (
              <button
                type="button"
                className="secondary-button quiz-delete-draft-button"
                aria-label={`Delete question ${number}`}
                onClick={() => onDeleteQuestion(index)}
              >
                Delete
              </button>
            )}
          </div>
        )}
      </header>
      {previewMode ? (
        <div className="quiz-student-preview-question">
          <p>{question.prompt}</p>
          <p>{formatPoints(getQuestionPoints(question))}</p>
          {question.type === "multiple_choice" && (
            <ul>
              {(question.options ?? []).map((option, optionIndex) => (
                <li key={`${index}-${optionIndex}`}>{option}</li>
              ))}
            </ul>
          )}
          {question.type === "true_false" && <p>True or False</p>}
          {question.type === "identification" && <p>Answer: __________________</p>}
          {question.type === "essay" && <p className="quiz-preview-writing-lines">Write your answer here.</p>}
        </div>
      ) : (
      <>
      {validation && (
        <details className={`quiz-question-validation status-${validationStatus}`}>
          <summary>
            <strong>{validationLabel}</strong>
            <span>Validation details</span>
          </summary>
          <p>
            Question validation: <strong>{validation.status}</strong>
            {" · "}Schema: <strong>{validation.schema_valid ? "passed" : "not passed"}</strong>
            {" · "}Evidence: <strong>{validation.evidence_supported}</strong>
            {" · "}Answer check: <strong>{validation.answer_correct}</strong>
          </p>
        </details>
      )}

      <section className="quiz-editor-section">
        <h5>Question</h5>
        <label className="quiz-edit-field">
          Question text
          <textarea
            aria-label={`Question ${number} text`}
            rows="3"
            value={question.prompt}
            disabled={readOnly}
            onChange={(event) => edit("prompt", event.target.value)}
          />
        </label>
        <label className="quiz-edit-field">
          Points for this question
          <input
            aria-label={`Question ${number} points`}
            type="number"
            min="1"
            max="1000"
            step="1"
            value={question.points === "" ? "" : getQuestionPoints(question)}
            aria-invalid={
              question.points != null &&
              question.points !== "" &&
              (!Number.isInteger(question.points) ||
                question.points < 1 ||
                question.points > 1000)
            }
            disabled={readOnly}
            onChange={(event) =>
              edit(
                "points",
                event.target.value === "" ? "" : Number(event.target.value),
              )
            }
          />
          {question.points != null &&
            question.points !== "" &&
            (!Number.isInteger(question.points) ||
              question.points < 1 ||
              question.points > 1000) && (
              <span className="quiz-field-error" role="alert">
                Points must be a whole number from 1 to 1000.
              </span>
            )}
        </label>
      </section>

      {question.type === "multiple_choice" && (
        <section className="quiz-editor-section">
          <fieldset className="quiz-options">
            <legend>Answers</legend>
            {question.options.map((option, optionIndex) => (
              <div
                className={`quiz-answer-option${question.correct_answer === option ? " is-correct" : ""}`}
                key={optionIndex}
              >
                <label className="quiz-edit-field">
                  Option {String.fromCharCode(65 + optionIndex)}
                  <input
                    aria-label={`Question ${number} option ${optionIndex + 1}`}
                    value={option}
                    disabled={readOnly}
                    onChange={(event) => {
                      const nextOptions = question.options.map((current, currentIndex) =>
                        currentIndex === optionIndex ? event.target.value : current,
                      );
                      if (question.correct_answer === option) {
                        editFields({
                          options: nextOptions,
                          correct_answer: event.target.value,
                        });
                      } else {
                        edit("options", nextOptions);
                      }
                    }}
                  />
                </label>
                <label className="quiz-mark-correct">
                  <input
                    type="radio"
                    name={`question-${number}-correct-answer`}
                    aria-label={`Mark option ${String.fromCharCode(65 + optionIndex)} correct for question ${number}`}
                    checked={question.correct_answer === option}
                    disabled={readOnly}
                    onChange={() => edit("correct_answer", option)}
                  />
                  <span>Correct</span>
                </label>
              </div>
            ))}
          </fieldset>
        </section>
      )}

      {question.type === "true_false" && (
        <section className="quiz-editor-section">
          <h5>Answers</h5>
          <label className="quiz-edit-field">
            Correct answer
            <select
              aria-label={`Question ${number} correct answer`}
              value={String(question.correct_answer)}
              disabled={readOnly}
              onChange={(event) => edit("correct_answer", event.target.value === "true")}
            >
              <option value="true">True</option>
              <option value="false">False</option>
            </select>
          </label>
        </section>
      )}

      {question.type === "identification" && (
        <section className="quiz-editor-section">
          <h5>Answers</h5>
          <label className="quiz-edit-field">
            Correct answer
            <input
              aria-label={`Question ${number} correct answer`}
              value={question.correct_answer}
              disabled={readOnly}
              onChange={(event) => edit("correct_answer", event.target.value)}
            />
          </label>
          <label className="quiz-edit-field">
            Accepted alternatives (comma-separated)
            <input
              aria-label={`Question ${number} accepted alternatives`}
              value={(question.accepted_alternatives ?? []).join(", ")}
              disabled={readOnly}
              onChange={(event) =>
                edit(
                  "accepted_alternatives",
                  event.target.value
                    .split(",")
                    .map((alternative) => alternative.trim())
                    .filter(Boolean),
                )
              }
            />
          </label>
        </section>
      )}

      {question.type === "essay" && (
        <section className="quiz-editor-section">
          <h5>Answers and rubric</h5>
          <fieldset className="quiz-rubric">
            <legend>Rubric</legend>
            {(question.rubric ?? []).map((item, rubricIndex) => (
              <label className="quiz-edit-field" key={rubricIndex}>
                Rubric item {rubricIndex + 1}
                <textarea
                  aria-label={`Question ${number} rubric item ${rubricIndex + 1}`}
                  rows="2"
                  value={item}
                  disabled={readOnly}
                  onChange={(event) =>
                    edit(
                      "rubric",
                      question.rubric.map((current, currentIndex) =>
                        currentIndex === rubricIndex ? event.target.value : current,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <button
              className="secondary-button"
              type="button"
              disabled={readOnly}
              onClick={() => edit("rubric", [...(question.rubric ?? []), ""])}
            >
              Add rubric item
            </button>
          </fieldset>
          <label className="quiz-edit-field">
            Sample solution
            <textarea
              aria-label={`Question ${number} sample solution`}
              rows="3"
              value={question.sample_solution ?? ""}
              disabled={readOnly}
              onChange={(event) => edit("sample_solution", event.target.value)}
            />
          </label>
        </section>
      )}

      {compactSettings ? (
        <details className="quiz-question-settings">
          <summary>Explanation and lesson evidence</summary>
          {questionSettings}
        </details>
      ) : (
        questionSettings
      )}
      </>
      )}
    </article>
  );
}

export default function DraftReview({
  draft,
  lesson,
  sourceLessons = [],
  setDraft,
  user,
  onSaved,
  mode = "review",
  activeQuestionIndex = 0,
  setActiveQuestionIndex,
  onAddQuestion,
  onDeleteQuestion,
  onMoveQuestion,
  reviewNoticeDismissed,
  onDismissReviewNotice,
  onPreviewModeChange,
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState("");
  const [saveError, setSaveError] = useState("");
  const [regeneratingIndex, setRegeneratingIndex] = useState(null);
  const [isDirty, setIsDirty] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [previewMode, setPreviewMode] = useState(false);
  const [locallyDismissedNoticeDraftId, setLocallyDismissedNoticeDraftId] = useState(null);
  const saveLockRef = useRef(false);
  const revisionRef = useRef(0);

  const isPublished = draft?.status === "published";
  const activeUser = user || auth?.currentUser;
  const isReviewNoticeDismissed =
    reviewNoticeDismissed ??
    Boolean(draft?.id && locallyDismissedNoticeDraftId === draft.id);
  const dismissReviewNotice = () => {
    if (onDismissReviewNotice) {
      onDismissReviewNotice();
    } else if (draft?.id) {
      setLocallyDismissedNoticeDraftId(draft.id);
    }
  };
  const markDirty = () => {
    revisionRef.current += 1;
    setIsDirty(true);
    setAutoSaveStatus("pending");
    setSaveSuccess("");
  };

  const handleSaveDraft = async (automatic = false) => {
    if (saveLockRef.current || isSaving || isPublished) {
      return;
    }
    if (!draft?.id) {
      setSaveError("Quiz draft ID is missing.");
      return;
    }
    if (!activeUser) {
      setSaveError("Your teacher access could not be verified. Sign in with an active teacher account.");
      return;
    }
    if (!draft.title || !draft.title.trim()) {
      setSaveError("Quiz title cannot be empty.");
      return;
    }
    if (!Array.isArray(draft.questions)) {
      setSaveError("Quiz questions are not available.");
      return;
    }

    saveLockRef.current = true;
    const savedRevision = revisionRef.current;
    setIsSaving(true);
    setSaveError("");
    if (!automatic) setSaveSuccess("");
    setAutoSaveStatus("saving");

    try {
      const payload = formatQuizDraftUpdateRequest(draft);
      const response = await authenticatedFetch(
        activeUser,
        `/api/quizzes/${encodeURIComponent(draft.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );

      if (!response.ok) {
        let errorMessage = "Unable to save this quiz draft right now. Please try again.";
        try {
          const errorData = await response.json();
          if (response.status === 401 || response.status === 403) {
            errorMessage =
              "Your teacher access could not be verified. Sign in with an active teacher account.";
          } else if (response.status === 404) {
            errorMessage = "Quiz draft not found.";
          } else if (response.status === 409) {
            errorMessage = "Only quiz drafts can be modified.";
          } else if (response.status === 422) {
            if (typeof errorData?.detail === "string") {
              errorMessage = errorData.detail;
            } else {
              errorMessage =
                "Draft edits failed validation. Please review your questions and lesson content.";
            }
          }
        } catch {
          // Use default error message
        }
        setSaveError(errorMessage);
        setAutoSaveStatus("error");
        return;
      }

      const savedDraft = await response.json();
      if (!isValidQuizDraft(savedDraft)) {
        setSaveError("The server did not return a valid saved draft. Please try again.");
        return;
      }

      if (savedRevision === revisionRef.current) {
        setDraft(savedDraft);
        setIsDirty(false);
        setAutoSaveStatus("saved");
        setSaveSuccess("Draft changes saved.");
      } else {
        setIsDirty(true);
        setAutoSaveStatus("pending");
      }
      if (onSaved) {
        await onSaved();
      }
    } catch (error) {
      console.error("Save quiz draft failed:", error);
      setSaveError("The request could not be completed. Check your connection and try again.");
      setAutoSaveStatus("error");
    } finally {
      saveLockRef.current = false;
      setIsSaving(false);
    }
  };

  React.useEffect(() => {
    if (!isDirty || isPublished) return undefined;
    const timeoutId = window.setTimeout(() => {
      handleSaveDraft(true);
    }, 1000);
    return () => window.clearTimeout(timeoutId);
  }, [draft, isDirty, isPublished, isSaving]);

  const addQuestion = (type) => {
    markDirty();
    onAddQuestion?.(type);
  };
  const deleteQuestion = (index) => {
    if (
      isPublished ||
      previewMode ||
      !onDeleteQuestion ||
      !window.confirm(`Delete question ${index + 1}? This cannot be undone.`)
    ) {
      return;
    }
    markDirty();
    onDeleteQuestion(index);
  };
  const moveQuestion = (index, direction) => {
    markDirty();
    onMoveQuestion?.(index, direction);
  };

  // Plan §5.2: replace one question with a new AI question from the same
  // sources. The result is only applied in the editor; the teacher saves it.
  const regenerateQuestion = async (index) => {
    const current = draft.questions[index];
    if (isPublished || previewMode || regeneratingIndex !== null || !current || !draft.id) return;
    if (
      !window.confirm(
        `Replace question ${index + 1} with a new AI-generated ${current.type.replaceAll("_", " ")} question? Your edits to this question will be lost.`,
      )
    ) {
      return;
    }
    setRegeneratingIndex(index);
    setSaveError("");
    setSaveSuccess("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/quizzes/${encodeURIComponent(draft.id)}/questions/${index}/regenerate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question_type: current.type,
            existing_prompts: draft.questions
              .filter((_, questionIndex) => questionIndex !== index)
              .map((question) => question.prompt)
              .filter(Boolean),
          }),
        },
      );
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok || !payload?.question) {
        setSaveError(
          typeof payload?.detail === "string"
            ? payload.detail
            : "The question could not be regenerated. Please try again.",
        );
        return;
      }
      // Keep the teacher's point value for this slot.
      const replacement = current.points != null && current.points !== ""
        ? { ...payload.question, points: current.points }
        : payload.question;
      markDirty();
      setDraft((latest) => ({
        ...latest,
        questions: latest.questions.map((question, questionIndex) =>
          questionIndex === index ? replacement : question,
        ),
        validation_report: null,
      }));
      setSaveSuccess(`Question ${index + 1} was regenerated. Review it, then save the draft.`);
    } catch (error) {
      console.error("Question regeneration failed:", error);
      setSaveError("The question could not be regenerated. Check your connection and try again.");
    } finally {
      setRegeneratingIndex(null);
    }
  };

  const report = draft.validation_report;
  const generalIssues = report?.general_issues ?? [];
  const questionIssues = (report?.question_reports ?? []).flatMap((questionReport) =>
    (questionReport.issues ?? []).map((issue) => ({
      ...issue,
      question_index: questionReport.question_index,
    })),
  );
  const questionsNeedingReview = draft.questions.reduce((count, _, index) => {
    const questionReport = report?.question_reports?.find(
      (item) => item.question_index === index,
    );
    return count + (questionReport?.status === "passed" ? 0 : 1);
  }, 0);
  const validationSummary = report?.status === "passed" && report.is_valid
    ? "All validation checks passed"
    : report?.status === "failed"
      ? "Validation issues found"
      : report
        ? "Some checks need review"
        : "Validation has not run";

  return (
    <section
      className={`quiz-draft-review quiz-draft-review-${mode}${previewMode ? " is-preview" : ""}`}
      aria-labelledby={mode === "maker" ? undefined : "quiz-draft-title"}
      aria-label={
        mode === "maker"
          ? previewMode
            ? "Student preview"
            : "Quiz question editor"
          : undefined
      }
    >
      <header className="quiz-draft-header">
        {mode !== "maker" && (
          <div>
            <p className="quiz-eyebrow">Quiz draft</p>
            <h3 id="quiz-draft-title">{draft.title}</h3>
          </div>
        )}
        <div className="quiz-draft-header-actions">
          {mode !== "maker" && (
            <span className="quiz-draft-status">{isPublished ? "Published" : "Draft"}</span>
          )}
          {!isPublished && (
            <span className={`quiz-autosave-status status-${autoSaveStatus}`} role="status">
              {autoSaveStatus === "pending"
                ? "Unsaved changes"
                : autoSaveStatus === "saving"
                  ? "Saving..."
                  : autoSaveStatus === "error"
                    ? "Autosave failed"
                    : "All changes saved"}
            </span>
          )}
          <button
            type="button"
            className="primary-button quiz-save-button"
            onClick={() => handleSaveDraft(false)}
            disabled={isSaving || isPublished}
          >
            {isSaving ? "Saving draft..." : "Save Draft"}
          </button>
          {mode === "maker" && (
            <button
              type="button"
              className="secondary-button quiz-student-preview-toggle"
              aria-pressed={previewMode}
              onClick={() => {
                const nextPreviewMode = !previewMode;
                setPreviewMode(nextPreviewMode);
                onPreviewModeChange?.(nextPreviewMode);
              }}
            >
              {previewMode ? "Exit Student Preview" : "Student Preview"}
            </button>
          )}
        </div>
      </header>

      {saveSuccess && (
        <p className="quiz-form-message success" role="status">
          {saveSuccess}
        </p>
      )}
      {saveError && (
        <p className="quiz-form-message error" role="alert">
          {saveError}
        </p>
      )}
      {isSaving && (
        <p className="quiz-loading-message" role="status">
          Saving quiz draft...
        </p>
      )}

      {!previewMode && (isPublished || !isReviewNoticeDismissed) && (
        <div className="quiz-review-notice" role="note">
          {!isPublished && (
            <button
              type="button"
              className="quiz-review-notice-dismiss"
              aria-label="Dismiss draft review notice"
              title="Dismiss draft review notice"
              onClick={dismissReviewNotice}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.7"
              >
                <path d="m4 4 8 8m0-8-8 8" />
              </svg>
            </button>
          )}
          {isPublished ? (
            "This quiz has been published and is read-only."
          ) : (
            <>
              <strong>Draft — teacher review required</strong>
              <span>Review every question before using it with students. Validation checks do not approve a draft.</span>
              <span>
                {report
                  ? `${questionsNeedingReview} ${questionsNeedingReview === 1 ? "question needs" : "questions need"} validation review.`
                  : "Validation checks have not run yet."}
              </span>
            </>
          )}
        </div>
      )}

      {previewMode ? (
        <div className="quiz-preview-metadata">
          {draft.description && <p>{draft.description}</p>}
          {draft.student_instructions && (
            <p><strong>Instructions:</strong> {draft.student_instructions}</p>
          )}
          <p>
            {draft.time_limit_minutes
              ? `Time limit: ${draft.time_limit_minutes} minutes`
              : "No time limit"}
            {" · "}Passing score: {draft.passing_score_percentage ?? 70}%
          </p>
        </div>
      ) : mode !== "maker" && (
      <div className="quiz-draft-metadata-fields">
        <label className="quiz-edit-field">
          Quiz title
          <input
            aria-label="Quiz title"
            type="text"
            value={draft.title ?? ""}
            disabled={isPublished}
            onChange={(event) => {
              markDirty();
              setDraft((current) => ({ ...current, title: event.target.value }));
            }}
          />
        </label>
        {draft.description !== undefined && (
          <label className="quiz-edit-field">
            Description
            <textarea
              aria-label="Quiz description"
              rows="2"
              value={draft.description ?? ""}
              disabled={isPublished}
              onChange={(event) => {
                markDirty();
                setDraft((current) => ({
                  ...current,
                  description: event.target.value,
                }));
              }}
            />
          </label>
        )}
            <label className="quiz-edit-field">
              Student instructions
              <textarea
                aria-label="Student instructions"
                rows="3"
                value={draft.student_instructions ?? ""}
                disabled={isPublished}
                onChange={(event) => {
                  markDirty();
                  setDraft((current) => ({
                    ...current,
                    student_instructions: event.target.value,
                  }));
                }}
              />
            </label>
            <div className="quiz-count-fields">
              <label className="quiz-edit-field">
                Time limit (minutes; optional)
                <input
                  aria-label="Time limit"
                  type="number"
                  min="1"
                  value={draft.time_limit_minutes ?? ""}
                  disabled={isPublished}
                  onChange={(event) => {
                    markDirty();
                    setDraft((current) => ({
                      ...current,
                      time_limit_minutes: event.target.value ? Number(event.target.value) : null,
                    }));
                  }}
                />
              </label>
              <label className="quiz-edit-field">
                Passing score (%)
                <input
                  aria-label="Passing score"
                  type="number"
                  min="0"
                  max="100"
                  value={draft.passing_score_percentage ?? 70}
                  disabled={isPublished}
                  onChange={(event) => {
                    markDirty();
                    setDraft((current) => ({
                      ...current,
                      passing_score_percentage: Number(event.target.value),
                    }));
                  }}
                />
              </label>
            </div>
      </div>
      )}

      {mode === "maker" && !previewMode && (
        <div className="quiz-question-controls">
          {draft.questions.length > 0 && (
            <nav className="quiz-question-navigator" aria-label="Question navigator">
              {draft.questions.map((question, index) => {
                const questionReport = report?.question_reports?.find(
                  (item) => item.question_index === index,
                );
                const status = questionReport?.status || "needs_review";
                const statusLabel = status === "passed"
                  ? "Checks passed"
                  : status === "failed"
                    ? "Has issue"
                    : "Needs review";
                return (
                  <div
                    className="quiz-question-nav-item"
                    key={`${index}-${question.type}`}
                  >
                    <button
                      type="button"
                      className={`quiz-question-nav-select${index === activeQuestionIndex ? " active" : ""}`}
                      aria-label={`Question ${index + 1}, ${statusLabel}`}
                      aria-current={index === activeQuestionIndex ? "step" : undefined}
                      aria-pressed={index === activeQuestionIndex}
                      onClick={() => setActiveQuestionIndex?.(index)}
                    >
                      <span className="quiz-question-nav-number">Q{index + 1}</span>
                      <span className="quiz-question-nav-details">
                        <span className="quiz-question-nav-type">
                          {question.type.replaceAll("_", " ")}
                        </span>
                        <small>{statusLabel}</small>
                      </span>
                    </button>
                    {!previewMode && !isPublished && onDeleteQuestion && (
                      <button
                        type="button"
                        className="quiz-question-nav-delete"
                        aria-label={`Delete question ${index + 1}`}
                        title={`Delete question ${index + 1}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteQuestion(index);
                        }}
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeWidth="1.7"
                        >
                          <path d="m4 4 8 8m0-8-8 8" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </nav>
          )}
          {!previewMode && onAddQuestion && (
            <details className="quiz-add-question">
              <summary>
                <span aria-hidden="true">+</span> Add question
              </summary>
              <div className="quiz-add-question-menu">
                <button type="button" onClick={() => addQuestion("multiple_choice")}>
                  Multiple choice
                </button>
                <button type="button" onClick={() => addQuestion("true_false")}>
                  True/false
                </button>
                <button type="button" onClick={() => addQuestion("identification")}>
                  Identification
                </button>
                {draft.delivery_mode !== "realtime" && (
                  <button type="button" onClick={() => addQuestion("essay")}>
                    Essay
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      )}

      <div className="quiz-question-list">
        {(mode === "maker" && !previewMode
          ? draft.questions.slice(activeQuestionIndex, activeQuestionIndex + 1)
          : draft.questions
        ).map((question, listIndex) => {
          const index = mode === "maker" && !previewMode
            ? activeQuestionIndex
            : listIndex;
          return (
          <QuestionReview
            index={index}
            key={`${index}-${question.type}`}
            lesson={lesson}
            sourceLessons={sourceLessons}
            question={question}
            setDraft={setDraft}
            readOnly={isPublished || previewMode}
            previewMode={previewMode}
            onEdit={markDirty}
            onDeleteQuestion={mode === "review" && onDeleteQuestion ? deleteQuestion : undefined}
            onMoveQuestion={mode === "review" && onMoveQuestion ? moveQuestion : undefined}
            onRegenerateQuestion={draft.status === "draft" && draft.id ? regenerateQuestion : undefined}
            regenerating={regeneratingIndex === index}
            compactSettings={mode === "maker"}
            validation={report?.question_reports?.find(
              (questionReport) => questionReport.question_index === index,
            )}
          />
          );
        })}
      </div>
      {!previewMode && draft.questions.length === 0 && (
        <p className="quiz-empty-message">No questions yet. Add one manually or generate questions from the selected lesson.</p>
      )}
      {mode !== "maker" && !previewMode && onAddQuestion && (
        <div className="quiz-add-question-actions">
          <button type="button" className="secondary-button" onClick={() => addQuestion("multiple_choice")}>
            Add multiple-choice question
          </button>
          <button type="button" className="secondary-button" onClick={() => addQuestion("true_false")}>
            Add true/false question
          </button>
          <button type="button" className="secondary-button" onClick={() => addQuestion("identification")}>
            Add identification question
          </button>
          {draft.delivery_mode !== "realtime" && (
            <button type="button" className="secondary-button" onClick={() => addQuestion("essay")}>
              Add essay question
            </button>
          )}
        </div>
      )}
      {!previewMode && (
        <details className={`quiz-validation status-${report?.status || "unknown"}`}>
          <summary>
            <strong>{validationSummary}</strong>
            <span>View validation details</span>
          </summary>
          <div className="quiz-validation-details">
            <p>
              Overall: <strong>{report?.status || "not yet checked"}</strong>
              {" · "}Valid: <strong>{report?.is_valid ? "Yes" : "No"}</strong>
              {" · "}Grounding: <strong>{report?.grounding_passed ? "Passed" : "Not passed"}</strong>
              {" · "}Answer checks:{" "}
              <strong>{report?.correctness_passed ? "Passed" : "Not passed"}</strong>
            </p>
            <ValidationIssues issues={generalIssues} />
            {questionIssues.map((issue, index) => (
              <p className={`quiz-issue quiz-issue-${issue.severity}`} key={`question-issue-${index}`}>
                Question {issue.question_index + 1}: {issue.message}
              </p>
            ))}
            {generalIssues.length === 0 && questionIssues.length === 0 && (
              <p>No warnings or issues were reported.</p>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
