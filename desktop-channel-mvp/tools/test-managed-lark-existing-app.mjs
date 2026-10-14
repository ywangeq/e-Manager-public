import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createManagedLarkCli} from '../electron/managed-lark-cli.mjs';
import {createManagedLarkAuthorizationResources} from '../electron/managed-lark-authorization-resources.mjs';
import {createDesktopFeishuAuthorization} from '../electron/desktop-feishu-authorization.mjs';

const directory=mkdtempSync(path.join(tmpdir(),'group-existing-app-'));
const secret='synthetic-local-only-secret';
let actor={key:'fixture-a',version:1},captured,stdin='',profiles=[];
const cli=createManagedLarkCli({resourcesPath:()=>'/fixture/resources',userDataPath:()=>directory,
  centerOrigin:()=> 'https://fixture.example',actorContext:()=>actor,
  isExpectedActor:(key,version)=>key===actor.key&&version===actor.version,
  verifyResources:()=>({binaryPath:'/fixture/sealed-cli'}),spawnProcess:(executable,argv,options)=>{
    captured={executable,argv,options};
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
    child.stdin.on('data',chunk=>{stdin+=chunk;});
    queueMicrotask(()=>{child.stdout.end(argv[0]==='profile'?JSON.stringify(profiles):'{}');child.emit('close',0);});return child;
  }});
try {
  const resources=createManagedLarkAuthorizationResources({cli});
  await resources.configure({appId:'cli_fixture1',appSecret:secret});
  assert.equal(stdin,`${secret}\n`);
  assert.equal(JSON.stringify(captured).includes(secret),false,'secret must not enter process args or environment');
  assert.equal(captured.argv.includes('--new'),false);
  assert.equal(captured.argv.includes('--app-secret-stdin'),true);
  assert.equal(captured.options.stdio[0],'pipe');
  profiles=[{name:'group-fixture',appId:'cli_fixture1'}];
  await resources.configure({appId:'cli_fixture1',appSecret:secret});
  assert.equal(captured.argv[captured.argv.indexOf('--name')+1],'group-fixture','repair reuses same profile');
  await assert.rejects(resources.configure({appId:'cli_otherapp',appSecret:secret}),/setup_failed/);
  profiles=[];
  for(const options of [{mode:'execute',secretStdin:secret},{mode:'inspect',secretStdin:secret},{secretStdin:'bad\nsecret'}])
    await assert.rejects(cli.run(['config','init','--app-secret-stdin'],options),/cli_arguments_invalid/);
  await assert.rejects(cli.run(['mail','+triage'],{secretStdin:secret}),/cli_arguments_invalid/);

  let configured=false,finish;
  const service=createDesktopFeishuAuthorization({actorContext:()=>actor,
    isExpectedActor:(key,version)=>key===actor.key&&version===actor.version,
    connection:{check:async()=>{},status:async()=>({state:'authorization_required'})},
    run:async args=>args[0]==='profile' ? {value:configured?[{name:'fixture'}]:[]}
      : {value:args[1]==='scopes'?{userScopes:[]}:{identities:{}}},
    configure:async input=>{
      assert.equal(input.appSecret,secret);
      await new Promise(resolve=>{finish=resolve;});configured=true;
    }});
  for(const input of [{action:'status',appSecret:secret},{action:'configure_existing',appId:'cli_fixture1'},
    {action:'configure_existing',appId:'cli_fixture1',appSecret:secret,permissions:[]},
    {action:'configure_existing',appId:'cli_fixture1',appSecret:'x\ny'}])
    assert.equal((await service.request(input)).ok,false);
  let state=await service.request({action:'configure_existing',appId:'cli_fixture1',appSecret:secret});
  assert.equal(state.phase,'configuring');
  assert.equal(JSON.stringify(state).includes(secret),false);
  await new Promise(resolve=>setImmediate(resolve));finish();
  await new Promise(resolve=>setImmediate(resolve));
  state=await service.request({action:'status'});
  assert.equal(state.setup.app,'configured');assert.equal(state.phase,'idle','configuration does not authorize user');
  configured=false;
  await service.request({action:'configure_existing',appId:'cli_fixture1',appSecret:secret});
  await new Promise(resolve=>setImmediate(resolve));
  actor={key:'fixture-b',version:2};service.clear();finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await service.request({action:'status'})).setup.app,'unknown','old actor completion cannot alter current state');

  const probeFailure=createDesktopFeishuAuthorization({actorContext:()=>actor,isExpectedActor:()=>true,
    connection:{check:async()=>{},status:async()=>({state:'authorization_required'})},
    run:async args=>args[0]==='profile'?{value:configured?[{}]:[]}:{value:{identities:{},userScopes:[]}},
    configure:async()=>{configured=true;throw new Error('setup_failed');}});
  configured=false;
  await probeFailure.request({action:'configure_existing',appId:'cli_fixture1',appSecret:secret});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await probeFailure.request({action:'status'})).phase,'configuration_check_failed');
  console.log('Existing app: local secret stdin, no argv/env leak, exact IPC schema, actor fence, saved-before-probe distinction passed.');
} finally {cli.clear();rmSync(directory,{recursive:true,force:true});}
