import { useEffect, useRef, useState } from "react";

// Viewing a ready report acknowledges its delivery, never its business success.
export function useAutomationReportRead({ desktopApi, automationId, taskId, ready, onRead }) {
  const attempts = useRef(new Map());
  const notified = useRef(new Set());
  const alive = useRef(true);
  const view = useRef(null);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const [error, setError] = useState("");
  const key = automationId && taskId ? `${automationId}:${taskId}` : "";
  view.current = { key, ready };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setError(""); }, [automationId, taskId]);
  useEffect(() => {
    if (!ready || !automationId || !taskId) return;
    const notify = () => {
      if (!alive.current || view.current.key !== key || !view.current.ready || notified.current.has(key)) return;
      notified.current.add(key);
      onReadRef.current?.({ automationId, taskId });
    };
    if (attempts.current.get(key) === "completed") { notify(); return; }
    if (attempts.current.has(key)) return;
    attempts.current.set(key, "pending");
    setError("");
    Promise.resolve(desktopApi?.personalAutomations?.({ action: "read", automationId, input: { taskId } }))
      .then(result => {
        if (!result?.ok) throw new Error();
        attempts.current.set(key, "completed");
        notify();
      }).catch(() => {
        attempts.current.delete(key);
        if (alive.current && view.current.key === key && view.current.ready) setError("汇报已打开，但已阅状态同步失败；重新打开时会重试。");
      });
  }, [desktopApi, automationId, taskId, ready]);
  return error;
}
