import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSqliteExecutionTaskRepository } from '../server/agent-runtime/sqlite-runtime-task-repository.mjs';
const previous = process.argv[2];
if (!previous) throw new Error('Provide an extracted previous public source directory; only temporary synthetic data is written.');
const older = await import(pathToFileURL(path.resolve(previous,'server/agent-runtime/sqlite-runtime-task-repository.mjs')));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'e-manager-upgrade-'));
const databasePath=path.join(dir,'execution-tasks.sqlite');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
let repository;
try {
 const createdAt=new Date('2026-10-10T00:00:00Z');
 const input={tenantScope:'demo-local',actorIssuer:'local-account',actorSubjectDigest:digest('demo-actor'),employeeId:'demo-employee',employeeVersion:'v1',sessionId:'demo-session',sourceSystemId:'digital-center',channelId:'desktop',taskType:'agent_turn',submissionScope:'demo-local-scope',idempotencyKey:'demo-upgrade-request',inputDigest:digest('demo-input'),executionInputRef:{kind:'transcript_entry',refId:'demo-entry'},maxRecoveries:2,createdAt};
 repository=older.createSqliteExecutionTaskRepository({databasePath});
 const before=repository.submitOrGet(input,{now:createdAt});assert.equal(before.created,true);const oldSchema=repository.schemaVersion;repository.close();repository=null;
 for(let i=0;i<2;i++){
  repository=createSqliteExecutionTaskRepository({databasePath});
  assert.ok(repository.schemaVersion>=oldSchema);
  const replay=repository.submitOrGet(input,{now:createdAt});assert.equal(replay.created,false);assert.deepEqual(replay.task,before.task);
  assert.equal(repository.list({tenantScope:'demo-local'}).length,1);assert.deepEqual(repository.list({tenantScope:'other-demo-tenant'}),[]);
  repository.close();repository=null;
 }
 console.log('Previous public database: queued task identity, idempotency, tenant isolation and two upgraded reopens passed.');
}finally{repository?.close();fs.rmSync(dir,{recursive:true,force:true});}
