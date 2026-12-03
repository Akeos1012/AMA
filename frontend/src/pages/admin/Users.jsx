import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { auth, getIdTokenResult, onAuthStateChanged, sendPasswordResetEmail } from "../../services/firebase.js";
import { authenticatedFetch } from "../../services/api.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import { parseUserCsv, userGrades } from "./users/userCsv.js";
import UserAccountDialog from "./users/UserAccountDialog.jsx";
import UsersCsvPreview from "./users/UsersCsvPreview.jsx";
import { isProfileIncomplete } from "../../utils/profileStatus.js";
import "./Users.css";

const USERS_ENDPOINT = "/api/admin/users";
const USERS_PER_PAGE = 10;

const emptyForm = {
  role: "",
  name: "",
  email: "",
  student_id: "",
  grade_level: "",
  section: "",
  sex: "",
  employee_id: "",
  department_subject: "",
  disabled: false,
};

function formatDate(timestamp) {
  if (!timestamp) return "Not set";
  const date = new Date(typeof timestamp === "number" ? timestamp : String(timestamp));
  return Number.isNaN(date.getTime()) ? "Not set" : new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(date);
}

function roleLabel(role) {
  return role === "student" ? "Student" : role === "teacher" ? "Teacher" : role === "admin" ? "Admin" : "Not set";
}

function readParams() {
  const params = new URLSearchParams(window.location.search);
  const role = ["student", "teacher", "admin"].includes(params.get("role")) ? params.get("role") : "";
  const status = ["active", "inactive", "profile"].includes(params.get("status")) ? params.get("status") : "";
  const grade = userGrades.includes(params.get("grade")) ? params.get("grade") : "";
  const sort = ["name", "role", "status", "created"].includes(params.get("sort")) ? params.get("sort") : "created";
  const direction = ["asc", "desc"].includes(params.get("dir")) ? params.get("dir") : "desc";
  const page = Math.max(1, Number.parseInt(params.get("page") || "1", 10) || 1);
  return { search: params.get("q") || "", role, status, grade, sort, direction, page };
}

function getPageNumbers(page, count) {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1);
  const values = [1, count, page - 1, page, page + 1].filter((value) => value >= 1 && value <= count);
  return [...new Set(values)].sort((a, b) => a - b);
}

