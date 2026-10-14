import assert from 'node:assert/strict';
import {createDesktopFeishuAuthorization} from '../electron/desktop-feishu-authorization.mjs';
let actor={key:'fixture-a',version:1},clock=1000,configured=false,completeSetup,completeQr;
const url='https://open.feishu.cn/page/cli?fixture=registration';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const service=createDesktopFeishuAuthorization({actorContext:()=>actor,
  isExpectedActor:(key,version)=>key===actor.key&&version===actor.version,now:()=>clock,
  connection:{check:async()=>{},status:async()=>({state:'disconnected'})},
  run:async args=>args[0]==='profile'?{value:configured?[{name:'fixture'}]:[]}
    : {value:args[1]==='scopes'?{userScopes:[]}:{identities:{}}},
  qr:()=>new Promise(resolve=>{completeQr=resolve;}),
  configure:async({signal,onUrl})=>{
    onUrl(url);
    await new Promise((resolve,reject)=>{
      completeSetup=()=>{configured=true;resolve();};
      signal.addEventListener('abort',()=>reject(new Error('canceled')),{once:true});
    });
  }});
await service.request({action:'configure'});await tick();
completeQr('data:image/png;base64,c3ludGhldGlj');await tick();
let snapshot=await service.request({action:'status'});
assert.equal(snapshot.phase,'configuring_browser');assert.equal(snapshot.verificationUrl,url);
assert.ok(snapshot.qrImage);assert.equal(snapshot.expiresAt,601000);
completeSetup();await tick();
snapshot=await service.request({action:'status'});
assert.equal(snapshot.setup.app,'configured');assert.equal(snapshot.qrImage,'');assert.equal(snapshot.verificationUrl,'');
assert.equal(snapshot.phase,'idle','app creation does not authorize the account');
assert.equal((await service.request({action:'configure'})).phase,'configuring');await tick();
assert.equal((await service.request({action:'status'})).phase,'configuration_blocked','existing app cannot be recreated');
configured=false;
await service.request({action:'configure'});await tick();const late=completeQr;
actor={key:'fixture-b',version:2};service.clear();late('data:image/png;base64,c3ludGhldGlj');await tick();
snapshot=await service.request({action:'status'});assert.equal(snapshot.qrImage,'');assert.equal(snapshot.phase,'idle');
await service.request({action:'configure'});await tick();completeQr('data:image/png;base64,c3ludGhldGlj');await tick();
clock+=600001;snapshot=await service.request({action:'status'});
assert.equal(snapshot.phase,'setup_expired');assert.equal(snapshot.qrImage,'');assert.equal(snapshot.verificationUrl,'');
assert.equal((await service.request({action:'refresh'})).ok,false,'setup expiry cannot invoke account QR refresh');
service.clear();await tick();
console.log('Application QR: official URL/TTL, existing-record reuse, actor fence, completion cleanup and separate expiry passed.');
