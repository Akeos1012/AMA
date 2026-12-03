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
    { label: "Lessons", route: "/teacher/lessons", icon: "book-open" },
    { label: "Quizzes", route: "/teacher/quizzes", icon: "clipboard-check" },
    { label: "Reports", route: "/teacher/reports", icon: "chart" },
  ],
  student: [
    { label: "Dashboard", route: "/student/dashboard", icon: "home" },
    { label: "Lessons", route: "/student/lessons", icon: "book-open" },
    { label: "Quizzes", route: "/student/quizzes", icon: "clipboard-check" },
    { label: "Results", route: "/student/results", icon: "chart" },
  ],
};

export default navigationConfig;
