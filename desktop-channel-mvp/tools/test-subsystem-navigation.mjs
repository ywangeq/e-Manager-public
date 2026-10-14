import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { transformWithEsbuild } from "vite";
import { subsystemConnectionPresentation, connectionTime } from "../src/lib/subsystemConnectionPresentation.js";
import { subsystemConnectionGroups, subsystemConnectionLabel, subsystemGroupMatches } from "../src/lib/subsystemConnectionGroups.js";
const source = await readFile(new URL("../src/components/SubsystemConnections.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source, "SubsystemConnections.jsx", { loader: "jsx", format: "cjs", jsx: "automatic" });
const slots = []; let index = 0;
const react = { useId: () => "synthetic-details", useState: value => { const at = index++; if (!(at in slots)) slots[at] = value; return [slots[at], next => { slots[at] = next; }]; } };
const module = { exports: {} };
const jsx = (type, props) => ({ type, props });
vm.runInNewContext(code, { module, exports: module.exports, require: name => name === "react" ? react : name === "react/jsx-runtime" ? { jsx, jsxs: jsx }
  : name.includes("subsystemConnectionPresentation") ? { subsystemConnectionPresentation, connectionTime }
  : name.includes("subsystemConnectionGroups") ? { subsystemConnectionGroups, subsystemConnectionLabel, subsystemGroupMatches }
  : name.includes("FeishuAuthorization") ? { FeishuAuthorization: "FeishuAuthorization" }
  : name === "@phosphor-icons/react" ? new Proxy({}, { get: (_, key) => key }) : {} });
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : []; }
const connectionSource = { phase: "ready", connections: Array.from({ length: 7 }, (_, index) => ({ id: `synthetic-${index}`, name: `系统${index}`, employees: [], state: "disconnected", actions: [] })) };
let opened;
function render(props) { index = 0; return nodes(module.exports.SubsystemConnections({ source: connectionSource, ...props })); }
let tree = render({ compact: true, onOpen: id => { opened = id; } });
const choices = tree.filter(node => node.props?.className === "subsystem-choice");
assert.equal(choices.length, 4);
choices[2].props.onClick(); assert.equal(opened, "synthetic-2");
tree.find(node => node.props?.className === "subsystem-more").props.onClick(); assert.equal(opened, undefined);
slots.length = 0;
tree = render({ initialSelectedId: "synthetic-6" });
assert.equal(tree.filter(node => node.props?.className === "subsystem-choice").length, 7);
assert.ok(tree.some(node => node.props?.className === "subsystem-details"), "overflow row can be selected on full page");
tree.find(node => node.props?.["aria-label"] === "搜索子系统").props.onChange({ target: { value: "系统6" } });
tree = render({ initialSelectedId: "synthetic-6" });
assert.equal(tree.filter(node => node.props?.className === "subsystem-choice").length, 1);
console.log("Subsystem preview limit, overflow navigation, detail selection and search passed");

const cli = { id: "lark-cli-openapi", name: "飞书", associationOnly: true, state: "authenticated", authenticatedAt: "2026-10-14T02:00:00Z", actions: ["disconnect", "check"], employees: [{ id: "assistant", name: "个人助理" }] };
const minutes = { id: "feishu-vc-minutes-openapi", name: "飞书培训会议与妙记 OpenAPI", state: "on_demand", actions: [], employees: [{ id: "trainer", name: "培训员工" }] };
const original = JSON.stringify([minutes, cli]);
const grouped = subsystemConnectionGroups([minutes, cli]);
assert.equal(grouped.length, 1);
assert.equal(grouped[0].primary, cli, "CLI association status does not depend on input order");
assert.equal(grouped[0].connections[0], minutes, "separate authorization records remain intact");
assert.equal(JSON.stringify([minutes, cli]), original, "grouping never mutates connection authority");
assert.equal(subsystemConnectionGroups([minutes])[0].name, "飞书", "Minutes alone still belongs to Feishu");

slots.length = 0;
let calls = [];
const feishuSource = { phase: "ready", connections: [cli, minutes], act: (...args) => calls.push(args) };
tree = render({ source: feishuSource, compact: true, onOpen: id => { opened = id; } });
const singleFeishu = tree.filter(node => node.props?.className === "subsystem-choice");
assert.equal(singleFeishu.length, 1);
singleFeishu[0].props.onClick(); assert.equal(opened, "feishu");
slots.length = 0;
tree = render({ source: feishuSource, initialSelectedId: "feishu" });
assert.ok(tree.some(node => node.type === "FeishuAuthorization"));
const switches = tree.find(node => node.props?.className === "subsystem-capability-switch").props.children;
assert.equal(switches.length, 2);
switches[1].props.onClick();
tree = render({ source: feishuSource });
assert.ok(!tree.some(node => node.type === "FeishuAuthorization"), "Minutes does not reuse the CLI authorization control");
assert.ok(!tree.some(node => node.props?.className === "subsystem-action"), "on-demand authorization gains no new action");
tree.find(node => node.props?.["aria-label"] === "搜索子系统").props.onChange({ target: { value: "妙记" } });
tree = render({ source: feishuSource });
assert.equal(tree.filter(node => node.props?.className === "subsystem-choice").length, 1, "capability search finds the unified subsystem");
slots.length = 0;
tree = render({ source: feishuSource, initialSelectedId: minutes.id });
assert.ok(!tree.some(node => node.type === "FeishuAuthorization"), "existing deep link selects its exact authorization detail");
slots.length = 0;
tree = render({ source: feishuSource, initialSelectedId: "feishu" });
tree.find(node => node.type === "button" && Array.isArray(node.props?.children) && node.props.children.includes("断开关联")).props.onClick();
tree = render({ source: feishuSource });
const disconnectButtons = tree.filter(node => node.type === "button" && node.props?.children === "确认断开");
assert.equal(disconnectButtons.length, 1);
disconnectButtons[0].props.onClick();
assert.deepEqual(calls, [["disconnect", cli.id]], "actions target the original connection ID, never the display group");
console.log("Unified Feishu entry, separate capability states, search, deep links and exact action routing passed");
