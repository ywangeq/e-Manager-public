import { SpinnerGap } from "@phosphor-icons/react";

export function EnterpriseLoginProgress({ phase }) {
  const waiting = phase === "waiting";
  const checking = phase === "checking";
  return <div role="status" aria-live="polite" aria-atomic="true" aria-busy="true">
    <SpinnerGap size={24} aria-hidden="true" />
    <h2>{waiting ? "等待企业认证" : checking ? "正在恢复登录状态" : "正在进入工作台"}</h2>
    <p>{waiting ? "请在认证窗口完成登录，完成后会自动进入。" : "正在确认你的企业身份，请稍候。"}</p>
  </div>;
}
