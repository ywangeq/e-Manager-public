// One classification for Center identity consumers; this stores no identity or grant.
export function classifyCenterSessionIdentity({response, data} = {}) {
  if ([401,403].includes(response?.status)) return {status:"rejected"};
  const type=response?.headers?.get?.("content-type");
  const session=data?.session;
  const key=session && [session.employeeId,session.email,session.feishuUserId,session.employeeNo]
    .find(value=>typeof value==="string" && value.trim());
  if (response?.ok===true && (!type || type.includes("application/json")) && data?.ok===true &&
      session && typeof session==="object" && !Array.isArray(session) && key) return {status:"valid",session};
  return {status:"unavailable"};
}
