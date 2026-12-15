import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import ActivityCalendar from "../../components/calendar/ActivityCalendar.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "../teacher/TeacherPortal.css";

/** The student's quiz opening and due dates on a month calendar (#26). */
export default function StudentCalendar() {
  const { user, status } = usePortalUser("student");
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    let active = true;
    (async () => {
      try {
        const [quizzes, activities] = await Promise.all([
          fetchJson(user, "/api/student/quizzes"),
          fetchJson(user, "/api/student/activities").catch(() => []),
        ]);
        const next = quizzes.flatMap((quiz) => {
          const detail = quiz.status === "answered" ? "Quiz · answered" : "Quiz";
          return [
            quiz.opening_at && { id: quiz.id, title: quiz.title, at: quiz.opening_at, kind: "opens", detail, href: "/student/quizzes" },
            quiz.closing_at && { id: quiz.id, title: quiz.title, at: quiz.closing_at, kind: "due", detail, href: "/student/quizzes" },
          ].filter(Boolean);
        });
        activities
          .filter((activity) => activity.due_at)
          .forEach((activity) => {
            next.push({
              id: activity.id,
              title: activity.title,
              at: activity.due_at,
              kind: "due",
              detail: `Activity · ${activity.state === "graded" ? "graded" : activity.submission ? "submitted" : "to do"}`,
              href: "/student/activities",
            });
          });
        if (active) {
          setEvents(next);
          setError("");
        }
      } catch (loadError) {
        console.error("Could not load calendar:", loadError);
        if (active) setError("Unable to load your calendar right now.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  return (
    <PortalLayout
      role="student"
      pageClassName="page-student-calendar"
      title="Calendar"
      description="When your quizzes and activities are due."
    >
      <section className="teacher-portal-panel">
        {status === "error" ? (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        ) : loading ? (
          <Spinner inline label="Loading calendar..." />
        ) : error ? (
          <p className="teacher-portal-notice error" role="alert">{error}</p>
        ) : (
          <ActivityCalendar events={events} emptyMessage="Nothing is due soon." />
        )}
      </section>
    </PortalLayout>
  );
}
