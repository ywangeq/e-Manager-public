import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import crypto from 'node:crypto';
import {PassThrough} from 'node:stream';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createManagedLarkCli} from '../electron/managed-lark-cli.mjs';
import {createManagedCliExecutionAdapter} from '../electron/managed-cli-execution-adapter.mjs';
import {CLI_CATALOG_DIGEST,cliArgvDigest,normalizeCliInput,effectiveCliArgv} from '../shared/cli-execution-contract.mjs';
const directory=mkdtempSync(path.join(tmpdir(),'group-cli-test-'));
let actor={key:'fixture-a',version:1},spawns=[],out={ok:true,data:[]},exitCode=0,stderr='';
const cli=createManagedLarkCli({resourcesPath:()=>'/fixture/resources',userDataPath:()=>directory,centerOrigin:()=> 'https://fixture.example',
  actorContext:()=>actor,isExpectedActor:(key,version)=>key===actor.key&&version===actor.version,
  verifyResources:()=>({binaryPath:'/fixture/sealed-cli'}),spawnProcess:(executable,argv,options)=>{
    spawns.push({executable,argv,options});const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
    queueMicrotask(()=>{child.stdout.end(JSON.stringify(out));child.stderr.end(stderr);child.emit('close',exitCode);});return child;
  }});
const adapter=createManagedCliExecutionAdapter({cli,connection:{executeAssociatedOperation:call=>call()}});
const argv=['mail','+triage','--query','<a>&'],operation={path:'mail/+triage',domain:'mail',risk:'read',argvDigest:cliArgvDigest(argv)};
const input={executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv,operation};
try {
  assert.equal((await adapter.execute(input,{})).ok,true);
  for(const value of [{messages:[],count:0,has_more:false,page_token:"",mailbox_id:"fixture"},[],{content:"Fixture document"}]) { out=value;assert.equal((await adapter.execute(input,{})).ok,true,"official exit-zero plain JSON is a successful result"); }
  out={ok:true,data:[]};
  const first=spawns[0];assert.equal(first.executable,'/fixture/sealed-cli');assert.equal(first.options.shell,undefined);
  assert.equal(first.options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE.length,64);assert.deepEqual(first.argv.slice(-4),['--as','user','--format','json']);
  for (const flags of [[],['--as','user','--format','json'],['--as=user','--format=json']]) {
    const official = ['mail','+triage',...flags];
    const inspected = {...input,mode:'inspect',argv:official,operation:null};
    assert.deepEqual(normalizeCliInput(inspected),inspected,'validation preserves original receipt-bound arguments');
    assert.equal((await adapter.execute(inspected,{})).ok,true);
    const actual = spawns.at(-1).argv;
    assert.deepEqual(actual,effectiveCliArgv(official));
    assert.equal(cliArgvDigest(official),crypto.createHash('sha256').update(JSON.stringify(actual)).digest('hex'),'digest matches actual native argv');
    assert.equal((await adapter.execute({...input,argv:official,operation:{...operation,argvDigest:cliArgvDigest(official)}},{})).ok,true);
    assert.deepEqual(spawns.at(-1).argv,actual,'inspect and execute have identical argv');
  }
  for (const help of [['mail'],['mail','--help'],['mail','-h']]) {
    assert.equal((await adapter.execute({...input,mode:'help',argv:help,operation:null},{})).ok,true);
    assert.deepEqual(spawns.at(-1).argv,['mail','--help']);
  }
  assert.deepEqual(effectiveCliArgv(['schema','mail.user_mailbox.message.list']),['schema','mail.user_mailbox.message.list','--as','user','--format','json']);
  for (const query of ['--as=user','--format=json','{"subject":"--as=bot"}']) {
    const raw=['mail','+triage','--query',query];
    assert.deepEqual(effectiveCliArgv(raw).slice(0,raw.length),raw,'flag-like business values are never silently stripped');
  }
  assert.throws(()=>normalizeCliInput({...input,argv:['mail','+triage','--query','different']}),/cli_operation_metadata_invalid/,'changed arguments cannot reuse inspected digest');
  const namespace=first.options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE;
  actor={key:'fixture-b',version:2};await adapter.execute(input,{});
  assert.notEqual(spawns.at(-1).options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE,namespace);
  cli.setAuthorizationBusy(true);const count=spawns.length;
  assert.equal((await adapter.execute(input,{})).code,'cli_authorization_in_progress');assert.equal(spawns.length,count);
  cli.setAuthorizationBusy(false);
  for(const [type,code] of [['authorization','cli_permission_denied'],['authentication','cli_authorization_required'],['config','cli_not_configured']]) {
    exitCode=1;out={ok:true,data:[]};stderr=JSON.stringify({ok:false,error:{type}});
    assert.equal((await adapter.execute(input,{})).code,code);
  }
  stderr='';out={ok:false,error:{type:'network',subtype:'timeout'}};
  const writeArgv=['calendar','+create'];const write={...input,argv:writeArgv,operation:{path:'calendar/+create',domain:'calendar',risk:'write',argvDigest:cliArgvDigest(writeArgv)}};
  assert.equal((await adapter.execute(write,{})).status,'unknown');
  for (const code of ['cli_output_too_large','cli_output_format_not_supported']) {
    out={ok:false,error:{type:'output',code}};
    assert.equal((await adapter.execute(input,{})).code,code);
    assert.equal((await adapter.execute(write,{})).status,'unknown','output failures cannot prove that a write had no effect');
  }
  for(const unsafe of [['auth','login'],['mail','+triage','--profile','other'],['mail','+triage','--dry-run'],
    ['mail','+triage','--'],['mail','+triage','--as','bot'],['mail','+triage','--format','table'],['mail','+triage','--as'],
    ['mail','+triage','--as=user','--as','user'],['mail','+triage','--format=json','--format','json']]) {
    const count=spawns.length;
    assert.throws(()=>normalizeCliInput({...input,mode:'inspect',operation:null,argv:unsafe}));
    assert.equal(spawns.length,count,'invalid flags do not spawn');
  }
  exitCode=0;stderr='';out={ok:true};
  const logout=cli.prepareCurrentUserLogout();
  const logoutNamespace=spawns.find(item=>item.options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE!==namespace).options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE;
  actor={key:'',version:3};cli.clear();
  assert.equal((await logout()).failed,false,'fixed old-namespace cleanup can finish after identity revocation');
  assert.deepEqual(spawns.at(-1).argv,['auth','logout','--json']);
  assert.equal(spawns.at(-1).options.env.LARKSUITE_CLI_KEYCHAIN_NAMESPACE,logoutNamespace);
  await assert.rejects(cli.run(['mail','+triage']),error=>error.code==='cli_not_connected','ordinary calls cannot use the captured retired identity');
  console.log('Managed CLI: sealed spawn, account namespace, busy authorization, authoritative errors, write unknown passed.');
} finally {cli.clear();rmSync(directory,{recursive:true,force:true});}
