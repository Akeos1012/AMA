import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import LessonBlockEditor, {
  MAX_IMPORTED_TEXT_LENGTH,
} from "./lessons/LessonBlockEditor.jsx";
import LessonPreview from "./lessons/LessonPreview.jsx";
import SectionPicker from "./SectionPicker.jsx";
import {
  importedTextToBlocks,
  hasLessonText,
  lessonContentText,
  lessonWordCount,
  contentBlocksFromLesson,
  blockError,
} from "./lessons/lessonContent.js";
import "./Lessons.css";
import { UPLOAD_LIMIT_LABEL } from "../../services/activityHelpers.js";

const EMPTY_CONTENT_BLOCKS = [{ type: "paragraph", text: "" }];
const MAX_LEARNING_OBJECTIVES = 10;
const MAX_LEARNING_OBJECTIVE_LENGTH = 500;

function parseLearningObjectives(value) {
  return value
    .split(/\r?\n/)
    .map((objective) => objective.trim())
    .filter(Boolean);
}

function validateLessonForPublication(lesson, authorizedPairs) {
  if (!lesson.title?.trim()) return "Add a lesson title before publishing.";
  if (!lesson.topic?.trim()) return "Add a lesson topic before publishing.";
  if (
    !authorizedPairs.some(
      (pair) =>
        pair.class_id === lesson.class_id &&
        pair.subject_id === lesson.subject_id,
    )
  ) {
    return "This lesson no longer has an active class and subject assignment.";
  }
  if (!Array.isArray(lesson.content?.blocks) || !lesson.content.blocks.length) {
    return "Add at least one usable content block before publishing.";
  }
  const textBlocks = lesson.content.blocks.flatMap((block) =>
    block.type === "bullet_list" && Array.isArray(block.items)
      ? block.items
      : typeof block.text === "string"
        ? [block.text]
        : [],
  );
  if (!textBlocks.some((text) => /[\p{L}\p{N}]/u.test(text))) {
    return "Add at least one content block with usable lesson text before publishing.";
  }
  return "";
}

function classLabel(schoolClass) {
  const label = [...new Set([
    schoolClass.name,
    schoolClass.grade_level,
    schoolClass.section,
  ])]
    .filter(Boolean)
    .join(" · ");
  return label || schoolClass.id;
}

function authorizedTeachingPairs(classes) {
  return classes.flatMap((schoolClass) =>
    (schoolClass.assigned_subjects ?? []).map((subject) => ({
      class_id: schoolClass.id,
      class_label: classLabel(schoolClass),
      subject_id: subject.id,
      subject_label: subject.name || subject.code || subject.id,
      label: `${classLabel(schoolClass)} — ${subject.name || subject.code || subject.id}`,
    })),
  );
}

function subjectOptionsFromPairs(pairs) {
  const seen = new Map();
  pairs.forEach((pair) => {
    if (!seen.has(pair.subject_id)) {
      seen.set(pair.subject_id, { id: pair.subject_id, label: pair.subject_label });
    }
  });
  return [...seen.values()];
}

function sectionOptionsForSubject(classes, subjectId) {
  return classes
    .filter((schoolClass) =>
      (schoolClass.assigned_subjects ?? []).some((subject) => subject.id === subjectId),
    )
    .map((schoolClass) => ({ id: schoolClass.id, label: classLabel(schoolClass) }));
}

function sectionLabels(classes, classIds) {
  const labels = classIds.map((id) => {
    const schoolClass = classes.find((item) => item.id === id);
    return schoolClass ? classLabel(schoolClass) : id;
  });
  return labels.length ? labels.join(", ") : "";
}

function itemSections(item) {
  return item.class_ids?.length ? item.class_ids : item.class_id ? [item.class_id] : [];
}

async function responseError(response, fallback) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    return fallback;
  }

  if (typeof payload?.detail === "string" && payload.detail.trim()) {
    return payload.detail;
  }
  if (Array.isArray(payload?.detail)) {
    const messages = payload.detail
      .map((issue) => issue?.msg)
      .filter((message) => typeof message === "string" && message.trim());
    if (messages.length) return messages.join(" ");
  }
  return fallback;
}

function statusMessage(status) {
  if (status === 401 || status === 403) {
    return "Your teacher access could not be verified or this lesson is no longer available to you.";
  }
  if (status === 404) return "This lesson is no longer available.";
  if (status === 422) return "Some lesson details are invalid. Review the form and try again.";
  if (status === 413) {
    return `The file is too large. Imports must be less than ${UPLOAD_LIMIT_LABEL} for now.`;
  }
  return "The lesson request could not be completed. Please try again.";
}

