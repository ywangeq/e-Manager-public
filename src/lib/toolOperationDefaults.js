// Default groups are an immutable read baseline, never write authorization.
// Persisted catalogs may still carry an older defaultEnabled write group.
export function isDefaultReadOperationGroup(group = {}) {
  return group?.defaultEnabled === true && group.risk === "read_only" &&
    Array.isArray(group.operations) && group.operations.length > 0 &&
    group.operations.every(operation => operation?.risk === "read_only");
}
