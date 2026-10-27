import { ChevronDown } from "lucide-react";
import { useState } from "react";

export default function EmployeeSchedulePermissionSelect({employee, editable, onChange}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const scope = employee.localScheduleConfigScope === "delegate" ? "delegate" : "self";
  async function save(value) {
    if (!editable || saving || value === scope) return;
    setSaving(true);
    setError("");
    try { await onChange(value, employee.localScheduleConfigRevision || 0); }
    catch (failure) { setError(failure?.message || "保存失败，请重试。"); }
    finally { setSaving(false); }
  }
  return <div className="employee-schedule-permission" aria-busy={saving}>
    <span className="employee-schedule-permission-control">
    <select aria-label={`${employee.name}定时权限`} value={scope} disabled={!editable || saving || !onChange}
      title={editable ? "本体：仅自己；全体：当前用户有权调用的员工" : "只有平台治理角色可以调整定时权限"}
      onChange={event => save(event.target.value)}>
      <option value="self">本体</option><option value="delegate">全体</option>
    </select>
    <ChevronDown size={12} aria-hidden="true" />
    </span>
    {saving ? <small role="status">保存中</small> : null}
    {error ? <small role="alert">{error}</small> : null}
  </div>;
}
