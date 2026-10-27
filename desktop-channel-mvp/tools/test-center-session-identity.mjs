import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {classifyCenterSessionIdentity} from "../electron/center-session-identity.mjs";
const source=fs.readFileSync(new URL("../electron/main.mjs",import.meta.url),"utf8");
const statusCode=source.slice(source.indexOf('  ipcMain.handle("desktop:get-system-status"'),source.indexOf('  ipcMain.handle("desktop:revalidate-session"'));
const cases=[... [401,403,429,500,503,404].map(status=>({status})),{status:200,data:{ok:false}},{status:200,data:{ok:true}},{status:200,data:{ok:true,session:{}}},{status:503,type:"text/html"},{status:401,type:"text/html"},{throw:"network"},{throw:"TimeoutError"},{status:200,throwJson:true},{status:200,valid:true}];
for(const fixture of cases)for(const cached of [false,true]) {
 let handler;const changes=[];
 const scope=vm.createContext({classifyCenterSessionIdentity,Date,ipcMain:{handle:(_,fn)=>handler=fn},assertMainSender(){},
  activeActorKey:"actor-a",activeActorProjection:{name:"Fixture"},activeActorContextVersion:4,desktopLogoutInProgress:false,
  conversationHistoryBootstrap:cached?{authExpiresAt:new Date(Date.now()+60_000).toISOString()}:null,
  cleanMessage:x=>String(x||""),cleanStringList:()=>[],
  setActiveActorKey:key=>changes.push(key),
  fetchDesktopIdentity:async()=>{
    if(fixture.throw)throw new Error(fixture.throw);
    return {response:{status:fixture.status,ok:fixture.status===200,headers:{get:()=>fixture.type||"application/json"}},data:fixture.throwJson?{}:fixture.data||(fixture.valid?{ok:true,session:{employeeId:"actor-a"}}:{ok:false})};
  }});
 vm.runInContext(statusCode,scope);const status=await handler({});
 const rejected=[401,403].includes(fixture.status);
 assert.equal(changes.length,rejected||fixture.valid?1:0,JSON.stringify(fixture));
 if(rejected){assert.equal(changes[0],"");assert.equal(status.authenticated,false);}
 else if(fixture.valid)assert.equal(status.authenticated,true);
 else {assert.equal(scope.activeActorKey,"actor-a");assert.equal(status.identityStatus,"unavailable");assert.equal(status.connected,false);assert.equal(status.authenticated,cached);if(cached)assert.equal(status.offline,true);}
}
for(const late of ["valid","rejected","error"]){
 let handler,resolve,reject;const changes=[];
 const pending=new Promise((r,j)=>{resolve=r;reject=j;});
 const scope=vm.createContext({classifyCenterSessionIdentity,Date,ipcMain:{handle:(_,fn)=>handler=fn},assertMainSender(){},
  activeActorKey:"actor-a",activeActorProjection:{name:"Old"},activeActorContextVersion:1,desktopLogoutInProgress:false,conversationHistoryBootstrap:null,
  fetchDesktopIdentity:()=>pending,setActiveActorKey:key=>changes.push(key),cleanMessage:String,cleanStringList:()=>[]});
 vm.runInContext(statusCode,scope);const result=handler({});scope.activeActorKey="actor-b";scope.activeActorContextVersion=2;
 if(late==="error")reject(new Error("private sentinel"));else resolve({response:{ok:late==="valid",status:late==="valid"?200:401},data:{ok:true,session:{employeeId:"actor-a"}}});
 assert.equal((await result).reasonCode,"desktop_actor_changed");assert.equal(changes.length,0);assert.equal(scope.activeActorKey,"actor-b");
}
console.log("Center identity status: rejection/unavailable/recovery, cached display and stale response fences passed");
