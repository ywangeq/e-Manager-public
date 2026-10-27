import crypto from 'node:crypto';
// Stateless authenticity for a frozen task authorization snapshot, not a grant.
export function createLocalPersonalAutomationAuthorization({key,now=()=>Date.now()}){
  const sign=text=>crypto.createHmac('sha256',key).update(text).digest('base64url');
  return Object.freeze({seal(snapshot){const payload=Buffer.from(JSON.stringify({...snapshot,contractVersion:'local-personal-automation-authorization.v1'})).toString('base64url');return payload+'.'+sign(payload);},
    open(token){try{if(typeof token!=='string' || token.length>8192)throw Error();const parts=token.split('.');if(parts.length!==2)throw Error();const expected=Buffer.from(sign(parts[0])),actual=Buffer.from(parts[1]);if(actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected))throw Error();const value=JSON.parse(Buffer.from(parts[0],'base64url'));if(value.contractVersion!=='local-personal-automation-authorization.v1' || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt)<=now())throw Error();return value;}catch{throw Object.assign(Error('personal_automation_authorization_changed'),{code:'personal_automation_authorization_changed'});}}
  });
}
