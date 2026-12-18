import { useEffect, useRef } from 'react';
import { init, use, type ECharts } from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';

use([BarChart, LineChart, GridComponent, TooltipComponent, MarkLineComponent, CanvasRenderer]);

export default function PurchaseTrendChart({
  option,
  label,
  maxWidth,
  onSelectDate,
}: {
  option: EChartsOption;
  label: string;
  maxWidth?: string;
  onSelectDate: (date: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<ECharts | null>(null);
  const selectRef = useRef(onSelectDate);
  selectRef.current = onSelectDate;

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const instance = init(container);
    instanceRef.current = instance;
    if (typeof instance.on === 'function') {
      instance.on('click', (params: { name?: unknown; componentType?: unknown }) => {
        if (params?.componentType === 'series' && typeof params.name === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.name)) {
          selectRef.current(params.name);
        }
      });
    }
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      instance.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    instanceRef.current?.setOption(option, true);
  }, [option]);

  return (
    <div className="purchase-chart-stage" style={maxWidth ? { maxWidth } : undefined}>
      <div className="purchase-chart" role="img" aria-label={label} ref={ref} />
    </div>
  );
}
