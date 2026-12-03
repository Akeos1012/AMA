import { parseCsv } from "../../../utils/csv.js";

export const userGrades = [
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
];

function normalizeCsvHeader(value) {
  return value.trim().toLowerCase().replace(/[_\s]+/g, "_");
}

export function parseUserCsv(text, fileName) {
  const parsedRows = parseCsv(text);
  if (parsedRows.length < 2) {
    throw new Error("The CSV must contain a header and at least one user.");
  }

  const headers = parsedRows[0].map(normalizeCsvHeader);
  const headerIndexes = {
    name: headers.indexOf("full_name"),
    email: headers.indexOf("email"),
    role: headers.indexOf("role"),
    id: headers.indexOf("id"),
    grade: headers.indexOf("grade_level"),
  };
  const missingColumns = Object.entries({
    "Full name": headerIndexes.name,
    Email: headerIndexes.email,
    Role: headerIndexes.role,
    ID: headerIndexes.id,
    "Grade level": headerIndexes.grade,
  })
    .filter(([, index]) => index < 0)
    .map(([label]) => label);
  if (missingColumns.length) {
    throw new Error(`Missing CSV columns: ${missingColumns.join(", ")}.`);
  }

  const ids = new Set();
  const emails = new Set();
  const errors = [];
  const rows = [];
  const validRows = [];
  parsedRows.slice(1).forEach((columns, index) => {
    const row = {
      name: (columns[headerIndexes.name] ?? "").trim(),
      email: (columns[headerIndexes.email] ?? "").trim(),
      role: (columns[headerIndexes.role] ?? "").trim().toLowerCase(),
      id: (columns[headerIndexes.id] ?? "").trim(),
      grade_level: (columns[headerIndexes.grade] ?? "").trim(),
    };
    const lineNumber = index + 2;
    const rowErrors = [];
    if (!row.name) rowErrors.push("missing name");
    if (!row.email) rowErrors.push("missing email");
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) rowErrors.push("invalid email");
    if (!["student", "teacher", "admin"].includes(row.role)) rowErrors.push("invalid role");
    if (row.grade_level && row.role === "student" && !userGrades.includes(row.grade_level)) rowErrors.push("unknown grade");
    if (row.email && emails.has(row.email.toLowerCase())) rowErrors.push("duplicate email in file");
    if (row.id && ids.has(`${row.role}:${row.id.toLowerCase()}`)) rowErrors.push("duplicate ID in file");
    rowErrors.forEach((reason) => errors.push(`Row ${lineNumber}: ${reason}.`));
    if (rowErrors.length === 0) validRows.push(row);
    rows.push(row);
    if (row.email) emails.add(row.email.toLowerCase());
    if (row.id) ids.add(`${row.role}:${row.id.toLowerCase()}`);
  });

  return { rows, validRows, errors, fileName };
}
