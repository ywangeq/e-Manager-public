import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createManagedLarkCli} from '../electron/managed-lark-cli.mjs';
import {createDesktopFeishuCliConnection} from '../electron/desktop-feishu-cli-connection.mjs';
import {createFeishuAssociationIntentStore} from '../electron/feishu-association-intent-store.mjs';
import {createDesktopSubsystemConnections} from '../electron/desktop-subsystem-connections.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'feishu-relogin-'));
let actor={key:'fixture-a',version:1,identitySource:'fortress-sso-v3',feishuUnionId:'fixture-union-a'},center='https://center.fixture.test',offline=false;
const expected=(key,version)=>Boolean(actor.key)&&actor.key===key&&actor.version===version;
const spawns=[],credentials=new Map();let seed=true;
const cli=createManagedLarkCli({resourcesPath:()=>'/fixture/resources',userDataPath:()=>root,centerOrigin:()=>center,actorContext:()=>actor,isExpectedActor:expected,
 verifyResources:()=>({binaryPath:'/fixture/sealed-cli'}),spawnProcess:(file,argv,options)=>{
  const ns=options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE;
  spawns.push({argv,ns,dir:options.env.LARKSUITE_CLI_CONFIG_DIR});
  if(seed){seed=false;credentials.set(ns,{status:'valid',unionId:actor.feishuUnionId});}
  const credential=credentials.get(ns),child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
  assert.notEqual(argv[1],'login','automatic recovery never generates QR or performs OAuth login');
  let value;
  if(argv[1]==='logout'){credentials.delete(ns);value={ok:true,loggedOut:true};}
  else if(argv[0]==='auth') value={appId:'cli_fixtureapp',verified:true,identities:{user:credential?.status==='valid'
    ? {verified:true,status:'ready',tokenStatus:'valid',openId:'fixture-open',scope:'minutes:minutes.basic:read'}
    : {status:'missing',tokenStatus:'missing'}}};
  else value={ok:true,identity:'user',data:{open_id:'fixture-open',union_id:credential?.unionId}};
  queueMicrotask(()=>{child.stdout.end(JSON.stringify(value));child.emit('close',0);});return child;
 }});
const intent=()=>createFeishuAssociationIntentStore({filePath:path.join(root,'intent.json'),centerOrigin:()=>center});
const connection=createDesktopFeishuCliConnection({actorContext:()=>({...actor}),readActor:async()=>{if(offline)throw Error('fixture-offline');return {...actor};},isExpectedActor:expected,intentStore:intent(),
 run:async argv=>(await cli.run(argv)).value,onCredentialChange:()=>cli.clearBusiness(),onDisconnect:async()=>{await cli.run(['auth','logout','--json']);}});
const service=createDesktopSubsystemConnections({actorContext:()=>({...actor}),isExpectedActor:expected,adapters:new Map([['lark-cli-openapi',connection]]),personalConnectionIds:['lark-cli-openapi']});
const enter=async(next)=>{actor={...next};connection.clear();service.configure([]);await service.checkAll();};
try {
 await connection.connect();assert.equal((await connection.status()).state,'authenticated');
 const user={...actor},first={...spawns[0]};
 assert.equal(intent().has(user.key),true);
 // This is the same clear-only path exercised from actual main logout by the fence test.
 actor={key:'',version:2};connection.clear();service.clear();cli.clear();
 await assert.rejects(cli.run(['auth','status']),error=>error.code==='cli_not_connected');
 assert.equal(credentials.size,1);assert.equal(spawns.some(s=>s.argv[1]==='logout'),false);
 await enter({...user,version:3});
 assert.equal((await connection.status()).state,'authenticated','same user restores after fresh Center and official CLI identity checks');
 assert.equal(spawns.at(-1).ns,first.ns);assert.equal(spawns.at(-1).dir,first.dir);
 const count=spawns.length;
 await enter({...user,key:'fixture-b',feishuUnionId:'fixture-union-b',version:4});
 assert.equal((await connection.status()).state,'disconnected');assert.equal(spawns.length,count,'other user cannot even read A credentials without its own association');
 await connection.connect();assert.equal((await connection.status()).state,'disconnected');
 assert.notEqual(spawns.at(-1).ns,first.ns);assert.notEqual(spawns.at(-1).dir,first.dir);
 await enter({...user,version:5});assert.equal((await connection.status()).state,'authenticated');
 center='https://other-center.fixture.test';await enter({...user,version:6});
 assert.equal((await connection.status()).state,'disconnected');await connection.connect();assert.notEqual(spawns.at(-1).ns,first.ns);assert.notEqual(spawns.at(-1).dir,first.dir);
 center='https://center.fixture.test';await enter({...user,version:7});assert.equal((await connection.status()).state,'authenticated');
 offline=true;connection.clear();service.configure([]);await service.checkAll();assert.notEqual((await connection.status()).state,'authenticated');assert.equal(intent().has(user.key),true);
 offline=false;await service.checkAll();assert.equal((await connection.status()).state,'authenticated','transient Center failure recovers without a login');
 credentials.get(first.ns).status='missing';connection.clear();service.configure([]);await service.checkAll();
 assert.equal((await connection.status()).state,'disconnected','revoked/missing authorization cannot be restored from intent alone');
 credentials.get(first.ns).status='valid';connection.clear();service.configure([]);await service.checkAll();assert.equal((await connection.status()).state,'authenticated');
 await connection.disconnect();assert.equal(intent().has(user.key),false);assert.equal(credentials.has(first.ns),false);
 const afterDisconnect=spawns.length;connection.clear();service.configure([]);await service.checkAll();
 assert.equal((await connection.status()).state,'disconnected');assert.equal(spawns.length,afterDisconnect,'explicit Feishu disconnect never auto-revives after relogin/restart');
 assert.equal(spawns.filter(s=>s.argv[1]==='logout').length,1,'only explicit disconnect logs out CLI');
 const prefs=fs.readFileSync(path.join(root,'intent.json'),'utf8');for(const sensitive of ['fixture-a','fixture-union','token','scope','authenticated'])assert(!prefs.includes(sensitive));
 console.log('Actual sealed CLI namespaces + intent + subsystem: same-user relogin/recheck, cross-user/Center isolation, offline/revocation fail-closed and explicit disconnect passed');
} finally {service.clear();cli.clear();fs.rmSync(root,{recursive:true,force:true});}
