import { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import type { MemoryDistributionSummary, MemoryProjectDistributionItem } from '../types/botverse';

interface MemoryDistributionChartProps {
  distribution: MemoryDistributionSummary | null;
  selectedFolderKey: string;
  onSelectFolder: (folderKey: string) => void;
}

const PALETTE = ['#325dc8', '#2a9d8f', '#6c7ae0', '#d9822b', '#4ba3c3', '#7f8c9a'];

export function bucketFilterKey(bucket: Pick<MemoryProjectDistributionItem, 'project_id'>): string {
  return bucket.project_id !== null && bucket.project_id !== undefined ? String(bucket.project_id) : 'global';
}

export function MemoryDistributionChart({
  distribution,
  selectedFolderKey,
  onSelectFolder,
}: MemoryDistributionChartProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(560);
  const [tooltip, setTooltip] = useState<{
    bucket: MemoryProjectDistributionItem;
    x: number;
    y: number;
  } | null>(null);

  const buckets = distribution?.buckets ?? [];
  const totalIndexed = distribution?.total_indexed ?? 0;
  const activeFolders = buckets.filter((b) => b.entry_count > 0).length;
  const topBucket = buckets.find((b) => b.entry_count > 0) ?? null;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setContainerWidth(next);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [totalIndexed, buckets.length]);

  useEffect(() => {
    const host = wrapRef.current;
    if (!host) return;
    host.replaceChildren();
    if (totalIndexed === 0 || buckets.length === 0) return;

    const outerWidth = Math.max(320, containerWidth || 560);
    const longestLabel = buckets.reduce((acc, b) => Math.max(acc, b.folder_name.length), 8);
    const margin = {
      top: 6,
      right: 78,
      bottom: 26,
      left: Math.min(185, Math.max(96, longestLabel * 7.2 + 16)),
    };
    const rowHeight = 32;
    const innerWidth = Math.max(120, outerWidth - margin.left - margin.right);
    const innerHeight = Math.max(72, buckets.length * rowHeight);
    const totalHeight = innerHeight + margin.top + margin.bottom;

    const svg = d3
      .select(host)
      .append('svg')
      .attr('width', outerWidth)
      .attr('height', totalHeight)
      .attr('viewBox', `0 0 ${outerWidth} ${totalHeight}`)
      .attr('role', 'img')
      .attr('aria-label', 'SQLite FTS5 indexed entries per project folder')
      .attr('class', 'block w-full overflow-visible');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const maxCount = Math.max(1, d3.max(buckets, (d) => d.entry_count) ?? 1);
    const x = d3.scaleLinear().domain([0, maxCount]).nice().range([0, innerWidth]);
    const y = d3
      .scaleBand<string>()
      .domain(buckets.map((b) => bucketFilterKey(b)))
      .range([0, innerHeight])
      .padding(0.28);

    const colorScale = d3.scaleOrdinal<string, string>().domain(buckets.map((b) => bucketFilterKey(b))).range(PALETTE);
    const tickCount = Math.min(5, Math.max(2, maxCount));

    const gridGroup = g
      .append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(d3.axisBottom(x).ticks(tickCount).tickSize(-innerHeight).tickFormat(() => ''));
    gridGroup.selectAll('path').attr('stroke', 'none');
    gridGroup.selectAll('line').attr('stroke', 'currentColor').attr('stroke-opacity', 0.12).attr('stroke-dasharray', '2 3');

    const xAxis = g
      .append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(d3.axisBottom(x).ticks(tickCount).tickFormat(d3.format('d')));
    xAxis.selectAll('path,line').attr('stroke', 'currentColor').attr('stroke-opacity', 0.25);
    xAxis.selectAll('text').attr('fill', 'currentColor').attr('opacity', 0.7).style('font-size', '11px');

    const bucketMap = new Map(buckets.map((b) => [bucketFilterKey(b), b]));
    const yAxis = g.append('g').call(
      d3
        .axisLeft(y)
        .tickSize(0)
        .tickPadding(8)
        .tickFormat((key) => {
          const b = bucketMap.get(key);
          const raw = b ? b.folder_name || b.project_name : key;
          return raw.length > 22 ? `${raw.slice(0, 19)}...` : raw;
        }),
    );
    yAxis.selectAll('path,line').attr('stroke', 'none');
    yAxis
      .selectAll<SVGTextElement, string>('text')
      .attr('fill', 'currentColor')
      .style('font-size', '11.5px')
      .style('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .style('cursor', 'pointer')
      .on('click', (_event, key) => onSelectFolder(key));

    g.selectAll<SVGRectElement, MemoryProjectDistributionItem>('rect.fts-bar')
      .data(buckets, (d) => bucketFilterKey(d))
      .enter()
      .append('rect')
      .attr('class', 'fts-bar cursor-pointer transition-opacity')
      .attr('x', 0)
      .attr('y', (d) => y(bucketFilterKey(d)) ?? 0)
      .attr('height', Math.max(12, y.bandwidth()))
      .attr('rx', 4)
      .attr('width', (d) => (d.entry_count > 0 ? Math.max(4, x(d.entry_count)) : 0))
      .attr('fill', (d) => colorScale(bucketFilterKey(d)))
      .attr('opacity', (d) => {
        if (!selectedFolderKey) return d.entry_count > 0 ? 0.92 : 0.25;
        return bucketFilterKey(d) === selectedFolderKey ? 1 : 0.34;
      })
      .attr('stroke', (d) => (selectedFolderKey && bucketFilterKey(d) === selectedFolderKey ? 'currentColor' : 'none'))
      .attr('stroke-width', (d) => (selectedFolderKey && bucketFilterKey(d) === selectedFolderKey ? 1.5 : 0))
      .on('mouseenter', function (event: MouseEvent, d) {
        d3.select(this).attr('opacity', 1);
        setTooltip({ bucket: d, x: event.clientX, y: event.clientY });
      })
      .on('mousemove', (event: MouseEvent, d) => {
        setTooltip({ bucket: d, x: event.clientX, y: event.clientY });
      })
      .on('mouseleave', function (_event, d) {
        setTooltip(null);
        const key = bucketFilterKey(d);
        const rest = selectedFolderKey ? (key === selectedFolderKey ? 1 : 0.34) : d.entry_count > 0 ? 0.92 : 0.25;
        d3.select(this).attr('opacity', rest);
      })
      .on('click', (_event, d) => onSelectFolder(bucketFilterKey(d)))
      .append('title')
      .text((d) => `${d.folder_name}: ${d.entry_count} entries (${d.share_pct}%)`);

    g.selectAll<SVGTextElement, MemoryProjectDistributionItem>('text.fts-bar-label')
      .data(buckets, (d) => bucketFilterKey(d))
      .enter()
      .append('text')
      .attr('class', 'fts-bar-label pointer-events-none')
      .attr('x', (d) => (d.entry_count > 0 ? Math.max(4, x(d.entry_count)) + 6 : 6))
      .attr('y', (d) => (y(bucketFilterKey(d)) ?? 0) + y.bandwidth() / 2 + 4)
      .attr('fill', 'currentColor')
      .attr('opacity', 0.72)
      .style('font-size', '11px')
      .style('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .style('font-variant-numeric', 'tabular-nums')
      .text((d) => `${d.entry_count} (${d.share_pct}%)`);
  }, [buckets, containerWidth, onSelectFolder, selectedFolderKey, totalIndexed]);

  return (
    <div className="rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="font-display text-sm font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
            FTS5 Index Distribution by Project Folder
          </h4>
          <p className="mt-0.5 text-xs text-[#626570] dark:text-[#8f94a1]">
            Indexed SQLite FTS5 content entries across project workspaces. Click a bar to filter.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11.5px] tabular-nums text-[#626570] dark:text-[#8f94a1]">
          <span>
            Total Indexed:{' '}
            <strong className="font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">{totalIndexed}</strong>
          </span>
          <span>
            Active Folders:{' '}
            <strong className="font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
              {activeFolders}/{buckets.length}
            </strong>
          </span>
          {topBucket && (
            <span>
              Top:{' '}
              <strong className="font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                {topBucket.folder_name} ({topBucket.share_pct}%)
              </strong>
            </span>
          )}
        </div>
      </div>

      {totalIndexed === 0 || buckets.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#d6d2c7] px-3 py-5 text-center text-xs text-[#626570] dark:border-[#2d303c] dark:text-[#8f94a1]">
          No SQLite FTS5 entries indexed yet. Save a memory fact below to inspect distribution across project folders.
        </div>
      ) : (
        <div ref={wrapRef} className="min-h-[110px] w-full text-[#1c1d21] dark:text-[#e4e5e9]" />
      )}

      {tooltip && (
        <div
          className="pointer-events-none fixed z-[90] min-w-[180px] rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 py-2 text-xs text-[#1c1d21] shadow-lg dark:border-[#2d303c] dark:bg-[#141519] dark:text-[#e4e5e9]"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 220, tooltip.x + 14)),
            top: Math.max(12, Math.min(window.innerHeight - 90, tooltip.y - 24)),
          }}
        >
          <p className="font-semibold">
            {tooltip.bucket.project_name} ({tooltip.bucket.folder_name})
          </p>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#626570] dark:text-[#8f94a1]">
            FTS5 entries: {tooltip.bucket.entry_count} ({tooltip.bucket.share_pct}%)
          </p>
          <p className="font-mono text-[11px] tabular-nums text-[#626570] dark:text-[#8f94a1]">
            Categories: {tooltip.bucket.category_count} · {tooltip.bucket.indexed_chars.toLocaleString()} chars
          </p>
        </div>
      )}
    </div>
  );
}
