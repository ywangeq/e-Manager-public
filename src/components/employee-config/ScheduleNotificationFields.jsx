export default function ScheduleNotificationFields({ policy, employee, disabled, onChange }) {
  const value = policy || { contractVersion: "schedule-notification-policy.v1", enabled: false, recipientRoles: ["business_owner"] };
  const alert = employee.responsibilityAssignments?.alertReceiver;
  const setRole = (role, checked) => {
    const roles = checked ? [...new Set([...value.recipientRoles, role])] : value.recipientRoles.filter(item => item !== role);
    if (roles.length) onChange({ ...value, recipientRoles: roles });
  };
  return <fieldset className="employee-schedule-notifications" disabled={disabled}>
    <legend>运行通知</legend>
    <label><input type="checkbox" checked={value.enabled} onChange={event => onChange({ ...value, enabled: event.target.checked })}/>允许 Agent 通过飞书发送通知</label>
    <small>默认关闭。需同时启用该员工的“运行通知”工具及发送操作；Agent 按执行要求决定是否通知，发送状态以运行回执为准。</small>
    {value.enabled && <>
      <label><input type="checkbox" checked={value.recipientRoles.includes("business_owner")} onChange={event => setRole("business_owner", event.target.checked)}/>数字员工负责人{employee.owner ? `（${employee.owner}）` : "（尚未登记）"}</label>
      <label><input type="checkbox" checked={value.recipientRoles.includes("alert_receiver")} disabled={alert?.status !== "assigned"} onChange={event => setRole("alert_receiver", event.target.checked)}/>已登记告警接收人{alert?.assigneeName ? `（${alert.assigneeName}）` : "（尚未登记）"}</label>
      <small>新增或更换接收人请在该员工的“责任分工”登记。通知只发送安全提示和 Center 入口，详细报告仍需登录查看。</small>
    </>}
  </fieldset>;
}
