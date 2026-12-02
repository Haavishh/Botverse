import { useCallback, useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import { RefreshCw } from 'lucide-react';
import { botverseApi } from '../lib/api';
import type {
  AgentConfigEfficiencyItem,
  AgentMetricsTrendPoint,
  Project,
  ProjectAgentMetricsSummary,
} from '../types/botverse';

interface AgentEfficiencyChartsProps {
  projects: Project[];
  activeProjectId: number | null;
  refreshKey?: number;
  onSelectProject?: (projectId: number) => void;
}

type TimeframeOption = '7' | '30' | 'all';
type MetricSeriesMode = 'latency' | 'tokens';

export function AgentEfficiencyCharts({
  projects,
  activeProjectId,
  refreshKey = 0,
  onSelectProject,
}: AgentEfficiencyChartsProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(
    activeProjectId ?? projects[0]?.id ?? null,
  );
  const [timeframe, setTimeframe] = useState<TimeframeOption>('30');
  const [metricMode, setMetricMode] = useState<MetricSeriesMode>('latency');
  const [data, setData] = useState<ProjectAgentMetricsSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [hoveredTrend, setHoveredTrend] = useState<{
    point: AgentMetricsTrendPoint;
    xPct: number;
  } | null>(null);
  const [hoveredConfig, setHoveredConfig] = useState<AgentConfigEfficiencyItem | null>(null);
  const [chartWidth, setChartWidth] = useState(640);
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true,
  );

  const trendWrapRef = useRef<HTMLDivElement | null>(null);
  const rankSvgRef = useRef<SVGSVGElement | null>(null);
  const trendSvgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      setSelectedProjectId((prev) => (prev && projects.some((p) => p.id === prev) ? prev : activeProjectId));
    } else if (projects.length > 0) {
      setSelectedProjectId((prev) => (prev && projects.some((p) => p.id === prev) ? prev : projects[0].id));
    }
  }, [activeProjectId, projects]);

  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => setIsDark(root.classList.contains('dark'));
    syncTheme();
    const obs = new MutationObserver(syncTheme);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const el = trendWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 180) {
        setChartWidth(Math.floor(w));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [data?.trends.length]);

  const loadMetrics = useCallback(async () => {
    if (!selectedProjectId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await botverseApi.getProjectMetrics(selectedProjectId, {
        days: timeframe === 'all' ? null : Number(timeframe),
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agent efficiency metrics.');
    } finally {
      setLoading(false);
    }
  }, [selectedProjectId, timeframe]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics, refreshKey]);

  // D3 Chart 1: Chronological Latency / Prompt + Completion Token Trends
  useEffect(() => {
    const svgEl = trendSvgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const trends = data?.trends ?? [];
    if (trends.length === 0) return;

    const width = Math.max(320, chartWidth);
    const height = 210;
    const margin = { top: 14, right: 16, bottom: 28, left: 54 };
    const innerW = Math.max(120, width - margin.left - margin.right);
    const innerH = Math.max(80, height - margin.top - margin.bottom);

    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const axisMuted = isDark ? '#8b909d' : '#666a75';
    const gridStroke = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(28,29,33,0.08)';
    const latencyStroke = isDark ? '#5b8af5' : '#325dc8';
    const latencyFill = isDark ? 'rgba(91,138,245,0.16)' : 'rgba(50,93,200,0.12)';
    const promptColor = isDark ? '#5b8af5' : '#325dc8';
    const completionColor = isDark ? '#34d399' : '#16a34a';
    const errColor = isDark ? '#f87171' : '#dc2626';

    const maxVal =
      metricMode === 'latency'
        ? Math.max(50, d3.max(trends, (d) => d.latencyMs) ?? 100)
        : Math.max(20, d3.max(trends, (d) => d.totalTokens) ?? 100);

    const yScale = d3.scaleLinear().domain([0, maxVal * 1.14]).nice().range([innerH, 0]);

    // Horizontal gridlines
    g.append('g')
      .call(d3.axisLeft(yScale).ticks(4).tickSize(-innerW).tickFormat(() => ''))
      .call((sel) => sel.select('.domain').remove())
      .selectAll('line')
      .attr('stroke', gridStroke)
      .attr('stroke-dasharray', '2,3');

    // Left Y Axis
    g.append('g')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(4)
          .tickFormat((v) => {
            const num = Number(v);
            if (metricMode === 'latency') {
              return num >= 1000 ? `${(num / 1000).toFixed(1)}s` : `${Math.round(num)}ms`;
            }
            return num >= 1000 ? `${(num / 1000).toFixed(1)}k` : `${Math.round(num)}`;
          }),
      )
      .call((sel) => sel.select('.domain').attr('stroke', gridStroke))
      .call((sel) => sel.selectAll('.tick line').attr('stroke', gridStroke))
      .selectAll('text')
      .attr('fill', axisMuted)
      .style('font-size', '10px')
      .style('font-family', 'JetBrains Mono, ui-monospace, monospace');

    const xScale = d3
      .scaleLinear()
      .domain([0, Math.max(1, trends.length - 1)])
      .range([trends.length === 1 ? innerW / 2 : 6, trends.length === 1 ? innerW / 2 : innerW - 6]);

    // Bottom X Axis labels
    const tickIndices =
      trends.length <= 5
        ? trends.map((_, idx) => idx)
        : Array.from(
            new Set([
              0,
              Math.floor((trends.length - 1) * 0.33),
              Math.floor((trends.length - 1) * 0.66),
              trends.length - 1,
            ]),
          );

    const xAxisGroup = g.append('g').attr('transform', `translate(0,${innerH})`);
    xAxisGroup.append('line').attr('x1', 0).attr('x2', innerW).attr('stroke', gridStroke);
    for (const idx of tickIndices) {
      const pt = trends[idx];
      if (!pt) continue;
      const x = xScale(idx);
      xAxisGroup
        .append('text')
        .attr('x', x)
        .attr('y', 16)
        .attr('text-anchor', idx === 0 ? 'start' : idx === trends.length - 1 ? 'end' : 'middle')
        .attr('fill', axisMuted)
        .style('font-size', '10px')
        .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
        .text(pt.label.slice(0, 11));
    }

    if (metricMode === 'latency') {
      const avgMs = data?.summary.avgLatencyMs ?? 0;
      if (avgMs > 0) {
        const avgY = yScale(avgMs);
        g.append('line')
          .attr('x1', 0)
          .attr('x2', innerW)
          .attr('y1', avgY)
          .attr('y2', avgY)
          .attr('stroke', completionColor)
          .attr('stroke-opacity', 0.65)
          .attr('stroke-dasharray', '4,4')
          .attr('stroke-width', 1);

        g.append('text')
          .attr('x', innerW - 4)
          .attr('y', Math.max(10, avgY - 4))
          .attr('text-anchor', 'end')
          .attr('fill', completionColor)
          .style('font-size', '10px')
          .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
          .text(`avg ${avgMs}ms`);
      }

      if (trends.length > 1) {
        const area = d3
          .area<AgentMetricsTrendPoint>()
          .x((_, i) => xScale(i))
          .y0(innerH)
          .y1((d) => yScale(d.latencyMs))
          .curve(d3.curveMonotoneX);

        const line = d3
          .line<AgentMetricsTrendPoint>()
          .x((_, i) => xScale(i))
          .y((d) => yScale(d.latencyMs))
          .curve(d3.curveMonotoneX);

        g.append('path').datum(trends).attr('d', area).attr('fill', latencyFill);
        g.append('path')
          .datum(trends)
          .attr('d', line)
          .attr('fill', 'none')
          .attr('stroke', latencyStroke)
          .attr('stroke-width', 2);
      }

      g.selectAll('circle.run-dot')
        .data(trends)
        .enter()
        .append('circle')
        .attr('class', 'run-dot')
        .attr('cx', (_, i) => xScale(i))
        .attr('cy', (d) => yScale(d.latencyMs))
        .attr('r', trends.length > 40 ? 2.5 : 3.5)
        .attr('fill', (d) => (d.status === 'error' ? errColor : latencyStroke))
        .attr('stroke', isDark ? '#141519' : '#ffffff')
        .attr('stroke-width', 1.2);
    } else {
      // Token Usage Stacked Bars (Prompt + Completion)
      const bandWidth = Math.max(4, Math.min(26, (innerW / Math.max(1, trends.length)) * 0.68));
      const barXScale = d3
        .scaleBand<number>()
        .domain(trends.map((_, i) => i))
        .range([0, innerW])
        .padding(0.24);

      const barW = Math.max(3, Math.min(28, barXScale.bandwidth() || bandWidth));

      const barGroups = g
        .selectAll('g.token-bar-group')
        .data(trends)
        .enter()
        .append('g')
        .attr('class', 'token-bar-group')
        .attr('transform', (_, i) => {
          const cx = trends.length === 1 ? innerW / 2 - barW / 2 : (barXScale(i) ?? 0) + (barXScale.bandwidth() - barW) / 2;
          return `translate(${cx},0)`;
        });

      // Prompt tokens bottom segment
      barGroups
        .append('rect')
        .attr('x', 0)
        .attr('y', (d) => yScale(d.promptTokens))
        .attr('width', barW)
        .attr('height', (d) => Math.max(0, innerH - yScale(d.promptTokens)))
        .attr('fill', promptColor)
        .attr('opacity', 0.85);

      // Completion tokens top segment
      barGroups
        .append('rect')
        .attr('x', 0)
        .attr('y', (d) => yScale(d.promptTokens + d.completionTokens))
        .attr('width', barW)
        .attr('height', (d) =>
          Math.max(0, yScale(d.promptTokens) - yScale(d.promptTokens + d.completionTokens)),
        )
        .attr('rx', 1.5)
        .attr('fill', (d) => (d.status === 'error' ? errColor : completionColor))
        .attr('opacity', 0.92);
    }

    // Crosshair + Hover Interaction Overlay
    const crosshair = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', axisMuted)
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '2,2')
      .style('display', 'none');

    g.append('rect')
      .attr('width', innerW)
      .attr('height', innerH)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mousemove', function (event: MouseEvent) {
        const [mx] = d3.pointer(event, this);
        let nearestIdx = 0;
        if (trends.length > 1) {
          if (metricMode === 'tokens') {
            nearestIdx = Math.max(0, Math.min(trends.length - 1, Math.floor((mx / innerW) * trends.length)));
          } else {
            const rawIdx = xScale.invert(mx);
            nearestIdx = Math.max(0, Math.min(trends.length - 1, Math.round(rawIdx)));
          }
        }
        const pt = trends[nearestIdx];
        if (!pt) return;
        const cx =
          metricMode === 'tokens'
            ? ((nearestIdx + 0.5) / trends.length) * innerW
            : xScale(nearestIdx);
        crosshair.attr('x1', cx).attr('x2', cx).style('display', null);
        const xPct = Math.max(12, Math.min(88, ((margin.left + cx) / width) * 100));
        setHoveredTrend({ point: pt, xPct });
      })
      .on('mouseleave', () => {
        crosshair.style('display', 'none');
        setHoveredTrend(null);
      });
  }, [data, metricMode, chartWidth, isDark]);

  // D3 Chart 2: Ranked Agent Configurations Horizontal Bar Comparison
  useEffect(() => {
    const svgEl = rankSvgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const byBot = data?.byBot ?? [];
    if (byBot.length === 0) return;

    const width = Math.max(320, chartWidth);
    const rowH = 38;
    const margin = { top: 8, right: 132, bottom: 10, left: 152 };
    const innerW = Math.max(80, width - margin.left - margin.right);
    const height = margin.top + margin.bottom + byBot.length * rowH;

    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);
    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const maxMetric =
      metricMode === 'latency'
        ? Math.max(50, d3.max(byBot, (d) => d.avgLatencyMs) ?? 100)
        : Math.max(20, d3.max(byBot, (d) => d.avgTotalTokens) ?? 100);

    const xScale = d3.scaleLinear().domain([0, maxMetric * 1.08]).range([0, innerW]);
    const yScale = d3
      .scaleBand<string>()
      .domain(byBot.map((b) => b.configKey))
      .range([0, byBot.length * rowH])
      .padding(0.28);

    const trackFill = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(28,29,33,0.06)';
    const textPrimary = isDark ? '#e4e5e9' : '#1c1d21';
    const textSecondary = isDark ? '#8b909d' : '#626570';
    const bestBar = isDark ? '#34d399' : '#16a34a';
    const normalBar = isDark ? '#5b8af5' : '#325dc8';

    const rows = g
      .selectAll('g.config-row')
      .data(byBot)
      .enter()
      .append('g')
      .attr('class', 'config-row')
      .attr('transform', (d) => `translate(0,${yScale(d.configKey) ?? 0})`)
      .style('cursor', 'pointer')
      .on('mouseenter', (_ev, d) => setHoveredConfig(d))
      .on('mouseleave', () => setHoveredConfig(null));

    const barH = Math.max(10, Math.min(18, yScale.bandwidth()));

    // Track background
    rows
      .append('rect')
      .attr('x', 0)
      .attr('y', 4)
      .attr('width', innerW)
      .attr('height', barH)
      .attr('rx', 4)
      .attr('fill', trackFill);

    // Value fill bar
    rows
      .append('rect')
      .attr('x', 0)
      .attr('y', 4)
      .attr('width', (d) => {
        const val = metricMode === 'latency' ? d.avgLatencyMs : d.avgTotalTokens;
        return Math.max(4, xScale(val));
      })
      .attr('height', barH)
      .attr('rx', 4)
      .attr('fill', (d) => (d.isMostEfficient ? bestBar : normalBar))
      .attr('opacity', 0.9);

    // Left Labels: Bot Name + Model ID
    rows
      .append('text')
      .attr('x', -10)
      .attr('y', 11)
      .attr('text-anchor', 'end')
      .attr('fill', textPrimary)
      .style('font-size', '11.5px')
      .style('font-weight', '600')
      .text((d) => (d.botName.length > 18 ? `${d.botName.slice(0, 17)}…` : d.botName));

    rows
      .append('text')
      .attr('x', -10)
      .attr('y', 23)
      .attr('text-anchor', 'end')
      .attr('fill', (d) => (d.isMostEfficient ? bestBar : textSecondary))
      .style('font-size', '9.5px')
      .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
      .text((d) => {
        const modelText = d.modelId || d.providerLabel || 'auto';
        const trimmed = modelText.length > 19 ? `${modelText.slice(0, 18)}…` : modelText;
        return d.isMostEfficient ? `★ ${trimmed}` : trimmed;
      });

    // Right Readout: metric + runs
    rows
      .append('text')
      .attr('x', innerW + 10)
      .attr('y', 16)
      .attr('text-anchor', 'start')
      .attr('fill', textPrimary)
      .style('font-size', '10.5px')
      .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
      .text((d) =>
        metricMode === 'latency'
          ? `${d.avgLatencyMs}ms · ${d.avgTotalTokens}t`
          : `${d.avgTotalTokens} tok · ${d.tokensPerSec}/s`,
      );
  }, [data, metricMode, chartWidth, isDark]);

  const summary = data?.summary;
  const bestConfig = summary?.mostEfficientBot;

  return (
    <section
      aria-label="Agent efficiency latency and token usage charts"
      className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
    >
      {/* Header + Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
            Agent Efficiency &amp; Telemetry
          </h3>
          <p className="mt-0.5 text-xs text-[#626570] dark:text-[#8f94a1]">
            Response latency and token usage trends per project to compare agent &amp; model configurations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Select project for efficiency metrics"
            value={selectedProjectId ?? ''}
            onChange={(e) => {
              const id = Number(e.target.value);
              if (id > 0) {
                setSelectedProjectId(id);
                onSelectProject?.(id);
              }
            }}
            className="h-8 max-w-[180px] truncate rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-2 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316] dark:text-[#e4e5e9]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <div
            role="group"
            aria-label="Telemetry timeframe"
            className="inline-flex h-8 items-center rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-0.5 dark:border-[#2a2d37] dark:bg-[#121316]"
          >
            {(
              [
                { id: '7', label: '7d' },
                { id: '30', label: '30d' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTimeframe(opt.id)}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                  timeframe === opt.id
                    ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                    : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Chart metric focus"
            className="inline-flex h-8 items-center rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-0.5 dark:border-[#2a2d37] dark:bg-[#121316]"
          >
            <button
              type="button"
              onClick={() => setMetricMode('latency')}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                metricMode === 'latency'
                  ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                  : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
              }`}
            >
              Latency
            </button>
            <button
              type="button"
              onClick={() => setMetricMode('tokens')}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                metricMode === 'tokens'
                  ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                  : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
              }`}
            >
              Tokens
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={loading}
            aria-label="Refresh agent efficiency charts"
            title="Refresh metrics"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#d6d2c7] text-[#525560] transition-colors hover:bg-[#efede7] disabled:opacity-50 dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#dc2626]/30 bg-[#dc2626]/10 px-3 py-2 text-xs text-[#b91c1c] dark:text-[#fca5a5]">
          {error}
        </div>
      )}

      {/* Unboxed KPI Strip with Hairline Dividers */}
      <div className="grid grid-cols-2 gap-3 border-y border-[#ece9e1] py-2.5 sm:grid-cols-4 dark:border-[#22242c]">
        <div>
          <p className="text-[11px] text-[#6a6e7a] dark:text-[#848996]">Recorded Runs</p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#1c1d21] dark:text-[#e4e5e9]">
            {summary?.totalRuns ?? 0}
          </p>
          <p className="font-mono text-[10.5px] tabular-nums text-[#777b87] dark:text-[#848996]">
            {summary ? `${summary.okRuns} ok · ${summary.errorCount} err` : '—'}
          </p>
        </div>

        <div>
          <p className="text-[11px] text-[#6a6e7a] dark:text-[#848996]">Avg / P95 Latency</p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#1c1d21] dark:text-[#e4e5e9]">
            {summary ? `${summary.avgLatencyMs.toLocaleString()} ms` : '0 ms'}
          </p>
          <p className="font-mono text-[10.5px] tabular-nums text-[#777b87] dark:text-[#848996]">
            {summary ? `p95 ${summary.p95LatencyMs.toLocaleString()} ms` : '—'}
          </p>
        </div>

        <div>
          <p className="text-[11px] text-[#6a6e7a] dark:text-[#848996]">Total Tokens</p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#1c1d21] dark:text-[#e4e5e9]">
            {summary ? summary.totalTokens.toLocaleString() : '0'}
          </p>
          <p className="font-mono text-[10.5px] tabular-nums text-[#777b87] dark:text-[#848996]">
            {summary
              ? `${summary.totalPromptTokens.toLocaleString()}p + ${summary.totalCompletionTokens.toLocaleString()}c · ${summary.tokensPerSec}/s`
              : '—'}
          </p>
        </div>

        <div>
          <p className="text-[11px] text-[#6a6e7a] dark:text-[#848996]">Most Efficient Config</p>
          <p className="mt-0.5 truncate text-xs font-semibold text-[#15803d] dark:text-[#34d399]">
            {bestConfig ? bestConfig.botName : '—'}
          </p>
          <p className="truncate font-mono text-[10.5px] tabular-nums text-[#777b87] dark:text-[#848996]">
            {bestConfig
              ? `${bestConfig.modelId || bestConfig.providerLabel} · ${bestConfig.avgLatencyMs}ms`
              : 'No runs recorded'}
          </p>
        </div>
      </div>

      {/* Empty State or Dual D3 Charts */}
      {!data || data.trends.length === 0 ? (
        <div
          ref={trendWrapRef}
          className="rounded-lg border border-dashed border-[#d6d2c7] px-4 py-6 text-center text-xs text-[#626570] dark:border-[#2a2d37] dark:text-[#8f94a1]"
        >
          {loading
            ? 'Loading project telemetry...'
            : 'No agent runs recorded for this project and timeframe yet. Send a message, run Bulk Process, or trigger a routine to plot real latency and token trends.'}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Chart 1: Chronological Trend */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-[#525560] dark:text-[#969aa6]">
                {metricMode === 'latency'
                  ? `Response Latency Trend (${data.trends.length} run${data.trends.length === 1 ? '' : 's'})`
                  : `Token Usage Trend per Run (Prompt vs Completion)`}
              </span>
              {metricMode === 'tokens' && (
                <span className="flex items-center gap-3 font-mono text-[10.5px] text-[#6a6e7a] dark:text-[#848996]">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-xs bg-[#325dc8] dark:bg-[#5b8af5]" />
                    Prompt
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-xs bg-[#16a34a] dark:bg-[#34d399]" />
                    Completion
                  </span>
                </span>
              )}
            </div>

            <div
              ref={trendWrapRef}
              className="relative rounded-lg border border-[#ece9e1] bg-[#faf9f6] p-2 dark:border-[#22242c] dark:bg-[#121316]"
            >
              <svg ref={trendSvgRef} className="block w-full overflow-visible" />

              {hoveredTrend && (
                <div
                  style={{ left: `${hoveredTrend.xPct}%` }}
                  className="pointer-events-none absolute top-2 z-10 w-52 -translate-x-1/2 rounded-lg border border-[#d6d2c7] bg-white/95 p-2 text-[11px] shadow-md backdrop-blur-xs dark:border-[#2a2d37] dark:bg-[#1a1c22]/95"
                >
                  <div className="flex items-center justify-between gap-2 font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                    <span className="truncate">{hoveredTrend.point.botName}</span>
                    <span
                      className={`font-mono text-[10px] ${
                        hoveredTrend.point.status === 'error'
                          ? 'text-[#dc2626] dark:text-[#f87171]'
                          : 'text-[#16a34a] dark:text-[#34d399]'
                      }`}
                    >
                      {hoveredTrend.point.status}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-[#6a6e7a] dark:text-[#848996]">
                    {hoveredTrend.point.modelId || hoveredTrend.point.providerLabel || 'auto'} ·{' '}
                    {hoveredTrend.point.source}
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono text-[10.5px] tabular-nums text-[#32353d] dark:text-[#cdd0d9]">
                    <div>Latency: {hoveredTrend.point.latencyMs.toLocaleString()} ms</div>
                    <div>
                      Tokens: {hoveredTrend.point.promptTokens.toLocaleString()}p +{' '}
                      {hoveredTrend.point.completionTokens.toLocaleString()}c ={' '}
                      {hoveredTrend.point.totalTokens.toLocaleString()}
                      {hoveredTrend.point.tokensEstimated ? ' (est.)' : ''}
                    </div>
                  </div>
                  <div className="mt-0.5 font-mono text-[9.5px] text-[#777b87] dark:text-[#848996]">
                    {hoveredTrend.point.label}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Chart 2: Ranked Agent Configuration Comparison */}
          {data.byBot.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#525560] dark:text-[#969aa6]">
                  Agent Configuration Comparison (Ranked by Efficiency)
                </span>
                {hoveredConfig ? (
                  <span className="font-mono text-[10.5px] tabular-nums text-[#325dc8] dark:text-[#6b9bff]">
                    {hoveredConfig.botName}: {hoveredConfig.runs} runs · {hoveredConfig.avgLatencyMs}ms avg ·{' '}
                    {hoveredConfig.avgTotalTokens} tok/run · {hoveredConfig.tokensPerSec} tok/s
                  </span>
                ) : (
                  <span className="font-mono text-[10.5px] text-[#15803d] dark:text-[#34d399]">
                    ★ Highest efficiency ranked first
                  </span>
                )}
              </div>

              <div className="rounded-lg border border-[#ece9e1] bg-[#faf9f6] p-2 dark:border-[#22242c] dark:bg-[#121316]">
                <svg ref={rankSvgRef} className="block w-full overflow-visible" />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
