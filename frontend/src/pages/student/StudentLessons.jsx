import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import { authenticatedFetch } from "../../services/api.js";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import "./StudentLessons.css";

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

function formatPublishedDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeZone: "Asia/Manila",
  }).format(date);
}

function LessonContent({ content }) {
  const blocks = Array.isArray(content?.blocks) ? content.blocks : [];
  const readableBlocks = blocks.filter((block) => {
    if (block?.type === "bullet_list") {
      return Array.isArray(block.items) && block.items.some(
        (item) => typeof item === "string" && item.trim(),
      );
    }
    return (
      (block?.type === "heading" || block?.type === "paragraph")
      && typeof block.text === "string"
      && block.text.trim()
    );
  });

  if (!readableBlocks.length) {
    return <p className="student-lesson-empty-content">No lesson content is available.</p>;
  }

  return (
    <div className="student-lesson-content">
      {readableBlocks.map((block, index) => {
        if (block.type === "heading") {
          const level = Math.min(3, Math.max(1, Number(block.level) || 1));
          const Heading = `h${level}`;
          return <Heading key={`block-${index}`}>{block.text}</Heading>;
        }
        if (block.type === "bullet_list") {
          return (
            <ul key={`block-${index}`}>
              {block.items
                .filter((item) => typeof item === "string" && item.trim())
                .map((item, itemIndex) => (
                  <li key={`item-${itemIndex}`}>{item}</li>
                ))}
            </ul>
          );
        }
        return (
          <p className="student-lesson-paragraph" key={`block-${index}`}>
            {block.text}
          </p>
        );
      })}
    </div>
  );
}

