const navigationConfig = {
  admin: [
    { label: "Dashboard", route: "/admin/dashboard", icon: "home" },
    { label: "Users", route: "/admin/users", icon: "users" },
    { label: "Teachers", route: "/admin/teachers", icon: "person" },
    { label: "Classes", route: "/admin/classes", icon: "grid" },
    { label: "Subjects", route: "/admin/subjects", icon: "document" },
    { label: "Settings", route: "/admin/settings", icon: "settings" },
  ],
  teacher: [
    { label: "Dashboard", route: "/teacher/dashboard", icon: "home" },
    { label: "My Classes", route: "/teacher/classes", icon: "users" },
    { label: "Advisory Class", route: "/teacher/advisory", icon: "flag" },
    { label: "Lessons", route: "/teacher/lessons", icon: "book-open" },
    { label: "Quizzes", route: "/teacher/quizzes", icon: "clipboard-check" },
    { label: "Activities", route: "/teacher/activities", icon: "document" },
    { label: "Calendar", route: "/teacher/calendar", icon: "calendar" },
    { label: "HRIS", route: "/teacher/attendance", icon: "check-circle" },
    { label: "Faculty Load", route: "/teacher/faculty-load", icon: "briefcase" },
    { label: "Grading Sheet", route: "/teacher/grading-sheet", icon: "grid" },
    { label: "Grade Setup", route: "/teacher/grade-setup", icon: "settings" },
    { label: "Reports", route: "/teacher/reports", icon: "chart" },
    { label: "Faculty Profile", route: "/teacher/profile", icon: "person" },
    { label: "Password", route: "/teacher/password", icon: "key" },
  ],
  student: [
    { label: "Dashboard", route: "/student/dashboard", icon: "home" },
    { label: "Lessons", route: "/student/lessons", icon: "book-open" },
    { label: "Quizzes", route: "/student/quizzes", icon: "clipboard-check" },
    { label: "Activities", route: "/student/activities", icon: "document" },
    { label: "Calendar", route: "/student/calendar", icon: "calendar" },
    { label: "Results", route: "/student/results", icon: "chart" },
  ],
};

export default navigationConfig;
