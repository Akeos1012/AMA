import React from "react";
import SectionPage from "../../components/SectionPage.jsx";

const sectionByPath = {
  "/teacher/lessons": "Lessons",
  "/teacher/quizzes": "Quizzes",
  "/teacher/reports": "Reports",
};

export default function TeacherSection() {
  const activePath = window.location.pathname.replace(/\/+$/, "");
  const title = sectionByPath[activePath] ?? "Teacher";

  return (
    <SectionPage
      role="teacher"
      title={title}
    />
  );
}
