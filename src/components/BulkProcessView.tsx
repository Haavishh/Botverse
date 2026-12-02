import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Menu,
  MessageSquare,
  PanelRight,
  Paperclip,
  RefreshCw,
  Rows3,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  Bot,
  BulkProcessAgentResult,
  BulkProcessRun,
  MessageAttachment,
  Project,
  ProviderProfile,
  ToolExecutionRecord,
} from '../types/botverse';
import { selectEligibleProvider } from '../lib/routing';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ProceduralAvatar } from './ProceduralAvatar';

interface BulkProcessViewProps {
  bots: Bot[];
  selectedBotIds: number[];
  providers: ProviderProfile[];
  strictFreeOnly: boolean;
  activeProject: Project | null;
  runs: BulkProcessRun[];
  running: boolean;
  retryingKey: string | null;
  errorMessage: string;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenMobileRail: () => void;
  onToggleSelectBot: (botId: number) => void;
  onSelectAllBots: () => void;
  onExitBulkMode: () => void;
  onRunBulk: (prompt: string, attachments: MessageAttachment[], saveToThreads: boolean) => Promise<void>;
  onRetryAgent: (runId: string, botId: number) => Promise<void>;
  onContinueInChat: (botId: number) => void;
  onClearRuns: () => void;
  onDismissError: () => void;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatClock(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function buildComparisonMarkdown(run: BulkProcessRun): string {
  const lines: string[] = [
    `# Bulk Process Comparison`,
    ``,
    `- **Prompt:** ${run.prompt}`,
    `- **Timestamp:** ${run.createdAt}`,
    `- **Agents:** ${run.results.length}`,
    `- **Total Time:** ${formatDuration(run.totalDurationMs)}`,
    ``,
  ];
  for (const item of run.results) {
    lines.push(`## ${item.botName} (${item.roleTier})`);
    lines.push(
      `Model: ${item.modelTrace || item.providerLabel} | Status: ${item.status} | Time: ${formatDuration(item.durationMs)} | Words: ${item.wordCount}`,
    );
    lines.push('');
    lines.push(item.status === 'error' ? `> Error: ${item.error || 'Request failed.'}` : item.content || '_Empty response_');
    lines.push('');
  }
  return lines.join('\n');
}

function BulkToolTrace({ record }: { record: ToolExecutionRecord }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rounded-md border border-[#dedad0] bg-[#f4f2ec] text-xs dark:border-[#262933] dark:bg-[#15171c]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[#eae7de] dark:hover:bg-[#1d2028]"
      >
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-[#32353d] dark:text-[#d2d5de]">
          {record.status === 'ok' ? (
            <Check className="h-3 w-3 text-[#16a34a]" />
          ) : (
            <Wrench className="h-3 w-3 text-[#dc2626]" />
          )}
          <span className="truncate">{record.tool}</span>
        </span>
        <span className="flex items-center gap-1 font-mono text-[10.5px] tabular-nums text-[#707480] dark:text-[#848996]">
          <span>{record.duration_ms}ms</span>
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
      </button>
      {expanded && (
        <div className="border-t border-[#dedad0] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#4a4d57] dark:border-[#22252e] dark:text-[#a2a7b4]">
          <p className="mb-1 text-[#707480] dark:text-[#7c818e]">Args: {JSON.stringify(record.args)}</p>
          <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{record.result}</pre>
        </div>
      )}
    </div>
  );
}

function AgentResultCard({
  runId,
  item,
  retrying,
  onRetry,
  onContinueInChat,
}: {
  runId: string;
  item: BulkProcessAgentResult;
  retrying: boolean;
  onRetry: (runId: string, botId: number) => void;
  onContinueInChat: (botId: number) => void;
}) {
  const [copied, setCopied] = useState(false);
  const isRunning = item.status === 'running' || retrying;
  const isError = item.status === 'error' && !retrying;

  const handleCopy = async () => {
    const text = isError ? item.error || '' : item.content;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <article
      aria-busy={isRunning || undefined}
      className={`flex min-w-0 flex-col rounded-xl border bg-white transition-colors dark:bg-[#17181d] ${
        isRunning
          ? 'tool-details-running border-[#325dc8]/45 dark:border-[#5b8af5]/50'
          : isError
            ? 'border-[#dc2626]/40 dark:border-[#f87171]/35'
            : 'border-[#e2dfd7] dark:border-[#242731]'
      }`}
    >
      {/* Card Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[#eceae2] px-4 py-3 dark:border-[#22242c]">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProceduralAvatar
            state={isRunning ? 'working' : 'idle'}
            hue={item.accentHue}
            seed={item.avatarSeed}
            size={30}
            label={`${item.botName} avatar`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-[14px] font-semibold text-[#1c1d21] dark:text-[#eef0f4]">
                {item.botName}
              </h3>
              <span
                className={`shrink-0 font-mono text-[11px] font-medium ${
                  isRunning
                    ? 'text-[#325dc8] dark:text-[#7da4f8]'
                    : isError
                      ? 'text-[#dc2626] dark:text-[#f87171]'
                      : 'text-[#16a34a] dark:text-[#4ade80]'
                }`}
              >
                {isRunning ? 'Running' : isError ? 'Error' : 'Done'}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] tabular-nums text-[#6a6e7a] dark:text-[#848996]">
              <span>{item.roleTier}</span>
              {item.teamLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{item.teamLabel}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="truncate max-w-[180px]" title={item.modelTrace || item.providerLabel}>
                {item.modelTrace || item.providerLabel}
              </span>
              {!isRunning && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatDuration(item.durationMs)}</span>
                  {item.status === 'ok' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{item.wordCount} words</span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Card Body */}
      <div className="flex-1 px-4 py-3.5 text-[13.5px] leading-relaxed text-[#25272e] dark:text-[#dcdfe6]">
        {isRunning ? (
          <div className="space-y-2.5 py-2">
            <p className="font-mono text-xs text-[#6a6e7a] dark:text-[#848996]">
              Routing prompt to {item.botName}...
            </p>
            <div className="h-2.5 w-5/6 rounded bg-[#e8e5dc] dark:bg-[#232630]" />
            <div className="h-2.5 w-3/4 rounded bg-[#e8e5dc] dark:bg-[#232630]" />
            <div className="h-2.5 w-2/3 rounded bg-[#e8e5dc] dark:bg-[#232630]" />
          </div>
        ) : isError ? (
          <div className="rounded-lg border border-[#dc2626]/25 bg-[#fef2f2] px-3 py-2.5 text-xs leading-relaxed text-[#991b1b] dark:border-[#f87171]/25 dark:bg-[#2a1517] dark:text-[#fca5a5]">
            {item.error || 'This agent could not complete the request.'}
          </div>
        ) : (
          <>
            {item.toolsUsed.length > 0 && (
              <div className="mb-3 space-y-1.5">
                {item.toolsUsed.map((rec, idx) => (
                  <BulkToolTrace key={`${rec.tool}-${idx}`} record={rec} />
                ))}
              </div>
            )}
            <MarkdownRenderer content={item.content} />
          </>
        )}
      </div>

      {/* Card Footer Actions */}
      <div className="flex items-center justify-between gap-2 border-t border-[#eceae2] px-3.5 py-2 dark:border-[#22242c]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={isRunning || (!item.content && !item.error)}
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#565a66] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => onRetry(runId, item.botId)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#565a66] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`} />
            <span>Retry</span>
          </button>
        </div>

        <button
          type="button"
          disabled={isRunning}
          onClick={() => onContinueInChat(item.botId)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#325dc8] transition-colors hover:bg-[#e8edf9] disabled:opacity-40 whitespace-nowrap dark:text-[#7da4f8] dark:hover:bg-[#232630]"
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>Open Chat</span>
        </button>
      </div>
    </article>
  );
}

export function BulkProcessView({
  bots,
  selectedBotIds,
  providers,
  strictFreeOnly,
  activeProject,
  runs,
  running,
  retryingKey,
  errorMessage,
  inspectorOpen,
  onToggleInspector,
  onOpenMobileRail,
  onToggleSelectBot,
  onSelectAllBots,
  onExitBulkMode,
  onRunBulk,
  onRetryAgent,
  onContinueInChat,
  onClearRuns,
  onDismissError,
}: BulkProcessViewProps) {
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [attachError, setAttachError] = useState('');
  const [saveToThreads, setSaveToThreads] = useState(true);
  const [layoutMode, setLayoutMode] = useState<'grid' | 'stacked'>('grid');
  const [exportedRunId, setExportedRunId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const selectedBots = useMemo(
    () => selectedBotIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => Boolean(b)),
    [bots, selectedBotIds],
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  const resolveBotApiLabel = (bot: Bot): string => {
    if (bot.provider_id !== null) {
      const pinned = providers.find((p) => p.id === bot.provider_id);
      if (pinned) return pinned.label;
    }
    const autoSel = selectEligibleProvider(providers, null, strictFreeOnly, Date.now());
    return autoSel.provider ? `Auto (${autoSel.provider.label})` : 'Auto-Route';
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    setAttachError('');
    for (const file of files) {
      if (file.size > 8 * 1024 * 1024) {
        setAttachError(`"${file.name}" exceeds the 8 MB attachment limit.`);
        continue;
      }
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const b64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const raw = String(reader.result || '');
            resolve(raw.includes(',') ? raw.split(',')[1] : raw);
          };
          reader.onerror = () => reject(new Error('Could not read PDF file.'));
          reader.readAsDataURL(file);
        });
        setAttachments((prev) => [
          ...prev,
          { name: file.name, mimeType: 'application/pdf', size: file.size, base64Data: b64 },
        ]);
      } else {
        const text = await file.text();
        setAttachments((prev) => [
          ...prev,
          { name: file.name, mimeType: file.type || 'text/plain', size: file.size, textContent: text.slice(0, 60000) },
        ]);
      }
    }
  };

  const submitBulkPrompt = async () => {
    const trimmed = draft.trim();
    if (!trimmed || running || selectedBots.length === 0) return;
    const currentAttachments = attachments;
    setDraft('');
    setAttachments([]);
    setAttachError('');
    await onRunBulk(trimmed, currentAttachments, saveToThreads);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitBulkPrompt();
    }
  };

