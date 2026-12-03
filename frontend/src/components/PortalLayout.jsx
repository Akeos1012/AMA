import React, { useEffect, useRef, useState } from "react";
import { auth, signOut } from "../services/firebase.js";
import SidebarNavigation from "./navigation/SidebarNavigation.jsx";
import "./PortalLayout.css";
import "./navigation/SidebarNavigation.css";

const SIDEBAR_STORAGE_KEY = "admin-sidebar-collapsed";
const SIDEBAR_ID = "portal-navigation-sidebar";

function getInitialCollapsedState() {
  if (document.documentElement.dataset.portalSidebarCollapsed === "true") {
    return true;
  }
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export default function PortalLayout({
  role,
  pageClassName,
  title,
  description,
  headerAction,
  children,
}) {
  const [collapsed, setCollapsed] = useState(getInitialCollapsedState);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 1280);
  const [logoutTooltipDismissed, setLogoutTooltipDismissed] = useState(false);
  const desktopHamburgerRef = useRef(null);
  const drawerOpenerRef = useRef(null);
  const drawerRef = useRef(null);

  useEffect(() => {
    document.documentElement.dataset.portalSidebarCollapsed = String(collapsed);
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed));
    } catch {
      // The in-memory state still works when storage is unavailable.
    }
  }, [collapsed]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const drawer = drawerRef.current;
    drawer?.querySelector(".drawer-close")?.focus();

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawer) return;
      const items = [
        ...drawer.querySelectorAll(
          'a[href]:not([hidden]), button:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"]):not([hidden])',
        ),
      ];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      const focusTarget =
        window.innerWidth >= 1280
          ? desktopHamburgerRef.current
          : drawerOpenerRef.current;
      focusTarget?.focus();
    };
  }, [drawerOpen]);

  useEffect(() => {
    function handleResize() {
      const mobile = window.innerWidth < 1280;
      setIsMobile(mobile);
      if (!mobile) setDrawerOpen(false);
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  function openDrawer(event) {
    drawerOpenerRef.current = event.currentTarget;
    setDrawerOpen(true);
  }

  async function handleLogout() {
    try {
      await signOut(auth);
      window.location.replace("/login");
    } catch (error) {
      console.error("Could not sign out:", error);
    }
  }

  return (
    <div
      className={`dashboard dashboard-${role}${collapsed ? " sidebar-collapsed" : ""}${pageClassName ? ` ${pageClassName}` : ""}`}
    >
      <header className="mobile-admin-bar">
        <button
          type="button"
          className="mobile-menu-button"
          aria-label="Open navigation menu"
          aria-expanded={drawerOpen}
          aria-controls={SIDEBAR_ID}
          onClick={openDrawer}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <span className="mobile-brand">AMA LMS</span>
        {title && <span className="mobile-page-title">{title}</span>}
      </header>

      {drawerOpen && (
        <div
          className="drawer-overlay"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <aside
        id={SIDEBAR_ID}
        ref={drawerRef}
        className={`sidebar${drawerOpen ? " drawer-open" : ""}`}
        role={isMobile && drawerOpen ? "dialog" : undefined}
        aria-modal={isMobile && drawerOpen ? "true" : undefined}
        aria-labelledby="portal-sidebar-title"
        aria-hidden={isMobile && !drawerOpen ? "true" : undefined}
        inert={isMobile && !drawerOpen ? true : undefined}
      >
        <div className="sidebar-header">
          <button
            ref={desktopHamburgerRef}
            type="button"
            className="sidebar-toggle"
            hidden={isMobile}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls={SIDEBAR_ID}
            onClick={() => setCollapsed((value) => !value)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <button
            type="button"
            className="drawer-close"
            hidden={!isMobile}
            aria-label="Close navigation menu"
            aria-expanded={drawerOpen}
            aria-controls={SIDEBAR_ID}
            onClick={() => setDrawerOpen(false)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
          <div className="sidebar-brand">
            <h1 id="portal-sidebar-title">AMA LMS</h1>
            <p>{role[0].toUpperCase() + role.slice(1)} Portal</p>
          </div>
        </div>

        <div
          className="sidebar-navigation"
          onClick={(event) => {
            if (event.target.closest("a")) setDrawerOpen(false);
          }}
        >
          <SidebarNavigation role={role} activePath={window.location.pathname} />
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="logout-link"
            onClick={handleLogout}
            aria-label="Logout"
            data-tooltip="Logout"
            data-tooltip-dismissed={logoutTooltipDismissed ? "true" : undefined}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setLogoutTooltipDismissed(true);
              }
            }}
            onFocus={() => setLogoutTooltipDismissed(false)}
            onMouseEnter={() => setLogoutTooltipDismissed(false)}
          >
            <span className="logout-icon" aria-hidden="true">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 3H4.5A1.5 1.5 0 0 0 3 4.5v11A1.5 1.5 0 0 0 4.5 17H8M11 6l4 4-4 4M7 10h8" />
              </svg>
            </span>
            <span className="logout-label">Logout</span>
          </button>
        </div>
      </aside>

      <main
        className="dashboard-content"
        aria-hidden={drawerOpen ? "true" : undefined}
        inert={drawerOpen ? true : undefined}
      >
        <header className="dashboard-header">
          <div>
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
          {headerAction}
        </header>
        {children}
      </main>
    </div>
  );
}