export default function StudentLessons() {
  const [lessons, setLessons] = useState([]);
  const [modules, setModules] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [activeUser, setActiveUser] = useState(null);
  const [selectedLessonId, setSelectedLessonId] = useState("");
  const [selectedLesson, setSelectedLesson] = useState(null);
  const [isLoadingLesson, setIsLoadingLesson] = useState(false);
  const [lessonError, setLessonError] = useState("");
  const [isStartingPractice, setIsStartingPractice] = useState(false);
  const [practiceError, setPracticeError] = useState("");

  useEffect(() => {
    let isMounted = true;

    const loadModules = async (user) => {
      try {
        const moduleResponse = await authenticatedFetch(user, "/api/modules");
        const moduleData = moduleResponse?.ok ? await moduleResponse.json() : [];
        if (isMounted) setModules(Array.isArray(moduleData) ? moduleData : []);
      } catch (moduleError) {
        console.error("Could not load student modules:", moduleError);
        if (isMounted) setModules([]);
      }
    };

    const loadLessons = async (user) => {
      try {
        const tokenResult = await getIdTokenResult(user, true);
        if (tokenResult.claims.role !== "student") {
          window.location.replace("/login?notice=unconfigured");
          return;
        }
        if (isMounted) setActiveUser(user);
        const response = await authenticatedFetch(user, "/api/lessons");
        const data = await parseResponse(response);
        if (!Array.isArray(data)) {
          throw new Error("The lessons endpoint returned unexpected data.");
        }
        if (isMounted) {
          setLessons(data);
          setError("");
        }
        // Not awaited: module titles only group the list, so the lessons
        // must not wait on them (or fail because of them).
        loadModules(user);
      } catch (loadError) {
        console.error("Could not load student lessons:", loadError);
        if (isMounted) setError("Unable to load available lessons. Please try again.");
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    const unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }
        if (isMounted) {
          setIsLoading(true);
          setError("");
        }
        loadLessons(user);
      },
      (authError) => {
        console.error("Student authentication check failed:", authError);
        if (isMounted) {
          setIsLoading(false);
          setError("Unable to verify your account. Please sign in again.");
        }
      },
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [retryCount]);

  const openLesson = async (lessonId) => {
    if (!activeUser || isLoadingLesson) return;
    setSelectedLessonId(lessonId);
    setSelectedLesson(null);
    setLessonError("");
    setIsLoadingLesson(true);
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/lessons/${encodeURIComponent(lessonId)}`,
      );
      const data = await parseResponse(response);
      setSelectedLesson(data);
    } catch (loadError) {
      console.error("Could not open student lesson:", loadError);
      setLessonError(
        "This lesson is unavailable or you no longer have permission to view it.",
      );
    } finally {
      setIsLoadingLesson(false);
    }
  };

  const backToLessons = () => {
    setSelectedLessonId("");
    setSelectedLesson(null);
    setLessonError("");
  };

  const startPractice = async () => {
    if (!activeUser || !selectedLesson || isStartingPractice) return;
    setIsStartingPractice(true);
    setPracticeError("");
    try {
      const response = await authenticatedFetch(
        activeUser,
        `/api/student/lessons/${encodeURIComponent(selectedLesson.id)}/practice`,
        { method: "POST" },
      );
      const data = await parseResponse(response);
      if (typeof data?.quiz_id !== "string" || !data.quiz_id) {
        throw new Error("The practice quiz could not be opened.");
      }
      location.assign(
        `/student/quizzes?quiz=${encodeURIComponent(data.quiz_id)}`,
      );
    } catch (error) {
      console.error("Could not start lesson practice:", error);
      setPracticeError(
        error.message || "Unable to start Test Your Skills. Please try again.",
      );
    } finally {
      setIsStartingPractice(false);
    }
  };

  const selectedLessonSummary = lessons.find(
    (lesson) => lesson.id === selectedLessonId,
  );
  const lesson = selectedLesson;
  const publishedDate = formatPublishedDate(
    lesson?.published_at ?? selectedLessonSummary?.published_at,
  );
  const subject = lesson?.subject_id ?? selectedLessonSummary?.subject_id;

  const renderLessonCards = (lessonList) => (
    <div className="student-lesson-list">
      {lessonList.map((item) => {
        const date = formatPublishedDate(item.published_at);
        return (
          <article className="student-lesson-card" key={item.id}>
            <h4>{item.title}</h4>
            {item.topic && <p className="student-lesson-card-topic">{item.topic}</p>}
            <dl className="student-lesson-metadata">
              {item.subject_id && (
                <div>
                  <dt>Subject</dt>
                  <dd>{item.subject_id}</dd>
                </div>
              )}
              {date && (
                <div>
                  <dt>Published</dt>
                  <dd>{date}</dd>
                </div>
              )}
            </dl>
            <button
              type="button"
              className="student-lessons-button"
              disabled={isLoadingLesson}
              onClick={() => openLesson(item.id)}
            >
              {isLoadingLesson && selectedLessonId === item.id
                ? "Loading lesson..."
                : "Read Lesson"}
            </button>
          </article>
        );
      })}
    </div>
  );

  const moduleGroups = modules
    .map((module) => ({
      module,
      lessons: lessons.filter((item) => item.module_id === module.id),
    }))
    .filter((group) => group.lessons.length > 0);
  const groupedIds = new Set(moduleGroups.map((group) => group.module.id));
  const otherLessons = lessons.filter(
    (item) => !item.module_id || !groupedIds.has(item.module_id),
  );

  return (
    <PortalLayout
      role="student"
      pageClassName="page-student-lessons"
      title={lesson ? lesson.title : selectedLessonId ? "Read Lesson" : "Available Lessons"}
      description={
        lesson
          ? lesson.topic
          : "Browse lessons published for your class."
      }
    >
      <section className="student-lessons" aria-labelledby="student-lessons-heading">
        <div className="section-header">
          <h3 id="student-lessons-heading">
            {lesson ? lesson.title : selectedLessonId ? "Lesson content" : "Your lessons"}
          </h3>
        </div>

        {selectedLessonId ? (
          <div className="student-lesson-reader">
            <button
              type="button"
              className="student-lessons-back"
              onClick={backToLessons}
            >
              Back to Lessons
            </button>
            {isLoadingLesson ? (
              <Spinner inline label="Loading lesson..." />
            ) : lessonError ? (
              <p className="student-lessons-state" role="alert">{lessonError}</p>
            ) : lesson ? (
              <article aria-label="Lesson content">
                <h1>{lesson.title}</h1>
                {lesson.topic && <p className="student-lesson-topic">{lesson.topic}</p>}
                <dl className="student-lesson-metadata">
                  {subject && (
                    <div>
                      <dt>Subject</dt>
                      <dd>{subject}</dd>
                    </div>
                  )}
                  {publishedDate && (
                    <div>
                      <dt>Published</dt>
                      <dd>{publishedDate}</dd>
                    </div>
                  )}
                </dl>
                {lesson.learning_objectives?.length > 0 && (
                  <section
                    className="student-lesson-objectives"
                    aria-labelledby="student-lesson-objectives-heading"
                  >
                    <h2 id="student-lesson-objectives-heading">Learning objectives</h2>
                    <ul>
                      {lesson.learning_objectives.map((objective, index) => (
                        <li key={`${lesson.id}-objective-${index}`}>{objective}</li>
                      ))}
                    </ul>
                  </section>
                )}
                <LessonContent content={lesson.content} />
                <section
                  className="student-lesson-practice"
                  aria-labelledby="student-lesson-practice-heading"
                >
                  <div>
                    <h2 id="student-lesson-practice-heading">Test Your Skills</h2>
                    <p>Try a short practice quiz based on this lesson. Attempts are unlimited.</p>
                  </div>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={isStartingPractice}
                    onClick={startPractice}
                  >
                    {isStartingPractice ? "Preparing practice quiz..." : "Start Test Your Skills"}
                  </button>
                  {practiceError && (
                    <p className="student-lessons-state" role="alert">
                      {practiceError}
                    </p>
                  )}
                </section>
              </article>
            ) : null}
          </div>
        ) : isLoading ? (
          <Spinner inline label="Loading available lessons..." />
        ) : error ? (
          <div className="student-lessons-state" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="student-lessons-button"
              onClick={() => {
                setIsLoading(true);
                setRetryCount((count) => count + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : lessons.length === 0 ? (
          <p className="student-lessons-state">No lessons are available right now.</p>
        ) : moduleGroups.length === 0 ? (
          renderLessonCards(lessons)
        ) : (
          <div className="student-module-list">
            {moduleGroups.map(({ module, lessons: moduleLessons }) => (
              <section
                className="student-module"
                key={module.id}
                aria-labelledby={`student-module-${module.id}`}
              >
                <header className="student-module-header">
                  <h4 id={`student-module-${module.id}`}>{module.title}</h4>
                  {module.description && <p>{module.description}</p>}
                </header>
                {renderLessonCards(moduleLessons)}
                <a
                  className="student-module-checkpoint"
                  href={`/student/quizzes?module=${encodeURIComponent(module.id)}`}
                >
                  View module checkpoint
                </a>
              </section>
            ))}
            {otherLessons.length > 0 && (
              <section className="student-module" aria-labelledby="student-module-other">
                <header className="student-module-header">
                  <h4 id="student-module-other">Other lessons</h4>
                </header>
                {renderLessonCards(otherLessons)}
              </section>
            )}
          </div>
        )}
      </section>
    </PortalLayout>
  );
}
