import React, { useEffect, useState } from "react";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";
import ActivityCalendar from "../../components/calendar/ActivityCalendar.jsx";
import { fetchJson, usePortalUser } from "../../services/usePortalUser.js";
import "./TeacherPortal.css";

/** Published quizzes (and later, activities) on a month calendar (#26). */
export default function TeacherCalendar() {
  const { user, status } = usePortalUser("teacher");
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    let active = true;
    (async () => {
      try {
        const [quizzes, classes, activities] = await Promise.all([
          fetchJson(user, "/api/quizzes/published"),
          fetchJson(user, "/api/teacher/classes?include_students=false"),
          // Activities are extra; the calendar still works without them.
          fetchJson(user, "/api/activities").catch(() => []),
        ]);
        const sectionName = (id) => {
          const schoolClass = classes.find((item) => item.id === id);
          return schoolClass ? `${schoolClass.grade_level} - ${schoolClass.section}` : null;
        };
        const next = quizzes.flatMap((quiz) => {
          const title = quiz.published_title || quiz.title;
          const sections = (quiz.target_class_ids?.length ? quiz.target_class_ids : [quiz.target_class_id])
            .map(sectionName)
            .filter(Boolean)
            .join(", ");
          const detail = `Quiz${sections ? ` · ${sections}` : ""}`;
          return [
            quiz.opening_at && { id: quiz.id, title, at: quiz.opening_at, kind: "opens", detail, href: "/teacher/quizzes" },
            quiz.closing_at && { id: quiz.id, title, at: quiz.closing_at, kind: "due", detail, href: "/teacher/quizzes" },
          ].filter(Boolean);
        });
        activities
          .filter((activity) => activity.status === "published" && activity.due_at)
          .forEach((activity) => {
            const sections = activity.class_ids.map(sectionName).filter(Boolean).join(", ");
            next.push({
              id: activity.id,
              title: activity.title,
              at: activity.due_at,
              kind: "due",
              detail: `Activity${sections ? ` · ${sections}` : ""}`,
              href: "/teacher/activities",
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
      role="teacher"
      pageClassName="page-teacher-calendar"
      title="Calendar"
      description="Opening and due dates of your published quizzes and activities."
    >
      <section className="teacher-portal-panel">
        {status === "error" ? (
          <p className="teacher-portal-notice error" role="alert">Your account could not be verified. Please sign in again.</p>
        ) : loading ? (
          <Spinner inline label="Loading calendar..." />
        ) : error ? (
          <p className="teacher-portal-notice error" role="alert">{error}</p>
        ) : (
          <ActivityCalendar events={events} emptyMessage="Nothing you published is due soon." />
        )}
      </section>
    </PortalLayout>
  );
}
