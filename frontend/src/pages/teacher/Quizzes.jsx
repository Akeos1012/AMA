import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import DraftReview from "./quizzes/QuizDraftReview.jsx";
import QuizResults from "./quizzes/QuizResults.jsx";
import "./Quizzes.css";

const QUESTION_TYPES = [
  ["multiple_choice", "Multiple-choice"],
  ["true_false", "True/false"],
  ["identification", "Identification"],
  ["essay", "Essay"],
];
const WORKFLOW_PHASES = [
  ["1", "Quiz setup"],
  ["2", "Quiz maker"],
  ["3", "Quiz draft"],
];

const EMPTY_COUNTS = Object.fromEntries(QUESTION_TYPES.map(([type]) => [type, "0"]));

function validateCounts(counts) {
  const errors = {};
  const parsedCounts = {};

  for (const [type, label] of QUESTION_TYPES) {
    const rawCount = counts[type];
    const count = Number(rawCount);
    if (rawCount.trim() === "" || !Number.isInteger(count) || count < 0 || count > 50) {
      errors[type] = `${label} count must be a whole number from 0 to 50.`;
    } else {
      parsedCounts[type] = count;
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors, parsedCounts: null };
  }

  const total = Object.values(parsedCounts).reduce((sum, count) => sum + count, 0);
  if (total < 1) {
    errors.multiple_choice = "Request at least one question across all types.";
  } else if (total > 50) {
    errors.multiple_choice = "The total request cannot exceed 50 questions.";
  }

  return {
    errors,
    parsedCounts: Object.keys(errors).length === 0 ? parsedCounts : null,
  };
}

function fieldErrorsFromResponse(payload) {
  if (!Array.isArray(payload?.detail)) return {};

  const fields = {};
  for (const issue of payload.detail) {
    const location = Array.isArray(issue?.loc) ? issue.loc : [];
    const type = location.find((part) =>
      QUESTION_TYPES.some(([questionType]) => questionType === part),
    );
    if (type) {
      fields[type] = "The server rejected this count. Enter a whole number from 0 to 50.";
    }
  }
  return fields;
}

function responseMessage(status) {
  if (status === 401 || status === 403) {
    return "Your teacher access could not be verified. Sign in with an active teacher account.";
  }
  if (status === 422) {
    return "Generation failed validation. Check the question counts and selected lesson content.";
  }
  if (status === 502 || status === 503) {
    return "The AI generation service is unavailable right now. Please try again later.";
  }
  if (status >= 500) {
    return "The draft could not be generated or saved. Please try again later.";
  }
  return "The request could not be completed. Please check your selection and try again.";
}

function readValidationPayload(response) {
  return response.json().catch(() => null);
}

function formatDraftDate(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function formatPhilippineDate(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown"
    : new Intl.DateTimeFormat("en-PH", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Manila",
      }).format(date);
}

