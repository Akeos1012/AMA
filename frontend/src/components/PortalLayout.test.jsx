// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PortalLayout from "./PortalLayout.jsx";

vi.mock("../services/firebase.js", () => ({
  auth: {},
  signOut: vi.fn(),
}));

const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");

function setViewportWidth(width) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.dataset.portalSidebarCollapsed = "false";
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
  Object.defineProperty(window, "innerWidth", originalInnerWidth);
});

describe("PortalLayout shared navigation", () => {
  it("uses the shared role navigation and keeps the desktop rail toggle", async () => {
    setViewportWidth(1280);
    const user = userEvent.setup();
    const { container } = render(
      <PortalLayout role="teacher" title="Classes" description="Your classes">
        <p>Page content</p>
      </PortalLayout>,
    );

    expect(
      screen.getByRole("link", { name: "My Classes" }).getAttribute("href"),
    ).toBe("/teacher/classes");
    const collapseButton = screen.getByRole("button", {
      name: "Collapse sidebar",
    });
    expect(collapseButton.getAttribute("aria-expanded")).toBe("true");

    await user.click(collapseButton);
    expect(container.firstChild.className).toContain("sidebar-collapsed");
    expect(
      screen.getByRole("button", { name: "Expand sidebar" }).getAttribute(
        "aria-expanded",
      ),
    ).toBe("false");
  });

  it("opens an accessible mobile drawer and restores focus when Escape closes it", async () => {
    setViewportWidth(1024);
    const user = userEvent.setup();
    render(
      <PortalLayout role="student" title="Lessons" description="Your lessons">
        <p>Page content</p>
      </PortalLayout>,
    );

    const opener = screen.getByRole("button", {
      name: "Open navigation menu",
    });
    await user.click(opener);

    const dialog = screen.getByRole("dialog", { name: "AMA LMS" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("link", { name: "Results" }).getAttribute("href")).toBe(
      "/student/results",
    );
    expect(document.querySelector("main").hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close navigation menu" }),
    );
    expect(document.body.style.overflow).toBe("hidden");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("");
  });
});
