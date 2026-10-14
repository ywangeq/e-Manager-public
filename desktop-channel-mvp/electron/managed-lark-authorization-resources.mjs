import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {validFeishuSetupUrl} from './desktop-feishu-authorization.mjs';

// Account setup and QR run in the same actor namespace as business execution.
export function createManagedLarkAuthorizationResources({cli}) {
  return Object.freeze({
    async configure({signal,onUrl,appId,appSecret}) {
      let tail='',delivered=false;
      const existing = typeof appId === 'string';
      let profileName=`group-studio-${randomUUID()}`;
      if (existing) {
        const profiles=await cli.run(['profile','list'],{signal});
        if (profiles.failed || !Array.isArray(profiles.value)) throw new Error('setup_failed');
        if (profiles.value.length) {
          const profile=profiles.value[0];
          if (profiles.value.length !== 1 || profile.appId !== appId || typeof profile.name !== 'string' || !profile.name) throw new Error('setup_failed');
          profileName=profile.name;
        }
      }
      const result=await cli.run(['config','init',...(existing ? ['--app-id',appId,'--app-secret-stdin'] : ['--new']),
        '--name',profileName,'--brand','feishu','--lang','zh_cn'],
        {signal,secretStdin:existing ? appSecret : null,timeout:600000,outputMode:'file',onStderr:chunk => {
          tail=(tail+chunk).slice(-8192);
          if (!delivered) for (const match of tail.matchAll(/https:\/\/[^\s<>"']+/g)) if (validFeishuSetupUrl(match[0])) {delivered=true;onUrl(match[0]);break;}
        }});
      if (result.failed) throw new Error('setup_failed');
    },
    async qr(url,{signal}) {
      const directory=await mkdtemp(path.join(os.tmpdir(),'group-lark-qr-'));
      try {
        const result=await cli.run(['auth','qrcode',url,'--output','authorization.png'],{signal,cwd:directory,outputMode:'file'});
        if (result.failed) throw new Error('qr_unavailable');
        const bytes=await readFile(path.join(directory,'authorization.png'));
        if (bytes.length>128*1024 || bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw new Error('qr_invalid');
        return `data:image/png;base64,${bytes.toString('base64')}`;
      } finally {await rm(directory,{recursive:true,force:true});}
    },
  });
}
