// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./pages/ApiDocs.jsx", () => ({
  default: () => "API docs page",
}));

import App from "./App.jsx";

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

it("renders the API docs page at /api-docs", async () => {
  window.history.replaceState({}, "", "/api-docs");
  render(<App />);

  expect(await screen.findByText("API docs page")).toBeTruthy();
});
