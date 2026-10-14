// Applied governance has one source. Usage is display enrichment, not authority.
export function projectEffectiveDigitalEmployees({ employees, profiles, access, departments, responsibilities, tools, feishu,
  models, runtimeConfig, schedules, workers, usage, lifecycle, filter, tenantScope }, { filters = {}, includeUsage = true } = {}) {
  let items = profiles?.withProfiles?.(employees) || employees;
  items = access?.withDesktopChannelAvailability?.(items) || items;
  items = departments?.withDepartmentChanges?.(items) || items;
  items = responsibilities?.withResponsibilities?.(items) || items;
  items = tools?.withEffectiveToolBindings?.(items) || items;
  items = typeof feishu?.withRuntimeEvidence === "function" ? feishu.withRuntimeEvidence(items) : items;
  items = models?.withModelBindings?.(items) || items;
  items = runtimeConfig.withAppliedProfiles(items);
  items = schedules.withRegisteredSchedules(items, { tenantScope });
  items = workers.withRuntimeWorkers(items);
  items = includeUsage ? usage.withRuntimeUsage(items) : usage.withRuntimeEvidence(items);
  items = lifecycle?.withLifecycleStates?.(items) || items;
  return filter(items, filters);
}
