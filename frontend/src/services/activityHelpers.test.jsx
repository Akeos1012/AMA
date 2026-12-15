import { describe, expect, it, vi } from "vitest";

vi.mock("./firebase.js", () => ({ auth: {} }));
vi.mock("./api.js", () => ({ authenticatedFetch: vi.fn() }));

import { fileProblems, MAX_FILE_MB, UPLOAD_LIMIT_LABEL } from "./activityHelpers.js";

const file = (name, kb) => ({ name, size: kb * 1024 });

describe("upload size checks (matching the server's 1 MB request limit)", () => {
  it("defaults to 1 MB", () => {
    expect(MAX_FILE_MB).toBe(1);
    expect(UPLOAD_LIMIT_LABEL).toBe("1 MB");
  });

  it("accepts small files and rejects one over the limit", () => {
    expect(fileProblems([file("a.pdf", 500)])).toBe("");
    expect(fileProblems([file("big.pdf", 1100)])).toBe('"big.pdf" is larger than 1 MB.');
  });

  it("checks the total of files uploaded together", () => {
    expect(fileProblems([file("a.pdf", 400), file("b.pdf", 400)])).toBe("");
    expect(fileProblems([file("a.pdf", 500), file("b.pdf", 500)])).toMatch(/must total less than 1 MB/);
  });
});