  const handleExportRun = async (run: BulkProcessRun) => {
    const md = buildComparisonMarkdown(run);
    try {
      await navigator.clipboard.writeText(md);
      setExportedRunId(run.runId);
      setTimeout(() => setExportedRunId((prev) => (prev === run.runId ? null : prev)), 2000);
    } catch {
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bulk-comparison-${run.runId}.md`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const latestRun = runs[0] ?? null;

  return (
    <main className="bv-canvas-bg flex min-w-0 flex-1 flex-col bg-[#f7f6f2] text-[#1c1d21] dark:bg-[#121316] dark:text-[#e4e5e9]">
      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#e2dfd7] px-4 dark:border-[#22242c]">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileRail}
            aria-label="Open navigation menu"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#525560] hover:bg-[#e7e4db] md:hidden dark:text-[#969aa6] dark:hover:bg-[#232630]"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-display truncate text-[15px] font-semibold tracking-tight">Bulk Process</h1>
              <span className="font-mono text-xs tabular-nums text-[#626570] dark:text-[#898e9b]">
                {selectedBots.length} {selectedBots.length === 1 ? 'agent' : 'agents'} selected
              </span>
              {activeProject && (
                <>
                  <span aria-hidden="true" className="hidden text-xs text-[#969aa6] sm:inline">
                    ·
                  </span>
                  <span className="hidden truncate font-mono text-xs text-[#626570] sm:inline dark:text-[#898e9b]">
                    {activeProject.name}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Grid / Stacked Segmented Toggle */}
          <div
            role="group"
            aria-label="Comparison layout"
            className="hidden items-center gap-0.5 rounded-lg bg-[#e9e6dd] p-0.5 sm:flex dark:bg-[#1b1d24]"
          >
            <button
              type="button"
              onClick={() => setLayoutMode('grid')}
              aria-pressed={layoutMode === 'grid'}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                layoutMode === 'grid'
                  ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#272a34] dark:text-[#f2f3f5]'
                  : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#898e9b] dark:hover:text-[#e4e5e9]'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('stacked')}
              aria-pressed={layoutMode === 'stacked'}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                layoutMode === 'stacked'
                  ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#272a34] dark:text-[#f2f3f5]'
                  : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#898e9b] dark:hover:text-[#e4e5e9]'
              }`}
            >
              <Rows3 className="h-3.5 w-3.5" />
              <span>Stacked</span>
            </button>
          </div>

          {latestRun && (
            <button
              type="button"
              onClick={() => void handleExportRun(latestRun)}
              className="hidden items-center gap-1.5 rounded-md border border-[#dcd8ce] px-2.5 py-1.5 text-xs font-medium text-[#3b3e47] transition-colors hover:bg-[#ebe8df] whitespace-nowrap lg:inline-flex dark:border-[#2a2d37] dark:text-[#c7cad3] dark:hover:bg-[#1f222b]"
            >
              {exportedRunId === latestRun.runId ? (
                <Check className="h-3.5 w-3.5 text-[#16a34a]" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{exportedRunId === latestRun.runId ? 'Copied MD' : 'Copy Markdown'}</span>
            </button>
          )}

          {runs.length > 0 && (
            <button
              type="button"
              onClick={onClearRuns}
              disabled={running}
              title="Clear comparison history"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-[#626570] transition-colors hover:bg-[#e7e4db] hover:text-[#1c1d21] disabled:opacity-40 whitespace-nowrap dark:text-[#898e9b] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}

          <button
            type="button"
            onClick={onExitBulkMode}
            className="inline-flex items-center gap-1 rounded-md border border-[#dcd8ce] px-2.5 py-1.5 text-xs font-medium text-[#3b3e47] transition-colors hover:bg-[#ebe8df] whitespace-nowrap dark:border-[#2a2d37] dark:text-[#c7cad3] dark:hover:bg-[#1f222b]"
          >
            <X className="h-3.5 w-3.5" />
            <span>Exit Bulk</span>
          </button>

          <button
            type="button"
            onClick={onToggleInspector}
            aria-label={inspectorOpen ? 'Hide workspace inspector' : 'Show workspace inspector'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#525560] transition-colors hover:bg-[#e7e4db] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Selected Agents Strip */}
      <div className="shrink-0 border-b border-[#e2dfd7] bg-[#f2f0ea] px-4 py-2.5 dark:border-[#22242c] dark:bg-[#15161b]">
        {selectedBots.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#626570] dark:text-[#898e9b]">
            <span>Check two or more agents in the left Agents list to compare their responses side by side.</span>
            {bots.length > 0 && (
              <button
                type="button"
                onClick={onSelectAllBots}
                className="font-medium text-[#325dc8] hover:underline whitespace-nowrap dark:text-[#7da4f8]"
              >
                Select all agents ({bots.length})
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {selectedBots.map((bot) => (
              <div
                key={bot.id}
                className="flex items-center gap-2 border-r border-[#dedad0] pr-4 last:border-r-0 last:pr-0 dark:border-[#272a33]"
              >
                <ProceduralAvatar
                  state={running ? 'working' : 'idle'}
                  hue={bot.accent_hue}
                  seed={bot.avatar_seed}
                  size={22}
                  label={`${bot.name} avatar`}
                />
                <div className="min-w-0 leading-tight">
                  <div className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">{bot.name}</div>
                  <div className="font-mono text-[10.5px] text-[#6a6e7a] dark:text-[#848996]">
                    {resolveBotApiLabel(bot)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => onToggleSelectBot(bot.id)}
                  aria-label={`Remove ${bot.name} from bulk selection`}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[#737784] transition-colors hover:bg-[#e3e0d6] hover:text-[#1c1d21] disabled:opacity-40 dark:hover:bg-[#242731] dark:hover:text-[#e4e5e9]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Error Banner */}
      {errorMessage && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#dc2626]/30 bg-[#fef2f2] px-3.5 py-2 text-xs text-[#991b1b] dark:border-[#f87171]/30 dark:bg-[#2a1517] dark:text-[#fca5a5]">
          <span>{errorMessage}</span>
          <button type="button" onClick={onDismissError} aria-label="Dismiss error" className="shrink-0 hover:opacity-75">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Comparison Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6">
        {runs.length === 0 ? (
          <div className="mx-auto flex max-w-2xl flex-col items-start justify-center py-12">
            <h2 className="font-display text-xl font-semibold tracking-tight text-[#1c1d21] dark:text-[#eef0f4]">
              Compare agents side by side
            </h2>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-[#5c606d] dark:text-[#969aa6]">
              Send one prompt to multiple selected agents at the same time. Each agent runs with its own persona, tools,
              and assigned API or local model, then returns here in a unified comparison view.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-[#6a6e7a] dark:text-[#848996]">
              <span>Simultaneous execution</span>
              <span aria-hidden="true">·</span>
              <span>Per-agent model &amp; latency trace</span>
              <span aria-hidden="true">·</span>
              <span>Retry or continue any response in chat</span>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-[1440px] space-y-8">
            {runs.map((run) => {
              const okCount = run.results.filter((r) => r.status === 'ok').length;
              const errCount = run.results.filter((r) => r.status === 'error').length;
              const isRunActive = run.results.some((r) => r.status === 'running');
              const gridCols =
                layoutMode === 'stacked'
                  ? 'grid-cols-1'
                  : run.results.length === 1
                    ? 'grid-cols-1 max-w-3xl'
                    : run.results.length === 2
                      ? 'grid-cols-1 lg:grid-cols-2'
                      : 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-3';

              return (
                <section
                  key={run.runId}
                  className="border-b border-[#e2dfd7] pb-8 last:border-b-0 last:pb-2 dark:border-[#22242c]"
                >
                  {/* Prompt Summary Row */}
                  <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11.5px] tabular-nums text-[#6a6e7a] dark:text-[#848996]">
                        <span>{formatClock(run.createdAt)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {isRunActive
                            ? `Running ${run.results.length} agents...`
                            : `${okCount}/${run.results.length} succeeded${errCount > 0 ? ` · ${errCount} failed` : ''}`}
                        </span>
                        {!isRunActive && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatDuration(run.totalDurationMs)} total</span>
                          </>
                        )}
                        {run.saveToThreads && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Saved to threads</span>
                          </>
                        )}
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] font-medium leading-snug text-[#1c1d21] dark:text-[#f2f3f5]">
                        {run.prompt}
                      </p>
                      {run.attachments.length > 0 && (
                        <p className="mt-1 font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                          Attached: {run.attachments.map((a) => a.name).join(' · ')}
                        </p>
                      )}
                    </div>

                    {!isRunActive && (
                      <button
                        type="button"
                        onClick={() => void handleExportRun(run)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#565a66] transition-colors hover:bg-[#e7e4db] hover:text-[#1c1d21] whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
                      >
                        {exportedRunId === run.runId ? (
                          <Check className="h-3.5 w-3.5 text-[#16a34a]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{exportedRunId === run.runId ? 'Copied Report' : 'Copy Report'}</span>
                      </button>
                    )}
                  </div>

                  {/* Unified Comparison Grid */}
                  <div className={`grid gap-4 ${gridCols}`}>
                    {run.results.map((item) => (
                      <AgentResultCard
                        key={`${run.runId}-${item.botId}`}
                        runId={run.runId}
                        item={item}
                        retrying={retryingKey === `${run.runId}:${item.botId}`}
                        onRetry={(rid, bid) => void onRetryAgent(rid, bid)}
                        onContinueInChat={onContinueInChat}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* Unified Bulk Prompt Composer */}
      <div className="shrink-0 border-t border-[#e2dfd7] bg-[#f7f6f2] px-4 py-3 dark:border-[#22242c] dark:bg-[#121316]">
        <div className="mx-auto max-w-4xl">
          {attachError && (
            <p className="mb-2 text-xs text-[#dc2626] dark:text-[#f87171]">{attachError}</p>
          )}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              {attachments.map((att, idx) => (
                <span
                  key={`${att.name}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#dedad0] bg-[#efede7] px-2 py-1 font-mono text-[11px] text-[#393c45] dark:border-[#272a33] dark:bg-[#1a1c23] dark:text-[#c7cad3]"
                >
                  <span className="max-w-[180px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove ${att.name}`}
                    className="hover:text-[#dc2626]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2 rounded-xl border border-[#dad6cc] bg-white px-3 py-2 focus-within:border-[#325dc8] dark:border-[#2a2d37] dark:bg-[#17181d] dark:focus-within:border-[#5b8af5]">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".txt,.md,.json,.csv,.py,.js,.ts,.html,.css,.xml,.yaml,.yml,.log,.pdf"
              onChange={(e) => void handleFileChange(e)}
              className="sr-only"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={running}
              title="Attach text, code, or PDF file"
              aria-label="Attach file"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#626570] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#8f94a1] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={running || selectedBots.length === 0}
              placeholder={
                selectedBots.length === 0
                  ? 'Select agents in the left sidebar first...'
                  : `Send one prompt to ${selectedBots.length} selected ${selectedBots.length === 1 ? 'agent' : 'agents'}...`
              }
              className="max-h-40 min-h-[32px] flex-1 resize-none bg-transparent py-1.5 text-[13.5px] leading-snug text-[#1c1d21] placeholder:text-[#868a96] focus:outline-none disabled:opacity-50 dark:text-[#e4e5e9] dark:placeholder:text-[#686d7a]"
            />

            <button
              type="button"
              disabled={running || selectedBots.length === 0 || !draft.trim()}
              onClick={() => void submitBulkPrompt()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#325dc8] px-3 text-xs font-medium text-white transition-colors hover:bg-[#284ead] disabled:opacity-40 whitespace-nowrap dark:bg-[#4f80e8] dark:hover:bg-[#3f71dc]"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              <span>
                {running
                  ? 'Running...'
                  : `Send to ${selectedBots.length} ${selectedBots.length === 1 ? 'Agent' : 'Agents'}`}
              </span>
            </button>
          </div>

          <div className="mt-2 flex items-center justify-between gap-3 px-1 text-[11.5px] text-[#6a6e7a] dark:text-[#848996]">
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                checked={saveToThreads}
                onChange={(e) => setSaveToThreads(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[#cfc9bc] accent-[#325dc8] dark:border-[#353945] dark:accent-[#5b8af5]"
              />
              <span>Save prompt and responses to each agent&apos;s chat history</span>
            </label>
            <span className="hidden font-mono text-[11px] sm:inline">Enter to send · Shift+Enter for newline</span>
          </div>
        </div>
      </div>
    </main>
  );
}
