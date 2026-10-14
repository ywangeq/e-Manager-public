import { useEffect, useRef } from "react";
import { init, use, connect } from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { AriaComponent, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { buildOpsChartOption } from "../lib/opsChartOptions";

use([BarChart, LineChart, AriaComponent, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent, SVGRenderer]);

export default function OpsInteractiveChart({ categories, series, unit = "次", timeline = false, group, onSelect, label }) {
  const host = useRef(null), instance = useRef(null), selection = useRef(onSelect), layout = useRef("");
  selection.current = onSelect;
  useEffect(() => {
    const chart = init(host.current, null, { renderer: "svg" });
    instance.current = chart;
    layout.current = "";
    if (group) { chart.group = group; connect(group); }
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    chart.on("click", (event) => { if (event.componentType === "series") selection.current?.(event.name); });
    return () => { observer.disconnect(); chart.dispose(); instance.current = null; };
  }, [group]);
  useEffect(() => {
    const chart = instance.current;
    const option = buildOpsChartOption({ categories, series, unit, timeline, reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches });
    const key = JSON.stringify([timeline, categories]);
    if (layout.current === key) {
      const previous = chart.getOption();
      option.dataZoom = option.dataZoom.map((zoom, index) => ({ ...zoom, start: previous.dataZoom[index].start, end: previous.dataZoom[index].end }));
      option.legend.selected = previous.legend[0].selected;
    }
    chart.setOption(option, { notMerge: true });
    layout.current = key;
  }, [categories, series, unit, timeline, group]);
  return <div className="ops-interactive-chart" ref={host} role="img" aria-label={label} />;
}
