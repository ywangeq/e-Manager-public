import { CaretDown } from "@phosphor-icons/react";
import "./group-goal-text.css";

export function GroupGoalText({ text, lines = 1 }) {
  return <details className="group-goal-text" style={{ "--goal-summary-lines": lines }}>
    <summary aria-label="展开或收起完整目标">
      <span>{text}</span><CaretDown size={12} aria-hidden="true" />
    </summary>
    <div className="group-goal-full-text" tabIndex={0} aria-label="完整目标">{text}</div>
  </details>;
}
