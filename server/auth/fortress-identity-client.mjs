import { requestId, trimTrailingSlash } from "./server-support.mjs";

export function createFortressIdentityClient({ fortressCredentials, FORTRESS_VERIFY_TICKET_URL, FORTRESS_USER_INFO_URL, FORTRESS_DEPARTMENTS_URL, FORTRESS_USER_BATCH_SIZE, fortressDirectoryUserKey, fetchImpl = (...args) => fetch(...args) }) {
  async function verifyFortressTicket(ticket) {
    const { appId, appSecret } = fortressCredentials();
    const body = await postFortressJson(`${trimTrailingSlash(FORTRESS_VERIFY_TICKET_URL)}/${encodeURIComponent(appId)}`, {
      RequestID: requestId("sso-ticket"),
      AppSecret: appSecret,
      Ticket: ticket,
    });
    if (!body.NickName && !body.Username) {
      throw new Error("Fortress ticket response did not include a user nickname");
    }
    return body;
  }

  async function fetchFortressUser(userId, userIdType) {
    const { appId, appSecret } = fortressCredentials();
    if (!userId) throw new Error("Fortress user lookup requires a user id");
    const body = await postFortressJson(`${trimTrailingSlash(FORTRESS_USER_INFO_URL)}/${encodeURIComponent(userId)}`, {
      RequestID: requestId("user-info"),
      AppID: appId,
      AppSecret: appSecret,
      UserIDType: userIdType,
    });
    if (!body.Member) throw new Error("Fortress user response did not include Member");
    return body.Member;
  }

  async function tryFetchFortressUser(userId, userIdType) {
    try {
      return await fetchFortressUser(userId, userIdType);
    } catch {
      return null;
    }
  }

  async function fetchFortressUsersByIds(userIds, userIdType) {
    const ids = [...new Set(userIds.filter(Boolean))];
    const directory = new Map();
    if (!ids.length) return directory;

    const { appId, appSecret } = fortressCredentials();
    for (let index = 0; index < ids.length; index += FORTRESS_USER_BATCH_SIZE) {
      const batch = ids.slice(index, index + FORTRESS_USER_BATCH_SIZE);
      const body = await postFortressJson(FORTRESS_USER_INFO_URL, {
        RequestID: requestId("users-info"),
        UserIDs: batch,
        AppID: appId,
        AppSecret: appSecret,
        UserIDType: userIdType,
      });
      for (const member of Array.isArray(body.Members) ? body.Members : []) {
        const key = fortressDirectoryUserKey(member);
        if (key) directory.set(key, member);
      }
    }
    return directory;
  }

  async function fetchFortressDepartmentTree(departmentId) {
    const { appId, appSecret } = fortressCredentials();
    const body = await postFortressJson(FORTRESS_DEPARTMENTS_URL, {
      RequestID: requestId("departments"),
      DepartmentID: departmentId,
      AppID: appId,
      AppSecret: appSecret,
    });
    if (!body.Root) throw new Error("Fortress departments response did not include Root");
    return body.Root;
  }

  async function postFortressJson(url, payload) {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({}));
    const status = body.Status || {};
    if (!response.ok || String(status.Code ?? 0) !== "0") {
      const code = status.Code ?? response.status;
      const message = status.Message || response.statusText || "unknown error";
      throw new Error(`Fortress request failed (${code}): ${message}`);
    }
    return body;
  }

  return { verifyFortressTicket, fetchFortressUser, tryFetchFortressUser, fetchFortressUsersByIds, fetchFortressDepartmentTree };
}