export default function UsersPage() {
  const initial = useMemo(readParams, []);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState(initial.search);
  const [search, setSearch] = useState(initial.search);
  const [roleFilter, setRoleFilter] = useState(initial.role);
  const [statusFilter, setStatusFilter] = useState(initial.status);
  const [gradeFilter, setGradeFilter] = useState(initial.grade);
  const [sortKey, setSortKey] = useState(initial.sort);
  const [sortDirection, setSortDirection] = useState(initial.direction);
  const [page, setPage] = useState(initial.page);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusUser, setStatusUser] = useState(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [openMenuUid, setOpenMenuUid] = useState("");
  const [message, setMessage] = useState(null);
  const [csvPreview, setCsvPreview] = useState(null);
  const [csvError, setCsvError] = useState("");
  const [highlightUid, setHighlightUid] = useState("");
  const csvInputRef = useRef(null);
  const menuRef = useRef(null);
  const menuToggleRef = useRef(null);
  const modalTriggerRef = useRef(null);
  const loadRequestId = useRef(0);

  const loadUsers = useCallback(async () => {
    if (!auth.currentUser) return;
    const requestId = ++loadRequestId.current;
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch(auth.currentUser, USERS_ENDPOINT);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.detail === "string" ? body.detail : `Could not load users (${response.status}).`);
      }
      const data = await response.json();
      if (requestId === loadRequestId.current) {
        setUsers(Array.isArray(data) ? data : []);
      }
    } catch (loadError) {
      if (requestId === loadRequestId.current) {
        setError(loadError.message || "Could not load users.");
      }
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) { window.location.replace("/login"); return; }
      const token = await getIdTokenResult(user, true).catch(() => null);
      if (!token || token.claims.role !== "admin") { window.location.replace("/login?notice=unconfigured"); return; }
      if (mounted) await loadUsers();
    });
    return () => { mounted = false; unsubscribe(); };
  }, [loadUsers]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setSearch(searchInput), 300);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [search, roleFilter, statusFilter, gradeFilter]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (search) params.set("q", search);
    if (roleFilter) params.set("role", roleFilter);
    if (statusFilter) params.set("status", statusFilter);
    if (gradeFilter) params.set("grade", gradeFilter);
    if (sortKey !== "created") params.set("sort", sortKey);
    if (sortKey === "created" ? sortDirection !== "desc" : true) params.set("dir", sortDirection);
    if (page !== 1) params.set("page", String(page));
    const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}`;
    window.history.replaceState({}, "", next);
  }, [search, roleFilter, statusFilter, gradeFilter, sortKey, sortDirection, page]);

  useEffect(() => {
    if (!openMenuUid) return undefined;
    const outside = (event) => {
      if (!menuRef.current?.contains(event.target)) setOpenMenuUid("");
    };
    const escape = (event) => {
      if (event.key === "Escape") {
        setOpenMenuUid("");
        menuToggleRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [openMenuUid]);

  useEffect(() => {
    if (!isModalOpen && !statusUser) modalTriggerRef.current?.focus();
  }, [isModalOpen, statusUser]);

  const filtered = useMemo(() => {
    const term = search.toLowerCase().trim();
    const result = users.filter((user) => {
      const id = user.role === "student" ? user.student_id : user.role === "teacher" ? user.employee_id : "";
      const matchesSearch = !term || [user.display_name, user.email, id].some((value) => String(value || "").toLowerCase().includes(term));
      const matchesRole = !roleFilter || user.role === roleFilter;
      const matchesStatus = !statusFilter ||
        (statusFilter === "active" ? !user.disabled : statusFilter === "inactive" ? user.disabled : isProfileIncomplete(user.profile_status));
      const matchesGrade = !gradeFilter || (roleFilter === "student" && user.role === "student" && user.grade_level === gradeFilter);
      return matchesSearch && matchesRole && matchesStatus && matchesGrade;
    });
    result.sort((a, b) => {
      let first;
      let second;
      if (sortKey === "name") {
        first = (a.display_name || "").toLowerCase() || (a.email || "").toLowerCase();
        second = (b.display_name || "").toLowerCase() || (b.email || "").toLowerCase();
      } else if (sortKey === "role") {
        first = roleLabel(a.role); second = roleLabel(b.role);
      } else if (sortKey === "status") {
        first = a.disabled ? "Inactive" : "Active"; second = b.disabled ? "Inactive" : "Active";
      } else {
        first = Number(a.created_at || 0); second = Number(b.created_at || 0);
      }
      const compared = typeof first === "number" ? first - second : String(first).localeCompare(String(second));
      return sortDirection === "asc" ? compared : -compared;
    });
    return result;
  }, [users, search, roleFilter, statusFilter, gradeFilter, sortKey, sortDirection]);

  useEffect(() => {
    if (roleFilter !== "student" && gradeFilter) setGradeFilter("");
  }, [roleFilter, gradeFilter]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / USERS_PER_PAGE));
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const visible = filtered.slice((page - 1) * USERS_PER_PAGE, page * USERS_PER_PAGE);
  const totalStudents = users.filter((user) => user.role === "student").length;
  const totalTeachers = users.filter((user) => user.role === "teacher").length;
  const totalAdmins = users.filter((user) => user.role === "admin").length;
  const totalInactive = users.filter((user) => user.disabled).length;
  const incompleteCount = users.filter((user) => isProfileIncomplete(user.profile_status)).length;
  const hasFilters = Boolean(search || roleFilter || statusFilter || gradeFilter);

  function clearFilters() {
    setSearchInput("");
    setSearch("");
    setRoleFilter("");
    setStatusFilter("");
    setGradeFilter("");
  }

  function setCardFilter(kind) {
    if (kind === "total") { setRoleFilter(""); setStatusFilter(""); }
    if (kind === "student" || kind === "teacher" || kind === "admin") { setRoleFilter(kind); setStatusFilter(""); }
    if (kind === "inactive") { setStatusFilter("inactive"); setRoleFilter(""); }
  }

  function changeSort(nextKey) {
    if (sortKey !== nextKey) { setSortKey(nextKey); setSortDirection("asc"); }
    else if (sortDirection === "asc") setSortDirection("desc");
    else { setSortKey("created"); setSortDirection("desc"); }
    setPage(1);
  }

  function openCreate(event) {
    modalTriggerRef.current = event.currentTarget;
    setEditingUser(null);
    setForm(emptyForm);
    setFormError("");
    setIsModalOpen(true);
  }

  function openEdit(user, event, focusedField = "") {
    modalTriggerRef.current = event?.currentTarget || null;
    setEditingUser(user);
    setForm({
      role: user.role,
      name: user.display_name || "",
      email: user.email || "",
      student_id: user.student_id || "",
      grade_level: user.grade_level || "",
      section: user.section || "",
      sex: user.sex || "",
      employee_id: user.employee_id || "",
      department_subject: user.department_subject || "",
      disabled: Boolean(user.disabled),
    });
    setFormError("");
    setIsModalOpen(true);
  }

  function closeDialog() { setIsModalOpen(false); setEditingUser(null); setForm(emptyForm); setFormError(""); }

  async function submitAccount(event) {
    event.preventDefault();
    setFormError("");
    const name = form.name.trim();
    if (name.length < 2 || name.length > 100) { setFormError("Full name must be between 2 and 100 characters."); document.getElementById("user-name")?.focus(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) { setFormError("Enter a valid email address."); document.getElementById("user-email")?.focus(); return; }
    setIsSubmitting(true);
    try {
      const body = {
        name,
        email: form.email.trim(),
        role: form.role,
        ...(form.role === "student" ? { student_id: form.student_id.trim(), grade_level: form.grade_level, section: form.section.trim(), sex: form.sex } : {}),
        ...(form.role === "teacher" ? { employee_id: form.employee_id.trim(), department_subject: form.department_subject.trim() } : {}),
      };
      if (editingUser) {
        body.disabled = form.disabled;
        const response = await authenticatedFetch(auth.currentUser, `${USERS_ENDPOINT}/${encodeURIComponent(editingUser.uid)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.detail || "Account update failed."); }
        setMessage({ type: "success", text: "Account updated." });
      } else {
        const response = await authenticatedFetch(auth.currentUser, USERS_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.detail || "Account creation failed."); }
        setHighlightUid((await response.json()).uid);
        setMessage({ type: "success", text: "Account created." });
      }
      closeDialog();
      await loadUsers();
      window.setTimeout(() => setHighlightUid(""), 3000);
    } catch (submitError) {
      setFormError(submitError.message || "The server could not complete the request.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function confirmStatus() {
    if (!statusUser) return;
    setIsUpdating(true);
    try {
      const response = await authenticatedFetch(auth.currentUser, `${USERS_ENDPOINT}/${encodeURIComponent(statusUser.uid)}/status`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ disabled: !statusUser.disabled }) });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.detail || "Status update failed."); }
      setMessage({ type: "success", text: statusUser.disabled ? "Account activated." : "Account deactivated." });
      setStatusUser(null);
      await loadUsers();
    } catch (statusError) {
      setMessage({ type: "error", text: statusError.message });
    } finally { setIsUpdating(false); }
  }

  async function sendReset(user) {
    setOpenMenuUid("");
    try {
      const response = await authenticatedFetch(auth.currentUser, `${USERS_ENDPOINT}/${encodeURIComponent(user.uid)}/password-reset`, { method: "POST" });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.detail || "Unable to send the password reset email."); }
      const target = await response.json();
      await sendPasswordResetEmail(auth, target.email);
      setMessage({ type: "success", text: `Password reset email sent to ${target.email}.` });
    } catch (resetError) {
      setMessage({ type: "error", text: resetError.code ? (resetError.code === "auth/invalid-email" ? "The account email is invalid." : "Unable to send the password reset email. Please try again.") : resetError.message });
    }
  }

  function handleCsv(file) {
    setCsvError("");
    setCsvPreview(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) { setCsvError("Choose a CSV file."); return; }
    if (file.size > 5 * 1024 * 1024) { setCsvError("CSV files must be 5 MB or smaller."); return; }
    file.text().then((text) => setCsvPreview(parseUserCsv(text, file.name))).catch((parseError) => setCsvError(parseError.message || "Could not read this CSV file."));
  }

  const sortHeader = (key, label) => (
    <th scope="col" aria-sort={sortKey === key ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="users-sort-button" onClick={() => changeSort(key)}>
        {label}
        {sortKey === key && <svg viewBox="0 0 12 12" aria-hidden="true"><path d={sortDirection === "asc" ? "m2 7 4-4 4 4" : "m2 5 4 4 4-4"} fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>}
      </button>
    </th>
  );

  const cards = [
    ["total", "Total Users", users.length],
    ["student", "Students", totalStudents],
    ["teacher", "Teachers", totalTeachers],
    ["admin", "Admins", totalAdmins],
    ["inactive", "Inactive", totalInactive],
  ];

  return (
    <PortalLayout role="admin" pageClassName="page-admin-users" title="Users" description="Manage registered students, teachers, and administrators."
      headerAction={<div className="users-header-actions">
        <input ref={csvInputRef} className="users-csv-input" type="file" accept=".csv,text/csv" onChange={(event) => { handleCsv(event.target.files?.[0]); event.target.value = ""; }} />
        <button type="button" className="secondary-button" onClick={() => csvInputRef.current?.click()}>Import CSV</button>
        <button type="button" id="create-user-button" className="primary-button" onClick={openCreate}>+ Create Account</button>
      </div>}
    >
      <div className="users-page">
        <small className="users-summary-caption">Counts include all users, independent of filters.</small>
        <section className="users-summary-cards" aria-label="User account summary">
          {cards.map(([kind, label, count]) => {
            const active = kind === "total" ? !roleFilter && !statusFilter : kind === "inactive" ? statusFilter === "inactive" : roleFilter === kind;
            return <button type="button" key={kind} className={`users-summary-card${active ? " active" : ""}`} aria-pressed={active} onClick={() => setCardFilter(kind)}>
              <span>{label}</span><strong>{loading ? "—" : count}</strong>
            </button>;
          })}
        </section>

        {incompleteCount > 0 && <div className="users-incomplete-alert"><span>{incompleteCount} {incompleteCount === 1 ? "user has" : "users have"} an incomplete profile.</span><button type="button" className="secondary-button" onClick={() => setStatusFilter("profile")}>Review</button></div>}

        <div className="users-toolbar" role="search">
          <label className="users-search-field" htmlFor="user-search"><span>Search</span><input id="user-search" type="search" placeholder="Search by name, email, or ID" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} /></label>
          <label htmlFor="role-filter"><span>Role</span><select id="role-filter" value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}><option value="">All Roles</option><option value="student">Student</option><option value="teacher">Teacher</option><option value="admin">Admin</option></select></label>
          <label htmlFor="status-filter"><span>Status</span><select id="status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="">All Statuses</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="profile">Profile Incomplete</option></select></label>
          <label htmlFor="grade-filter"><span>Grade Level</span><select id="grade-filter" value={gradeFilter} disabled={roleFilter !== "student"} title={roleFilter !== "student" ? "Only applies to students." : undefined} onChange={(event) => setGradeFilter(event.target.value)}><option value="">All Grades</option>{userGrades.map((grade) => <option value={grade} key={grade}>{grade}</option>)}</select></label>
        </div>
        {hasFilters && <button type="button" className="users-clear-filters" onClick={clearFilters}>Clear filters</button>}
        {csvError && <p className="form-message error users-inline-message" role="alert">{csvError}</p>}

        <section className="users-container">
          {loading ? <div className="users-skeletons" aria-label="Loading users">{Array.from({ length: 4 }, (_, index) => <div className="users-skeleton-row" key={index} />)}</div> :
            error ? <div className="users-empty-state" role="alert"><p>Could not load users.</p><p>{error}</p><button type="button" className="secondary-button" onClick={loadUsers}>Try again</button></div> :
            users.length === 0 ? <div className="users-empty-state"><p>No users yet.</p><button type="button" className="primary-button" onClick={openCreate}>+ Create Account</button></div> :
            filtered.length === 0 ? <div className="users-empty-state"><p>No users match your filters.</p><button type="button" className="secondary-button" onClick={clearFilters}>Clear filters</button></div> : (
              <>
                <div className="users-table-wrap">
                  <table className="users-table">
                    <thead><tr>{sortHeader("name", "User")}{sortHeader("role", "Role")}<th scope="col">ID</th>{sortHeader("status", "Status")}{sortHeader("created", "Created")}<th scope="col" className="users-actions-column">Actions</th></tr></thead>
                    <tbody>{visible.map((user) => {
                      const name = user.display_name || "Unnamed user";
                      const isOwn = user.uid === auth.currentUser?.uid;
                      const profileIncomplete = isProfileIncomplete(user.profile_status);
                      const id = user.role === "student" ? user.student_id : user.role === "teacher" ? user.employee_id : null;
                      const deactivateBlocked = isOwn ? "You can't deactivate your own account." : user.role === "admin" && !user.disabled && users.filter((item) => item.role === "admin" && !item.disabled).length <= 1 ? "At least one active admin is required." : "";
                      const roleChangeBlocked = isOwn ? "You can't change your own role." : user.role === "admin" && users.filter((item) => item.role === "admin" && !item.disabled).length <= 1 ? "At least one active admin is required." : "";
                      return <tr key={user.uid} className={`${user.disabled ? "inactive" : ""}${highlightUid === user.uid ? " highlight" : ""}`}>
                        <td className="users-user-cell"><strong className={user.display_name ? "" : "muted-italic"} title={name}>{name}</strong>{isOwn && <span className="users-you-badge">You</span>}<span className="users-email" title={user.email || ""}>{user.email || "Not set"}</span></td>
                        <td><span className={`users-role users-role-${user.role || "unknown"}`}>{roleLabel(user.role)}</span></td>
                        <td className="users-id" title={id || "Not set"}>{id || <span className="muted-text">Not set</span>}</td>
                        <td><span className={`users-status ${user.disabled ? "inactive" : "active"}`}><i />{user.disabled ? "Inactive" : "Active"}</span>{profileIncomplete && <span className="users-profile-badge">Profile incomplete</span>}</td>
                        <td>{formatDate(user.created_at)}</td>
                        <td className="users-actions">
                          <button type="button" className="users-edit-button" aria-label={`Edit ${name === "Unnamed user" ? user.email || "user" : name}`} onClick={(event) => openEdit(user, event)}>Edit</button>
                          <div className="users-overflow" ref={openMenuUid === user.uid ? menuRef : null}>
                            <button type="button" className="users-overflow-toggle" ref={openMenuUid === user.uid ? menuToggleRef : null} aria-label={`More actions for ${name === "Unnamed user" ? user.email || "user" : name}`} aria-haspopup="menu" aria-expanded={openMenuUid === user.uid} onClick={(event) => { event.stopPropagation(); setOpenMenuUid(openMenuUid === user.uid ? "" : user.uid); }}>⋯</button>
                            {openMenuUid === user.uid && <div className="users-overflow-menu" role="menu" aria-label={`Actions for ${name}`}>
                              <button type="button" role="menuitem" onClick={() => sendReset(user)} disabled={!user.email} title={!user.email ? "This account has no registered email." : undefined}>Send password reset email</button>
                              {profileIncomplete && <button type="button" role="menuitem" onClick={(event) => { setOpenMenuUid(""); openEdit(user, event); }}>Complete profile</button>}
                              <button type="button" role="menuitem" className={user.disabled ? "" : "destructive"} disabled={Boolean(deactivateBlocked)} title={deactivateBlocked || undefined} onClick={() => { setOpenMenuUid(""); setStatusUser(user); }}>{user.disabled ? "Activate account" : "Deactivate account"}</button>
                            </div>}
                          </div>
                        </td>
                      </tr>;
                    })}</tbody>
                  </table>
                </div>
              </>
            )}
          {!loading && !error && filtered.length > 0 && <div className="users-list-footer">
            <span>{filtered.length === 1 ? "1 user" : pageCount <= 1 ? `${filtered.length} users` : `Showing ${(page - 1) * USERS_PER_PAGE + 1}-${Math.min(page * USERS_PER_PAGE, filtered.length)} of ${filtered.length} users`}</span>
            {pageCount > 1 && <nav aria-label="User list pages"><button type="button" className="users-page-button" disabled={page === 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button>{getPageNumbers(page, pageCount).map((number, index, numbers) => <React.Fragment key={number}>{index > 0 && number - numbers[index - 1] > 1 && <span aria-hidden="true">…</span>}<button type="button" className={`users-page-button${page === number ? " active" : ""}`} aria-current={page === number ? "page" : undefined} onClick={() => setPage(number)}>{number}</button></React.Fragment>)}<button type="button" className="users-page-button" disabled={page === pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Next</button></nav>}
          </div>}
        </section>
      </div>

      <UserAccountDialog isOpen={isModalOpen} editingUser={editingUser} form={form} createError={formError} isSubmitting={isSubmitting} grades={userGrades} editingRoleLabel={roleLabel(editingUser?.role)} onClose={closeDialog} onFormChange={(event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }))} onCreate={submitAccount} onEdit={submitAccount} />

      {statusUser && <div className="modal-overlay active" onClick={(event) => { if (event.target === event.currentTarget && !isUpdating) setStatusUser(null); }}>
        <section className="modal users-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="status-title">
          <div className="modal-header"><div><h3 id="status-title">{statusUser.disabled ? "Activate" : "Deactivate"} {statusUser.display_name || statusUser.email || "this user"}?</h3></div><button type="button" className="modal-close" aria-label="Close" onClick={() => setStatusUser(null)}>×</button></div>
          <div className="users-confirm-content"><p>{statusUser.disabled ? "The account will be able to sign in again." : "The user can no longer sign in. Records are not deleted, and the account can be reactivated."}</p>{statusUser.role === "teacher" && <p>Advisory classes and teaching assignments remain unchanged.</p>}{statusUser.role === "student" && statusUser.grade_level && <p>Current class: {statusUser.grade_level}{statusUser.section ? ` - ${statusUser.section}` : ""}.</p>}<div className="modal-actions"><button type="button" className="secondary-button" autoFocus disabled={isUpdating} onClick={() => setStatusUser(null)}>Cancel</button><button type="button" className={statusUser.disabled ? "primary-button" : "users-confirm-disable"} disabled={isUpdating} onClick={confirmStatus}>{isUpdating ? "Updating..." : statusUser.disabled ? "Activate" : "Deactivate"}</button></div></div>
        </section>
      </div>}

      <UsersCsvPreview preview={csvPreview} onClose={() => setCsvPreview(null)} users={users} />
      {message && <div className={`users-toast ${message.type}`} role="status" aria-live="polite">{message.text}<button type="button" aria-label="Dismiss notification" onClick={() => setMessage(null)}>×</button></div>}
    </PortalLayout>
  );
}
