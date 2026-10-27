import { useEffect, useState } from "react";
import { WarningCircle, X } from "@phosphor-icons/react";
import { deviceExecutionFailureMessage, normalizeDeviceExecutionNotice } from "../../shared/device-operation-failures.mjs";
import "../styles/device-operation-notices.css";

// Ephemeral local-operation notices, separate from canonical task status.
// They never persist, restore tasks, trigger retries or disclose Tool payloads.
export function DeviceExecutionNotices({ desktopApi = window.desktopChannel }) {
  const [notices, setNotices] = useState([]);
  useEffect(() => {
    let disposed = false, revision = 0;
    const removeFailure = desktopApi?.onDeviceExecutionFailure?.(async value => {
      const notice = normalizeDeviceExecutionNotice(value), before = revision;
      if (!notice) return;
      const status = await desktopApi.getSystemStatus?.().catch(() => null);
      if (disposed || before !== revision || !status?.authenticated || status.actorContextVersion !== notice.actorContextVersion) return;
      setNotices(current => [...current.filter(item => item.taskId !== notice.taskId || item.toolCallId !== notice.toolCallId), notice].slice(-5));
    });
    const clear = () => { revision++; setNotices([]); };
    const removeIdentity = desktopApi?.onLoginStateChanged?.(clear);
    const removeStatus = desktopApi?.onSystemStatusChanged?.(async () => {
      const before = ++revision;
      const status = await desktopApi.getSystemStatus?.().catch(() => null);
      if (disposed || before !== revision) return;
      setNotices(current => status?.authenticated ? current.filter(item => item.actorContextVersion === status.actorContextVersion) : []);
    });
    return () => { disposed = true; removeFailure?.(); removeIdentity?.(); removeStatus?.(); };
  }, [desktopApi]);
  if (!notices.length) return null;
  return <aside className="device-execution-notices" aria-label="本机操作提示">
    {notices.map(notice => <section className="device-execution-notice" role="alert" key={`${notice.taskId}:${notice.toolCallId}`}>
      <header><strong><WarningCircle size={16} aria-hidden="true" />本机操作未完成</strong>
        <button type="button" aria-label="关闭本机操作提示" onClick={() => setNotices(current => current.filter(item => item !== notice))}><X size={16} /></button>
      </header>
      <p>{deviceExecutionFailureMessage(notice.code)}</p>
      <details><summary>查看错误码与任务 ID</summary><code>{notice.code}</code><code>{notice.taskId}</code></details>
    </section>)}
  </aside>;
}
