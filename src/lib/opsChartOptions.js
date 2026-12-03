const number = (value) => value == null ? "暂无" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });

export function formatOpsTokens(value) {
  if (value == null) return "—";
  return value >= 1000 ? number(value / 1000) + "k" : number(value);
}

export function opsChartVisibleRange(categories, zoom = {}) {
  if (!categories.length) return null;
  const last = categories.length - 1;
  const index = (value, percent, fallback) => {
    const resolved = typeof value === "string" ? categories.indexOf(value) : value;
    return Math.max(0, Math.min(last, Number.isFinite(resolved) && resolved >= 0 ? Math.round(resolved) : Math.round((Number.isFinite(percent) ? percent : fallback) / 100 * last)));
  };
  const start = index(zoom.startValue, zoom.start, 0), end = index(zoom.endValue, zoom.end, 100);
  return { startDate: categories[Math.min(start, end)], endDate: categories[Math.max(start, end)] };
}

export function buildOpsChartOption({ categories, series, unit = "次", timeline = false, reducedMotion = false }) {
  const last = Math.max(1, categories.length - 1);
  const start = timeline ? Math.max(0, (categories.length - 7) / last * 100) : 0;
  const end = timeline || categories.length <= 6 ? 100 : 5 / last * 100;
  return {
    animation: !reducedMotion, animationDuration: 220,
    textStyle: { fontFamily: "system-ui, sans-serif" },
    color: ["#397cf6", "#62b5ab"], aria: { enabled: true },
    legend: { type: "scroll", top: 6, left: "center", itemWidth: 12, itemHeight: 9, textStyle: { color: "#536377" } },
    tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" }, valueFormatter: (value) => `${number(value)} ${unit}` },
    grid: { left: 68, right: 24, top: 65, bottom: 85 },
    xAxis: { type: "category", data: categories, axisLine: { lineStyle: { color: "#dce4ed" } }, axisTick: { show: false }, axisLabel: { color: "#66788b", interval: timeline ? "auto" : 0, showMinLabel: true, showMaxLabel: true, formatter: (value) => timeline ? value.slice(5) : value.length > 9 ? `${value.slice(0, 8)}…` : value } },
    yAxis: { type: "value", name: unit, min: 0, minInterval: unit === "次" ? 1 : undefined, axisLabel: { color: "#66788b", ...(unit === "Token" && { formatter: formatOpsTokens }) }, splitLine: { lineStyle: { color: "#edf1f5" } } },
    dataZoom: [
      { type: "slider", start, end, bottom: 12, height: 24, borderColor: "#dce4ed", fillerColor: "rgba(57,124,246,.12)", handleSize: "115%", brushSelect: false },
      { type: "inside", start, end, zoomOnMouseWheel: "ctrl", moveOnMouseWheel: true, moveOnMouseMove: true },
    ],
    series: series.map((item) => ({ ...item, ...(item.type === "line" ? { smooth: item.smooth ?? 0.35, smoothMonotone: "x" } : {}), barMaxWidth: 32, barGap: "20%", emphasis: { focus: "series" }, lineStyle: { width: 2 }, symbolSize: 5 })),
  };
}

export function modelChartSeries(rows, maximum, median) {
  return [[maximum, "最大值"], [median, "中位数"]].map(([key, name]) => ({ name, type: "bar", data: rows.map((row) => row.requestCount ? row[key] ?? null : null) }));
}
