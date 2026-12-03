import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import "./Dashboard.css";

const USERS_ENDPOINT = "/api/admin/users";
const SUBJECTS_ENDPOINT = "/api/admin/subjects";
const CLASSES_ENDPOINT = "/api/admin/classes";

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

function getCreatedAtValue(user) {
  const timestamp = user.created_at;
  if (timestamp === null || timestamp === undefined || timestamp === "") {
    return Number.NEGATIVE_INFINITY;
  }
  const parsed = new Date(timestamp).getTime();
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function formatDate(timestamp) {
  const parsed = getCreatedAtValue({ created_at: timestamp });
  if (!Number.isFinite(parsed)) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(parsed);
}

export default function AdminDashboard() {
  const [adminName, setAdminName] = useState("Admin");
  const [currentUser, setCurrentUser] = useState(null);
  const [users, setUsers] = useState(null);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState("");
  const [classes, setClasses] = useState(null);
  const [classesLoading, setClassesLoading] = useState(true);
  const [classesError, setClassesError] = useState("");
  const [subjects, setSubjects] = useState(null);
  const [subjectsLoading, setSubjectsLoading] = useState(true);
  const [subjectsError, setSubjectsError] = useState("");
  const usersLoadId = useRef(0);
  const subjectsLoadId = useRef(0);
  const classesLoadId = useRef(0);

  const loadUsers = useCallback(async (user) => {
    const requestId = ++usersLoadId.current;
    setUsersLoading(true);
    setUsersError("");
    try {
      const data = await parseResponse(
        await authenticatedFetch(user, USERS_ENDPOINT),
      );
      if (!Array.isArray(data)) {
        throw new Error("The users endpoint returned unexpected data.");
      }
      if (requestId === usersLoadId.current) setUsers(data);
    } catch (error) {
      console.error("Could not load dashboard users:", error);
      if (requestId === usersLoadId.current) {
        setUsersError(`Unable to load user statistics. ${error.message}`);
      }
    } finally {
      if (requestId === usersLoadId.current) setUsersLoading(false);
    }
  }, []);

  const loadSubjects = useCallback(async (user) => {
    const requestId = ++subjectsLoadId.current;
    setSubjectsLoading(true);
    setSubjectsError("");
    try {
      const data = await parseResponse(
        await authenticatedFetch(user, SUBJECTS_ENDPOINT),
      );
      if (!Array.isArray(data)) {
        throw new Error("The subjects endpoint returned unexpected data.");
      }
      if (requestId === subjectsLoadId.current) setSubjects(data);
    } catch (error) {
      console.error("Could not load dashboard subjects:", error);
      if (requestId === subjectsLoadId.current) {
        setSubjectsError(`Unable to load subject statistics. ${error.message}`);
      }
    } finally {
      if (requestId === subjectsLoadId.current) setSubjectsLoading(false);
    }
  }, []);

  const loadClasses = useCallback(async (user) => {
    const requestId = ++classesLoadId.current;
    setClassesError("");
    try {
      const data = await parseResponse(
        await authenticatedFetch(user, CLASSES_ENDPOINT),
      );
      if (!Array.isArray(data)) {
        throw new Error("The classes endpoint returned unexpected data.");
      }
      if (requestId === classesLoadId.current) setClasses(data);
    } catch (error) {
      console.error("Could not load dashboard classes:", error);
      if (requestId === classesLoadId.current) {
        setClassesError(`Unable to load class information. ${error.message}`);
      }
    } finally {
      if (requestId === classesLoadId.current) setClassesLoading(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }

        try {
          const tokenResult = await getIdTokenResult(user, true);
          if (tokenResult.claims.role !== "admin") {
            window.location.replace("/login?notice=unconfigured");
            return;
          }
          if (!isMounted) return;

          setCurrentUser(user);
          setAdminName(user.displayName?.trim() || "Admin");
          await Promise.all([
            loadUsers(user),
            loadSubjects(user),
            loadClasses(user),
          ]);
        } catch (error) {
          console.error("Admin authentication check failed:", error);
          window.location.replace("/login");
        }
      },
      (error) => {
        console.error("Admin authentication check failed:", error);
        window.location.replace("/login");
      },
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [loadClasses, loadSubjects, loadUsers]);

  const counts = useMemo(() => {
    if (!users) return null;
    return {
      totalUsers: users.length,
      students: users.filter((user) => user.role === "student").length,
      teachers: users.filter((user) => user.role === "teacher").length,
      admins: users.filter((user) => user.role === "admin").length,
      disabled: users.filter((user) => user.disabled === true).length,
    };
  }, [users]);

  const classCounts = useMemo(() => {
    if (!classes) return null;
    return {
      total: classes.length,
      active: classes.filter(
        (schoolClass) => schoolClass.status.toLowerCase() === "active",
      ).length,
      inactive: classes.filter(
        (schoolClass) => schoolClass.status.toLowerCase() === "inactive",
      ).length,
    };
  }, [classes]);

  const subjectCounts = useMemo(() => {
    if (!subjects) return null;
    return {
      total: subjects.length,
      active: subjects.filter(
        (subject) => (subject.status ?? "active").toLowerCase() === "active",
      ).length,
    };
  }, [subjects]);

  const recentUsers = useMemo(() => {
    if (!users) return [];
    return [...users]
      .sort((first, second) => getCreatedAtValue(second) - getCreatedAtValue(first))
      .slice(0, 5);
  }, [users]);

  const isDashboardLoading = usersLoading || subjectsLoading || classesLoading;
  const cards = [
    {
      label: "Total Users",
      value: counts?.totalUsers,
      route: "/admin/users",
      description: "All registered accounts",
    },
    {
      label: "Students",
      value: counts?.students,
      route: "/admin/users",
      description: "Student accounts",
    },
    {
      label: "Teachers",
      value: counts?.teachers,
      route: "/admin/users",
      description: "Teacher accounts",
    },
    {
      label: "Classes",
      value: classCounts?.total,
      route: "/admin/classes",
      description: "School sections",
    },
    {
      label: "Subjects",
      value: subjectCounts?.total,
      route: "/admin/subjects",
      description: "Curriculum subjects",
    },
    {
      label: "Disabled Accounts",
      value: counts?.disabled,
      route: "/admin/users",
      description: "Accounts without access",
    },
  ];

  return (
    <PortalLayout
      role="admin"
      pageClassName="page-admin-dashboard"
      title={`Welcome back, ${adminName}`}
      description="Here's an overview of your AMA LMS."
    >
      <div className="admin-dashboard">
        {isDashboardLoading && (
          <p className="admin-dashboard-loading" role="status">
            Loading dashboard information...
          </p>
        )}

        <section className="admin-dashboard-cards" aria-label="System totals">
          {cards.map((card) => (
            <a
              className="dashboard-card admin-dashboard-card"
              href={card.route}
              key={card.label}
            >
              <h3>{card.label}</h3>
              <p>
                {card.value === undefined
                  ? usersLoading && card.route === "/admin/users" ||
                    subjectsLoading && card.label === "Subjects" ||
                    classesLoading && card.label === "Classes"
                    ? "…"
                    : "—"
                  : card.value}
              </p>
              <span>{card.description}</span>
            </a>
          ))}
        </section>

        <div className="admin-dashboard-main-grid">
          <section className="dashboard-section admin-dashboard-section">
            <div className="section-header admin-dashboard-section-header">
              <h3>Recent Users</h3>
              <a href="/admin/users">View all users →</a>
            </div>
            {usersLoading ? (
              <p className="admin-dashboard-state" role="status">
                Loading recent users...
              </p>
            ) : usersError ? (
              <div className="admin-dashboard-state" role="alert">
                <p>{usersError}</p>
                <button
                  type="button"
                  className="admin-dashboard-retry"
                  onClick={() => currentUser && loadUsers(currentUser)}
                >
                  Retry
                </button>
              </div>
            ) : recentUsers.length ? (
              <ul className="admin-recent-users">
                {recentUsers.map((user) => (
                  <li key={user.uid}>
                    <div>
                      <strong>{user.display_name || user.email || "Unnamed user"}</strong>
                      <span>{user.email || "Email unavailable"}</span>
                    </div>
                    <div className="admin-recent-user-meta">
                      <span>{user.role ? user.role[0].toUpperCase() + user.role.slice(1) : "Role unavailable"}</span>
                      <time>{formatDate(user.created_at)}</time>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="admin-dashboard-state">
                No users yet.{" "}
                <a href="/admin/users">Create your first account to get started.</a>
              </p>
            )}
          </section>

          <section className="dashboard-section admin-dashboard-section">
            <div className="section-header admin-dashboard-section-header">
              <h3>Quick Actions</h3>
            </div>
            <nav className="admin-quick-actions" aria-label="Quick actions">
              <a className="admin-quick-action primary" href="/admin/users">
                + Create Account
              </a>
              <a className="admin-quick-action" href="/admin/classes">
                + Add Class
              </a>
              <a className="admin-quick-action" href="/admin/subjects">
                Manage Subjects
              </a>
              <a className="admin-quick-action" href="/admin/users">
                View Users
              </a>
            </nav>
          </section>
        </div>

        <section className="dashboard-section admin-system-overview">
          <div className="section-header admin-dashboard-section-header">
            <h3>System Overview</h3>
          </div>
          <div className="admin-overview-grid">
            <div className="admin-overview-group">
              <h4>Accounts</h4>
              {usersLoading ? (
                <p>Loading account information...</p>
              ) : usersError ? (
                <div>
                  <p>{usersError}</p>
                  <button
                    type="button"
                    className="admin-dashboard-retry"
                    onClick={() => currentUser && loadUsers(currentUser)}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <>
                  <p>Active accounts: {counts.totalUsers - counts.disabled}</p>
                  <p>Disabled accounts: {counts.disabled}</p>
                  <p>Administrators: {counts.admins}</p>
                </>
              )}
            </div>
            <div className="admin-overview-group">
              <h4>Classes</h4>
              {classesError ? (
                <div>
                  <p>{classesError}</p>
                  <button
                    type="button"
                    className="admin-dashboard-retry"
                    onClick={() => currentUser && loadClasses(currentUser)}
                  >
                    Retry
                  </button>
                </div>
              ) : classCounts ? (
                <>
                  <p>Active classes: {classCounts.active}</p>
                  <p>Inactive classes: {classCounts.inactive}</p>
                  {!classCounts.total && (
                    <p>
                      No classes yet.{" "}
                      <a href="/admin/classes">Create a class to get started.</a>
                    </p>
                  )}
                </>
              ) : (
                <p>Loading class information...</p>
              )}
            </div>
            <div className="admin-overview-group">
              <h4>Subjects</h4>
              {subjectsLoading ? (
                <p>Loading subject information...</p>
              ) : subjectsError ? (
                <div>
                  <p>{subjectsError}</p>
                  <button
                    type="button"
                    className="admin-dashboard-retry"
                    onClick={() => currentUser && loadSubjects(currentUser)}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <>
                  <p>Total subjects: {subjectCounts.total}</p>
                  <p>Active subjects: {subjectCounts.active}</p>
                  {!subjectCounts.total && (
                    <p>
                      No subjects yet.{" "}
                      <a href="/admin/subjects">
                        Add a subject to begin organizing your curriculum.
                      </a>
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </section>
      </div>
    </PortalLayout>
  );
}
