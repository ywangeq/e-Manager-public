import { useEffect, useRef } from "react";
import { init, use, connect } from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { AriaComponent, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { buildOpsChartOption, opsChartVisibleRange } from "../lib/opsChartOptions";

use([BarChart, LineChart, AriaComponent, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent, SVGRenderer]);

export default function OpsInteractiveChart({ categories, series, unit = "次", timeline = false, group, onSelect, onSeriesSelect, onRangeChange, initialRange, label, selectByAxis = false }) {
  const host = useRef(null), instance = useRef(null), selection = useRef(onSelect), layout = useRef("");
  const rangeChange = useRef(onRangeChange), categoryValues = useRef(categories);
  const seriesSelection = useRef(onSeriesSelect);
  seriesSelection.current = onSeriesSelect;
  selection.current = onSelect;
  rangeChange.current = onRangeChange;
  categoryValues.current = categories;
  useEffect(() => {
    const chart = init(host.current, null, { renderer: "svg" });
    instance.current = chart;
    layout.current = "";
    if (group) { chart.group = group; connect(group); }
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    if (selectByAxis) {
      // Selecting the day also works between symbols and for a zero-height bar.
      chart.on("click", (event) => {
        if (event.componentType === "series") seriesSelection.current?.(event.name, event.seriesId);
      });
      chart.getZr().on("click", ({ offsetX, offsetY, target }) => {
        if (seriesSelection.current && target) return;
        if (!chart.containPixel({ gridIndex: 0 }, [offsetX, offsetY])) return;
        const index = chart.convertFromPixel({ xAxisIndex: 0 }, offsetX);
        const value = categoryValues.current[Math.round(index)];
        if (value !== undefined) selection.current?.(value);
      });
    } else {
      chart.on("click", (event) => { if (event.componentType === "series") selection.current?.(event.name); });
    }
    chart.on("datazoom", () => rangeChange.current?.(opsChartVisibleRange(categoryValues.current, chart.getOption().dataZoom[0])));
    return () => { observer.disconnect(); chart.dispose(); instance.current = null; };
  }, [group, selectByAxis]);
  useEffect(() => {
    const chart = instance.current;
    const option = buildOpsChartOption({ categories, series, unit, timeline, reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches });
    const key = JSON.stringify([timeline, categories]);
    if (layout.current === key) {
      const previous = chart.getOption();
      option.dataZoom = option.dataZoom.map((zoom, index) => ({ ...zoom, start: previous.dataZoom[index].start, end: previous.dataZoom[index].end }));
      option.legend.selected = previous.legend[0].selected;
    } else if (initialRange && categories.includes(initialRange.startDate) && categories.includes(initialRange.endDate)) {
      const last = Math.max(1, categories.length - 1);
      option.dataZoom = option.dataZoom.map((zoom) => ({ ...zoom, start: categories.indexOf(initialRange.startDate) / last * 100, end: categories.indexOf(initialRange.endDate) / last * 100 }));
    }
    chart.setOption(option, { notMerge: true });
    rangeChange.current?.(opsChartVisibleRange(categories, chart.getOption().dataZoom[0]));
    layout.current = key;
  }, [categories, series, unit, timeline, group, initialRange, selectByAxis]);
  return <div className="ops-interactive-chart" ref={host} role="img" aria-label={label} />;
}
