import { formatOpsTokens } from "../lib/opsChartOptions";

export default function OpsTokenValue({ value }) {
  const label = formatOpsTokens(value);
  if (value == null || value < 1000) return label;
  return <span title={value.toLocaleString("zh-CN") + " Token"}>{label}</span>;
}
