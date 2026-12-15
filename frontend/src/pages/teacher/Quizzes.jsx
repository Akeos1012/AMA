import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import SectionPicker from "./SectionPicker.jsx";
import DraftReview from "./quizzes/QuizDraftReview.jsx";
import QuizResults from "./quizzes/QuizResults.jsx";
import TeacherRealtimeHost from "./quizzes/TeacherRealtimeHost.jsx";
import { getTotalQuestionPoints } from "./quizzes/questionPoints.js";
import "./Quizzes.css";

const QUESTION_TYPES = [
  ["multiple_choice", "Multiple-choice"],
  ["true_false", "True/false"],
  ["identification", "Identification"],
  ["essay", "Essay"],
];
const GENERATION_QUESTION_TOTAL = 5;
const MAX_SOURCE_LESSONS = 20;
const QUIZ_RECORDS_PAGE_SIZE = 8;
const WORKFLOW_PHASES = [
  ["1", "Quiz setup"],
  ["2", "Quiz maker"],
  ["3", "Quiz records"],
];

function getAutomaticQuestionCounts(lesson) {
  const blocks = Array.isArray(lesson?.content?.blocks) ? lesson.content.blocks : [];
  const content = blocks
    .map((block) => [
      typeof block?.text === "string" ? block.text : "",
      Array.isArray(block?.items) ? block.items.join(" ") : "",
    ].join(" "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const topic = typeof lesson?.topic === "string" ? lesson.topic.trim() : "";
  const hasDefinition =
    /\b(?:defined as|refers to|means|is called|known as|definition of|the term)\b/i.test(content);
  const hasTopicDefinition = topic.length >= 3 && content.toLowerCase().includes(topic.toLowerCase());
  const wordCount = content.match(/\S+/g)?.length ?? 0;
  const sentenceCount = content.split(/[.!?]+/).filter((sentence) => sentence.trim()).length;
  const supportsEssay =
    wordCount >= 80 &&
    sentenceCount >= 4 &&
    /\b(?:because|therefore|as a result|compare|contrast|relationship|cause|effect|impact|process(?:es)?|explain|why|how|analy[sz]e|evaluate)\b/i.test(
      content,
    );

  const counts = {
    multiple_choice: 2,
    true_false: 1,
    identification: 1,
    essay: 1,
  };

  if (!hasDefinition && !hasTopicDefinition) {
    counts.multiple_choice += counts.identification;
    counts.identification = 0;
  }
  if (!supportsEssay) {
    counts.multiple_choice += counts.essay;
    counts.essay = 0;
  }

  const distributedTotal = Object.values(counts).reduce((total, count) => total + count, 0);
  counts.multiple_choice += GENERATION_QUESTION_TOTAL - distributedTotal;
  return counts;
}

function validateCounts(counts) {
  const errors = {};
  const parsedCounts = {};

  for (const [type, label] of QUESTION_TYPES) {
    const count = counts[type];
    if (!Number.isInteger(count) || count < 0 || count > 50) {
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

function getGenerationQuestionCounts(counts, deliveryMode) {
  const result = Object.fromEntries(
    QUESTION_TYPES.map(([type]) => [type, counts[type] ?? 0]),
  );
  if (deliveryMode === "realtime" && result.essay > 0) {
    result.multiple_choice += result.essay;
    result.essay = 0;
  }
  return result;
}

function getObjectiveQuestionCounts(counts) {
  return {
    ...counts,
    multiple_choice: (counts.multiple_choice ?? 0) + (counts.essay ?? 0),
    essay: 0,
  };
}

function lessonIsAssignedToClass(lesson, classId) {
  return lesson?.class_id === classId ||
    (Array.isArray(lesson?.class_ids) && lesson.class_ids.includes(classId));
}

function responseMessage(status) {
  if (status === 401 || status === 403) {
    return "Your teacher access could not be verified. Sign in with an active teacher account.";
  }
  if (status === 422) {
    return "Generation failed validation. Check the selected source content and try again.";
  }
  if (status === 502 || status === 503) {
    return "The AI generation service is unavailable right now. Please try again later.";
  }
  if (status >= 500) {
    return "The draft could not be generated or saved. Please try again later.";
  }
  return "The request could not be completed. Please check your selection and try again.";
}

function formatDraftDate(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function manilaDateTimeToIso(value) {
  if (!value) return "";
  const date = new Date(`${value}:00+08:00`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export default function TeacherQuizzes() {
  const [authState, setAuthState] = useState("checking");
  const [showCheckingSpinner, setShowCheckingSpinner] = useState(true);
  const [user, setUser] = useState(null);
  const [lessons, setLessons] = useState([]);
  const [lessonsLoading, setLessonsLoading] = useState(false);
  const [lessonsError, setLessonsError] = useState("");
  const [modules, setModules] = useState([]);
  const [modulesLoading, setModulesLoading] = useState(false);
  const [modulesError, setModulesError] = useState("");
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
  const [unpublishingQuizId, setUnpublishingQuizId] = useState("");
  const [unpublishError, setUnpublishError] = useState("");
  const [unpublishSuccess, setUnpublishSuccess] = useState("");
  const [realtimeHostSession, setRealtimeHostSession] = useState(null);
  const [hostingQuizId, setHostingQuizId] = useState("");
  const [hostingError, setHostingError] = useState("");
  const [realtimeHistory, setRealtimeHistory] = useState({});
  const [historyError, setHistoryError] = useState("");
  const [lessonId, setLessonId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [sourceMode, setSourceMode] = useState("lesson");
  const [sourceLessonIds, setSourceLessonIds] = useState([]);
  const [sourceModuleId, setSourceModuleId] = useState("");
  const [assessmentKind, setAssessmentKind] = useState("official");
  const [questionCounts, setQuestionCounts] = useState(() =>
    getAutomaticQuestionCounts(null),
  );
  const [quizTitle, setQuizTitle] = useState("");
  const [quizDescription, setQuizDescription] = useState("");
  const [studentInstructions, setStudentInstructions] = useState("");
  const [deliveryMode, setDeliveryMode] = useState("assignment");
  const [timeLimitMinutes, setTimeLimitMinutes] = useState("");
  const [passingScore, setPassingScore] = useState("70");
  const [maxAttempts, setMaxAttempts] = useState("1");
  const [questionTimerSeconds, setQuestionTimerSeconds] = useState("20");
  const [maxParticipants, setMaxParticipants] = useState("");
  const [randomizeQuestions, setRandomizeQuestions] = useState(false);
  const [randomizeAnswers, setRandomizeAnswers] = useState(false);
  const [displayLeaderboard, setDisplayLeaderboard] = useState(true);
  const [showCorrectAnswers, setShowCorrectAnswers] = useState(false);
  const [allowLateJoining, setAllowLateJoining] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [difficulty, setDifficulty] = useState("medium");
  const [phase, setPhase] = useState(1);
  const [activeQuestionIndex, setActiveQuestionIndex] = useState(0);
  const [recordSearch, setRecordSearch] = useState("");
  const [recordSubjectId, setRecordSubjectId] = useState("");
  const [recordStatus, setRecordStatus] = useState("all");
  const [recordsPage, setRecordsPage] = useState(1);
  const [instructions, setInstructions] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [draft, setDraft] = useState(null);
  const [isStudentPreview, setIsStudentPreview] = useState(false);
  const [dismissedReviewNoticeDraftId, setDismissedReviewNoticeDraftId] = useState(null);
  const [setupError, setSetupError] = useState("");
  const [isSavingSetup, setIsSavingSetup] = useState(false);
  const submissionLock = useRef(false);
  const setupSubmissionLock = useRef(false);
  const deleteSubmissionLock = useRef(false);
  const unpublishSubmissionLock = useRef(false);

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

  const loadModules = useCallback(async (activeUser) => {
    setModulesLoading(true);
    setModulesError("");
    try {
      const response = await authenticatedFetch(activeUser, "/api/modules");
      if (!response.ok) {
        throw new Error(`Request failed (${response.status}).`);
      }
      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The module response was not a list.");
      }
      setModules(data.filter((module) => module && typeof module.id === "string"));
    } catch (error) {
      console.error("Could not load teacher modules:", error);
      setModulesError("Unable to load your modules right now. Please try again.");
      setModules([]);
    } finally {
      setModulesLoading(false);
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
    const timeoutId = window.setTimeout(() => setShowCheckingSpinner(false), 2000);
    return () => window.clearTimeout(timeoutId);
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
          loadModules(currentUser),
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
  }, [loadLessons, loadModules, loadQuizDrafts, loadPublishedQuizzes, loadTeacherClasses]);

  const handleGenerate = async (event) => {
    event.preventDefault();
    if (submissionLock.current || !user || draft?.status !== "draft") return;

    const generationCounts = getGenerationQuestionCounts(questionCounts, deliveryMode);
    const { errors, parsedCounts } = validateCounts(generationCounts);
    setFormError("");
    if (draft?.assessment_kind === "module_checkpoint" && generationCounts.essay > 0) {
      setFormError("Module checkpoints support objective questions only.");
      return;
    }
    if (!lessonId) {
      setFormError("Select a lesson before generating a quiz.");
      return;
    }
    if (
      draft?.assessment_kind === "module_checkpoint" &&
      sourceMode !== "module"
    ) {
      setFormError("A module checkpoint must use all lessons in its module as sources.");
      return;
    }
    if (
      sourceMode === "module" &&
      (!sourceModuleId ||
        !canUseSelectedModule ||
        sourceModuleId !== selectedLesson?.module_id)
    ) {
      setFormError("Select an available module that contains the quiz lesson.");
      return;
    }
    if (
      sourceMode === "multiple" &&
      (!sourceLessonIds.includes(lessonId) ||
        sourceLessonIds.length > MAX_SOURCE_LESSONS)
    ) {
      setFormError(
        `Select the quiz lesson and no more than ${MAX_SOURCE_LESSONS - 1} additional lessons.`,
      );
      return;
    }
    if (!parsedCounts) {
      setFormError(
        Object.values(errors)[0] ?? "The automatic question distribution is invalid.",
      );
      return;
    }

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
            ...(sourceMode === "multiple"
              ? { source_lesson_ids: sourceLessonIds }
              : {}),
            ...(sourceMode === "module"
              ? { source_module_id: sourceModuleId }
              : {}),
          }),
        },
      );

      if (!response.ok) {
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

      setSourceLessonIds(
        Array.isArray(generatedDraft.source_lesson_ids)
          ? generatedDraft.source_lesson_ids
          : [lessonId],
      );
      setSourceModuleId(generatedDraft.source_module_id || "");
      setDraft(generatedDraft);
      setIsStudentPreview(false);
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
    if (draft?.status === "published") {
      setSetupError("Published quizzes are read-only.");
      return;
    }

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
    const parsedMaxAttempts = Number(maxAttempts);
    if (
      deliveryMode === "assignment" &&
      (!Number.isInteger(parsedMaxAttempts) || parsedMaxAttempts < 1 || parsedMaxAttempts > 5)
    ) {
      errors.maxAttempts = "Maximum attempts must be a whole number from 1 to 5.";
    }
    const parsedQuestionTimer = Number(questionTimerSeconds);
    if (
      deliveryMode === "realtime" &&
      (!Number.isInteger(parsedQuestionTimer) ||
        parsedQuestionTimer < 5 ||
        parsedQuestionTimer > 300)
    ) {
      errors.questionTimer = "Question timer must be from 5 to 300 seconds.";
    }
    const parsedMaxParticipants =
      maxParticipants.trim() === "" ? null : Number(maxParticipants);
    if (
      deliveryMode === "realtime" &&
      parsedMaxParticipants !== null &&
      (!Number.isInteger(parsedMaxParticipants) || parsedMaxParticipants < 1)
    ) {
      errors.maxParticipants = "Maximum participants must be a positive whole number.";
    }

    const selectedLesson = lessons.find((item) => item.id === lessonId);
    if (
      assessmentKind === "module_checkpoint" &&
      selectedLesson &&
      !selectedLesson.module_id
    ) {
      errors.lesson = "Select a lesson that belongs to a module for a checkpoint.";
    }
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
        delivery_mode: deliveryMode,
        time_limit_minutes: deliveryMode === "assignment" ? parsedTimeLimit : null,
        passing_score_percentage: parsedPassingScore,
        max_attempts: deliveryMode === "assignment" ? parsedMaxAttempts : 1,
        question_timer_seconds:
          deliveryMode === "realtime" ? parsedQuestionTimer : 20,
        max_participants:
          deliveryMode === "realtime" ? parsedMaxParticipants : null,
        randomize_questions: deliveryMode === "realtime" && randomizeQuestions,
        randomize_answers: deliveryMode === "realtime" && randomizeAnswers,
        display_leaderboard: deliveryMode === "realtime" && displayLeaderboard,
        show_correct_answers: deliveryMode === "realtime" && showCorrectAnswers,
        allow_late_joining: deliveryMode === "realtime" && allowLateJoining,
        auto_advance: deliveryMode === "realtime" && autoAdvance,
      };
      if (!draft?.id) {
        payload.assessment_kind = assessmentKind;
      }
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
      setAssessmentKind(savedDraft.assessment_kind || "official");
      if (savedDraft.assessment_kind === "module_checkpoint") {
        setSourceMode("module");
        setSourceModuleId(selectedLesson?.module_id || "");
        setQuestionCounts(getObjectiveQuestionCounts(questionCounts));
      }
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
    if (draft.assessment_kind === "module_checkpoint" && type === "essay") {
      setFormError("Module checkpoints support objective questions only.");
      return;
    }
    const blocks = selectedLesson?.content?.blocks ?? [];
    const sourceBlockIndex = blocks.findIndex((block) => Boolean(
      block?.text || (Array.isArray(block?.items) && block.items.length),
    ));
    const sourceBlock = sourceBlockIndex >= 0 ? blocks[sourceBlockIndex] : null;
    const quote = sourceBlock?.text || sourceBlock?.items?.join(" ") || "";
    const evidence = {
      quote: quote || "Add a supporting quote from the lesson.",
      block_index: Math.max(sourceBlockIndex, 0),
      source_lesson_id: selectedLesson?.id,
    };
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
    const questions = draft?.questions ?? [];
    if (!Number.isInteger(index) || index < 0 || index >= questions.length) return;

    const remainingCount = questions.length - 1;
    setDraft((current) => ({
      ...current,
      questions: current.questions.filter((_, questionIndex) => questionIndex !== index),
      validation_report: null,
    }));
    setActiveQuestionIndex((current) => {
      const nextIndex = index < current ? current - 1 : current;
      return Math.min(Math.max(0, nextIndex), Math.max(0, remainingCount - 1));
    });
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
      sectionIds: [],
      openingLocal: "",
      closingLocal: "",
    });
    setPublishErrors({});
    setPublishError("");
    setPublishSuccess("");
  };

  const openSavedDraft = (savedDraft) => {
    setDismissedReviewNoticeDraftId(null);
    setIsStudentPreview(false);
    setLessonId(savedDraft.lesson_id);
    setSubjectId(savedDraft.subject_id);
    const savedSourceLessonIds =
      Array.isArray(savedDraft.source_lesson_ids) && savedDraft.source_lesson_ids.length > 0
        ? savedDraft.source_lesson_ids
        : [savedDraft.lesson_id];
    setSourceLessonIds(savedSourceLessonIds);
    setSourceModuleId(savedDraft.source_module_id || "");
    setSourceMode(
      savedDraft.source_module_id
        ? "module"
        : savedSourceLessonIds.length > 1
          ? "multiple"
          : "lesson",
    );
    const savedAssessmentKind = savedDraft.assessment_kind || "official";
    setAssessmentKind(savedAssessmentKind);
    const automaticCounts = getAutomaticQuestionCounts(
      lessons.find((lesson) => lesson.id === savedDraft.lesson_id) ?? null,
    );
    setQuestionCounts(
      savedAssessmentKind === "module_checkpoint"
        ? getObjectiveQuestionCounts(automaticCounts)
        : automaticCounts,
    );
    setQuizTitle(savedDraft.title || "");
    setQuizDescription(savedDraft.description || "");
    setStudentInstructions(savedDraft.student_instructions || "");
    setDeliveryMode(savedDraft.delivery_mode || "assignment");
    setTimeLimitMinutes(
      savedDraft.time_limit_minutes == null ? "" : String(savedDraft.time_limit_minutes),
    );
    setPassingScore(String(savedDraft.passing_score_percentage ?? 70));
    setMaxAttempts(String(savedDraft.max_attempts ?? 1));
    setQuestionTimerSeconds(String(savedDraft.question_timer_seconds ?? 20));
    setMaxParticipants(
      savedDraft.max_participants == null ? "" : String(savedDraft.max_participants),
    );
    setRandomizeQuestions(savedDraft.randomize_questions === true);
    setRandomizeAnswers(savedDraft.randomize_answers === true);
    setDisplayLeaderboard(savedDraft.display_leaderboard !== false);
    setShowCorrectAnswers(savedDraft.show_correct_answers === true);
    setAllowLateJoining(savedDraft.allow_late_joining === true);
    setAutoAdvance(savedDraft.auto_advance === true);
    setDifficulty(savedDraft.difficulty || "medium");
    setDraft(savedDraft);
    setActiveQuestionIndex(0);
    setPhase(2);
  };

  const returnToSetup = () => {
    if (draft?.status === "published") return;
    setIsStudentPreview(false);
    if (draft) {
      setQuizTitle(draft.title || "");
      setQuizDescription(draft.description || "");
      setStudentInstructions(draft.student_instructions || "");
      setDeliveryMode(draft.delivery_mode || "assignment");
      setTimeLimitMinutes(
        draft.time_limit_minutes == null ? "" : String(draft.time_limit_minutes),
      );
      setPassingScore(String(draft.passing_score_percentage ?? 70));
      setMaxAttempts(String(draft.max_attempts ?? 1));
      setQuestionTimerSeconds(String(draft.question_timer_seconds ?? 20));
      setMaxParticipants(
        draft.max_participants == null ? "" : String(draft.max_participants),
      );
      setRandomizeQuestions(draft.randomize_questions === true);
      setRandomizeAnswers(draft.randomize_answers === true);
      setDisplayLeaderboard(draft.display_leaderboard !== false);
      setShowCorrectAnswers(draft.show_correct_answers === true);
      setAllowLateJoining(draft.allow_late_joining === true);
      setAutoAdvance(draft.auto_advance === true);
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
    // Keep the teacher's pick order; the first section is the primary one.
    const matchingClasses = publishForm.sectionIds
      .map((id) => publishableClasses.find((item) => item.id === id))
      .filter((item) => item && item.grade_level === publishForm.gradeLevel);
    if (!matchingClasses.length) {
      errors.section = "Select at least one section you are authorized to manage.";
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

    const sectionCount = matchingClasses.length;
    if (
      !window.confirm(
        `Publish this quiz to ${sectionCount} section${sectionCount === 1 ? "" : "s"}: ${matchingClasses
          .map((item) => item.section)
          .join(", ")}?`,
      )
    ) {
      return;
    }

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
            target_class_ids: matchingClasses.map((item) => item.id),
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

  const handleUnpublish = async (publishedQuiz) => {
    if (
      !user ||
      unpublishSubmissionLock.current ||
      deleteSubmissionLock.current
    ) {
      return;
    }

    const title = publishedQuiz.published_title || publishedQuiz.title;
    if (
      !window.confirm(
        `Unpublish "${title}"? Students will no longer be able to access it.`,
      )
    ) {
      return;
    }

    unpublishSubmissionLock.current = true;
    setUnpublishingQuizId(publishedQuiz.id);
    setUnpublishError("");
    setUnpublishSuccess("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(publishedQuiz.id)}/unpublish`,
        { method: "POST" },
      );
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        setUnpublishError(
          typeof payload?.detail === "string"
            ? payload.detail
            : "Unable to unpublish this quiz. Please try again.",
        );
        return;
      }

      setUnpublishSuccess(`"${title}" was unpublished.`);
      if (draft?.id === publishedQuiz.id) setDraft(payload);
      await Promise.all([loadQuizDrafts(user), loadPublishedQuizzes(user)]);
    } catch (error) {
      console.error("Unpublish quiz request failed:", error);
      setUnpublishError(
        "The unpublish request could not be completed. Check your connection and try again.",
      );
    } finally {
      unpublishSubmissionLock.current = false;
      setUnpublishingQuizId("");
    }
  };

  const handleHostRealtimeQuiz = async (savedDraft) => {
    if (!user || hostingQuizId) return;
    setHostingQuizId(savedDraft.id);
    setHostingError("");
    try {
      const recoverResponse = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(savedDraft.id)}/realtime-sessions/current`,
      );
      if (recoverResponse.ok) {
        const session = await recoverResponse.json();
        if (!session?.session_id || !["waiting", "active", "paused"].includes(session.status)) {
          throw new Error("The server returned an invalid recoverable Realtime session.");
        }
        setRealtimeHostSession(session);
        return;
      }
      if (recoverResponse.status !== 404) {
        let detail = "Unable to recover the existing live quiz session.";
        try {
          const errorData = await recoverResponse.json();
          if (typeof errorData.detail === "string") detail = errorData.detail;
        } catch {
          // Keep the safe message when the server does not return JSON.
        }
        setHostingError(detail);
        return;
      }

      const createResponse = await authenticatedFetch(
        user,
        `/api/quizzes/${encodeURIComponent(savedDraft.id)}/realtime-sessions`,
        { method: "POST" },
      );
      if (!createResponse.ok) {
        let detail = "Unable to create the live quiz room.";
        try {
          const errorData = await createResponse.json();
          if (typeof errorData.detail === "string") detail = errorData.detail;
        } catch {
          // Keep the safe message when the server does not return JSON.
        }
        setHostingError(detail);
        return;
      }
      const session = await createResponse.json();
      if (!session?.session_id || !session?.room_code) {
        throw new Error("The server returned an invalid realtime session.");
      }
      setRealtimeHostSession(session);
    } catch (error) {
      console.error("Could not create realtime quiz room:", error);
      setHostingError(error.message || "Unable to create the live quiz room.");
    } finally {
      setHostingQuizId("");
    }
  };

  const loadRealtimeHistory = async (record) => {
    setHistoryError("");
    try {
      const response = await authenticatedFetch(user, `/api/quizzes/${encodeURIComponent(record.id)}/realtime-sessions`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Unable to load Realtime session history.");
      setRealtimeHistory((current) => ({ ...current, [record.id]: data }));
    } catch (error) {
      setHistoryError(error.message || "Unable to load Realtime session history.");
    }
  };

  if (authState === "checking") {
    return showCheckingSpinner ? <Spinner label="Verifying teacher access..." /> : null;
  }

  if (authState !== "authorized") {
    const message = {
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
  const generationQuestionCounts = getGenerationQuestionCounts(
    questionCounts,
    deliveryMode,
  );
  const requestedQuestionCount = Object.values(generationQuestionCounts).reduce(
    (total, count) => total + count,
    0,
  );
  const subjectOptions = teacherClasses
    .flatMap((schoolClass) => schoolClass.assigned_subjects || [])
    .filter(
      (subject, index, subjects) =>
        subject?.id && subjects.findIndex((item) => item?.id === subject.id) === index,
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const subjectLessons = lessons.filter((lesson) => lesson.subject_id === subjectId);
  const sourceLessons = selectedLesson
    ? subjectLessons.filter((lesson) =>
        lessonIsAssignedToClass(lesson, selectedLesson.class_id),
      )
    : [];
  const sourceModules = selectedLesson
    ? modules.filter(
        (module) =>
          module.id === selectedLesson.module_id &&
          module.subject_id === subjectId &&
          lessonIsAssignedToClass(module, selectedLesson.class_id),
      )
    : [];
  const selectedModuleLessons = sourceLessons.filter(
    (lesson) => lesson.module_id === sourceModuleId,
  );
  const selectedLessonModuleCount = sourceLessons.filter(
    (lesson) => lesson.module_id === selectedLesson?.module_id,
  ).length;
  const canUseSelectedModule =
    sourceModules.length > 0 &&
    selectedLessonModuleCount > 0 &&
    selectedLessonModuleCount <= MAX_SOURCE_LESSONS;
  const generationSourceLessons =
    sourceMode === "module" &&
    draft?.source_module_id === sourceModuleId &&
    Array.isArray(draft.source_lesson_ids) &&
    draft.source_lesson_ids.length > 0
      ? draft.source_lesson_ids
          .map((sourceId) => lessons.find((lesson) => lesson.id === sourceId))
          .filter(Boolean)
      : sourceMode === "module" && selectedModuleLessons.length > 0
        ? selectedModuleLessons
      : sourceMode === "multiple"
        ? sourceLessonIds
            .map((sourceId) => lessons.find((lesson) => lesson.id === sourceId))
            .filter(Boolean)
        : selectedLesson
          ? [selectedLesson]
          : [];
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
  const sectionOptions = publishableClasses
    .filter((item) => item.grade_level === publishForm.gradeLevel)
    .map((item) => ({ id: item.id, label: `Section ${item.section}` }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const allQuizRecords = [...quizDrafts, ...publishedQuizzes].sort((left, right) => {
    const leftDate = new Date(left.updated_at || left.created_at || "").getTime();
    const rightDate = new Date(right.updated_at || right.created_at || "").getTime();
    return (Number.isNaN(rightDate) ? 0 : rightDate) -
        (Number.isNaN(leftDate) ? 0 : leftDate);
  });
  const searchTerm = recordSearch.trim().toLowerCase();
  const filteredQuizRecords = allQuizRecords.filter((record) => {
    const title = record.status === "published"
        ? record.published_title || record.title
        : record.title;
    return (
        (!searchTerm || title.toLowerCase().includes(searchTerm)) &&
        (!recordSubjectId || record.subject_id === recordSubjectId) &&
        (recordStatus === "all" || record.status === recordStatus)
    );
  });
  const totalRecordPages = Math.ceil(filteredQuizRecords.length / QUIZ_RECORDS_PAGE_SIZE);
  const currentRecordsPage = Math.max(
    1,
    Math.min(recordsPage, Math.max(1, totalRecordPages)),
  );
  const recordStartIndex = (currentRecordsPage - 1) * QUIZ_RECORDS_PAGE_SIZE;
  const pageQuizRecords = filteredQuizRecords.slice(
    recordStartIndex,
    recordStartIndex + QUIZ_RECORDS_PAGE_SIZE,
  );
  const visiblePageStart = Math.max(
    1,
    Math.min(currentRecordsPage - 2, totalRecordPages - 4),
  );
  const visiblePageEnd = Math.min(totalRecordPages, visiblePageStart + 4);
  const visiblePageNumbers = Array.from(
    { length: Math.max(0, visiblePageEnd - visiblePageStart + 1) },
    (_, index) => visiblePageStart + index,
  );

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

  if (realtimeHostSession) {
    return (
      <PortalLayout
        role="teacher"
        pageClassName="page-teacher-quizzes"
        title="Realtime Quiz Host"
        description="Host and manage your live quiz session."
      >
        <TeacherRealtimeHost
          user={user}
          initialSession={realtimeHostSession}
          onClose={() => {
            setRealtimeHostSession(null);
            loadQuizDrafts(user);
          }}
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
      <div className="quiz-workspace-layout">
        <section className="quiz-workspace-main" aria-label="Quiz workspace">
          <div className="quiz-workspace-topbar">
            <nav className="quiz-phase-navigation" aria-label="Quiz creation phases">
              {WORKFLOW_PHASES.map(([number, label], index) => {
                const targetPhase = index + 1;
                const disabled =
                  (targetPhase === 2 && !draft) ||
                  (targetPhase === 1 && draft?.status === "published");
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
          </div>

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
            <fieldset className="quiz-delivery-mode">
              <legend>How will students take this quiz?</legend>
              <label className={deliveryMode === "assignment" ? "selected" : ""}>
                <input
                  type="radio"
                  name="delivery-mode"
                  value="assignment"
                  checked={deliveryMode === "assignment"}
                  onChange={() => setDeliveryMode("assignment")}
                />
                <span>
                  <strong>Assignment</strong>
                  <small>Students complete it independently during an assigned period.</small>
                </span>
              </label>
              <label className={deliveryMode === "realtime" ? "selected" : ""}>
                <input
                  type="radio"
                  name="delivery-mode"
                  value="realtime"
                  checked={deliveryMode === "realtime"}
                  disabled={assessmentKind === "module_checkpoint"}
                  onChange={() => setDeliveryMode("realtime")}
                />
                <span>
                  <strong>Realtime</strong>
                  <small>Host a live quiz session students join with a room code.</small>
                </span>
              </label>
            </fieldset>
            <label className="quiz-edit-field">
              Assessment type
              <select
                aria-label="Assessment type"
                value={assessmentKind}
                disabled={Boolean(draft?.id)}
                onChange={(event) => {
                  const nextKind = event.target.value;
                  setAssessmentKind(nextKind);
                  if (nextKind === "module_checkpoint") {
                    setDeliveryMode("assignment");
                    setSourceMode("module");
                    setSourceModuleId(selectedLesson?.module_id || "");
                    setQuestionCounts(getObjectiveQuestionCounts(questionCounts));
                  }
                }}
              >
                <option value="official">Official teacher quiz</option>
                <option value="module_checkpoint">Module checkpoint</option>
              </select>
              {assessmentKind === "module_checkpoint" && (
                <span className="quiz-help-text">
                  Students can access this checkpoint only after you publish it. It is
                  formative and excluded from the official gradebook.
                </span>
              )}
            </label>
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
            <details className="quiz-setup-secondary">
              <summary>Description and student instructions</summary>
              <div className="quiz-setup-secondary-fields">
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
              </div>
            </details>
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
                    setSourceMode("lesson");
                    setSourceLessonIds([]);
                    setSourceModuleId("");
                    setQuestionCounts(getAutomaticQuestionCounts(null));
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
                    setSourceMode("lesson");
                    setSourceLessonIds(event.target.value ? [event.target.value] : []);
                    setSourceModuleId("");
                    const automaticCounts = getAutomaticQuestionCounts(selected ?? null);
                    setQuestionCounts(
                      assessmentKind === "module_checkpoint"
                        ? getObjectiveQuestionCounts(automaticCounts)
                        : automaticCounts,
                    );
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
            {deliveryMode === "assignment" ? (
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
                <label className="quiz-edit-field">
                  Maximum attempts
                  <input
                    aria-label="Maximum attempts"
                    type="number"
                    min="1"
                    max="5"
                    value={maxAttempts}
                    aria-invalid={Boolean(fieldErrors.maxAttempts)}
                    onChange={(event) => setMaxAttempts(event.target.value)}
                  />
                  {fieldErrors.maxAttempts && <span className="quiz-field-error" role="alert">{fieldErrors.maxAttempts}</span>}
                </label>
              </div>
            ) : (
              <div className="quiz-realtime-settings">
                <div className="quiz-count-fields">
                  <label className="quiz-edit-field">
                    Seconds per question
                    <input
                      aria-label="Question timer"
                      type="number"
                      min="5"
                      max="300"
                      value={questionTimerSeconds}
                      aria-invalid={Boolean(fieldErrors.questionTimer)}
                      onChange={(event) => setQuestionTimerSeconds(event.target.value)}
                    />
                    {fieldErrors.questionTimer && <span className="quiz-field-error" role="alert">{fieldErrors.questionTimer}</span>}
                  </label>
                  <label className="quiz-edit-field">
                    Maximum participants (optional)
                    <input
                      aria-label="Maximum participants"
                      type="number"
                      min="1"
                      value={maxParticipants}
                      aria-invalid={Boolean(fieldErrors.maxParticipants)}
                      onChange={(event) => setMaxParticipants(event.target.value)}
                    />
                    {fieldErrors.maxParticipants && <span className="quiz-field-error" role="alert">{fieldErrors.maxParticipants}</span>}
                  </label>
                </div>
                <div className="quiz-realtime-toggles">
                  <label><input type="checkbox" checked={randomizeQuestions} onChange={(event) => setRandomizeQuestions(event.target.checked)} /> Randomize question order</label>
                  <label><input type="checkbox" checked={randomizeAnswers} onChange={(event) => setRandomizeAnswers(event.target.checked)} /> Randomize answer choices</label>
                  <label><input type="checkbox" checked={displayLeaderboard} onChange={(event) => setDisplayLeaderboard(event.target.checked)} /> Show leaderboard to students</label>
                  <label><input type="checkbox" checked={showCorrectAnswers} onChange={(event) => setShowCorrectAnswers(event.target.checked)} /> Reveal correct answers after each question</label>
                  <label><input type="checkbox" checked={allowLateJoining} onChange={(event) => setAllowLateJoining(event.target.checked)} /> Allow students to join after start</label>
                  <label><input type="checkbox" checked={autoAdvance} onChange={(event) => setAutoAdvance(event.target.checked)} /> Automatically advance when timer expires</label>
                </div>
                <p className="quiz-help-text">
                  Realtime quizzes use multiple-choice, true/false, and identification questions. Essay questions are not supported.
                </p>
              </div>
            )}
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
            <h2 id="quiz-maker-title">
              {draft?.status === "published"
                ? draft.published_title || draft.title
                : draft?.title || "Quiz maker"}
            </h2>
            {draft && (
              <div className="quiz-toolbar-meta" role="group" aria-label="Quiz information">
                <span>
                  <strong>{draft.questions.length}</strong>{" "}
                  {draft.questions.length === 1 ? "Question" : "Questions"}
                </span>
                <span>
                  <strong>{getTotalQuestionPoints(draft.questions)}</strong> points
                </span>
                <span>Time: {draft.time_limit_minutes ? `${draft.time_limit_minutes} min` : "No limit"}</span>
                <span>Passing: {draft.passing_score_percentage ?? 70}%</span>
              </div>
            )}
          </div>
          <section className="quiz-generation-options" aria-labelledby="quiz-generation-heading">
            <form
              id="quiz-generation-form"
              className="quiz-generator-form quiz-generation-controls"
              onSubmit={handleGenerate}
              noValidate
            >
              <div className="quiz-generation-heading">
                <h3 id="quiz-generation-heading">Generation settings</h3>
                <span className="quiz-generation-always-visible">Always visible</span>
                <span className="quiz-generation-total" aria-live="polite">
                  {requestedQuestionCount} requested
                </span>
                <button
                  className="primary-button quiz-toolbar-generate quiz-icon-button"
                  type="submit"
                  aria-label="Generate Questions"
                  aria-busy={isGenerating}
                  title={isGenerating ? "Generating questions" : "Generate questions"}
                  disabled={
                    isGenerating ||
                    !draft ||
                    draft.status !== "draft" ||
                    lessonsLoading ||
                    !selectedLesson
                  }
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />
                    <path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z" />
                  </svg>
                  <span className="visually-hidden">Generate Questions</span>
                </button>
              </div>
              <div className="quiz-generation-inputs">
                <label className="quiz-edit-field">
                  Difficulty
                  <select
                    aria-label="Difficulty"
                    value={difficulty}
                    disabled={draft?.status !== "draft"}
                    onChange={(event) => setDifficulty(event.target.value)}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </label>
                <label className="quiz-edit-field">
                  Optional AI focus instructions
                  <textarea
                    aria-label="Optional focus instructions"
                    rows="1"
                    maxLength="2000"
                    value={instructions}
                    disabled={draft?.status !== "draft"}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder="Emphasize key terms introduced in this lesson."
                  />
                </label>
              </div>
              {draft?.status === "draft" && !isStudentPreview && (
                <>
                  {modulesError && (
                    <p className="quiz-form-message error" role="alert">
                      {modulesError}{" "}
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => loadModules(user)}
                      >
                        Retry
                      </button>
                    </p>
                  )}
                  <fieldset className="quiz-source-mode" aria-label="AI source material">
                    <legend>AI source material</legend>
                    <label>
                      <input
                        type="radio"
                        name="quiz-source-mode"
                        value="lesson"
                        checked={sourceMode === "lesson"}
                        disabled={
                          draft?.status !== "draft" ||
                          isGenerating ||
                          draft?.assessment_kind === "module_checkpoint"
                        }
                        onChange={() => {
                          setSourceMode("lesson");
                          setSourceLessonIds(lessonId ? [lessonId] : []);
                          setSourceModuleId("");
                        }}
                      />
                      <span>This lesson only</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="quiz-source-mode"
                        value="multiple"
                        checked={sourceMode === "multiple"}
                        disabled={
                          draft?.status !== "draft" ||
                          isGenerating ||
                          !selectedLesson ||
                          draft?.assessment_kind === "module_checkpoint"
                        }
                        onChange={() => {
                          setSourceMode("multiple");
                          setSourceLessonIds(lessonId ? [lessonId] : []);
                          setSourceModuleId("");
                        }}
                      />
                      <span>This lesson plus selected lessons</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="quiz-source-mode"
                        value="module"
                        checked={sourceMode === "module"}
                        disabled={
                          draft?.status !== "draft" ||
                          isGenerating ||
                          !selectedLesson ||
                          !canUseSelectedModule
                        }
                        onChange={() => {
                          setSourceMode("module");
                          setSourceLessonIds(lessonId ? [lessonId] : []);
                          setSourceModuleId(
                            sourceModules.some(
                              (module) => module.id === selectedLesson?.module_id,
                            )
                              ? selectedLesson.module_id
                              : "",
                          );
                        }}
                      />
                      <span>All lessons in a module</span>
                    </label>
                    {selectedLesson && sourceModules.length === 0 && (
                      <p className="quiz-help-text">
                        To use a module, select a lesson that belongs to one.
                      </p>
                    )}
                    {selectedLesson &&
                      selectedLessonModuleCount > MAX_SOURCE_LESSONS && (
                        <p className="quiz-field-error" role="alert">
                          This module has more than {MAX_SOURCE_LESSONS} lessons for this
                          class. Select individual lessons instead.
                        </p>
                      )}
                </fieldset>
                {sourceMode === "multiple" && (
                  <fieldset
                    className="quiz-source-lesson-list"
                    aria-label="Additional source lessons"
                  >
                    <legend>
                      Select lessons ({sourceLessonIds.length}/{MAX_SOURCE_LESSONS})
                    </legend>
                    {selectedLesson && (
                      <p className="quiz-help-text">
                        Included: {selectedLesson.title} (the quiz's class and subject context).
                      </p>
                    )}
                    {sourceLessons
                      .filter((lesson) => lesson.id !== lessonId)
                      .map((lesson) => {
                        const checked = sourceLessonIds.includes(lesson.id);
                        return (
                          <label key={lesson.id}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={
                                draft?.status !== "draft" ||
                                isGenerating ||
                                (!checked && sourceLessonIds.length >= MAX_SOURCE_LESSONS)
                              }
                              onChange={(event) => {
                                setSourceLessonIds((current) =>
                                  event.target.checked
                                    ? [...current, lesson.id]
                                    : current.filter((id) => id !== lesson.id),
                                );
                              }}
                            />
                            <span>
                              {lesson.title}
                              {lesson.topic ? ` — ${lesson.topic}` : ""}
                            </span>
                          </label>
                        );
                      })}
                    {sourceLessons.length <= 1 && (
                      <p className="quiz-help-text">
                        No other lessons are assigned to this class and subject.
                      </p>
                    )}
                    <p className="quiz-help-text">
                      Choose up to {MAX_SOURCE_LESSONS} total lessons. Source lessons are saved
                      with the draft.
                    </p>
                  </fieldset>
                )}
                {sourceMode === "module" && (
                  <div className="quiz-source-module">
                    <label className="quiz-edit-field">
                      Module
                      <select
                        aria-label="Source module"
                        value={sourceModuleId}
                        disabled={
                          draft?.status !== "draft" ||
                          isGenerating ||
                          modulesLoading ||
                          !canUseSelectedModule
                        }
                        onChange={(event) => {
                          setSourceModuleId(event.target.value);
                        }}
                      >
                        <option value="">
                          {modulesLoading ? "Loading modules..." : "Select a module"}
                        </option>
                        {sourceModules.map((module) => (
                          <option key={module.id} value={module.id}>
                            {module.title} ({selectedLessonModuleCount} lessons)
                          </option>
                        ))}
                      </select>
                    </label>
                    {sourceModuleId && (
                      <p className="quiz-help-text" role="status">
                        AI will read all {selectedModuleLessons.length} lesson(s) in this module
                        assigned to the selected class. The source list is saved with the draft.
                      </p>
                    )}
                    <p className="quiz-help-text">
                      Modules with more than {MAX_SOURCE_LESSONS} lessons for this class must
                      be split across quiz generations.
                    </p>
                  </div>
                )}
                {selectedLesson && generationSourceLessons.length > 0 && (
                  <section className="quiz-source-overview" aria-label="Source overview">
                    <h4>What the AI will read</h4>
                    <p>
                      <strong>Grade level:</strong>{" "}
                      {selectedLessonClass
                        ? `${selectedLessonClass.grade_level} — Section ${selectedLessonClass.section}`
                        : "Unknown"}
                    </p>
                    <ul className="quiz-source-overview-lessons">
                      {generationSourceLessons.map((lesson) => (
                        <li key={lesson.id}>
                          <strong>{lesson.title}</strong>
                          {lesson.topic ? ` — ${lesson.topic}` : ""}
                          {lesson.learning_objectives?.length > 0 ? (
                            <ul aria-label={`Learning objectives for ${lesson.title}`}>
                              {lesson.learning_objectives.map((objective, index) => (
                                <li key={`${lesson.id}-objective-${index}`}>{objective}</li>
                              ))}
                            </ul>
                          ) : (
                            <p className="quiz-help-text">No learning objectives set for this lesson.</p>
                          )}
                        </li>
                      ))}
                    </ul>
                    {generationSourceLessons.some((lesson) => !lesson.learning_objectives?.length) && (
                      <p className="quiz-help-text">
                        Learning objectives guide which topics the questions cover. Add them in
                        Lessons → Edit lesson. Questions are still based only on the lesson text.
                      </p>
                    )}
                  </section>
                )}
                </>
              )}
              <fieldset
                className="quiz-count-fields quiz-generation-question-counts"
                aria-label="Question counts"
              >
                <legend>Question mix</legend>
                {QUESTION_TYPES.map(([type, label]) => (
                  <label className="quiz-edit-field" key={type}>
                    {label} count
                    <input
                      aria-label={`${label} count`}
                      type="number"
                      min="0"
                      max="50"
                      step="1"
                      value={generationQuestionCounts[type]}
                      disabled={
                        draft?.status !== "draft" ||
                        isGenerating ||
                        (deliveryMode === "realtime" && type === "essay") ||
                        (draft?.assessment_kind === "module_checkpoint" && type === "essay")
                      }
                      onChange={(event) => {
                        const nextCounts = getGenerationQuestionCounts(
                          questionCounts,
                          deliveryMode,
                        );
                        setQuestionCounts({
                          ...nextCounts,
                          [type]: Number(event.target.value),
                        });
                      }}
                    />
                  </label>
                ))}
                <p className="quiz-help-text">
                  Choose the number of questions for each format. The total must be between 1 and 50.
                  {draft?.assessment_kind === "module_checkpoint"
                    ? " Module checkpoints use objective questions only."
                    : ""}
                  {deliveryMode === "realtime"
                    ? " Essay questions are converted to multiple-choice for Realtime quizzes."
                    : ""}
                </p>
              </fieldset>
              {formError && <p className="quiz-form-message error" role="alert">{formError}</p>}
            </form>
          </section>
          <div className="quiz-maker-scroll">
            {isGenerating && <p className="quiz-loading-message" role="status">Generating and validating questions with AI...</p>}

            {draft && (
              <>
                <DraftReview
                  mode="maker"
                  draft={draft}
                  lesson={selectedLesson}
                  sourceLessons={generationSourceLessons}
                  setDraft={setDraft}
                  user={user}
                  onSaved={() => loadQuizDrafts(user)}
                  reviewNoticeDismissed={dismissedReviewNoticeDraftId === draft.id}
                  onDismissReviewNotice={() => setDismissedReviewNoticeDraftId(draft.id)}
                  onPreviewModeChange={setIsStudentPreview}
                  activeQuestionIndex={activeQuestionIndex}
                  setActiveQuestionIndex={setActiveQuestionIndex}
                  onAddQuestion={handleAddQuestion}
                  onDeleteQuestion={handleDeleteQuestion}
                />
              </>
            )}
          </div>
          {draft && (
            <div className="quiz-phase-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={returnToSetup}
                disabled={draft.status === "published"}
              >
                Back to setup
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => setPhase(3)}
                disabled={!draft.questions.length}
              >
                Continue to Quiz Records
              </button>
            </div>
          )}
        </section>
      )}

      {phase === 3 && (
        <section className="quiz-records-page" aria-labelledby="quiz-records-title">
          <header className="quiz-records-heading">
            <div>
              <h2 id="quiz-records-title">Quiz Records</h2>
              <p>Search, open, publish, and manage your quizzes.</p>
            </div>
            <span>{allQuizRecords.length} records</span>
          </header>

          <div className="quiz-records-toolbar">
            <label className="quiz-edit-field quiz-records-search">
              Search quizzes
              <input
                type="search"
                aria-label="Search quizzes by title"
                placeholder="Search by title..."
                value={recordSearch}
                onChange={(event) => {
                  setRecordSearch(event.target.value);
                  setRecordsPage(1);
                }}
              />
            </label>
            <label className="quiz-edit-field">
              Subject
              <select
                aria-label="Filter quizzes by subject"
                value={recordSubjectId}
                onChange={(event) => {
                  setRecordSubjectId(event.target.value);
                  setRecordsPage(1);
                }}
              >
                <option value="">All subjects</option>
                {subjectOptions.map((subject) => (
                  <option value={subject.id} key={subject.id}>{subject.name}</option>
                ))}
              </select>
            </label>
            <label className="quiz-edit-field">
              Status
              <select
                aria-label="Filter quizzes by status"
                value={recordStatus}
                onChange={(event) => {
                  setRecordStatus(event.target.value);
                  setRecordsPage(1);
                }}
              >
                <option value="all">All statuses</option>
                <option value="draft">Draft</option>
                <option value="published">Published</option>
              </select>
            </label>
            <button
              type="button"
              className="secondary-button quiz-records-clear"
              disabled={!recordSearch && !recordSubjectId && recordStatus === "all"}
              onClick={() => {
                setRecordSearch("");
                setRecordSubjectId("");
                setRecordStatus("all");
                setRecordsPage(1);
              }}
            >
              Clear filters
            </button>
          </div>

          {publishSuccess && (
            <p className="quiz-form-message success" role="status">{publishSuccess}</p>
          )}
          {deleteDraftSuccess && (
            <p className="quiz-form-message success" role="status">{deleteDraftSuccess}</p>
          )}
          {deleteDraftError && (
            <p className="quiz-form-message error" role="alert">{deleteDraftError}</p>
          )}
          {unpublishSuccess && (
            <p className="quiz-form-message success" role="status">{unpublishSuccess}</p>
          )}
          {unpublishError && (
            <p className="quiz-form-message error" role="alert">{unpublishError}</p>
          )}
          {hostingError && (
            <p className="quiz-form-message error" role="alert">{hostingError}</p>
          )}
          {quizDraftsError && (
            <div className="quiz-form-message error" role="alert">
              {quizDraftsError}
              <button type="button" className="secondary-button" onClick={() => loadQuizDrafts(user)}>
                Retry drafts
              </button>
            </div>
          )}
          {publishedQuizzesError && (
            <div className="quiz-form-message error" role="alert">
              {publishedQuizzesError}
              <button type="button" className="secondary-button" onClick={() => loadPublishedQuizzes(user)}>
                Retry published quizzes
              </button>
            </div>
          )}
          {teacherClassesError && (
            <p className="quiz-form-message error" role="alert">
              Subject and class details may be unavailable.
              <button type="button" className="secondary-button" onClick={() => loadTeacherClasses(user)}>
                Retry assignments
              </button>
            </p>
          )}

          <div className="quiz-records-table-frame">
            {quizDraftsLoading || publishedQuizzesLoading ? (
              <Spinner inline label="Loading quiz records..." />
            ) : filteredQuizRecords.length === 0 ? (
              <p className="quiz-empty-message" role="status">
                {allQuizRecords.length === 0
                  ? "You have no quiz records yet."
                  : "No quiz records match these filters."}
              </p>
            ) : (
              <table className="quiz-records-table">
                <thead>
                  <tr>
                    <th scope="col">Quiz</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Assignment</th>
                    <th scope="col">Updated</th>
                    <th scope="col">Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pageQuizRecords.map((record) => {
                    const isPublished = record.status === "published";
                    const title = isPublished
                      ? record.published_title || record.title
                      : record.title;
                    const description = isPublished
                      ? record.published_description ?? record.description
                      : record.description;
                    const targetClassId = isPublished
                      ? record.target_class_id
                      : record.class_id;
                    const assignedClass = teacherClasses.find(
                      (schoolClass) => schoolClass.id === targetClassId,
                    );
                    const gradeLevel = isPublished
                      ? record.published_grade_level || assignedClass?.grade_level
                      : assignedClass?.grade_level;
                    const publishedSections = isPublished && record.target_class_ids?.length
                      ? record.target_class_ids
                          .map(
                            (id) =>
                              teacherClasses.find((schoolClass) => schoolClass.id === id)
                                ?.section,
                          )
                          .filter(Boolean)
                      : [];
                    const section = publishedSections.length > 1
                      ? publishedSections.join(", ")
                      : isPublished
                        ? record.published_section || assignedClass?.section
                        : assignedClass?.section;
                    const subjectName = subjectOptions.find(
                      (subject) => subject.id === record.subject_id,
                    )?.name;
                    return (
                      <React.Fragment key={record.id}>
                      <tr>
                        <td data-label="Quiz">
                          <strong>{title}</strong>
                          {record.assessment_kind === "lesson_practice" && (
                            <small>Test Your Skills · Formative practice</small>
                          )}
                          {record.assessment_kind === "module_checkpoint" && (
                            <small>Module checkpoint · Version {record.formative_version}</small>
                          )}
                          {description && <small>{description}</small>}
                        </td>
                        <td data-label="Subject">{subjectName || "—"}</td>
                        <td data-label="Assignment">
                          {gradeLevel
                            ? `${gradeLevel}${
                                section
                                  ? ` · Section${publishedSections.length > 1 ? "s" : ""} ${section}`
                                  : ""
                              }`
                            : "—"}
                        </td>
                        <td data-label="Updated">
                          {formatDraftDate(record.updated_at || record.created_at)}
                        </td>
                        <td data-label="Status">
                          <span className={`quiz-record-status status-${record.status}`}>
                            {isPublished ? "Published" : "Draft"}
                          </span>
                          {isPublished && record.availability_status && (
                            <small className="quiz-record-availability">
                              {record.availability_status}
                            </small>
                          )}
                        </td>
                        <td data-label="Actions" className="quiz-record-row-actions">
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={Boolean(deletingDraftId)}
                            onClick={() => openSavedDraft(record)}
                          >
                            Open
                          </button>
                          {isPublished ? (
                            <>
                              <button
                                type="button"
                                className="secondary-button"
                                onClick={() => setSelectedPublishedQuiz(record)}
                              >
                                View Results
                              </button>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={Boolean(unpublishingQuizId)}
                                onClick={() => handleUnpublish(record)}
                              >
                                Unpublish
                              </button>
                              <button
                                type="button"
                                className="quiz-record-remove"
                                aria-label={`Remove ${title} (published quizzes cannot be removed)`}
                                title="Published quizzes cannot be removed"
                                disabled
                              >
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="m4 4 8 8m0-8-8 8" />
                                </svg>
                              </button>
                            </>
                          ) : record.delivery_mode === "realtime" ? (
                            <>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={Boolean(hostingQuizId) || !record.questions?.length}
                                onClick={() => handleHostRealtimeQuiz(record)}
                              >
                                {hostingQuizId === record.id ? "Creating room..." : "Host live quiz"}
                              </button>
                              <button type="button" className="secondary-button" onClick={() => loadRealtimeHistory(record)}>
                                Session history
                              </button>
                              <button
                                type="button"
                                className="quiz-record-remove"
                                aria-label={`Remove quiz ${title}`}
                                title="Remove quiz"
                                disabled={Boolean(deletingDraftId)}
                                onClick={() => handleDeleteDraft(record)}
                              >
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="m4 4 8 8m0-8-8 8" />
                                </svg>
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={Boolean(deletingDraftId)}
                                onClick={() => openPublishForm(record)}
                              >
                                Publish Quiz
                              </button>
                              <button
                                type="button"
                                className="quiz-record-remove"
                                aria-label={`Remove quiz ${title}`}
                                title="Remove quiz"
                                disabled={Boolean(deletingDraftId)}
                                onClick={() => handleDeleteDraft(record)}
                              >
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="m4 4 8 8m0-8-8 8" />
                                </svg>
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    {record.delivery_mode === "realtime" && realtimeHistory[record.id] && (
                      <tr key={`${record.id}-realtime-history`}>
                        <td colSpan="6">
                          {historyError && <p className="quiz-form-message error" role="alert">{historyError}</p>}
                          <strong>Completed Realtime sessions</strong>
                          {realtimeHistory[record.id].length ? <ul>{realtimeHistory[record.id].map((item) => <li key={item.session_id}>
                            {item.title} · {item.status} · {item.participant_count} participants · {formatDraftDate(item.completed_at)}{" "}
                            <button type="button" className="secondary-button" onClick={() => setRealtimeHostSession({ session_id: item.session_id, quiz_id: item.quiz_id, title: item.title, status: item.status, participant_count: item.participant_count })}>View results</button>
                          </li>)}</ul> : <p>No completed Realtime sessions.</p>}
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <footer className="quiz-records-pagination">
            <span>
              Showing {filteredQuizRecords.length ? recordStartIndex + 1 : 0}–
              {Math.min(recordStartIndex + QUIZ_RECORDS_PAGE_SIZE, filteredQuizRecords.length)} of{" "}
              {filteredQuizRecords.length} records
            </span>
            <nav aria-label="Quiz records pagination">
              <button
                type="button"
                className="secondary-button"
                aria-label="Previous page"
                title="Previous page"
                disabled={currentRecordsPage <= 1 || totalRecordPages === 0}
                onClick={() => setRecordsPage(currentRecordsPage - 1)}
              >
                Previous
              </button>
              {visiblePageNumbers.length > 0 ? visiblePageNumbers.map((pageNumber) => (
                <button
                  type="button"
                  key={pageNumber}
                  className={pageNumber === currentRecordsPage ? "active" : ""}
                  aria-label={`Page ${pageNumber}`}
                  aria-current={pageNumber === currentRecordsPage ? "page" : undefined}
                  onClick={() => setRecordsPage(pageNumber)}
                >
                  {pageNumber}
                </button>
              )) : (
                <button type="button" className="active" aria-current="page" disabled>
                  1
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                aria-label="Next page"
                title="Next page"
                disabled={currentRecordsPage >= totalRecordPages}
                onClick={() => setRecordsPage(currentRecordsPage + 1)}
              >
                Next
              </button>
            </nav>
          </footer>
        </section>
      )}
        </section>
      </div>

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
                        sectionIds: [],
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
              </div>
              <SectionPicker
                legend="Sections"
                options={sectionOptions}
                value={publishForm.sectionIds}
                disabled={!publishForm.gradeLevel}
                onChange={(next) =>
                  setPublishForm((current) => ({ ...current, sectionIds: next }))
                }
                error={publishErrors.section}
                emptyMessage={
                  publishForm.gradeLevel
                    ? "No sections are available for this grade."
                    : "Select a grade to see its sections."
                }
              />
              {teacherClassesLoading && (
                <Spinner inline label="Loading authorized classes..." />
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
