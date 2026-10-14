import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
const history = source.slice(source.indexOf("async function loadConversationHistoryForEmployee("),
  source.indexOf("async function rememberGroupGoalSession("));
const projection = {employeeId:"synthetic-employee",sessionId:"synthetic-session",status:"active"};
for (const stage of ["fetch", "body", "store", "offline"]) {
  for (const changed of ["actor", "center", "bootstrap"]) {
    let release, writes = 0;
    const pending = new Promise(resolve => {release=resolve;});
    const response = {status:stage === "offline" ? 503 : 200,ok:true,
      json:async () => stage === "body" ? pending : {ok:true,history:projection}};
    const context = {
      URL, activeActorKey:"actor-a",activeActorContextVersion:1,serverUrl:"https://center.example",
      conversationHistoryBootstrap:{enabled:true,sessions:{"synthetic-employee":{sessionId:"synthetic-session"}}},
      activeConversationActorDigest:() => context.activeActorKey,
      isExpectedDesktopActor:(key,version) => key === context.activeActorKey && version === context.activeActorContextVersion,
      desktopFetch:async () => stage === "fetch" ? pending : response,
      clearConversationHistorySession:async () => {writes++;},
      conversationDisplayCache:{
        storeProjection:async () => {writes++;return stage === "store" ? pending : {status:"stored",projection};},
        loadProjection:async () => stage === "offline" ? pending : {status:"ready",projection},
      },
    };
    vm.runInNewContext(history,context);
    const result = context.loadConversationHistoryForEmployee("synthetic-employee");
    await new Promise(resolve => setImmediate(resolve));
    if (changed === "actor") {context.activeActorKey="actor-b";context.activeActorContextVersion++;}
    if (changed === "center") context.serverUrl="https://other-center.example";
    if (changed === "bootstrap") context.conversationHistoryBootstrap={...context.conversationHistoryBootstrap};
    release(stage === "fetch" ? response : stage === "body" ? {ok:true,history:projection}
      : stage === "store" ? {status:"stored",projection} : {status:"ready",projection});
    assert.equal((await result).status,"actor_changed",`${stage}/${changed}: late projection is rejected`);
    assert.equal(writes,stage === "store" ? 1 : 0,`${stage}/${changed}: no new cache mutation after switch`);
  }
}
console.log("Desktop history: late fetch/body/cache/offline results reject actor, Center and bootstrap switches");
