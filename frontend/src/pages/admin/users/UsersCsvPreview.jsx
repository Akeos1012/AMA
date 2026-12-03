import React from "react";

export default function UsersCsvPreview({ preview, onClose, users = [] }) {
  if (!preview) return null;
  const systemEmails = new Set(users.map((user) => String(user.email || "").toLowerCase()));
  const duplicateRows = preview.rows.filter((row) => systemEmails.has(row.email.toLowerCase()));
  const duplicateErrors = duplicateRows.map((row, index) => `Row ${index + 2}: duplicate email in the system.`);
  const allErrors = [...preview.errors, ...duplicateErrors];
  const validCount = preview.validRows.filter((row) => !systemEmails.has(row.email.toLowerCase())).length;

  return (
    <div className="modal-overlay active" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal users-csv-modal" role="dialog" aria-modal="true" aria-labelledby="users-csv-title">
        <div className="modal-header"><div><h3 id="users-csv-title">Import CSV</h3><p>{preview.fileName}</p></div><button type="button" className="modal-close" aria-label="Close" onClick={onClose}>×</button></div>
        <div className="users-csv-content">
          <a className="users-template-link" href="data:text/csv;charset=utf-8,full_name,email,role,id,grade_level%0A" download="ama_users_template.csv">Download template</a>
          <p className="users-csv-count">{validCount} valid rows, {allErrors.length} invalid rows</p>
          {allErrors.length > 0 && <div className="users-csv-errors" role="alert"><strong>Invalid rows</strong><ul>{allErrors.map((error, index) => <li key={`${error}-${index}`}>{error}</li>)}</ul></div>}
          <div className="users-csv-table-wrap"><table className="users-table"><thead><tr><th>Full Name</th><th>Email</th><th>Role</th><th>ID</th><th>Grade</th></tr></thead><tbody>{preview.rows.map((row, index) => <tr key={`${row.email}-${index}`}><td>{row.name || "—"}</td><td>{row.email || "—"}</td><td>{row.role || "—"}</td><td>{row.id || "—"}</td><td>{row.grade_level || "—"}</td></tr>)}</tbody></table></div>
          <div className="modal-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button type="button" className="primary-button" disabled={validCount === 0}>Import {validCount} valid rows</button></div>
        </div>
      </section>
    </div>
  );
}
