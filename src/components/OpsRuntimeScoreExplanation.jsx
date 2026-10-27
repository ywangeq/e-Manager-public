export default function OpsRuntimeScoreExplanation({ health, windowDays = 7 }) {
  return (
    <div className="ops-runtime-score-rules" aria-label="运行评分规则与扣分原因">
      <p><strong>评分规则</strong>　100 − 执行失败率 × 100；执行失败率 = 失败 ÷（成功 + 失败），保留一位小数。</p>
      {health.score !== null ? (
        <p><strong>本期扣分</strong>　{health.succeeded} 成功 / {health.failed} 失败，共 {health.evaluated} 个计分任务；失败率 {health.deduction}%，扣 {health.deduction} 分，得分 {health.score}。</p>
      ) : <p><strong>{health.label}</strong>　{health.ready ? "没有成功或执行失败的终态任务，不显示推算分数。" : "数据读取完成后再计算分数。"}</p>}
      <p>执行失败含失败、超时和任务失联。治理阻断、已取消、处理中单列，不扣分；整体先汇总任务量，再计算比例，不平均员工分数。</p>
      <p>滚动近 {windowDays} 日内有状态更新的任务。稳定 ≥90 分，观察 ≥75 分，低于75分需介入；样本量与分数同时展示。</p>
    </div>
  );
}
