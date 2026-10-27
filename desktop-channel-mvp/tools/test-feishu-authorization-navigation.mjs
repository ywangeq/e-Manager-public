import assert from "node:assert/strict";
import { feishuAuthorizationNavigation } from "../src/lib/feishuAuthorizationNavigation.js";

const request = { actorContextVersion: 3, permissionType: "user", permissions: ["minutes"] };
assert.deepEqual(feishuAuthorizationNavigation(request, 3), request);
const copy = feishuAuthorizationNavigation(request, 3);
copy.permissions.push("calendar");
assert.deepEqual(request.permissions, ["minutes"], "navigation never mutates original Device input");
assert.equal(feishuAuthorizationNavigation(request, 4), null, "old actor notification cannot navigate a new actor");
for (const value of [null, {}, { ...request, actorContextVersion: 0 }, { ...request, permissionType: "robot" },
  { ...request, permissions: [] }, { ...request, permissions: ["minutes", "minutes"] },
  { ...request, permissions: ["unknown"] }, { ...request, verificationUrl: "PRIVATE" }, { ...request, qrImage: "PRIVATE" }]) {
  assert.equal(feishuAuthorizationNavigation(value, 3), null);
}
assert.deepEqual(feishuAuthorizationNavigation({ ...request, permissionType: "application", permissions: ["calendar", "minutes"] }, 3),
  { actorContextVersion: 3, permissionType: "application", permissions: ["calendar", "minutes"] });
console.log("Local authorization navigation: scoped business IDs, actor fence, input isolation and no URL/QR payload passed");
