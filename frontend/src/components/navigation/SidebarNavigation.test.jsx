// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import SidebarNavigation from "./SidebarNavigation.jsx";

afterEach(cleanup);

const expectedNavigation = [
  {
    role: "admin",
    activePath: "/admin/classes",
    items: [
      ["Dashboard", "/admin/dashboard"],
      ["Users", "/admin/users"],
      ["Teachers", "/admin/teachers"],
      ["Classes", "/admin/classes"],
      ["Subjects", "/admin/subjects"],
      ["Settings", "/admin/settings"],
    ],
  },
  {
    role: "teacher",
    activePath: "/teacher/classes",
    items: [
      ["Dashboard", "/teacher/dashboard"],
      ["My Classes", "/teacher/classes"],
      ["Advisory Class", "/teacher/advisory"],
      ["Lessons", "/teacher/lessons"],
      ["Quizzes", "/teacher/quizzes"],
      ["Activities", "/teacher/activities"],
      ["Calendar", "/teacher/calendar"],
      ["HRIS", "/teacher/attendance"],
      ["Faculty Load", "/teacher/faculty-load"],
      ["Grading Sheet", "/teacher/grading-sheet"],
      ["Grade Setup", "/teacher/grade-setup"],
      ["Reports", "/teacher/reports"],
      ["Faculty Profile", "/teacher/profile"],
      ["Password", "/teacher/password"],
    ],
  },
  {
    role: "student",
    activePath: "/student/results",
    items: [
      ["Dashboard", "/student/dashboard"],
      ["Lessons", "/student/lessons"],
      ["Quizzes", "/student/quizzes"],
      ["Activities", "/student/activities"],
      ["Calendar", "/student/calendar"],
      ["Results", "/student/results"],
    ],
  },
];

describe("SidebarNavigation", () => {
  it.each(expectedNavigation)(
    "renders the existing $role links and active route",
    ({ role, activePath, items }) => {
      render(<SidebarNavigation role={role} activePath={activePath} />);
      const nav = screen.getByRole("navigation", { name: "Main navigation" });
      const links = within(nav).getAllByRole("link");

      expect(
        links.map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual(items);
      expect(
        within(nav)
          .getByRole("link", {
            name: items.find((item) => item[1] === activePath)[0],
          })
          .getAttribute("aria-current"),
      ).toBe("page");
      const icons = [...nav.querySelectorAll("svg")];
      expect(icons).toHaveLength(items.length);
      expect(
        icons.every(
          (icon) =>
            icon.getAttribute("fill") === "none" &&
            icon.getAttribute("stroke-width") === "1.6",
        ),
      ).toBe(true);
    },
  );
});
