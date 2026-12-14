// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithPopup: vi.fn(),
  getIdTokenResult: vi.fn(),
  signOut: vi.fn(async () => {}),
  authenticatedFetch: vi.fn(async () => ({ ok: true })),
  setCustomParameters: vi.fn(),
}));

vi.mock("../services/firebase.js", () => ({
  auth: { name: "auth" },
  getIdTokenResult: (...args) => mocks.getIdTokenResult(...args),
  GoogleAuthProvider: class {
    setCustomParameters(params) {
      mocks.setCustomParameters(params);
    }
  },
  sendPasswordResetEmail: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signInWithPopup: (...args) => mocks.signInWithPopup(...args),
  signOut: (...args) => mocks.signOut(...args),
}));
vi.mock("../services/api.js", () => ({
  authenticatedFetch: (...args) => mocks.authenticatedFetch(...args),
}));
vi.mock("../../assets/images/signin-bg.jpg", () => ({ default: "bg.jpg" }));

import SignInForm from "./SignInForm.jsx";

const assign = vi.fn();

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockClear());
  assign.mockClear();
  vi.stubGlobal("location", { ...window.location, assign, search: "" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function googleUser(email, emailVerified = true) {
  return { uid: "u1", email, emailVerified };
}

// The Google button is commented out in SignInForm.jsx for now.
// Change describe.skip back to describe when it is turned on again.
describe("Google sign-in is turned off", () => {
  it("does not show the button even when a domain is configured", () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "ama.edu.ph");
    render(<SignInForm />);
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).toBeNull();
  });
});

describe.skip("Sign in with Google", () => {
  it("is hidden when no school domain is configured", () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "");
    render(<SignInForm />);
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).toBeNull();
  });

  it("signs a registered school account in and routes by role", async () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "@AMA.edu.ph");
    mocks.signInWithPopup.mockResolvedValue({ user: googleUser("Teacher@ama.edu.ph") });
    mocks.getIdTokenResult.mockResolvedValue({ claims: { role: "teacher" } });
    render(<SignInForm />);

    await userEvent.click(screen.getByRole("button", { name: "Sign in with Google (@ama.edu.ph)" }));

    expect(mocks.setCustomParameters).toHaveBeenCalledWith({
      hd: "ama.edu.ph",
      prompt: "select_account",
    });
    expect(assign).toHaveBeenCalledWith("/teacher/dashboard");
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.authenticatedFetch).not.toHaveBeenCalled();
  });

  it("rejects other domains, discards the new account, and signs out", async () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "ama.edu.ph");
    const user = googleUser("someone@gmail.com");
    mocks.signInWithPopup.mockResolvedValue({ user });
    mocks.getIdTokenResult.mockResolvedValue({ claims: {} });
    render(<SignInForm />);

    await userEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));

    expect(await screen.findByText("Use your @ama.edu.ph school account to sign in with Google.")).toBeTruthy();
    expect(mocks.authenticatedFetch).toHaveBeenCalledWith(user, "/api/auth/google/unregistered", {
      method: "POST",
    });
    expect(mocks.signOut).toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("tells an unregistered school account to contact the administrator", async () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "ama.edu.ph");
    mocks.signInWithPopup.mockResolvedValue({ user: googleUser("new@ama.edu.ph") });
    mocks.getIdTokenResult.mockResolvedValue({ claims: {} });
    render(<SignInForm />);

    await userEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));

    expect(
      await screen.findByText(
        "This Google account is not registered in AMA LMS. Please contact your administrator.",
      ),
    ).toBeTruthy();
    expect(mocks.signOut).toHaveBeenCalled();
  });

  it("does nothing when the popup is closed", async () => {
    vi.stubEnv("VITE_GOOGLE_LOGIN_DOMAIN", "ama.edu.ph");
    mocks.signInWithPopup.mockRejectedValue({ code: "auth/popup-closed-by-user" });
    render(<SignInForm />);

    await userEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));

    expect(screen.getByRole("alert").textContent).toBe("");
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});