function manilaDateTimeToIso(value) {
  if (!value) return "";
  const date = new Date(`${value}:00+08:00`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export default function TeacherQuizzes() {
  const [authState, setAuthState] = useState("checking");
  const [user, setUser] = useState(null);
  const [lessons, setLessons] = useState([]);
  const [lessonsLoading, setLessonsLoading] = useState(false);
  const [lessonsError, setLessonsError] = useState("");
  const [quizDrafts, setQuizDrafts] = useState([]);
  const [quizDraftsLoading, setQuizDraftsLoading] = useState(false);
  const [quizDraftsError, setQuizDraftsError] = useState("");
  const [deletingDraftId, setDeletingDraftId] = useState("");
  const [deleteDraftError, setDeleteDraftError] = useState("");
  const [deleteDraftSuccess, setDeleteDraftSuccess] = useState("");
  const [teacherClasses, setTeacherClasses] = useState([]);
  const [teacherClassesLoading, setTeacherClassesLoading] = useState(false);
  const [teacherClassesError, setTeacherClassesError] = useState("");
  const [publishedQuizzes, setPublishedQuizzes] = useState([]);
  const [publishedQuizzesLoading, setPublishedQuizzesLoading] = useState(false);
  const [publishedQuizzesError, setPublishedQuizzesError] = useState("");
  const [selectedPublishedQuiz, setSelectedPublishedQuiz] = useState(null);
  const [publishDraft, setPublishDraft] = useState(null);
  const [publishForm, setPublishForm] = useState({
    title: "",
    description: "",
    gradeLevel: "",
    section: "",
    openingLocal: "",
    closingLocal: "",
  });
  const [publishErrors, setPublishErrors] = useState({});
  const [publishError, setPublishError] = useState("");
  const [publishSuccess, setPublishSuccess] = useState("");
  const [isPublishing, setIsPublishing] = useState(false);
  const [lessonId, setLessonId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [quizTitle, setQuizTitle] = useState("");
  const [quizDescription, setQuizDescription] = useState("");
  const [studentInstructions, setStudentInstructions] = useState("");
  const [timeLimitMinutes, setTimeLimitMinutes] = useState("");
  const [passingScore, setPassingScore] = useState("70");
  const [difficulty, setDifficulty] = useState("medium");
  const [phase, setPhase] = useState(1);
  const [activeQuestionIndex, setActiveQuestionIndex] = useState(0);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [instructions, setInstructions] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [draft, setDraft] = useState(null);
  const [setupError, setSetupError] = useState("");
  const [isSavingSetup, setIsSavingSetup] = useState(false);
  const submissionLock = useRef(false);
  const setupSubmissionLock = useRef(false);
  const deleteSubmissionLock = useRef(false);

  const loadLessons = useCallback(async (activeUser) => {
    setLessonsLoading(true);
    setLessonsError("");
    try {
      const response = await authenticatedFetch(activeUser, "/api/lessons");
      if (!response.ok) {
        setLessonsError(
          response.status === 401 || response.status === 403
            ? "Your teacher access could not be verified. Sign in with an active teacher account."
            : "Unable to load your lessons right now. Please try again.",
        );
        setLessons([]);
        return;
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The lesson response was not a list.");
      }
      setLessons(data.filter((lesson) => lesson && typeof lesson.id === "string"));
    } catch (error) {
      console.error("Could not load teacher lessons:", error);
      setLessonsError("Unable to load your lessons right now. Please try again.");
      setLessons([]);
    } finally {
      setLessonsLoading(false);
    }
  }, []);

  const loadQuizDrafts = useCallback(async (activeUser) => {
    setQuizDraftsLoading(true);
    setQuizDraftsError("");
    try {
      const response = await authenticatedFetch(activeUser, "/api/quizzes");
      if (!response.ok) {
        setQuizDraftsError(
          response.status === 401 || response.status === 403
            ? "Your teacher access could not be verified. Sign in with an active teacher account."
            : "Unable to load your quiz drafts right now. Please try again.",
        );
        setQuizDrafts([]);
        return;
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The quiz draft response was not a list.");
      }
      setQuizDrafts(
        data.filter(
          (savedDraft) =>
            savedDraft &&
            typeof savedDraft.id === "string" &&
            typeof savedDraft.title === "string" &&
            savedDraft.status === "draft" &&
            Array.isArray(savedDraft.questions),
        ),
      );
    } catch (error) {
      console.error("Could not load teacher quiz drafts:", error);
      setQuizDraftsError("Unable to load your quiz drafts right now. Please try again.");
      setQuizDrafts([]);
    } finally {
      setQuizDraftsLoading(false);
    }
  }, []);

  const loadTeacherClasses = useCallback(async (activeUser) => {
    setTeacherClassesLoading(true);
    setTeacherClassesError("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        "/api/teacher/classes?include_students=false",
      );
      if (!response.ok) {
        throw new Error(`Request failed (${response.status}).`);
      }
      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The teacher class response was not a list.");
      }
      setTeacherClasses(data.filter((item) => item && typeof item.id === "string"));
    } catch (error) {
      console.error("Could not load teacher classes:", error);
      setTeacherClassesError("Unable to load your authorized classes right now.");
      setTeacherClasses([]);
    } finally {
      setTeacherClassesLoading(false);
    }
  }, []);

  const loadPublishedQuizzes = useCallback(async (activeUser) => {
    setPublishedQuizzesLoading(true);
    setPublishedQuizzesError("");
    try {
      const response = await authenticatedFetch(activeUser, "/api/quizzes/published");
      if (!response.ok) {
        throw new Error(`Request failed (${response.status}).`);
      }
      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The published quiz response was not a list.");
      }
      setPublishedQuizzes(data.filter((item) => item?.status === "published"));
    } catch (error) {
      console.error("Could not load published teacher quizzes:", error);
      setPublishedQuizzesError("Unable to load your published quizzes right now.");
      setPublishedQuizzes([]);
    } finally {
      setPublishedQuizzesLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (!currentUser) {
        if (active) setAuthState("unauthenticated");
        return;
      }

      try {
        const tokenResult = await getIdTokenResult(currentUser, true);
        if (!active) return;
        if (tokenResult.claims.role !== "teacher") {
          setAuthState("forbidden");
          return;
        }
        setUser(currentUser);
        setAuthState("authorized");
        await Promise.all([
          loadLessons(currentUser),
          loadQuizDrafts(currentUser),
          loadTeacherClasses(currentUser),
          loadPublishedQuizzes(currentUser),
        ]);
      } catch (error) {
        console.error("Teacher authentication check failed:", error);
        if (active) setAuthState("error");
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [loadLessons, loadQuizDrafts, loadPublishedQuizzes, loadTeacherClasses]);

  const handleGenerate = async (event) => {
    event.preventDefault();
    if (submissionLock.current || !user) return;

    const { errors, parsedCounts } = validateCounts(counts);
    setFieldErrors(errors);
    setFormError("");
    if (!lessonId) {
      setFormError("Select a lesson before generating a quiz.");
      return;
    }
    if (!parsedCounts) return;

    submissionLock.current = true;
    setIsGenerating(true);
    try {
      const response = await authenticatedFetch(
        user,
        `/api/lessons/${encodeURIComponent(lessonId)}/generate-quiz`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question_counts: parsedCounts,
            instructions: instructions.trim() || null,
            difficulty,
            draft_id: draft?.id,
          }),
        },
      );

      if (!response.ok) {
        const payload =
          response.status === 422 ? await readValidationPayload(response) : null;
        const apiFieldErrors = fieldErrorsFromResponse(payload);
        if (Object.keys(apiFieldErrors).length > 0) {
          setFieldErrors(apiFieldErrors);
        }
        setFormError(responseMessage(response.status));
        return;
      }

      const generatedDraft = await response.json();
      if (
        !["draft", "published"].includes(generatedDraft?.status) ||
        !Array.isArray(generatedDraft.questions)
      ) {
        setFormError("The server did not return a valid saved draft. Please try again.");
        return;
      }

      setDraft(generatedDraft);
      setActiveQuestionIndex(0);
      await loadQuizDrafts(user);
    } catch (error) {
      console.error("Quiz generation request failed:", error);
      setFormError("The request could not be completed. Check your connection and try again.");
    } finally {
      submissionLock.current = false;
      setIsGenerating(false);
    }
  };

  const handleSaveSetup = async (event) => {
    event.preventDefault();
    if (!user || setupSubmissionLock.current || isSavingSetup) return;

    const errors = {};
    if (!quizTitle.trim()) errors.title = "Quiz name is required.";
    if (!subjectId) errors.subject = "Select a subject.";
    if (!lessonId) errors.lesson = "Select a lesson.";
    const parsedPassingScore = Number(passingScore);
    if (
      passingScore.trim() === "" ||
      !Number.isInteger(parsedPassingScore) ||
      parsedPassingScore < 0 ||
      parsedPassingScore > 100
    ) {
      errors.passingScore = "Passing score must be a whole number from 0 to 100.";
    }
    const parsedTimeLimit =
      timeLimitMinutes.trim() === "" ? null : Number(timeLimitMinutes);
    if (
      parsedTimeLimit !== null &&
      (!Number.isInteger(parsedTimeLimit) || parsedTimeLimit < 1)
    ) {
      errors.timeLimit = "Time limit must be a positive whole number of minutes.";
    }

    const selectedLesson = lessons.find((item) => item.id === lessonId);
    const hasAssignment = selectedLesson && teacherClasses.some(
      (schoolClass) =>
        schoolClass.id === selectedLesson.class_id &&
        (schoolClass.assigned_subjects || []).some(
          (subject) => subject.id === selectedLesson.subject_id,
        ),
    );
    if (selectedLesson && !hasAssignment) {
      errors.lesson = "Select a lesson within your active class and subject assignments.";
    }
    setFieldErrors(errors);
    setSetupError("");
    if (Object.keys(errors).length > 0) return;

    setupSubmissionLock.current = true;
    setIsSavingSetup(true);
    try {
      const payload = {
        lesson_id: lessonId,
        title: quizTitle.trim(),
        description: quizDescription.trim() || null,
        student_instructions: studentInstructions.trim() || null,
        time_limit_minutes: parsedTimeLimit,
        passing_score_percentage: parsedPassingScore,
      };
      const response = await authenticatedFetch(
        user,
        draft?.id ? `/api/quizzes/${encodeURIComponent(draft.id)}` : "/api/quizzes",
        {
          method: draft?.id ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        setSetupError(
          response.status === 401 || response.status === 403
            ? "Your teacher access could not be verified."
            : "Unable to save quiz setup. Check your lesson and settings.",
        );
        return;
      }
      const savedDraft = await response.json();
      if (
        !savedDraft ||
        typeof savedDraft.id !== "string" ||
        !Array.isArray(savedDraft.questions)
      ) {
        throw new Error("The server returned an invalid quiz setup.");
      }
      setDraft(savedDraft);
      setPhase(2);
      setActiveQuestionIndex(Math.max(0, savedDraft.questions.length - 1));
      await loadQuizDrafts(user);
    } catch (error) {
      console.error("Save quiz setup failed:", error);
      setSetupError("Unable to save quiz setup. Check your connection and try again.");
    } finally {
      setupSubmissionLock.current = false;
      setIsSavingSetup(false);
    }
  };

  const handleAddQuestion = (type) => {
    if (!draft || draft.status !== "draft") return;
    const blocks = selectedLesson?.content?.blocks ?? [];
    const sourceBlockIndex = blocks.findIndex((block) => Boolean(
      block?.text || (Array.isArray(block?.items) && block.items.length),
    ));
    const sourceBlock = sourceBlockIndex >= 0 ? blocks[sourceBlockIndex] : null;
    const quote = sourceBlock?.text || sourceBlock?.items?.join(" ") || "";
    const evidence = { quote: quote || "Add a supporting quote from the lesson.", block_index: Math.max(sourceBlockIndex, 0) };
    const base = {
      prompt: "Write a question based on the selected lesson.",
      explanation: "Add a teacher explanation supported by the lesson.",
      evidence,
    };
    const question = {
      multiple_choice: {
        ...base,
        type,
        options: ["Option A", "Option B", "Option C", "Option D"],
        correct_answer: "Option A",
      },
      true_false: { ...base, type, correct_answer: true },
      identification: {
        ...base,
        type,
        correct_answer: "Add the correct answer",
        accepted_alternatives: [],
      },
      essay: {
        ...base,
        type,
        rubric: ["Add a clear rubric criterion."],
        sample_solution: null,
      },
    }[type];
    setDraft((current) => ({
      ...current,
      questions: [...(current.questions ?? []), question],
    }));
    setActiveQuestionIndex(draft.questions.length);
  };

  const handleDeleteQuestion = (index) => {
    setDraft((current) => ({
      ...current,
      questions: current.questions.filter((_, questionIndex) => questionIndex !== index),
    }));
    setActiveQuestionIndex((current) =>
      Math.max(0, Math.min(current, draft.questions.length - 2)),
    );
  };

  const handleMoveQuestion = (index, direction) => {
    const targetIndex = index + direction;
    if (!draft || targetIndex < 0 || targetIndex >= draft.questions.length) return;
    setDraft((current) => {
      const questions = [...current.questions];
      [questions[index], questions[targetIndex]] = [questions[targetIndex], questions[index]];
      return { ...current, questions };
    });
  };

  const openPublishForm = (savedDraft) => {
    setPublishDraft(savedDraft);
    setPublishForm({
      title: savedDraft.title || "",
      description: savedDraft.description || "",
      gradeLevel: "",
      section: "",
      openingLocal: "",
      closingLocal: "",
    });
    setPublishErrors({});
    setPublishError("");
    setPublishSuccess("");
  };

  const openSavedDraft = (savedDraft) => {
    setLessonId(savedDraft.lesson_id);
    setSubjectId(savedDraft.subject_id);
    setQuizTitle(savedDraft.title || "");
    setQuizDescription(savedDraft.description || "");
    setStudentInstructions(savedDraft.student_instructions || "");
    setTimeLimitMinutes(
      savedDraft.time_limit_minutes == null ? "" : String(savedDraft.time_limit_minutes),
    );
    setPassingScore(String(savedDraft.passing_score_percentage ?? 70));
    setDifficulty(savedDraft.difficulty || "medium");
    setDraft(savedDraft);
    setActiveQuestionIndex(0);
    setPhase(3);
  };

  const returnToSetup = () => {
    if (draft) {
      setQuizTitle(draft.title || "");
      setQuizDescription(draft.description || "");
      setStudentInstructions(draft.student_instructions || "");
      setTimeLimitMinutes(
        draft.time_limit_minutes == null ? "" : String(draft.time_limit_minutes),
      );
      setPassingScore(String(draft.passing_score_percentage ?? 70));
      setSubjectId(draft.subject_id || "");
      setLessonId(draft.lesson_id || "");
    }
    setPhase(1);
  };

  const handleDeleteDraft = async (savedDraft) => {
    if (!user || deleteSubmissionLock.current) return;
    if (
      !window.confirm(
        `Permanently delete "${savedDraft.title}"? This action cannot be undone.`,
      )
    ) {
      return;
    }

    deleteSubmissionLock.current = true;
    setDeletingDraftId(savedDraft.id);
    setDeleteDraftError("");
    setDeleteDraftSuccess("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(savedDraft.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        setDeleteDraftError(
          typeof payload?.detail === "string"
            ? payload.detail
            : "Unable to delete this quiz draft. Please try again.",
        );
        return;
      }

      if (draft?.id === savedDraft.id) setDraft(null);
      if (publishDraft?.id === savedDraft.id) setPublishDraft(null);
      setDeleteDraftSuccess(`"${savedDraft.title}" was permanently deleted.`);
      await loadQuizDrafts(user);
    } catch (error) {
      console.error("Delete quiz draft request failed:", error);
      setDeleteDraftError(
        "The delete request could not be completed. Check your connection and try again.",
      );
    } finally {
      deleteSubmissionLock.current = false;
      setDeletingDraftId("");
    }
  };

  const handlePublish = async (event) => {
    event.preventDefault();
    if (isPublishing || !user || !publishDraft) return;

    const errors = {};
    if (!publishForm.title.trim()) errors.title = "Quiz title is required.";
    const matchingClasses = teacherClasses.filter(
      (item) =>
        item.grade_level === publishForm.gradeLevel &&
        item.section === publishForm.section &&
        (item.assigned_subjects || []).some(
          (subject) => subject.id === publishDraft.subject_id,
        ),
    );
    if (matchingClasses.length !== 1) {
      errors.section = "Select a grade and section you are authorized to manage.";
    }

    const openingAt = manilaDateTimeToIso(publishForm.openingLocal);
    const closingAt = manilaDateTimeToIso(publishForm.closingLocal);
    if (!openingAt) errors.opening = "Opening date and time are required.";
    else if (new Date(openingAt).getTime() <= Date.now()) {
      errors.opening = "Opening time must be in the future.";
    }
    if (!closingAt) errors.closing = "Closing date and time are required.";
    else if (openingAt && new Date(closingAt).getTime() <= new Date(openingAt).getTime()) {
      errors.closing = "Closing time must be later than opening time.";
    }

    setPublishErrors(errors);
    setPublishError("");
    if (Object.keys(errors).length > 0) return;

    if (!window.confirm("Publish this quiz to the selected grade and section?")) return;

    setIsPublishing(true);
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(publishDraft.id)}/publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: publishForm.title.trim(),
            description: publishForm.description.trim() || null,
            target_class_id: matchingClasses[0].id,
            opening_at: openingAt,
            closing_at: closingAt,
          }),
        },
      );
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        setPublishError(
          typeof payload?.detail === "string"
            ? payload.detail
            : "Unable to publish this quiz. Please review the schedule and class.",
        );
        return;
      }

      setPublishSuccess(`"${publishForm.title.trim()}" was published.`);
      setPublishDraft(null);
      if (draft?.id === publishDraft.id) setDraft(payload);
      await Promise.all([loadQuizDrafts(user), loadPublishedQuizzes(user)]);
    } catch (error) {
      console.error("Publish quiz request failed:", error);
      setPublishError("The publish request could not be completed. Check your connection.");
    } finally {
      setIsPublishing(false);
    }
  };

  if (authState !== "authorized") {
    const message = {
      checking: "Verifying teacher access...",
      unauthenticated: "Sign in to access teacher quiz generation.",
      forbidden: "Teacher access is required to generate and review quizzes.",
      error: "Your teacher account could not be verified. Please sign in again.",
    }[authState];

    return (
      <main className="teacher-quiz-access" aria-live="polite">
        <p role={authState === "error" ? "alert" : "status"}>{message}</p>
        {(authState === "unauthenticated" || authState === "error") && (
          <a href="/login">Go to sign in</a>
        )}
      </main>
    );
  }

  const selectedLesson = lessons.find((lesson) => lesson.id === lessonId) ?? null;
  const subjectOptions = teacherClasses
    .flatMap((schoolClass) => schoolClass.assigned_subjects || [])
    .filter(
      (subject, index, subjects) =>
        subject?.id && subjects.findIndex((item) => item?.id === subject.id) === index,
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const subjectLessons = lessons.filter((lesson) => lesson.subject_id === subjectId);
  const selectedLessonClass = selectedLesson
    ? teacherClasses.find((item) => item.id === selectedLesson.class_id)
    : null;
  const publishableClasses = publishDraft
    ? teacherClasses.filter((item) =>
        (item.assigned_subjects || []).some(
          (subject) => subject.id === publishDraft.subject_id,
        ),
      )
    : [];
  const gradeOptions = [...new Set(publishableClasses.map((item) => item.grade_level))].sort();
  const sectionOptions = [
    ...new Set(
      publishableClasses
        .filter((item) => item.grade_level === publishForm.gradeLevel)
        .map((item) => item.section),
    ),
  ].sort();

  if (selectedPublishedQuiz) {
    return (
      <PortalLayout
        role="teacher"
        pageClassName="page-teacher-quizzes"
        title="Quizzes"
        description="Generate and review lesson-based quiz drafts."
      >
        <QuizResults
          quiz={selectedPublishedQuiz}
          user={user}
          onBack={() => setSelectedPublishedQuiz(null)}
        />
      </PortalLayout>
    );
  }

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-quizzes"
      title="Quizzes"
      description="Generate and review lesson-based quiz drafts."
    >
      <nav className="quiz-phase-navigation" aria-label="Quiz creation phases">
        {WORKFLOW_PHASES.map(([number, label], index) => {
          const targetPhase = index + 1;
          const disabled = targetPhase > 1 && !draft;
          return (
            <button
              type="button"
              key={number}
              className={phase === targetPhase ? "active" : ""}
              aria-current={phase === targetPhase ? "step" : undefined}
              disabled={disabled}
              onClick={() => targetPhase === 1 ? returnToSetup() : setPhase(targetPhase)}
            >
              <span>{number}</span>
              {label}
            </button>
          );
        })}
      </nav>

      {lessonsError && (
        <div className="quiz-form-message error" role="alert">
          {lessonsError}
          <button type="button" className="secondary-button" onClick={() => loadLessons(user)}>
            Retry
          </button>
        </div>
      )}

      {phase === 1 && (
        <section className="quiz-generator-panel quiz-setup-panel" aria-labelledby="quiz-setup-title">
          <div className="quiz-panel-heading">
            <p className="quiz-eyebrow">Phase 1 of 3</p>
            <h3 id="quiz-setup-title">Quiz name and instructions</h3>
            <p>Set the class context and student-facing details before adding questions.</p>
          </div>
          <form className="quiz-generator-form" onSubmit={handleSaveSetup} noValidate>
            <label className="quiz-edit-field">
              Quiz name
              <input
                aria-label="Quiz name"
                value={quizTitle}
                aria-invalid={Boolean(fieldErrors.title)}
                onChange={(event) => setQuizTitle(event.target.value)}
              />
              {fieldErrors.title && <span className="quiz-field-error" role="alert">{fieldErrors.title}</span>}
            </label>
            <label className="quiz-edit-field">
              Quiz description
              <textarea
                aria-label="Quiz description"
                rows="2"
                value={quizDescription}
                onChange={(event) => setQuizDescription(event.target.value)}
              />
            </label>
            <label className="quiz-edit-field">
              Student instructions
              <textarea
                aria-label="Student instructions"
                rows="3"
                value={studentInstructions}
                onChange={(event) => setStudentInstructions(event.target.value)}
                placeholder="Tell students how to complete the quiz."
              />
            </label>
            <div className="quiz-count-fields">
              <label className="quiz-edit-field">
                Subject
                <select
                  aria-label="Subject"
                  value={subjectId}
                  disabled={teacherClassesLoading || subjectOptions.length === 0}
                  onChange={(event) => {
                    setSubjectId(event.target.value);
                    setLessonId("");
                  }}
                >
                  <option value="">
                    {teacherClassesLoading ? "Loading assignments..." : "Select a subject"}
                  </option>
                  {subjectOptions.map((subject) => (
                    <option value={subject.id} key={subject.id}>{subject.name}</option>
                  ))}
                </select>
                {fieldErrors.subject && <span className="quiz-field-error" role="alert">{fieldErrors.subject}</span>}
              </label>
              <label className="quiz-edit-field">
                Lesson
                <select
                  aria-label="Lesson"
                  value={lessonId}
                  disabled={!subjectId || lessonsLoading}
                  onChange={(event) => {
                    const selected = lessons.find((item) => item.id === event.target.value);
                    setLessonId(event.target.value);
                    if (selected && !quizTitle.trim()) {
                      setQuizTitle(`${selected.title} Quiz`);
                    }
                  }}
                >
                  <option value="">{lessonsLoading ? "Loading lessons..." : "Select a lesson"}</option>
                  {subjectLessons.map((lesson) => (
                    <option value={lesson.id} key={lesson.id}>
                      {lesson.title}{lesson.topic ? ` — ${lesson.topic}` : ""}
                    </option>
                  ))}
                </select>
                {fieldErrors.lesson && <span className="quiz-field-error" role="alert">{fieldErrors.lesson}</span>}
              </label>
            </div>
            {selectedLesson && (
              <div className="quiz-assignment-summary" role="status">
                <strong>Assigned class</strong>
                <span>
                  {selectedLessonClass
                    ? `${selectedLessonClass.grade_level} — Section ${selectedLessonClass.section}`
                    : "This lesson's class assignment could not be loaded."}
                </span>
              </div>
            )}
            <div className="quiz-count-fields">
              <label className="quiz-edit-field">
                Time limit (minutes, optional)
                <input
                  aria-label="Time limit"
                  type="number"
                  min="1"
                  value={timeLimitMinutes}
                  aria-invalid={Boolean(fieldErrors.timeLimit)}
                  onChange={(event) => setTimeLimitMinutes(event.target.value)}
                />
                {fieldErrors.timeLimit && <span className="quiz-field-error" role="alert">{fieldErrors.timeLimit}</span>}
              </label>
              <label className="quiz-edit-field">
                Passing score (%)
                <input
                  aria-label="Passing score"
                  type="number"
                  min="0"
                  max="100"
                  value={passingScore}
                  aria-invalid={Boolean(fieldErrors.passingScore)}
                  onChange={(event) => setPassingScore(event.target.value)}
                />
                {fieldErrors.passingScore && <span className="quiz-field-error" role="alert">{fieldErrors.passingScore}</span>}
              </label>
            </div>
            {setupError && <p className="quiz-form-message error" role="alert">{setupError}</p>}
            <div className="quiz-phase-actions">
              <button
                type="submit"
                className="primary-button"
                disabled={isSavingSetup || lessonsLoading || teacherClassesLoading}
              >
                {isSavingSetup ? "Saving setup..." : "Save and Continue"}
              </button>
            </div>
          </form>
        </section>
      )}

      {phase === 2 && (
        <section className="quiz-generator-panel quiz-maker-panel" aria-labelledby="quiz-maker-title">
          <div className="quiz-panel-heading">
            <p className="quiz-eyebrow">Phase 2 of 3</p>
            <h3 id="quiz-maker-title">{draft?.title || "Quiz maker"}</h3>
            <p>Generate lesson-grounded questions or add and edit questions yourself.</p>
          </div>
          {draft && (
            <div className="quiz-maker-toolbar" role="group" aria-label="Quiz settings toolbar">
              <div className="quiz-toolbar-group">
                <span><strong>{draft.questions.length}</strong> questions</span>
                <span>Time: {draft.time_limit_minutes ? `${draft.time_limit_minutes} min` : "No limit"}</span>
                <span>Passing: {draft.passing_score_percentage ?? 70}%</span>
              </div>
              <button type="button" className="secondary-button" onClick={returnToSetup}>
                Settings
              </button>
              <button type="button" className="secondary-button" onClick={() => setPhase(3)} disabled={!draft.questions.length}>
                Review draft
              </button>
            </div>
          )}

          <form className="quiz-generator-form quiz-generation-controls" onSubmit={handleGenerate} noValidate>
            <label className="quiz-edit-field">
              Difficulty
              <select
                aria-label="Difficulty"
                value={difficulty}
                onChange={(event) => setDifficulty(event.target.value)}
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </label>
            <fieldset className="quiz-count-fields">
              <legend>Generate questions by type</legend>
              {QUESTION_TYPES.map(([type, label]) => (
                <label className="quiz-edit-field" key={type}>
                  {label}
                  <input
                    aria-label={`${label} count`}
                    aria-invalid={Boolean(fieldErrors[type])}
                    type="number"
                    min="0"
                    max="50"
                    step="1"
                    value={counts[type]}
                    onChange={(event) => {
                      setCounts((current) => ({ ...current, [type]: event.target.value }));
                      setFieldErrors((current) => ({ ...current, [type]: undefined }));
                    }}
                  />
                  {fieldErrors[type] && <span className="quiz-field-error" role="alert">{fieldErrors[type]}</span>}
                </label>
              ))}
            </fieldset>
            <label className="quiz-edit-field">
              Optional AI focus instructions
              <textarea
                aria-label="Optional focus instructions"
                rows="2"
                maxLength="2000"
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder="Emphasize key terms introduced in this lesson."
              />
            </label>
            {formError && <p className="quiz-form-message error" role="alert">{formError}</p>}
            <button
              className="primary-button"
              type="submit"
              disabled={isGenerating || !draft || lessonsLoading || !selectedLesson}
            >
              {isGenerating ? "Generating questions..." : "Generate Questions"}
            </button>
          </form>
          {isGenerating && <p className="quiz-loading-message" role="status">Generating and validating questions with AI...</p>}

          {draft && (
            <>
              <DraftReview
                mode="maker"
                draft={draft}
                lesson={selectedLesson}
                setDraft={setDraft}
                user={user}
                onSaved={() => loadQuizDrafts(user)}
                activeQuestionIndex={activeQuestionIndex}
                setActiveQuestionIndex={setActiveQuestionIndex}
                onAddQuestion={handleAddQuestion}
              />
              <div className="quiz-phase-actions">
                <button type="button" className="secondary-button" onClick={returnToSetup}>
                  Back to setup
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => setPhase(3)}
                  disabled={!draft.questions.length}
                >
                  Continue to Quiz Draft
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {phase === 3 && draft && (
        <section className="quiz-review-phase">
          <div className="quiz-phase-actions quiz-review-phase-actions">
            <button type="button" className="secondary-button" onClick={() => setPhase(2)}>
              Back to Quiz Maker
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => openPublishForm(draft)}
              disabled={!draft.questions.length || draft.status === "published"}
            >
              Approve and Publish
            </button>
          </div>
          <DraftReview
            mode="review"
            draft={draft}
            lesson={selectedLesson}
            setDraft={setDraft}
            user={user}
            onSaved={() => loadQuizDrafts(user)}
            onAddQuestion={handleAddQuestion}
            onDeleteQuestion={handleDeleteQuestion}
            onMoveQuestion={handleMoveQuestion}
          />
        </section>
      )}

      <section className="quiz-saved-drafts" aria-labelledby="quiz-saved-drafts-title">
        <div className="quiz-panel-heading">
          <h3 id="quiz-saved-drafts-title">My Quiz Drafts</h3>
          <p>Reopen a saved draft to continue reviewing or editing it.</p>
        </div>

        {deleteDraftSuccess && (
          <p className="quiz-form-message success" role="status">
            {deleteDraftSuccess}
          </p>
        )}
        {deleteDraftError && (
          <p className="quiz-form-message error" role="alert">
            {deleteDraftError}
          </p>
        )}

        {quizDraftsLoading && (
          <p className="quiz-loading-message" role="status">
            Loading your quiz drafts...
          </p>
        )}

        {quizDraftsError && (
          <div className="quiz-form-message error" role="alert">
            {quizDraftsError}
            <button
              type="button"
              className="secondary-button"
              onClick={() => loadQuizDrafts(user)}
            >
              Retry
            </button>
          </div>
        )}

        {!quizDraftsLoading && !quizDraftsError && quizDrafts.length === 0 && (
          <p className="quiz-empty-message" role="status">
            You have no saved quiz drafts yet.
          </p>
        )}

        {!quizDraftsLoading && quizDrafts.length > 0 && (
          <ul className="quiz-draft-list">
            {quizDrafts.map((savedDraft) => {
              const lesson = lessons.find((item) => item.id === savedDraft.lesson_id);
              const isSelected = draft?.id === savedDraft.id;
              return (
                <li className="quiz-draft-list-item" key={savedDraft.id}>
                  <div>
                    <h4>{savedDraft.title}</h4>
                    <p>Lesson: {lesson?.title || savedDraft.lesson_id}</p>
                    <p>
                      Updated:{" "}
                      {formatDraftDate(savedDraft.updated_at || savedDraft.created_at)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={isSelected ? "secondary-button" : "primary-button"}
                    aria-pressed={isSelected}
                    disabled={Boolean(deletingDraftId)}
                    onClick={() => openSavedDraft(savedDraft)}
                  >
                    {isSelected ? "Draft open" : "Reopen draft"}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={Boolean(deletingDraftId)}
                    onClick={() => openPublishForm(savedDraft)}
                  >
                    Publish Quiz
                  </button>
                  <button
                    type="button"
                    className="secondary-button quiz-delete-draft-button"
                    disabled={Boolean(deletingDraftId)}
                    onClick={() => handleDeleteDraft(savedDraft)}
                  >
                    {deletingDraftId === savedDraft.id ? "Removing..." : "Remove"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {publishSuccess && (
        <p className="quiz-form-message success" role="status">
          {publishSuccess}
        </p>
      )}

      <section className="quiz-saved-drafts" aria-labelledby="published-quizzes-title">
        <div className="quiz-panel-heading">
          <h3 id="published-quizzes-title">Published Quizzes</h3>
          <p>Review the target class and scheduled availability of your published quizzes.</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => loadPublishedQuizzes(user)}
            disabled={publishedQuizzesLoading}
          >
            {publishedQuizzesLoading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
        {teacherClassesError && (
          <p className="quiz-form-message error" role="alert">{teacherClassesError}</p>
        )}
        {publishedQuizzesLoading ? (
          <p className="quiz-loading-message" role="status">Loading published quizzes...</p>
        ) : publishedQuizzesError ? (
          <div className="quiz-form-message error" role="alert">
            {publishedQuizzesError}
            <button
              type="button"
              className="secondary-button"
              onClick={() => loadPublishedQuizzes(user)}
            >
              Retry
            </button>
          </div>
        ) : publishedQuizzes.length === 0 ? (
          <p className="quiz-empty-message">You have no published quizzes yet.</p>
        ) : (
          <ul className="quiz-draft-list">
            {publishedQuizzes.map((publishedQuiz) => (
              <li className="quiz-draft-list-item" key={publishedQuiz.id}>
                <div>
                  <h4>{publishedQuiz.published_title || publishedQuiz.title}</h4>
                  <p>
                    Target: {publishedQuiz.published_grade_level || "Unknown"} —{" "}
                    {publishedQuiz.published_section || "Unknown"}
                  </p>
                  <p>Status: {publishedQuiz.availability_status || "Closed"}</p>
                  <p>Opens: {formatPhilippineDate(publishedQuiz.opening_at)}</p>
                  <p>Closes: {formatPhilippineDate(publishedQuiz.closing_at)}</p>
                </div>
                <span className="quiz-draft-status">
                  {publishedQuiz.availability_status || "Closed"}
                </span>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setSelectedPublishedQuiz(publishedQuiz)}
                >
                  View Results
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {publishDraft && (
        <div className="quiz-publish-overlay">
          <section
            className="quiz-publish-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="quiz-publish-title"
          >
            <header className="quiz-draft-header">
              <div>
                <p className="quiz-eyebrow">Publish quiz</p>
                <h3 id="quiz-publish-title">Configure publication</h3>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setPublishDraft(null)}
                disabled={isPublishing}
              >
                Cancel
              </button>
            </header>
            <form className="quiz-generator-form" onSubmit={handlePublish} noValidate>
              <label className="quiz-edit-field">
                Selected quiz draft
                <select
                  aria-label="Selected quiz draft"
                  value={publishDraft.id}
                  onChange={(event) => {
                    const selected = quizDrafts.find(
                      (item) => item.id === event.target.value,
                    );
                    if (selected) openPublishForm(selected);
                  }}
                >
                  {quizDrafts.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
              <p className="quiz-help-text">
                {publishDraft.questions.length} question
                {publishDraft.questions.length === 1 ? "" : "s"} will be included.
              </p>
              <label className="quiz-edit-field">
                Publication title
                <input
                  aria-label="Publication title"
                  value={publishForm.title}
                  aria-invalid={Boolean(publishErrors.title)}
                  onChange={(event) =>
                    setPublishForm((current) => ({
                      ...current,
                      title: event.target.value,
                    }))
                  }
                />
                {publishErrors.title && (
                  <span className="quiz-field-error" role="alert">
                    {publishErrors.title}
                  </span>
                )}
              </label>
              <label className="quiz-edit-field">
                Publication description (optional)
                <textarea
                  aria-label="Publication description"
                  rows="2"
                  value={publishForm.description}
                  onChange={(event) =>
                    setPublishForm((current) => ({
                      ...current,
                      description: event.target.value,
                    }))
                  }
                />
              </label>
              <div className="quiz-count-fields">
                <label className="quiz-edit-field">
                  Grade level
                  <select
                    aria-label="Grade level"
                    value={publishForm.gradeLevel}
                    onChange={(event) =>
                      setPublishForm((current) => ({
                        ...current,
                        gradeLevel: event.target.value,
                        section: "",
                      }))
                    }
                  >
                    <option value="">Select a grade</option>
                    {gradeOptions.map((grade) => (
                      <option key={grade} value={grade}>
                        {grade}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="quiz-edit-field">
                  Section
                  <select
                    aria-label="Section"
                    value={publishForm.section}
                    disabled={!publishForm.gradeLevel}
                    onChange={(event) =>
                      setPublishForm((current) => ({
                        ...current,
                        section: event.target.value,
                      }))
                    }
                  >
                    <option value="">Select a section</option>
                    {sectionOptions.map((section) => (
                      <option key={section} value={section}>
                        {section}
                      </option>
                    ))}
                  </select>
                  {publishErrors.section && (
                    <span className="quiz-field-error" role="alert">
                      {publishErrors.section}
                    </span>
                  )}
                </label>
              </div>
              {teacherClassesLoading && (
                <p className="quiz-loading-message" role="status">
                  Loading authorized classes...
                </p>
              )}
              <p className="quiz-help-text">
                Times use Philippine local time (Asia/Manila).
              </p>
              <label className="quiz-edit-field">
                Opening date and time
                <input
                  aria-label="Opening date and time"
                  type="datetime-local"
                  value={publishForm.openingLocal}
                  onChange={(event) =>
                    setPublishForm((current) => ({
                      ...current,
                      openingLocal: event.target.value,
                    }))
                  }
                />
                {publishErrors.opening && (
                  <span className="quiz-field-error" role="alert">
                    {publishErrors.opening}
                  </span>
                )}
              </label>
              <label className="quiz-edit-field">
                Closing date and time
                <input
                  aria-label="Closing date and time"
                  type="datetime-local"
                  value={publishForm.closingLocal}
                  onChange={(event) =>
                    setPublishForm((current) => ({
                      ...current,
                      closingLocal: event.target.value,
                    }))
                  }
                />
                {publishErrors.closing && (
                  <span className="quiz-field-error" role="alert">
                    {publishErrors.closing}
                  </span>
                )}
              </label>
              <p className="quiz-help-text">
                Students see Scheduled before opening, Open during the availability
                window, and Closed after closing.
              </p>
              {publishError && (
                <p className="quiz-form-message error" role="alert">
                  {publishError}
                </p>
              )}
              <button
                type="submit"
                className="primary-button"
                disabled={isPublishing}
              >
                {isPublishing ? "Publishing..." : "Confirm and Publish"}
              </button>
            </form>
          </section>
        </div>
      )}

    </PortalLayout>
  );
}
