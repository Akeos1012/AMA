import React, { useRef, useState } from "react";
import { auth } from "../../../services/firebase.js";
import { authenticatedFetch } from "../../../services/api.js";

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

  return (
    <div className="quiz-evidence">
      <h5>Lesson evidence</h5>
      <blockquote>{evidence.quote}</blockquote>
      <p>
        Source: <strong>{lesson?.title || "Selected lesson"}</strong>, {sourceReference}.
      </p>
      {evidence.context && <p>{evidence.context}</p>}
    </div>
  );
}

function QuestionReview({
  question,
  index,
  lesson,
  setDraft,
  onEdit,
  validation,
  readOnly,
  previewMode,
  onDeleteQuestion,
  onMoveQuestion,
}) {
  const number = index + 1;
  const edit = (field, value) => {
    if (readOnly) return;
    if (onEdit) {
      onEdit();
    }
    updateQuestion(setDraft, index, field, value);
  };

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
        <p className="quiz-question-validation">
          Question validation: <strong>{validation.status}</strong>
          {" · "}Schema: <strong>{validation.schema_valid ? "passed" : "not passed"}</strong>
          {" · "}Evidence: <strong>{validation.evidence_supported}</strong>
          {" · "}Answer check: <strong>{validation.answer_correct}</strong>
        </p>
      )}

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

      {question.type === "multiple_choice" && (
        <div className="quiz-question-fields">
          <fieldset className="quiz-options">
            <legend>Answer options</legend>
            {question.options.map((option, optionIndex) => (
              <label className="quiz-edit-field" key={optionIndex}>
                Option {optionIndex + 1}
                <input
                  aria-label={`Question ${number} option ${optionIndex + 1}`}
                  value={option}
                  disabled={readOnly}
                  onChange={(event) =>
                    edit(
                      "options",
                      question.options.map((current, currentIndex) =>
                        currentIndex === optionIndex ? event.target.value : current,
                      ),
                    )
                  }
                />
              </label>
            ))}
          </fieldset>
          <label className="quiz-edit-field">
            Correct answer
            <input
              aria-label={`Question ${number} correct answer`}
              value={question.correct_answer}
              disabled={readOnly}
              onChange={(event) => edit("correct_answer", event.target.value)}
            />
          </label>
        </div>
      )}

      {question.type === "true_false" && (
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
      )}

      {question.type === "identification" && (
        <>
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
        </>
      )}

      {question.type === "essay" && (
        <>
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
        </>
      )}

      {question.explanation !== undefined && (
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
      )}

      {lesson?.content?.blocks?.length > 0 ? (
        <label className="quiz-edit-field">
          Lesson evidence
          <select
            aria-label={`Question ${number} evidence block`}
            value={question.evidence?.block_index ?? ""}
            disabled={readOnly}
            onChange={(event) => {
              const blockIndex = Number(event.target.value);
              const block = lesson.content.blocks[blockIndex];
              edit("evidence", {
                ...question.evidence,
                block_index: blockIndex,
                quote: lessonBlockText(block),
              });
            }}
          >
            {lesson.content.blocks.map((block, blockIndex) => (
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
        <Evidence evidence={question.evidence} lesson={lesson} />
      )}
      </>
      )}
    </article>
  );
}

