import { authenticatedFetch } from "./api.js";

export const ACCEPTED_FILES = ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.jpg,.jpeg,.png";
export const MAX_FILES = 5;
// Upload limit per upload (all files together), matching the server's nginx
// request size. Raise VITE_MAX_UPLOAD_MB together with nginx and the
// backend's MAX_UPLOAD_MB.
export const MAX_FILE_MB = Math.max(1, Number(import.meta.env.VITE_MAX_UPLOAD_MB) || 1);
// Room for the multipart form overhead inside the request limit.
const UPLOAD_OVERHEAD_BYTES = 64 * 1024;
export const UPLOAD_LIMIT_LABEL = `${MAX_FILE_MB} MB`;

/** "2026-12-20T17:00" typed in Philippine time -> ISO string (UTC). */
export function manilaLocalToIso(value) {
  if (!value) return null;
  const date = new Date(`${value}:00+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** ISO string -> "YYYY-MM-DDTHH:mm" in Philippine time, for datetime-local inputs. */
export function isoToManilaLocal(value) {
  if (!value) return "";
  const date = new Date(new Date(value).getTime() + 8 * 3600000);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 16);
}

export function formatManila(value) {
  if (!value) return "No due date";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** Client-side checks mirroring the server's, for quick feedback. */
export function fileProblems(files, alreadyAttached = 0) {
  const allowed = ACCEPTED_FILES.split(",");
  if (files.length + alreadyAttached > MAX_FILES) return `You can attach at most ${MAX_FILES} files.`;
  for (const file of files) {
    const extension = `.${file.name.split(".").pop().toLowerCase()}`;
    if (!allowed.includes(extension)) return `"${file.name}" is not an allowed file type.`;
    if (file.size > MAX_FILE_MB * 1024 * 1024) return `"${file.name}" is larger than ${MAX_FILE_MB} MB.`;
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_FILE_MB * 1024 * 1024 - UPLOAD_OVERHEAD_BYTES) {
    return `Files uploaded together must total less than ${MAX_FILE_MB} MB. Upload them one at a time or use smaller files.`;
  }
  return "";
}

/** Download a protected file (the API needs the sign-in token). */
export async function downloadFile(user, file) {
  const response = await authenticatedFetch(user, `/api/files/${encodeURIComponent(file.id)}`);
  if (!response.ok) throw new Error("The file could not be downloaded.");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = file.original_name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** POST/DELETE multipart and JSON, throwing Error(detail) on failure. */
export async function sendForm(user, endpoint, formData, method = "POST") {
  const response = await authenticatedFetch(user, endpoint, { method, body: formData });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 413) {
    throw new Error(`The upload is too large. Files must total less than ${MAX_FILE_MB} MB for now.`);
  }
  if (!response.ok) {
    throw new Error(typeof data?.detail === "string" ? data.detail : `Request failed (${response.status}).`);
  }
  return data;
}
