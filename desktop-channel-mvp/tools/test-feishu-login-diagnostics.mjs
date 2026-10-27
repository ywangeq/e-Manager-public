import assert from "node:assert/strict";
import {officialFeishuLoginDiagnostic} from "../electron/desktop-feishu-cli-connection.mjs";
import {safeDeviceReadDiagnostic} from "../shared/device-read-diagnostics.mjs";
for(const [input,code] of [[{status:"not_configured"},"association_app_unconfigured"],[{status:"missing"},"association_login_user_unconfigured"],
 [{status:"missing",openId:"PRIVATE_ID"},"association_login_token_unavailable"],[{status:"missing",openId:"PRIVATE_ID",tokenStatus:"expired"},"association_refresh_expired"],
 [{status:"error",message:"PRIVATE_ERROR"},"association_login_status_error"],[{status:"missing",tokenStatus:"unexpected",openId:"PRIVATE_ID"},"association_login_unknown"]]){
 assert.equal(officialFeishuLoginDiagnostic(input),code);const diagnostic=safeDeviceReadDiagnostic({stage:"association",code,...input});
 assert.deepEqual(Object.keys(diagnostic).sort(),["at","code","stage"]);assert(!JSON.stringify(diagnostic).includes("PRIVATE_"));
}
for(const source of ["enterprise_logout","feishu_disconnect"])for(const state of ["started","completed","noop","failed"])
 assert(safeDeviceReadDiagnostic({stage:"credential_logout",code:`${source}_${state}`}));
assert.equal(safeDeviceReadDiagnostic({stage:"credential_logout",code:"PRIVATE_UNKNOWN_SOURCE"}),null);
console.log("Pinned CLI structural status and fixed logout-source diagnostics retain no identity or message data");

// Invoke the real disconnect callback with isolated CLI/cache doubles.
const fs=await import('node:fs');const vm=await import('node:vm');
const main=fs.readFileSync(new URL('../electron/main.mjs',import.meta.url),'utf8');
const start=main.indexOf('onDisconnect: async actor => {')+'onDisconnect: '.length;
const end=main.indexOf('\n  isExpectedActor:',start);
const callback=main.slice(start,end).trim().replace(/,$/,'');
for(const result of [{failed:false,value:{ok:true,loggedOut:true}},{failed:false,value:{ok:true,loggedOut:false,reason:'not_logged_in'}},{failed:true,value:{}},null]){
 const diagnostics=[];let logouts=0;
 const disconnect=vm.runInNewContext(`(${callback})`,{recordDeviceReadDiagnostic:event=>diagnostics.push(event),
  managedLarkCli:{run:async()=>{logouts++;if(!result)throw new Error('PRIVATE_FAILURE');return result;}},feishuCalendarCache:{removeActor(){}},serverUrl:'https://fixture.test'});
 await disconnect({key:'PRIVATE_ACTOR'});assert.equal(logouts,1);
 assert.equal(diagnostics[0].code,'feishu_disconnect_started');
 assert.equal(diagnostics[1].code,result?.failed===false?result.value.loggedOut?'feishu_disconnect_completed':'feishu_disconnect_noop':'feishu_disconnect_failed');
 assert(!JSON.stringify(diagnostics).includes('PRIVATE_'));
}
