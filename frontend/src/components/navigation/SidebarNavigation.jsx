import React, { useState } from "react";
import navigationConfig from "./navigationConfig.js";

const iconPaths = {
  home: (
    <>
      <path d="M3 10.5 10 4l7 6.5" />
      <path d="M5 9.5V17h10V9.5M8 17v-4h4v4" />
    </>
  ),
  users: (
    <>
      <circle cx="8" cy="7" r="3" />
      <path d="M2.5 17v-1.5a5.5 5.5 0 0 1 11 0V17zM14 4.5a3 3 0 0 1 0 5.8M15 12a4 4 0 0 1 2.5 3.7V17" />
    </>
  ),
  person: (
    <>
      <circle cx="10" cy="6.5" r="3" />
      <path d="M4 17v-1a6 6 0 0 1 12 0v1" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="14" height="14" rx="1.5" />
      <path d="M3 8h14M8 8v9M12 8v9" />
    </>
  ),
  document: (
    <>
      <path d="M4 3.5h9l3 3V17H4z" />
      <path d="M13 3.5v3h3M7 10h6M7 13h6" />
    </>
  ),
  settings: (
    <>
      <circle cx="10" cy="10" r="3" />
      <path d="m8 2.8.5 1.6a6 6 0 0 1 3 0l.5-1.6 2 .8-.7 1.6a6 6 0 0 1 2.1 2.1l1.6-.7.8 2-1.6.5a6 6 0 0 1 0 3l1.6.5-.8 2-1.6-.7a6 6 0 0 1-2.1 2.1l.7 1.6-2 .8-.5-1.6a6 6 0 0 1-3 0l-.5 1.6-2-.8.7-1.6a6 6 0 0 1-2.1-2.1l-1.6.7-.8-2 1.6-.5a6 6 0 0 1 0-3l-1.6-.5.8-2 1.6.7a6 6 0 0 1 2.1-2.1l-.7-1.6z" />
    </>
  ),
  "book-open": (
    <>
      <path d="M3 4.5c2.4-.8 4.7-.4 7 1v11c-2.3-1.4-4.6-1.8-7-1zM17 4.5c-2.4-.8-4.7-.4-7 1v11c2.3-1.4 4.6-1.8 7-1z" />
      <path d="M10 5.5v11" />
    </>
  ),
  "clipboard-check": (
    <>
      <rect x="4" y="4" width="12" height="13" rx="1.5" />
      <path d="M7 4V2.8h6V4M7 9h3M7 13l1.5 1.5L12 11" />
    </>
  ),
  chart: (
    <>
      <path d="M3 3v14h14" />
      <path d="M6 13v-3M10 13V6M14 13V8" />
    </>
  ),
};

function NavigationIcon({ name }) {
  return (
    <svg
      className="nav-icon-svg"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {iconPaths[name]}
    </svg>
  );
}

export default function SidebarNavigation({ role, activePath }) {
  const links = navigationConfig[role];
  const normalizedActivePath = activePath.replace(/\/+$/, "") || "/";
  const [dismissedTooltip, setDismissedTooltip] = useState(null);

  if (!links) {
    throw new Error(`No sidebar navigation is configured for role "${role}".`);
  }

  return (
    <nav className="sidebar-nav" aria-label="Main navigation">
      {links.map((link) => {
        const active = link.match
          ? link.match(normalizedActivePath)
          : normalizedActivePath === link.route;
        return (
          <a
            href={link.route}
            className={`nav-link${active ? " active" : ""}`}
            aria-current={active ? "page" : undefined}
            aria-label={link.label}
            data-tooltip={link.label}
            data-tooltip-dismissed={
              dismissedTooltip === link.route ? "true" : undefined
            }
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setDismissedTooltip(link.route);
              }
            }}
            onFocus={() => setDismissedTooltip(null)}
            onMouseEnter={() => setDismissedTooltip(null)}
            key={link.route}
          >
            <span className="nav-icon">
              <NavigationIcon name={link.icon} />
            </span>
            <span className="nav-label">{link.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
