// Governed employee metadata. Display tags and model arguments never grant this capability.
export function localScheduleConfigScope(employee) {
  return employee?.localScheduleConfigScope === 'delegate' ? 'delegate' : 'self';
}
export function matchesLocalScheduleConfigContext(input,employee) {
  return Boolean(employee?.id && input?.callerEmployeeId===employee.id && input.configScope===localScheduleConfigScope(employee));
}
