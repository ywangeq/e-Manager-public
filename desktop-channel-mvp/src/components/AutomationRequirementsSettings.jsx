import { useEffect, useId, useRef, useState } from "react";

const ERROR_COPY = {
  personal_automation_revision_conflict: "设置已被更新。请读取最新版本、核对后再保存；你的草稿已保留。",
  personal_automation_busy: "当前暂时不能修改执行要求，草稿已保留。定时开关和立即执行不受此限制。",
  personal_automation_actor_changed: "登录身份或中心已变化，请关闭后重新进入当前账号的任务。",
  desktop_actor_changed: "登录身份或中心已变化，请关闭后重新进入当前账号的任务。",
  personal_automation_input_unavailable: "此历史安排没有可读取的执行要求，仅可查看原设置。",
  personal_automation_request_invalid: "执行要求需为非空文本，最多8000字；请核对安排的有效期和运行边界。",
};

export function AutomationRequirementsSettings({automationId, desktopApi, onSaved, onBusyChange}) {
  const fieldId = useId();
  const [detail,setDetail] = useState(null), [draft,setDraft] = useState("");
  const [loading,setLoading] = useState(true), [saving,setSaving] = useState(false);
  const [error,setError] = useState(""), [notice,setNotice] = useState("");
  const [latest,setLatest] = useState(null);
  const generation = useRef(0);
  async function read(keepDraft = false) {
    const sequence = ++generation.current;
    setLoading(true);setError("");setNotice("");
    try {
      const value = await desktopApi.personalAutomations({action:"detail",automationId,input:{includeRequirements:true}});
      if (!value?.ok) throw Error(value?.status || "unavailable");
      if (value.automation?.automationId !== automationId || !Number.isSafeInteger(value.automation.revision) || typeof value.requirements?.executionInstruction !== "string") throw Error("unavailable");
      if (generation.current !== sequence) return;
      setDetail(value);
      if (keepDraft) setLatest(value.requirements.executionInstruction);
      else {setDraft(value.requirements.executionInstruction);setLatest(null);}
    } catch(e) {
      if (generation.current === sequence) setError(ERROR_COPY[e.message] || "执行要求暂时无法读取，请重试。");
    } finally {if(generation.current === sequence)setLoading(false);}
  }
  useEffect(() => {void read();return()=>{++generation.current;};}, [automationId,desktopApi]);
  async function save(event) {
    event.preventDefault();
    if(loading || saving || !detail?.requirements.editable || !draft.trim() || draft.length>8000)return;
    const sequence=generation.current;
    setSaving(true);onBusyChange?.(true);setError("");setNotice("");
    try {
      const value=await desktopApi.personalAutomations({action:"updateRequirements",automationId,input:{expectedRevision:detail.automation.revision,executionInstruction:draft}});
      if(!value?.ok)throw Error(value?.status || "unavailable");
      if(value.automation?.automationId!==automationId || !Number.isSafeInteger(value.automation.revision) || typeof value.requirements?.executionInstruction!=="string")throw Error("unavailable");
      if(generation.current!==sequence)return;
      setDetail(value);setLatest(null);setNotice("已保存，仅影响后续提交的定时执行。");
      await onSaved?.();
    }catch(e){if(generation.current===sequence)setError(ERROR_COPY[e.message] || "保存未确认，草稿已保留。请读取当前版本核对后再操作。");}
    finally{if(generation.current===sequence)setSaving(false);onBusyChange?.(false);}
  }
  return <form className="automation-requirements-settings" aria-label="定时任务执行要求" onSubmit={save}>
    <label htmlFor={fieldId}>执行要求</label>
    {loading?<p role="status">正在读取本机保存的执行要求…</p>:null}
    <textarea id={fieldId} value={draft} maxLength={8000} rows={7} readOnly={!detail?.requirements.editable} disabled={loading || saving} onChange={event=>{setDraft(event.target.value);setNotice("");}} />
    <small>每次定时执行都使用这里保存的要求。{draft.length}/8000</small>
    {detail && !detail.requirements.editable?<p role="status">{ERROR_COPY[detail.requirements.reason] || "此安排仅可查看执行要求。"}</p>:null}
    {latest!==null && latest!==draft?<section className="automation-requirements-latest" aria-label="当前保存的执行要求"><p>已读取最新版本。请比较后保存；保存将用草稿替换当前要求。</p><pre>{latest}</pre></section>:null}
    {error?<p role="alert">{error}</p>:null}
    {notice?<p role="status">{notice}</p>:null}
    <div className="automation-settings-footer">
      {error?<button type="button" className="personal-automation-action" disabled={loading || saving} onClick={()=>void read(Boolean(detail))}>{detail?"读取最新版本":"重试"}</button>:null}
      {detail?.requirements.editable?<button type="submit" className="personal-automation-action is-primary" disabled={loading || saving || !draft.trim() || draft===detail.requirements.executionInstruction}>{saving?"保存中…":"保存"}</button>:null}
    </div>
  </form>;
}
