import React, { lazy, Suspense, useEffect, useState } from "react";

const routes = {
  "/": lazy(() => import("./pages/Landing.jsx")),
  "/login": lazy(() => import("./pages/Login.jsx")),
  "/api-docs": lazy(() => import("./pages/ApiDocs.jsx")),
  "/admin/dashboard": lazy(() => import("./pages/admin/Dashboard.jsx")),
  "/admin/users": lazy(() => import("./pages/admin/Users.jsx")),
  "/admin/teachers": lazy(() => import("./pages/admin/Teachers.jsx")),
  "/admin/classes": lazy(() => import("./pages/admin/Classes.jsx")),
  "/admin/subjects": lazy(() => import("./pages/admin/Subjects.jsx")),
  "/admin/settings": lazy(() => import("./pages/admin/Settings.jsx")),
  "/teacher/dashboard": lazy(() => import("./pages/teacher/Dashboard.jsx")),
  "/teacher/classes": lazy(() => import("./pages/teacher/Classes.jsx")),
  "/teacher/lessons": lazy(() => import("./pages/teacher/Lessons.jsx")),
  "/teacher/quizzes": lazy(() => import("./pages/teacher/Quizzes.jsx")),
  "/teacher/reports": lazy(() => import("./pages/teacher/Reports.jsx")),
  "/teacher/grading-sheet": lazy(() => import("./pages/teacher/GradingSheet.jsx")),
  "/teacher/grade-setup": lazy(() => import("./pages/teacher/GradeSetup.jsx")),
  "/teacher/activities": lazy(() => import("./pages/teacher/Activities.jsx")),
  "/teacher/advisory": lazy(() => import("./pages/teacher/AdvisoryClass.jsx")),
  "/teacher/calendar": lazy(() => import("./pages/teacher/Calendar.jsx")),
  "/teacher/attendance": lazy(() => import("./pages/teacher/Attendance.jsx")),
  "/teacher/faculty-load": lazy(() => import("./pages/teacher/FacultyLoad.jsx")),
  "/teacher/profile": lazy(() => import("./pages/teacher/FacultyProfile.jsx")),
  "/teacher/password": lazy(() => import("./pages/teacher/Password.jsx")),
  "/student/dashboard": lazy(() => import("./pages/student/Dashboard.jsx")),
  "/student/lessons": lazy(() => import("./pages/student/StudentLessons.jsx")),
  "/student/quizzes": lazy(() => import("./pages/student/Section.jsx")),
  "/student/results": lazy(() => import("./pages/student/Section.jsx")),
  "/student/activities": lazy(() => import("./pages/student/StudentActivities.jsx")),
  "/student/calendar": lazy(() => import("./pages/student/Calendar.jsx")),
};

//import as any sana 
export default function App() {
  const [pathname, setPathname] = useState(window.location.pathname);

  useEffect(() => {
    function updatePathname() {
      setPathname(window.location.pathname);
    }

    window.addEventListener("popstate", updatePathname);
    return () => window.removeEventListener("popstate", updatePathname);
  }, []);

  const normalizedPath =
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const Page = routes[normalizedPath] ?? routes["/"];

  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}
