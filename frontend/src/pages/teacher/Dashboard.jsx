import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./Dashboard.css";

const DASHBOARD_ENDPOINTS = {
  classes: "/api/teacher/classes?include_students=false",
  lessons: "/api/lessons",
  draftQuizzes: "/api/quizzes",
  publishedQuizzes: "/api/quizzes/published",
  activities: "/api/activities",
};

function requireList(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`The ${label} endpoint returned unexpected data.`);
  }
  return value;
}

function makeActivity(item, kind) {
  const isPublished = item.status === "published";
  const timestamp = isPublished
    ? item.published_at || item.created_at
    : item.created_at;
  const parsedTimestamp = timestamp ? Date.parse(timestamp) : Number.NaN;

  return {
    id: `${kind.toLowerCase()}:${item.id}`,
    title: item.title,
    description: `${kind} ${isPublished ? "published" : "created"}`,
    timestamp,
    sortTime: Number.isNaN(parsedTimestamp)
      ? Number.NEGATIVE_INFINITY
      : parsedTimestamp,
  };
}

function buildRecentActivity(lessons, quizzes, activities) {
  return [
    ...lessons.map((lesson) => makeActivity(lesson, "Lesson")),
    ...quizzes.map((quiz) => makeActivity(quiz, "Quiz")),
    ...activities.map((activity) => makeActivity(activity, "Activity")),
  ]
    .sort((left, right) => right.sortTime - left.sortTime)
    .slice(0, 5);
}

function formatDate(timestamp) {
  const date = new Date(timestamp);
  if (!timestamp || Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export default function TeacherDashboard() {
  const { user, status } = usePortalUser("teacher");
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!user || status !== "ready") return undefined;

    let active = true;
    setLoading(true);
    setError("");
    setDashboard(null);

    Promise.all([
      fetchJson(user, DASHBOARD_ENDPOINTS.classes),
      fetchJson(user, DASHBOARD_ENDPOINTS.lessons),
      fetchJson(user, DASHBOARD_ENDPOINTS.draftQuizzes),
      fetchJson(user, DASHBOARD_ENDPOINTS.publishedQuizzes),
      fetchJson(user, DASHBOARD_ENDPOINTS.activities),
    ])
      .then(([classData, lessonData, draftQuizData, publishedQuizData, activityData]) => {
        const classes = requireList(classData, "teacher classes");
        const lessons = requireList(lessonData, "teacher lessons");
        const draftQuizzes = requireList(draftQuizData, "draft quizzes");
        const publishedQuizzes = requireList(publishedQuizData, "published quizzes");
        const activities = requireList(activityData, "teacher activities");

        const students = classes.reduce((total, schoolClass) => {
          if (!Number.isInteger(schoolClass.student_count) || schoolClass.student_count < 0) {
            throw new Error("The teacher classes endpoint returned an invalid student count.");
          }
          return total + schoolClass.student_count;
        }, 0);

        const quizzesById = new Map(
          [...draftQuizzes, ...publishedQuizzes].map((quiz) => [quiz.id, quiz]),
        );

        if (active) {
          setDashboard({
            classes: classes.length,
            students,
            lessons: lessons.length,
            quizzes: quizzesById.size,
            recentActivity: buildRecentActivity(
              lessons,
              [...draftQuizzes, ...publishedQuizzes],
              activities,
            ),
          });
        }
      })
      .catch((loadError) => {
        console.error("Could not load teacher dashboard:", loadError);
        if (active) {
          setError("Unable to load dashboard data right now. Please try again.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [retryCount, status, user]);

  const dashboardError = status === "error"
    ? "Your teacher account could not be verified. Please sign in again."
    : error;
  const isLoading = status === "checking" || (status === "ready" && loading);
  const cards = [
    ["Classes", "classes", "Active classes"],
    ["Students", "students", "Total students"],
    ["Lessons", "lessons", "Created lessons"],
    ["Quizzes", "quizzes", "Created quizzes"],
  ];

  return (
    <PortalLayout
      role="teacher"
      pageClassName="page-teacher-dashboard"
      title="Teacher Dashboard"
      description="Welcome back, Teacher"
    >
      <section className="dashboard-cards">
        {cards.map(([title, key, description]) => (
          <div className="dashboard-card" key={key}>
            <h3>{title}</h3>
            <p>{dashboard ? dashboard[key] : isLoading ? "Loading..." : "Unavailable"}</p>
            <span>{description}</span>
          </div>
        ))}
      </section>

      {dashboardError && (
        <div className="teacher-dashboard-error" role="alert">
          <p>{dashboardError}</p>
          {status === "ready" && (
            <button
              type="button"
              className="primary-button"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Try again
            </button>
          )}
        </div>
      )}

      <section className="dashboard-section">
        <div className="section-header">
          <h3>Recent Activity</h3>
        </div>
        {isLoading ? (
          <div className="empty-state" role="status">Loading recent activity...</div>
        ) : dashboardError ? (
          <div className="empty-state">Unable to load recent activity.</div>
        ) : dashboard?.recentActivity.length ? (
          <ol className="teacher-dashboard-activity-list">
            {dashboard.recentActivity.map((activity) => (
              <li key={activity.id}>
                <div>
                  <strong>{activity.title}</strong>
                  <span>{activity.description}</span>
                </div>
                <time dateTime={activity.timestamp || undefined}>
                  {formatDate(activity.timestamp)}
                </time>
              </li>
            ))}
          </ol>
        ) : (
          <div className="empty-state">
            <p>No recent activity.</p>
          </div>
        )}
      </section>
    </PortalLayout>
  );
}
