import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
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
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [activeUser, setActiveUser] = useState(null);
  const [selectedLessonId, setSelectedLessonId] = useState("");
  const [selectedLesson, setSelectedLesson] = useState(null);
  const [isLoadingLesson, setIsLoadingLesson] = useState(false);
  const [lessonError, setLessonError] = useState("");

  useEffect(() => {
    let isMounted = true;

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

  const selectedLessonSummary = lessons.find(
    (lesson) => lesson.id === selectedLessonId,
  );
  const lesson = selectedLesson;
  const publishedDate = formatPublishedDate(
    lesson?.published_at ?? selectedLessonSummary?.published_at,
  );
  const subject = lesson?.subject_id ?? selectedLessonSummary?.subject_id;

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
              <p className="student-lessons-state" role="status">Loading lesson...</p>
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
                <LessonContent content={lesson.content} />
              </article>
            ) : null}
          </div>
        ) : isLoading ? (
          <p className="student-lessons-state" role="status">Loading available lessons...</p>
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
        ) : (
          <div className="student-lesson-list">
            {lessons.map((item) => {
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
        )}
      </section>
    </PortalLayout>
  );
}
