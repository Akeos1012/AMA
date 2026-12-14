// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import TeacherClassGroup from "./TeacherClassGroup.jsx";

const names = ["Zed", "Ana", "Ben", "Cara", "Dan", "Eve", "Fay"];
const schoolClass = {
  id: "class-1",
  grade_level: "Grade 7",
  section: "A",
  status: "active",
  student_count: names.length,
  assigned_subjects: [{ id: "math", code: "MATH", name: "Math" }],
  students: names.map((name) => ({ uid: `uid-${name}`, name })),
};

afterEach(() => cleanup());

describe("My Classes student list modal", () => {
  it("opens the full sorted list, searches it, and closes with Escape", async () => {
    const user = userEvent.setup();
    render(<TeacherClassGroup title="Subject classes" classGroup={[schoolClass]} isAdvisory={false} />);

    expect(screen.getByText("+2 more students")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "View student list" }));

    const dialog = screen.getByRole("dialog", { name: "Students · Grade 7 - A" });
    expect(within(dialog).getByText("7 active students")).toBeTruthy();
    const items = within(dialog).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Ana", "Ben", "Cara", "Dan", "Eve", "Fay", "Zed"]);

    await user.type(within(dialog).getByRole("searchbox", { name: "Search students" }), "ca");
    expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Cara"]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows an empty state for a class without students", async () => {
    const user = userEvent.setup();
    render(
      <TeacherClassGroup
        title="Advisory"
        classGroup={[{ ...schoolClass, students: [], student_count: 0 }]}
        isAdvisory
      />,
    );
    await user.click(screen.getByRole("button", { name: "View student list" }));
    expect(screen.getByText("No active students in this class yet.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close student list" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
