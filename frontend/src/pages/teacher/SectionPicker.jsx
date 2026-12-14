import React from "react";
import "./SectionPicker.css";

/**
 * Checkbox list for choosing one or more sections (classes).
 *
 * options: [{ id, label, disabled?, hint? }]
 * value:   array of selected ids, in the order they were picked
 */
export default function SectionPicker({
  legend = "Sections",
  options,
  value,
  onChange,
  error = "",
  emptyMessage = "No sections are available.",
  disabled = false,
}) {
  const selectable = options.filter((option) => !option.disabled);
  const allSelected =
    selectable.length > 0 && selectable.every((option) => value.includes(option.id));

  const toggle = (id) => {
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  };

  const toggleAll = () => {
    if (allSelected) {
      const selectableIds = new Set(selectable.map((option) => option.id));
      onChange(value.filter((id) => !selectableIds.has(id)));
    } else {
      onChange([
        ...value,
        ...selectable.map((option) => option.id).filter((id) => !value.includes(id)),
      ]);
    }
  };

  return (
    <fieldset className="section-picker" disabled={disabled} aria-invalid={Boolean(error)}>
      <legend>{legend}</legend>
      {options.length === 0 ? (
        <p className="section-picker-empty">{emptyMessage}</p>
      ) : (
        <>
          {selectable.length > 1 && (
            <button type="button" className="section-picker-all" onClick={toggleAll}>
              {allSelected ? "Clear all" : "Select all"}
            </button>
          )}
          <div className="section-picker-options">
            {options.map((option) => (
              <label
                key={option.id}
                className={`section-picker-option${option.disabled ? " disabled" : ""}`}
                title={option.hint || undefined}
              >
                <input
                  type="checkbox"
                  checked={value.includes(option.id)}
                  disabled={option.disabled}
                  onChange={() => toggle(option.id)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </>
      )}
      {error && (
        <span className="section-picker-error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}
