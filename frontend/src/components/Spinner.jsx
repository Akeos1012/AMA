import React from "react";
import "./Spinner.css";

export default function Spinner({ label = "Loading...", inline = false }) {
  return (
    <div
      className={`spinner-overlay${inline ? " spinner-overlay--inline" : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="spinner-circle" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </div>
  );
}
