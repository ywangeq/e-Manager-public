import { ArrowRight } from "@phosphor-icons/react";

// Shared task-list presentation; callers own selection and data loading.
export function TaskListRow({ title, subtitle, meta, statusLabel, tone, selected, expanded, onSelect, label, disabled, metaPlacement }) {
  return <button type="button" disabled={disabled} className={selected ? "is-selected" : ""} aria-label={label} aria-expanded={expanded} onClick={onSelect}>
    <span><strong title={title}>{title}</strong>{subtitle ? <small>{subtitle}</small> : null}{meta && metaPlacement !== "trailing" ? <small>{meta}</small> : null}</span>
    {meta && metaPlacement === "trailing" ? <small className="task-row-meta">{meta}</small> : null}
    <em data-tone={tone}>{statusLabel}</em><ArrowRight size={15} aria-hidden="true" />
  </button>;
}