export default function TeacherLessons() {
  const [authState, setAuthState] = useState("checking");
  const [showCheckingSpinner, setShowCheckingSpinner] = useState(true);
  const [user, setUser] = useState(null);
  const [lessons, setLessons] = useState([]);
  const [classes, setClasses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lessonsError, setLessonsError] = useState("");
  const [classesError, setClassesError] = useState("");
  const [actionError, setActionError] = useState("");
  const [formMode, setFormMode] = useState("");
  const [editingLessonId, setEditingLessonId] = useState("");
  const [initialFormValues, setInitialFormValues] = useState(null);
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("");
  const [learningObjectives, setLearningObjectives] = useState("");
  // Selected sections; the first one is the lesson's primary section.
  const [classIds, setClassIds] = useState([]);
  const classId = classIds[0] ?? "";
  const [subjectId, setSubjectId] = useState("");
  const [blocks, setBlocks] = useState(EMPTY_CONTENT_BLOCKS);
  const [formError, setFormError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [formSuccess, setFormSuccess] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingLessonId, setDeletingLessonId] = useState("");
  const [importFile, setImportFile] = useState(null);
  const [importSource, setImportSource] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [importPreview, setImportPreview] = useState("");
  const [importMessage, setImportMessage] = useState("");
  const [importedContentApplied, setImportedContentApplied] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [publishingLessonId, setPublishingLessonId] = useState("");
  const [moduleId, setModuleId] = useState("");
  const [modules, setModules] = useState([]);
  const [modulesError, setModulesError] = useState("");
  const [moduleFormMode, setModuleFormMode] = useState("");
  const [editingModuleId, setEditingModuleId] = useState("");
  const [moduleTitle, setModuleTitle] = useState("");
  const [moduleDescription, setModuleDescription] = useState("");
  const [moduleSubjectId, setModuleSubjectId] = useState("");
  const [moduleClassIds, setModuleClassIds] = useState([]);
  const [moduleFormError, setModuleFormError] = useState("");
  const [savingModule, setSavingModule] = useState(false);
  const [busyModuleId, setBusyModuleId] = useState("");
  const publicationInFlight = useRef(false);
  const teachingPairs = useMemo(() => authorizedTeachingPairs(classes), [classes]);
  const currentFormValues = {
    title,
    topic,
    learningObjectives,
    classIds,
    subjectId,
    moduleId,
    blocks,
  };
  const isFormDirty =
    Boolean(formMode) &&
    initialFormValues !== null &&
    (JSON.stringify(currentFormValues) !== initialFormValues ||
      Boolean(importPreview));

  const loadLessons = useCallback(async (activeUser) => {
    try {
      const response = await authenticatedFetch(activeUser, "/api/lessons");
      if (!response.ok) {
        setLessonsError(await responseError(response, statusMessage(response.status)));
        setLessons([]);
        return;
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The lesson response was not a list.");
      }
      setLessons(data);
      setLessonsError("");
    } catch (error) {
      console.error("Could not load teacher lessons:", error);
      setLessonsError("Unable to load your lessons right now. Please try again.");
      setLessons([]);
    }
  }, []);

  const loadClasses = useCallback(async (activeUser) => {
    try {
      const response = await authenticatedFetch(activeUser, "/api/teacher/classes");
      if (!response.ok) {
        setClassesError(await responseError(response, statusMessage(response.status)));
        setClasses([]);
        return;
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("The teacher class response was not a list.");
      }
      setClasses(data);
      setClassesError("");
    } catch (error) {
      console.error("Could not load teacher class assignments:", error);
      setClassesError("Unable to load your class and subject assignments right now.");
      setClasses([]);
    }
  }, []);

  const loadModules = useCallback(async (activeUser) => {
    try {
      const response = await authenticatedFetch(activeUser, "/api/modules");
      if (!response?.ok) {
        setModulesError(
          response
            ? await responseError(response, "Unable to load your modules right now.")
            : "Unable to load your modules right now.",
        );
        setModules([]);
        return;
      }
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error("The module response was not a list.");
      setModules(data);
      setModulesError("");
    } catch (error) {
      console.error("Could not load teacher modules:", error);
      setModulesError("Unable to load your modules right now.");
      setModules([]);
    }
  }, []);

  const refreshData = useCallback(
    async (activeUser) => {
      setLoading(true);
      setFormSuccess("");
      await Promise.all([
        loadLessons(activeUser),
        loadClasses(activeUser),
        loadModules(activeUser),
      ]);
      setLoading(false);
    },
    [loadClasses, loadLessons, loadModules],
  );

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setShowCheckingSpinner(false), 2000);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      async (currentUser) => {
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
          await refreshData(currentUser);
        } catch (error) {
          console.error("Teacher authentication check failed:", error);
          if (active) {
            setAuthState("error");
            setLoading(false);
          }
        }
      },
      (error) => {
        console.error("Teacher authentication check failed:", error);
        if (active) {
          setAuthState("error");
          setLoading(false);
        }
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refreshData]);

  const subjectOptions = subjectOptionsFromPairs(teachingPairs);
  const selectedModule = modules.find((module) => module.id === moduleId);
  const modulesForSelection = modules.filter((module) => module.subject_id === subjectId);
  const lessonSectionOptions = sectionOptionsForSubject(classes, subjectId).map((option) =>
    selectedModule && !itemSections(selectedModule).includes(option.id)
      ? { ...option, disabled: true, hint: "This section is not in the selected module." }
      : option,
  );

  const resetForm = () => {
    setFormMode("");
    setPreviewMode(false);
    setEditingLessonId("");
    setInitialFormValues(null);
    setTitle("");
    setTopic("");
    setLearningObjectives("");
    setClassIds([]);
    setSubjectId("");
    setModuleId("");
    setBlocks(EMPTY_CONTENT_BLOCKS);
    setFormError("");
    setFieldErrors({});
    setImportFile(null);
    setImportSource("");
    setImporting(false);
    setImportError("");
    setImportPreview("");
    setImportMessage("");
    setImportedContentApplied(false);
  };

  const closeForm = () => {
    if (
      isFormDirty &&
      !window.confirm("Discard your unsaved lesson changes?")
    ) {
      return;
    }
    resetForm();
  };

  const startCreate = (module = null) => {
    if (
      isFormDirty &&
      !window.confirm("Discard your unsaved lesson changes?")
    ) {
      return;
    }
    resetForm();
    setFormMode("create");
    setPreviewMode(false);
    const firstPair = teachingPairs[0];
    const nextSubjectId = module?.subject_id ?? firstPair?.subject_id ?? "";
    const nextClassIds = module
      ? itemSections(module)
      : firstPair
        ? [firstPair.class_id]
        : [];
    const newValues = {
      title: "",
      topic: "",
      learningObjectives: "",
      classIds: nextClassIds,
      subjectId: nextSubjectId,
      moduleId: module?.id ?? "",
      blocks: EMPTY_CONTENT_BLOCKS,
    };
    setInitialFormValues(JSON.stringify(newValues));
    setClassIds(nextClassIds);
    setSubjectId(nextSubjectId);
    setModuleId(module?.id ?? "");
  };

  const startEdit = (lesson, shouldPreview = false) => {
    if (
      isFormDirty &&
      !window.confirm("Discard your unsaved lesson changes?")
    ) {
      return false;
    }
    const editBlocks = contentBlocksFromLesson(lesson);
    const editClassIds = [
      lesson.class_id,
      ...itemSections(lesson).filter((id) => id !== lesson.class_id),
    ];
    setInitialFormValues(
      JSON.stringify({
        title: lesson.title,
        topic: lesson.topic,
        learningObjectives: (lesson.learning_objectives ?? []).join("\n"),
        classIds: editClassIds,
        subjectId: lesson.subject_id,
        moduleId: lesson.module_id ?? "",
        blocks: editBlocks,
      }),
    );
    setFormMode("edit");
    setPreviewMode(shouldPreview);
    setEditingLessonId(lesson.id);
    setTitle(lesson.title);
    setTopic(lesson.topic);
    setLearningObjectives((lesson.learning_objectives ?? []).join("\n"));
    setClassIds(editClassIds);
    setSubjectId(lesson.subject_id);
    setModuleId(lesson.module_id ?? "");
    setBlocks(editBlocks);
    setImportFile(null);
    setImportSource("");
    setImportError("");
    setImportPreview("");
    setImportMessage("");
    setImportedContentApplied(false);
    setFormError("");
    setFieldErrors({});
    setFormSuccess("");
    setActionError("");
    return true;
  };

  const changeSubject = (nextSubjectId) => {
    if (nextSubjectId !== subjectId) setLearningObjectives("");
    setSubjectId(nextSubjectId);
    // Modules and sections are per subject, so keep only what still fits.
    setModuleId("");
    const allowed = new Set(
      sectionOptionsForSubject(classes, nextSubjectId).map((option) => option.id),
    );
    setClassIds((current) => current.filter((id) => allowed.has(id)));
  };

  const changeModule = (nextModuleId) => {
    setModuleId(nextModuleId);
    const nextModule = modules.find((module) => module.id === nextModuleId);
    if (!nextModule) return;
    const moduleSections = itemSections(nextModule);
    setClassIds((current) => {
      const kept = current.filter((id) => moduleSections.includes(id));
      return kept.length ? kept : moduleSections;
    });
  };

  const changeBlock = (index, nextBlock) => {
    setBlocks((current) =>
      current.map((block, blockIndex) => (blockIndex === index ? nextBlock : block)),
    );
    setFieldErrors((current) => ({ ...current, blocks: "" }));
  };

  const removeBlock = (index) => {
    if (blocks.length === 1) {
      setFormError("A lesson must contain at least one content block.");
      return;
    }
    setBlocks((current) => current.filter((_, blockIndex) => blockIndex !== index));
    setFormError("");
    setFieldErrors((current) => ({ ...current, blocks: "" }));
  };

  const moveBlock = (index, offset) => {
    const destination = index + offset;
    if (destination < 0 || destination >= blocks.length) return;
    setBlocks((current) => {
      const reordered = [...current];
      [reordered[index], reordered[destination]] = [
        reordered[destination],
        reordered[index],
      ];
      return reordered;
    });
  };

  const addBlock = (type) => {
    const newBlock =
      type === "heading"
        ? { type, level: 2, text: "" }
        : type === "bullet_list"
          ? { type, items: [""] }
          : { type: "paragraph", text: "" };
    setBlocks((current) => [...current, newBlock]);
    setFieldErrors((current) => ({ ...current, blocks: "" }));
  };

  const selectImportFile = (sourceType, file) => {
    setImportSource(sourceType);
    setImportFile(file ?? null);
    setImportError("");
    setImportPreview("");
    setImportMessage("");
  };

  const importLessonText = async () => {
    if (!importFile || importing) return;
    if (!classId || !subjectId) {
      setImportError("Select an authorized class and subject before importing.");
      return;
    }

    setImporting(true);
    setImportError("");
    setImportMessage("");
    try {
      const body = new FormData();
      body.append("file", importFile);
      body.append("class_id", classId);
      body.append("subject_id", subjectId);
      const response = await authenticatedFetch(
        user,
        `/api/lessons/import/${importSource}`,
        { method: "POST", body },
      );
      if (!response.ok) {
        setImportError(
          await responseError(response, statusMessage(response.status)),
        );
        return;
      }

      const result = await response.json();
      setImportPreview(result.text);
      setImportMessage(
        importSource === "pdf"
          ? `Extracted text from ${result.page_count} PDF page(s). Review the reading order and correct it before use; PDF layout may not be preserved.`
          : "Text extracted. Review and correct it before use.",
      );
    } catch (error) {
      console.error("Could not import lesson text:", error);
      setImportError("Unable to extract this file right now. Please try again.");
    } finally {
      setImporting(false);
    }
  };

  const applyImportPreview = () => {
    const importedBlocks = importedTextToBlocks(importPreview);
    if (
      !importedBlocks.length ||
      !importedBlocks.some((block) => /[\p{L}\p{N}]/u.test(block.text))
    ) {
      setImportError("Enter some usable lesson text before applying the preview.");
      return;
    }
    const importedBytes = new TextEncoder().encode(
      importedBlocks.map((block) => block.text).join("\n\n"),
    ).length;
    if (importedBytes > MAX_IMPORTED_TEXT_LENGTH) {
      setImportError("Corrected lesson text must be 256 KiB or smaller.");
      return;
    }
    if (
      hasLessonText(blocks) &&
      !window.confirm(
        "Replace the current lesson content with the imported text? The change is not saved until you save the lesson.",
      )
    ) {
      return;
    }
    setBlocks(importedBlocks);
    setImportedContentApplied(true);
    setFieldErrors((current) => ({ ...current, blocks: "" }));
    setFormError("");
    setImportError("");
    setImportMessage(
      "Imported text is now editable as paragraph blocks. Save the lesson to persist it.",
    );
  };

  const validateForm = () => {
    const errors = {};
    if (!title.trim()) errors.title = "Enter a lesson title.";
    if (!topic.trim()) errors.topic = "Enter a lesson topic.";
    const objectives = parseLearningObjectives(learningObjectives);
    if (objectives.length > MAX_LEARNING_OBJECTIVES) {
      errors.learning_objectives = `Enter no more than ${MAX_LEARNING_OBJECTIVES} learning objectives.`;
    } else if (objectives.some((objective) => objective.length > MAX_LEARNING_OBJECTIVE_LENGTH)) {
      errors.learning_objectives = `Each learning objective must be ${MAX_LEARNING_OBJECTIVE_LENGTH} characters or fewer.`;
    }
    if (!classIds.length) errors.class_id = "Select at least one section.";
    if (!subjectId) errors.subject_id = "Select an authorized subject.";
    const invalidBlockIndex = blocks.findIndex((block, index) => blockError(block, index));
    if (blocks.length === 0) {
      errors.blocks = "A lesson must contain at least one content block.";
    } else if (invalidBlockIndex >= 0) {
      errors.blocks = blockError(blocks[invalidBlockIndex], invalidBlockIndex);
    } else if (
      importedContentApplied &&
      !blocks.some((block) =>
        /[\p{L}\p{N}]/u.test(
          block.type === "bullet_list" ? block.items.join(" ") : block.text,
        ),
      )
    ) {
      errors.blocks = "Imported lesson content must contain usable text.";
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const saveLesson = async (event) => {
    event.preventDefault();
    setFormError("");
    setFormSuccess("");
    setActionError("");
    if (saving || !validateForm()) return;
    if (
      importedContentApplied &&
      new TextEncoder().encode(
        blocks
          .map((block) => (block.type === "bullet_list" ? block.items.join("\n") : block.text))
          .join("\n\n"),
      ).length > MAX_IMPORTED_TEXT_LENGTH
    ) {
      const message = "Imported lesson text must remain 256 KiB or smaller.";
      setFieldErrors((current) => ({ ...current, blocks: message }));
      setFormError(message);
      return;
    }

    const contentBlocks = blocks.map((block) =>
      block.type === "bullet_list"
        ? { type: "bullet_list", items: block.items.map((item) => item.trim()) }
        : block.type === "heading"
          ? {
              type: "heading",
              text: block.text.trim(),
              level: block.level,
            }
          : { type: "paragraph", text: block.text.trim() },
    );
    const isEditing = formMode === "edit";
    const payload = {
      title: title.trim(),
      topic: topic.trim(),
      learning_objectives: parseLearningObjectives(learningObjectives),
      class_id: classIds[0],
      class_ids: classIds,
      subject_id: subjectId,
      content: { schema_version: 1, blocks: contentBlocks },
    };
    // Edits always send module_id so choosing "No module" can unassign it.
    if (moduleId || isEditing) payload.module_id = moduleId || null;

    setSaving(true);
    try {
      const response = await authenticatedFetch(
        user,
        isEditing
          ? `/api/lessons/${encodeURIComponent(editingLessonId)}`
          : "/api/lessons",
        {
          method: isEditing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        setFormError(await responseError(response, statusMessage(response.status)));
        return;
      }

      const savedLesson = await response.json();
      setLessons((current) =>
        isEditing
          ? current.map((lesson) => (lesson.id === savedLesson.id ? savedLesson : lesson))
          : [savedLesson, ...current],
      );
      resetForm();
      setFormSuccess(isEditing ? "Lesson changes saved." : "Lesson created as a draft.");
    } catch (error) {
      console.error("Could not save teacher lesson:", error);
      setFormError("Unable to save this lesson right now. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const deleteLesson = async (lesson) => {
    const hasUnsavedChanges = isFormDirty && editingLessonId === lesson.id;
    const confirmed = window.confirm(
      `Delete "${lesson.title}"? This permanently removes the lesson and cannot be undone.${
        hasUnsavedChanges ? " Your unsaved edits will also be discarded." : ""
      }`,
    );
    if (!confirmed || deletingLessonId) return;

    setDeletingLessonId(lesson.id);
    setFormSuccess("");
    setActionError("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/lessons/${encodeURIComponent(lesson.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        setActionError(await responseError(response, statusMessage(response.status)));
        return;
      }

      setLessons((current) => current.filter((item) => item.id !== lesson.id));
      if (editingLessonId === lesson.id) resetForm();
      setFormSuccess("Lesson deleted.");
    } catch (error) {
      console.error("Could not delete teacher lesson:", error);
      setActionError("Unable to delete this lesson right now. Please try again.");
    } finally {
      setDeletingLessonId("");
    }
  };

  const changePublication = async (lesson) => {
    if (publicationInFlight.current) return;
    setActionError("");
    setFormSuccess("");
    if (isFormDirty && editingLessonId === lesson.id) {
      setActionError(
        "Save or cancel your unsaved lesson changes before changing publication status.",
      );
      return;
    }

    const shouldPublish = lesson.status !== "published";
    if (shouldPublish) {
      const eligibilityError = validateLessonForPublication(lesson, teachingPairs);
      if (eligibilityError) {
        setActionError(eligibilityError);
        return;
      }
    }
    const wordCount = lessonWordCount(lesson.content.blocks);
    const shortLessonWarning =
      shouldPublish && wordCount < 15
        ? ` This lesson has ${wordCount} substantive word(s), below the 15-word quiz-generation minimum. It can still be published, but quiz generation will require more content.`
        : "";
    const actionLabel = shouldPublish ? "Publish" : "Unpublish";
    if (
      !window.confirm(
        `${actionLabel} "${lesson.title}"?${shortLessonWarning}`,
      )
    ) {
      return;
    }

    publicationInFlight.current = true;
    setPublishingLessonId(lesson.id);
    try {
      const response = await authenticatedFetch(
        user,
        `/api/lessons/${encodeURIComponent(lesson.id)}/${shouldPublish ? "publish" : "unpublish"}`,
        { method: "POST" },
      );
      if (!response.ok) {
        setActionError(
          await responseError(response, statusMessage(response.status)),
        );
        return;
      }
      const updatedLesson = await response.json();
      const expectedStatus = shouldPublish ? "published" : "draft";
      if (updatedLesson.id !== lesson.id || updatedLesson.status !== expectedStatus) {
        setActionError(
          "The server response did not confirm the requested publication status. Refresh the lesson list and try again.",
        );
        return;
      }

      setLessons((current) =>
        current.map((item) => (item.id === updatedLesson.id ? updatedLesson : item)),
      );
      setFormSuccess(
        shouldPublish ? "Lesson published." : "Lesson unpublished.",
      );
    } catch (error) {
      console.error(`Could not ${actionLabel.toLowerCase()} teacher lesson:`, error);
      setActionError(
        `Unable to ${actionLabel.toLowerCase()} this lesson right now. Please try again.`,
      );
    } finally {
      publicationInFlight.current = false;
      setPublishingLessonId("");
    }
  };

  const closeModuleForm = () => {
    setModuleFormMode("");
    setEditingModuleId("");
    setModuleTitle("");
    setModuleDescription("");
    setModuleSubjectId("");
    setModuleClassIds([]);
    setModuleFormError("");
  };

  const startCreateModule = () => {
    closeModuleForm();
    setModuleFormMode("create");
    setModuleSubjectId(teachingPairs[0]?.subject_id ?? "");
    setModuleClassIds(teachingPairs[0] ? [teachingPairs[0].class_id] : []);
    setFormSuccess("");
    setActionError("");
  };

  const startEditModule = (module) => {
    closeModuleForm();
    setModuleFormMode("edit");
    setEditingModuleId(module.id);
    setModuleTitle(module.title);
    setModuleDescription(module.description ?? "");
    setModuleSubjectId(module.subject_id);
    setModuleClassIds(itemSections(module));
    setFormSuccess("");
    setActionError("");
  };

  const saveModule = async (event) => {
    event.preventDefault();
    if (savingModule) return;
    if (!moduleTitle.trim()) {
      setModuleFormError("Enter a module title.");
      return;
    }
    const isEditing = moduleFormMode === "edit";
    if (!moduleSubjectId) {
      setModuleFormError("Select a subject.");
      return;
    }
    if (!moduleClassIds.length) {
      setModuleFormError("Select at least one section.");
      return;
    }
    const payload = {
      title: moduleTitle.trim(),
      description: moduleDescription.trim() || null,
      class_ids: moduleClassIds,
    };
    if (!isEditing) {
      payload.class_id = moduleClassIds[0];
      payload.subject_id = moduleSubjectId;
      payload.position = modules.length;
    }

    setSavingModule(true);
    setModuleFormError("");
    try {
      const response = await authenticatedFetch(
        user,
        isEditing ? `/api/modules/${encodeURIComponent(editingModuleId)}` : "/api/modules",
        {
          method: isEditing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        setModuleFormError(
          await responseError(response, "The module could not be saved. Please try again."),
        );
        return;
      }
      const saved = await response.json();
      setModules((current) =>
        isEditing
          ? current.map((item) => (item.id === saved.id ? saved : item))
          : [...current, saved],
      );
      closeModuleForm();
      setFormSuccess(isEditing ? "Module changes saved." : "Module created as a draft.");
    } catch (error) {
      console.error("Could not save module:", error);
      setModuleFormError("Unable to save this module right now. Please try again.");
    } finally {
      setSavingModule(false);
    }
  };

  const changeModulePublication = async (module) => {
    if (busyModuleId) return;
    const shouldPublish = module.status !== "published";
    const moduleLessons = lessons.filter((lesson) => lesson.module_id === module.id);
    const publishedCount = moduleLessons.filter((l) => l.status === "published").length;
    const message = shouldPublish
      ? `Publish module "${module.title}"? Students will see its ${publishedCount} published lesson(s).${
          publishedCount < moduleLessons.length
            ? ` ${moduleLessons.length - publishedCount} draft lesson(s) stay hidden until you publish them.`
            : ""
        }`
      : `Unpublish module "${module.title}"? All of its lessons will be hidden from students.`;
    if (!window.confirm(message)) return;

    setBusyModuleId(module.id);
    setActionError("");
    setFormSuccess("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/modules/${encodeURIComponent(module.id)}/${shouldPublish ? "publish" : "unpublish"}`,
        { method: "POST" },
      );
      if (!response.ok) {
        setActionError(
          await responseError(response, "The module status could not be changed."),
        );
        return;
      }
      const updated = await response.json();
      setModules((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setFormSuccess(shouldPublish ? "Module published." : "Module unpublished.");
    } catch (error) {
      console.error("Could not change module publication:", error);
      setActionError("Unable to change this module right now. Please try again.");
    } finally {
      setBusyModuleId("");
    }
  };

  const deleteModule = async (module) => {
    if (busyModuleId) return;
    if (lessons.some((lesson) => lesson.module_id === module.id)) {
      setActionError(
        "Move or delete this module's lessons before deleting the module.",
      );
      return;
    }
    if (!window.confirm(`Delete module "${module.title}"? This cannot be undone.`)) return;

    setBusyModuleId(module.id);
    setActionError("");
    setFormSuccess("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/modules/${encodeURIComponent(module.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        setActionError(await responseError(response, "The module could not be deleted."));
        return;
      }
      setModules((current) => current.filter((item) => item.id !== module.id));
      if (editingModuleId === module.id) closeModuleForm();
      setFormSuccess("Module deleted.");
    } catch (error) {
      console.error("Could not delete module:", error);
      setActionError("Unable to delete this module right now. Please try again.");
    } finally {
      setBusyModuleId("");
    }
  };

  const renderLessonTable = (lessonList) => (
    <div className="lesson-table-wrap">
      <table className="lesson-table">
        <thead>
          <tr>
            <th scope="col">Title</th>
            <th scope="col">Topic</th>
            <th scope="col">Sections</th>
            <th scope="col">Subject</th>
            <th scope="col">Status</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {lessonList.map((lesson) => {
            const pair = teachingPairs.find(
              (item) =>
                item.class_id === lesson.class_id &&
                item.subject_id === lesson.subject_id,
            );
            return (
              <tr key={lesson.id}>
                <td data-label="Title">{lesson.title}</td>
                <td data-label="Topic">{lesson.topic}</td>
                <td data-label="Sections">
                  {sectionLabels(classes, itemSections(lesson)) ||
                    pair?.class_label ||
                    "Unavailable"}
                </td>
                <td data-label="Subject">
                  {pair?.subject_label || lesson.subject_id || "Unavailable"}
                </td>
                <td data-label="Status">
                  <span className={`lesson-status-badge ${lesson.status}`}>
                    {lesson.status}
                  </span>
                </td>
                <td data-label="Actions">
                  <div className="lesson-row-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => startEdit(lesson, true)}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => startEdit(lesson)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={lesson.status === "published" ? "secondary-button" : "primary-button"}
                      disabled={
                        publishingLessonId === lesson.id ||
                        deletingLessonId === lesson.id
                      }
                      onClick={() => changePublication(lesson)}
                    >
                      {publishingLessonId === lesson.id
                        ? lesson.status === "published"
                          ? "Unpublishing..."
                          : "Publishing..."
                        : lesson.status === "published"
                          ? "Unpublish"
                          : "Publish"}
                    </button>
                    <button
                      type="button"
                      className="lesson-delete-button"
                      disabled={
                        deletingLessonId === lesson.id ||
                        publishingLessonId === lesson.id
                      }
                      onClick={() => deleteLesson(lesson)}
                    >
                      {deletingLessonId === lesson.id ? "Deleting..." : "Delete"}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const moduleIds = new Set(modules.map((module) => module.id));
  const unassignedLessons = lessons.filter(
    (lesson) => !lesson.module_id || !moduleIds.has(lesson.module_id),
  );

  if (authState === "checking") {
    return showCheckingSpinner ? <Spinner label="Verifying teacher access..." /> : null;
  }

  if (authState !== "authorized") {
    const message = {
      unauthenticated: "Sign in to manage your lessons.",
      forbidden: "Teacher access is required to manage lessons.",
      error: "Your teacher account could not be verified. Please sign in again.",
    }[authState];
    return (
      <main className="teacher-lessons-access" aria-live="polite">
        <p role={authState === "error" ? "alert" : "status"}>{message}</p>
        {(authState === "unauthenticated" || authState === "error") && (
          <a href="/login">Go to sign in</a>
        )}
      </main>
    );
  }

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-lessons"
      title="Lessons"
      description="Create and manage your class lessons."
      headerAction={
        <div className="lesson-row-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={!teachingPairs.length || Boolean(classesError)}
            onClick={startCreateModule}
          >
            Create module
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!teachingPairs.length || Boolean(classesError)}
            onClick={() => startCreate()}
          >
            Create lesson
          </button>
        </div>
      }
    >
      {formSuccess && (
        <p className="lesson-notice success" role="status">
          {formSuccess}
        </p>
      )}
      {actionError && (
        <p className="lesson-notice error" role="alert">
          {actionError}
        </p>
      )}

      {classesError && (
        <div className="lesson-notice error" role="alert">
          <span>{classesError}</span>
          <button
            type="button"
            className="secondary-button"
            onClick={() => refreshData(user)}
          >
            Retry
          </button>
        </div>
      )}
      {!classesError && !teachingPairs.length && !loading && (
        <p className="lesson-notice info">
          No active class and subject assignments are available for creating lessons.
        </p>
      )}

      {formMode && (
        <section className="lesson-editor-panel" aria-labelledby="lesson-editor-title">
          <header className="lesson-panel-header">
            <div>
              <h3 id="lesson-editor-title">
                {previewMode
                  ? "Lesson preview"
                  : formMode === "edit"
                    ? "Edit lesson"
                    : "Create lesson"}
              </h3>
              <p>
                {previewMode
                  ? "Student-facing content preview. Teacher-only information is not shown."
                  : "Saving preserves this lesson's current publication status."}
              </p>
            </div>
            <div className="lesson-row-actions">
              {previewMode ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setPreviewMode(false)}
                >
                  Return to editing
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setPreviewMode(true)}
                >
                  Preview as student
                </button>
              )}
              <button type="button" className="secondary-button" onClick={closeForm}>
                Cancel
              </button>
            </div>
          </header>
          {previewMode ? (
            <LessonPreview
              title={title}
              topic={topic}
              learningObjectives={parseLearningObjectives(learningObjectives)}
              blocks={blocks}
              isEditing={formMode === "edit"}
              savedStatus={
                lessons.find((lesson) => lesson.id === editingLessonId)?.status ?? "draft"
              }
              classLabel={sectionLabels(classes, classIds) || "Not selected"}
              subjectLabel={
                subjectOptions.find((subject) => subject.id === subjectId)?.label ||
                "Not selected"
              }
            />
          ) : (
          <form className="lesson-editor-form" onSubmit={saveLesson} noValidate>
            <div className="lesson-metadata-fields">
              <label className="lesson-form-field">
                Title
                <input
                  aria-label="Lesson title"
                  aria-invalid={Boolean(fieldErrors.title)}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
                {fieldErrors.title && <span className="lesson-field-error">{fieldErrors.title}</span>}
              </label>
              <label className="lesson-form-field">
                Topic
                <input
                  aria-label="Lesson topic"
                  aria-invalid={Boolean(fieldErrors.topic)}
                  value={topic}
                  onChange={(event) => setTopic(event.target.value)}
                />
                {fieldErrors.topic && <span className="lesson-field-error">{fieldErrors.topic}</span>}
              </label>
              <label className="lesson-form-field lesson-learning-objectives-field">
                Learning objectives (one per line)
                <textarea
                  aria-label="Lesson learning objectives"
                  aria-invalid={Boolean(fieldErrors.learning_objectives)}
                  rows={4}
                  maxLength={MAX_LEARNING_OBJECTIVES * (MAX_LEARNING_OBJECTIVE_LENGTH + 1)}
                  value={learningObjectives}
                  onChange={(event) => setLearningObjectives(event.target.value)}
                  placeholder="Add the learning objectives for this grade and subject."
                />
                <span className="lesson-field-help">
                  Use the relevant official DepEd curriculum guide; the objectives guide quiz coverage, while lesson content remains the factual source.{" "}
                  <a
                    href="https://deped.gov.ph/revised-k-to-10-curriculum/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open DepEd K-10 curriculum guides
                  </a>
                </span>
                {fieldErrors.learning_objectives && (
                  <span className="lesson-field-error">{fieldErrors.learning_objectives}</span>
                )}
              </label>
              <label className="lesson-form-field">
                Subject
                <select
                  aria-label="Lesson subject"
                  value={subjectId}
                  onChange={(event) => changeSubject(event.target.value)}
                  disabled={!subjectOptions.length}
                >
                  <option value="">Select a subject</option>
                  {subjectOptions.map((subject) => (
                    <option key={subject.id} value={subject.id}>
                      {subject.label}
                    </option>
                  ))}
                </select>
                {fieldErrors.subject_id && <span className="lesson-field-error">{fieldErrors.subject_id}</span>}
              </label>
              <label className="lesson-form-field">
                Module
                <select
                  aria-label="Lesson module"
                  value={moduleId}
                  onChange={(event) => changeModule(event.target.value)}
                >
                  <option value="">No module</option>
                  {modulesForSelection.map((module) => (
                    <option key={module.id} value={module.id}>
                      {module.title}
                      {module.status === "published" ? "" : " (draft)"}
                    </option>
                  ))}
                </select>
              </label>
              <SectionPicker
                legend="Sections"
                options={lessonSectionOptions}
                value={classIds}
                onChange={(next) => {
                  if (JSON.stringify(next) !== JSON.stringify(classIds)) {
                    setLearningObjectives("");
                  }
                  setClassIds(next);
                  setFieldErrors((current) => ({ ...current, class_id: "" }));
                }}
                error={fieldErrors.class_id}
                emptyMessage="Select a subject to see the sections you teach it in."
              />
            </div>

            <section className="lesson-import-panel" aria-labelledby="lesson-import-title">
              <div>
                <h4 id="lesson-import-title">Import text from a file</h4>
                <p>
                  Import TXT or selectable PDF text (less than {UPLOAD_LIMIT_LABEL} for now, 100 pages max).
                  Scanned PDFs require manual text entry; OCR is not supported.
                </p>
              </div>
              <div className="lesson-import-controls">
                <label className="lesson-form-field">
                  TXT file
                  <input
                    aria-label="TXT file to import"
                    type="file"
                    accept=".txt,text/plain"
                    onChange={(event) => selectImportFile("txt", event.target.files?.[0])}
                  />
                </label>
                <label className="lesson-form-field">
                  PDF file
                  <input
                    aria-label="PDF file to import"
                    type="file"
                    accept=".pdf,application/pdf"
                    onChange={(event) => selectImportFile("pdf", event.target.files?.[0])}
                  />
                </label>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={importLessonText}
                  disabled={!importFile || importing || saving}
                >
                  {importing ? "Extracting..." : "Preview import"}
                </button>
              </div>
              {importing && <p role="status">Extracting file text...</p>}
              {importError && <p className="lesson-field-error" role="alert">{importError}</p>}
              {importMessage && <p className="lesson-notice info" role="status">{importMessage}</p>}
              {importPreview !== "" && (
                <div className="lesson-import-preview">
                  <label className="lesson-form-field">
                    Extracted text preview (editable)
                    <textarea
                      aria-label="Extracted text preview"
                      rows={10}
                      maxLength={MAX_IMPORTED_TEXT_LENGTH}
                      value={importPreview}
                      onChange={(event) => setImportPreview(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={applyImportPreview}
                  >
                    Use imported text
                  </button>
                </div>
              )}
            </section>

            <div className="lesson-block-list-heading">
              <div>
                <h4>Lesson content</h4>
                <p>Arrange headings, paragraphs, and bullet lists in reading order.</p>
              </div>
              <div className="lesson-add-block-actions" aria-label="Add content block">
                <button type="button" className="secondary-button" onClick={() => addBlock("heading")}>
                  Add heading
                </button>
                <button type="button" className="secondary-button" onClick={() => addBlock("paragraph")}>
                  Add paragraph
                </button>
                <button type="button" className="secondary-button" onClick={() => addBlock("bullet_list")}>
                  Add bullet list
                </button>
              </div>
            </div>
            {fieldErrors.blocks && (
              <p className="lesson-field-error" role="alert">
                {fieldErrors.blocks}
              </p>
            )}
            <div className="lesson-content-blocks">
              {blocks.map((block, index) => (
                <LessonBlockEditor
                  block={block}
                  index={index}
                  key={`block-${index}`}
                  total={blocks.length}
                  onChange={changeBlock}
                  onMove={moveBlock}
                  onRemove={removeBlock}
                />
              ))}
            </div>

            {formError && (
              <p className="lesson-notice error" role="alert">
                {formError}
              </p>
            )}
            <footer className="lesson-form-actions">
              <button type="button" className="secondary-button" onClick={closeForm}>
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={saving}>
                {saving ? "Saving..." : formMode === "edit" ? "Save changes" : "Save as draft"}
              </button>
            </footer>
          </form>
          )}
        </section>
      )}

      {moduleFormMode && (
        <section className="lesson-editor-panel" aria-labelledby="module-editor-title">
          <header className="lesson-panel-header">
            <div>
              <h3 id="module-editor-title">
                {moduleFormMode === "edit" ? "Edit module" : "Create module"}
              </h3>
              <p>
                New modules start as drafts. Publish a module to show its published lessons to students.
              </p>
            </div>
          </header>
          <form className="lesson-editor-form" onSubmit={saveModule} noValidate>
            <div className="lesson-metadata-fields">
              <label className="lesson-form-field">
                Module title
                <input
                  aria-label="Module title"
                  value={moduleTitle}
                  onChange={(event) => setModuleTitle(event.target.value)}
                />
              </label>
              <label className="lesson-form-field">
                Subject
                <select
                  aria-label="Module subject"
                  value={moduleSubjectId}
                  disabled={moduleFormMode === "edit"}
                  onChange={(event) => {
                    const nextSubjectId = event.target.value;
                    const allowed = new Set(
                      sectionOptionsForSubject(classes, nextSubjectId).map((option) => option.id),
                    );
                    setModuleSubjectId(nextSubjectId);
                    setModuleClassIds((current) => current.filter((id) => allowed.has(id)));
                  }}
                >
                  <option value="">Select a subject</option>
                  {subjectOptions.map((subject) => (
                    <option key={subject.id} value={subject.id}>
                      {subject.label}
                    </option>
                  ))}
                </select>
              </label>
              <SectionPicker
                legend="Module sections"
                options={sectionOptionsForSubject(classes, moduleSubjectId)}
                value={moduleClassIds}
                onChange={setModuleClassIds}
                emptyMessage="Select a subject to see the sections you teach it in."
              />
              <label className="lesson-form-field">
                Description (optional)
                <textarea
                  aria-label="Module description"
                  rows={2}
                  value={moduleDescription}
                  onChange={(event) => setModuleDescription(event.target.value)}
                />
              </label>
            </div>
            {moduleFormError && (
              <p className="lesson-notice error" role="alert">
                {moduleFormError}
              </p>
            )}
            <footer className="lesson-form-actions">
              <button type="button" className="secondary-button" onClick={closeModuleForm}>
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={savingModule}>
                {savingModule
                  ? "Saving..."
                  : moduleFormMode === "edit"
                    ? "Save module"
                    : "Create module"}
              </button>
            </footer>
          </form>
        </section>
      )}

      <section className="lesson-list-panel" aria-labelledby="lesson-list-title">
        <header className="lesson-panel-header">
          <div>
            <h3 id="lesson-list-title">Your modules and lessons</h3>
            <p>Publish a module, then publish the lessons inside it. Students only see published lessons in published modules.</p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => refreshData(user)}
            disabled={loading}
          >
            Refresh
          </button>
        </header>

        {loading ? (
          <Spinner inline label="Loading your lessons..." />
        ) : lessonsError ? (
          <div className="lesson-list-state error" role="alert">
            <p>{lessonsError}</p>
            <button type="button" className="secondary-button" onClick={() => refreshData(user)}>
              Retry
            </button>
          </div>
        ) : lessons.length === 0 && modules.length === 0 ? (
          <div className="lesson-list-state">
            <p>You have not created any modules or lessons yet.</p>
            {teachingPairs.length > 0 && (
              <button type="button" className="primary-button" onClick={startCreateModule}>
                Create your first module
              </button>
            )}
          </div>
        ) : (
          <div className="module-list">
            {modulesError && (
              <p className="lesson-notice error" role="alert">
                {modulesError}
              </p>
            )}
            {modules.map((module) => {
              const moduleLessons = lessons.filter(
                (lesson) => lesson.module_id === module.id,
              );
              const pair = teachingPairs.find(
                (item) =>
                  item.class_id === module.class_id &&
                  item.subject_id === module.subject_id,
              );
              const busy = busyModuleId === module.id;
              return (
                <article
                  className="module-card"
                  key={module.id}
                  aria-label={`Module ${module.title}`}
                >
                  <header className="module-card-header">
                    <div>
                      <h4>
                        {module.title}{" "}
                        <span className={`lesson-status-badge ${module.status}`}>
                          {module.status}
                        </span>
                      </h4>
                      <p className="module-card-meta">
                        {pair?.subject_label || module.subject_id}
                        {" · "}
                        {sectionLabels(classes, itemSections(module))}
                        {" · "}
                        {moduleLessons.length} lesson(s)
                      </p>
                      {module.description && <p>{module.description}</p>}
                      {module.status !== "published" && (
                        <p className="module-card-hint">
                          Students cannot see this module's lessons until the module is published.
                        </p>
                      )}
                    </div>
                    <div className="lesson-row-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => startCreate(module)}
                      >
                        Add lesson
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => startEditModule(module)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={module.status === "published" ? "secondary-button" : "primary-button"}
                        disabled={busy}
                        onClick={() => changeModulePublication(module)}
                      >
                        {busy
                          ? "Saving..."
                          : module.status === "published"
                            ? "Unpublish module"
                            : "Publish module"}
                      </button>
                      <button
                        type="button"
                        className="lesson-delete-button"
                        disabled={busy}
                        onClick={() => deleteModule(module)}
                      >
                        Delete module
                      </button>
                    </div>
                  </header>
                  {moduleLessons.length ? (
                    renderLessonTable(moduleLessons)
                  ) : (
                    <p className="module-card-empty">No lessons in this module yet.</p>
                  )}
                </article>
              );
            })}
            {unassignedLessons.length > 0 && (
              <article className="module-card unassigned" aria-label="Lessons without a module">
                <header className="module-card-header">
                  <div>
                    <h4>Lessons without a module</h4>
                    <p className="module-card-meta">
                      Edit a lesson and choose a module to move it.
                    </p>
                  </div>
                </header>
                {renderLessonTable(unassignedLessons)}
              </article>
            )}
          </div>
        )}
      </section>
    </PortalLayout>
  );
}