export default function DraftReview({
  draft,
  lesson,
  setDraft,
  user,
  onSaved,
  mode = "review",
  activeQuestionIndex = 0,
  setActiveQuestionIndex,
  onAddQuestion,
  onDeleteQuestion,
  onMoveQuestion,
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState("");
  const [saveError, setSaveError] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState("saved");
  const [previewMode, setPreviewMode] = useState(false);
  const saveLockRef = useRef(false);
  const revisionRef = useRef(0);

  const isPublished = draft?.status === "published";
  const activeUser = user || auth?.currentUser;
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
    markDirty();
    onDeleteQuestion?.(index);
  };
  const moveQuestion = (index, direction) => {
    markDirty();
    onMoveQuestion?.(index, direction);
  };

  const report = draft.validation_report;
  const generalIssues = report?.general_issues ?? [];
  const questionIssues = (report?.question_reports ?? []).flatMap((questionReport) =>
    (questionReport.issues ?? []).map((issue) => ({
      ...issue,
      question_index: questionReport.question_index,
    })),
  );

  return (
    <section className={`quiz-draft-review quiz-draft-review-${mode}`} aria-labelledby="quiz-draft-title">
      <header className="quiz-draft-header">
        <div>
          <p className="quiz-eyebrow">{mode === "maker" ? "Quiz maker" : "Quiz draft"}</p>
          <h3 id="quiz-draft-title">{draft.title}</h3>
          <p>
            Status:{" "}
            <strong>
              {isPublished ? "Published" : "Draft — teacher review required"}
            </strong>
          </p>
        </div>
        <div className="quiz-draft-header-actions">
          <span className="quiz-draft-status">{isPublished ? "Published" : "Draft"}</span>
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
          {mode === "review" && (
            <button
              type="button"
              className="secondary-button"
              aria-pressed={previewMode}
              onClick={() => setPreviewMode((current) => !current)}
            >
              {previewMode ? "Exit student preview" : "Student preview"}
            </button>
          )}
          <button
            type="button"
            className="primary-button quiz-save-button"
            onClick={() => handleSaveDraft(false)}
            disabled={isSaving || isPublished}
          >
            {isSaving ? "Saving draft..." : "Save Draft"}
          </button>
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

      <div className="quiz-review-notice" role="note">
        {isPublished
          ? "This quiz has been published and is read-only."
          : "Review every question before using it with students. This draft is not approved or published."}
      </div>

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
      ) : (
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

      {!previewMode && (
      <section className="quiz-validation" aria-label="Validation results">
        <h4>Validation results</h4>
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
      </section>
      )}

      {mode === "maker" && draft.questions.length > 0 && (
        <nav className="quiz-question-navigator" aria-label="Question navigator">
          {draft.questions.map((question, index) => {
            const questionReport = report?.question_reports?.find(
              (item) => item.question_index === index,
            );
            const status = questionReport?.status || "needs_review";
            return (
              <button
                type="button"
                key={`${index}-${question.type}`}
                className={index === activeQuestionIndex ? "active" : ""}
                aria-pressed={index === activeQuestionIndex}
                onClick={() => setActiveQuestionIndex?.(index)}
              >
                <span>Q{index + 1}</span>
                <small>{status === "passed" ? "Complete" : "Needs review"}</small>
              </button>
            );
          })}
        </nav>
      )}

      <div className="quiz-question-list">
        {(mode === "maker"
          ? draft.questions.slice(activeQuestionIndex, activeQuestionIndex + 1)
          : draft.questions
        ).map((question, listIndex) => {
          const index = mode === "maker" ? activeQuestionIndex : listIndex;
          return (
          <QuestionReview
            index={index}
            key={`${index}-${question.type}`}
            lesson={lesson}
            question={question}
            setDraft={setDraft}
            readOnly={isPublished || previewMode}
            previewMode={previewMode}
            onEdit={markDirty}
            onDeleteQuestion={mode === "review" && onDeleteQuestion ? deleteQuestion : undefined}
            onMoveQuestion={mode === "review" && onMoveQuestion ? moveQuestion : undefined}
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
      {!previewMode && onAddQuestion && (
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
          <button type="button" className="secondary-button" onClick={() => addQuestion("essay")}>
            Add essay question
          </button>
        </div>
      )}
      {mode === "maker" && draft.questions.length > 0 && (
        <div className="quiz-question-pagination">
          <button
            type="button"
            className="secondary-button"
            disabled={activeQuestionIndex === 0}
            onClick={() => setActiveQuestionIndex?.((current) => Math.max(0, current - 1))}
          >
            Previous question
          </button>
          <span>Question {activeQuestionIndex + 1} of {draft.questions.length}</span>
          <button
            type="button"
            className="secondary-button"
            disabled={activeQuestionIndex >= draft.questions.length - 1}
            onClick={() =>
              setActiveQuestionIndex?.((current) =>
                Math.min(draft.questions.length - 1, current + 1),
              )
            }
          >
            Next question
          </button>
        </div>
      )}
    </section>
  );
}
