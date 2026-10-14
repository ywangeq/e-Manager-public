// Display ownership only: connection IDs remain the authority for all actions.
const FEISHU_CONNECTIONS = new Map([
  ["lark-cli-openapi", "账号关联"],
  ["feishu-vc-minutes-openapi", "培训会议与妙记"],
]);

export function subsystemConnectionGroups(connections = []) {
  const groups = new Map();
  for (const connection of connections) {
    const feishu = FEISHU_CONNECTIONS.has(connection.id);
    const id = feishu ? "feishu" : connection.id;
    let group = groups.get(id);
    if (!group) {
      group = { id, name: feishu ? "飞书" : connection.name, connections: [] };
      groups.set(id, group);
    }
    group.connections.push(connection);
  }
  return [...groups.values()].map(group => {
    const primary = group.connections.find(connection => connection.id === "lark-cli-openapi") || group.connections[0];
    return { ...group, primary, icon: primary.icon };
  });
}

export function subsystemConnectionLabel(connection) {
  return FEISHU_CONNECTIONS.get(connection.id) || connection.name;
}

export function subsystemGroupMatches(group, query) {
  const needle = query.trim().toLowerCase();
  return [group.name, ...group.connections.flatMap(connection => [connection.name, subsystemConnectionLabel(connection)])]
    .some(name => String(name || "").toLowerCase().includes(needle));
}
