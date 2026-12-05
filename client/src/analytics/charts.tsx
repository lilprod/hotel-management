import { theme } from 'antd';
import type { ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Charts of the dashboards (Recharts). Colors come from the Ant Design tokens, so light, dark and the
 * tenant brand color are followed without a second palette. Every chart sits in a `role="img"`
 * frame with a text label, and the figures stay readable in tables next to it.
 */
export function useChartColors() {
  const { token } = theme.useToken();
  return {
    text: token.colorTextSecondary,
    grid: token.colorBorderSecondary,
    surface: token.colorBgElevated,
    border: token.colorBorder,
    // Categorical series: brand first, then hues that stay apart in light and dark.
    series: [token.colorPrimary, token.colorWarning, token.colorInfo, token.colorError, token.colorSuccess],
    muted: token.colorTextQuaternary,
  };
}

export interface Series {
  key: string;
  label: string;
  /** Previous year / reference: drawn dashed and muted. */
  reference?: boolean;
  /** Right-hand axis (percentages next to amounts). */
  axis?: 'left' | 'right';
}

interface Common {
  data: Record<string, string | number | null>[];
  xKey: string;
  series: Series[];
  label: string;
  height?: number;
  yFormat?: (v: number) => string;
  yRightFormat?: (v: number) => string;
  xFormat?: (v: string) => string;
  tooltipFormat?: (v: number, key: string) => string;
  empty?: ReactNode;
}

function Frame({ label, height, children }: { label: string; height: number; children: ReactNode }) {
  return (
    <div role="img" aria-label={label} style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height }}>
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

function useStyles() {
  const c = useChartColors();
  const tip = {
    contentStyle: {
      background: c.surface,
      border: `1px solid ${c.border}`,
      borderRadius: 6,
      fontSize: 12,
    },
    itemStyle: { color: c.text },
    labelStyle: { color: c.text, fontWeight: 600 },
  };
  return { c, tip, tick: { fill: c.text, fontSize: 11 } };
}

export function LineSeriesChart(p: Common) {
  const { c, tip, tick } = useStyles();
  const h = p.height ?? 220;
  const hasRight = p.series.some((s) => s.axis === 'right');
  return (
    <Frame label={p.label} height={h}>
      <LineChart data={p.data} margin={{ top: 8, right: 24, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={c.grid} strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey={p.xKey}
          tick={tick}
          tickFormatter={p.xFormat}
          stroke={c.grid}
          minTickGap={24}
        />
        <YAxis yAxisId="left" tick={tick} tickFormatter={p.yFormat} stroke={c.grid} width={52} />
        {hasRight ? (
          <YAxis
            yAxisId="right"
            orientation="right"
            tick={tick}
            tickFormatter={p.yRightFormat}
            stroke={c.grid}
            width={44}
          />
        ) : null}
        <Tooltip
          {...tip}
          labelFormatter={(v) => (p.xFormat ? p.xFormat(String(v)) : String(v))}
          formatter={(v, name) => {
            const s = p.series.find((x) => x.label === name);
            const num = Number(v);
            return [p.tooltipFormat && s ? p.tooltipFormat(num, s.key) : String(num), name];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 12, color: c.text }} />
        {p.series.map((s, i) => (
          <Line
            key={s.key}
            yAxisId={s.axis ?? 'left'}
            type="monotone"
            dataKey={s.key}
            name={s.label}
            stroke={s.reference ? c.muted : c.series[i % c.series.length]}
            strokeWidth={s.reference ? 1.5 : 2}
            strokeDasharray={s.reference ? '5 4' : undefined}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </Frame>
  );
}

export function BarSeriesChart(
  p: Common & { stacked?: boolean; horizontal?: boolean; lineKeys?: string[] },
) {
  const { c, tip, tick } = useStyles();
  const h = p.height ?? 220;
  const bars = p.series.filter((s) => !p.lineKeys?.includes(s.key));
  const lines = p.series.filter((s) => p.lineKeys?.includes(s.key));
  const hasRight = p.series.some((s) => s.axis === 'right');
  const Chart = lines.length ? ComposedChart : BarChart;
  return (
    <Frame label={p.label} height={h}>
      <Chart
        data={p.data}
        layout={p.horizontal ? 'vertical' : 'horizontal'}
        margin={{ top: 8, right: 24, bottom: 0, left: p.horizontal ? 16 : 0 }}
      >
        <CartesianGrid stroke={c.grid} strokeDasharray="3 3" vertical={!!p.horizontal} horizontal={!p.horizontal} />
        {p.horizontal ? (
          <>
            <XAxis type="number" tick={tick} tickFormatter={p.yFormat} stroke={c.grid} />
            <YAxis type="category" dataKey={p.xKey} tick={tick} stroke={c.grid} width={110} />
          </>
        ) : (
          <>
            <XAxis dataKey={p.xKey} tick={tick} tickFormatter={p.xFormat} stroke={c.grid} minTickGap={28} />
            <YAxis yAxisId="left" tick={tick} tickFormatter={p.yFormat} stroke={c.grid} width={52} />
            {hasRight ? (
              <YAxis
                yAxisId="right"
                orientation="right"
                tick={tick}
                tickFormatter={p.yRightFormat}
                stroke={c.grid}
                width={44}
              />
            ) : null}
          </>
        )}
        <Tooltip
          {...tip}
          cursor={{ fill: c.grid, opacity: 0.4 }}
          labelFormatter={(v) => (p.xFormat ? p.xFormat(String(v)) : String(v))}
          formatter={(v, name) => {
            const s = p.series.find((x) => x.label === name);
            const num = Number(v);
            return [p.tooltipFormat && s ? p.tooltipFormat(num, s.key) : String(num), name];
          }}
        />
        {p.series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12, color: c.text }} /> : null}
        {bars.map((s, i) => (
          <Bar
            key={s.key}
            {...(p.horizontal ? {} : { yAxisId: s.axis ?? 'left' })}
            dataKey={s.key}
            name={s.label}
            fill={s.reference ? c.muted : c.series[i % c.series.length]}
            {...(p.stacked ? { stackId: 'a' } : {})}
            radius={p.stacked ? 0 : [3, 3, 0, 0]}
            isAnimationActive={false}
          />
        ))}
        {lines.map((s, i) => (
          <Line
            key={s.key}
            yAxisId={s.axis ?? 'left'}
            type="monotone"
            dataKey={s.key}
            name={s.label}
            stroke={s.reference ? c.muted : c.series[(bars.length + i) % c.series.length]}
            strokeWidth={2}
            strokeDasharray={s.reference ? '5 4' : undefined}
            dot={false}
            isAnimationActive={false}
          />
        ))}
      </Chart>
    </Frame>
  );
}
