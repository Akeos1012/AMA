import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import { authenticatedFetch } from "../../services/api.js";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";

async function lessonListResponse(response) {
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
  if (!Array.isArray(data)) {
    throw new Error("The lessons endpoint returned unexpected data.");
  }
  return data;
}

export default function StudentDashboard() {
  const [lessonCount, setLessonCount] = useState(null);
  const [lessonsError, setLessonsError] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let isMounted = true;

    const loadLessons = async (user) => {
      try {
        const tokenResult = await getIdTokenResult(user, true);
        if (tokenResult.claims.role !== "student") {
          window.location.replace("/login?notice=unconfigured");
          return;
        }
        const response = await authenticatedFetch(user, "/api/lessons");
        const lessons = await lessonListResponse(response);
        if (isMounted) {
          setLessonCount(lessons.length);
          setLessonsError("");
        }
      } catch (error) {
        console.error("Could not load student lessons for dashboard:", error);
        if (isMounted) setLessonsError("Unable to load available lessons.");
      }
    };

    const unsubscribe = onAuthStateChanged(
      auth,
      (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }
        loadLessons(user);
      },
      (error) => {
        console.error("Student authentication check failed:", error);
        if (isMounted) setLessonsError("Unable to verify your account.");
      },
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [retryCount]);

  const cards = [
    [
      "Lessons",
      lessonsError ? "Unavailable" : lessonCount === null ? "Loading..." : String(lessonCount),
      "Available lessons",
    ],
    ["Quizzes", "0", "Available quizzes"],
    ["Completed", "0", "Completed quizzes"],
    ["Average Score", "0%", "Quiz performance"],
  ];

  return (
    <PortalLayout
      role="student"
      title="Student Dashboard"
      description="Welcome back, Student"
    >
      <section className="dashboard-cards">
        {cards.map(([title, value, description]) => (
          <div className="dashboard-card" key={title}>
            <h3>{title}</h3>
            <p>{value}</p>
            <span>{description}</span>
          </div>
        ))}
      </section>
      {lessonsError && (
        <div className="dashboard-section" role="alert">
          <div className="empty-state">
            <p>{lessonsError}</p>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setLessonCount(null);
                setLessonsError("");
                setRetryCount((count) => count + 1);
              }}
            >
              Try again
            </button>
          </div>
        </div>
      )}

      <section className="dashboard-section">
        <div className="section-header">
          <h3>Recent Activity</h3>
        </div>
        <div className="empty-state">
          <p>No recent activity.</p>
        </div>
      </section>
    </PortalLayout>
  );
}
