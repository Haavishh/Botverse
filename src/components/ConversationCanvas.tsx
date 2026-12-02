import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderUp,
  Loader2,
  Mail,
  Menu,
  Package,
  PanelRight,
  Paperclip,
  Plus,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ActiveTask,
  AvatarState,
  Bot,
  ChatMessage,
  ChatThread,
  MessageAttachment,
  MessageTraceDetails,
  Project,
  ProviderProfile,
  ToolExecutionRecord,
} from '../types/botverse';
import { botverseApi } from '../lib/api';
import { arrayBufferToBase64, isLikelyTextFile } from '../lib/fileImport';
import { isLocalModelFileName } from '../lib/localModelFile';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ProceduralAvatar } from './ProceduralAvatar';
import type { SettingsTab } from './LeftRail';

interface ConversationCanvasProps {
  bots: Bot[];
  activeBot: Bot | null;
  activeBotState: AvatarState;
  activeProject: Project | null;
  activeProvider: ProviderProfile | null;
  providers: ProviderProfile[];
  activeChat: ChatThread | null;
  activeTask?: ActiveTask | null;
  threads: ChatThread[];
  messages: ChatMessage[];
  sending: boolean;
  errorMessage: string;
  statusNotice?: string;
  userEmail: string;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenMobileRail: () => void;
  onOpenCreateBot: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSelectThread: (chatId: number) => void;
  onChangeBotProvider: (providerId: number | null) => void;
  onDropLocalModel: (file: File) => Promise<void>;
  onImportFolderToWorkspace?: (files: FileList) => Promise<string[]>;
  onSendMessage: (prompt: string, attachments: MessageAttachment[]) => Promise<void>;
  onDismissError: () => void;
  onDismissNotice?: () => void;
}

function ToolTraceChip({ record }: { record: ToolExecutionRecord }) {
  const isRunning = record.status === 'running';
  const [expanded, setExpanded] = useState(isRunning);

  return (
    <div
      aria-busy={isRunning || undefined}
      className={`rounded-md border text-xs ${
        isRunning
          ? 'tool-details-running border-[#325dc8]/40 bg-[#f4f2ec] dark:border-[#5b8af5]/50 dark:bg-[#15171c]'
          : 'border-[#dedad0] bg-[#f4f2ec] dark:border-[#262933] dark:bg-[#15171c]'
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[#eae7de] dark:hover:bg-[#1d2028]"
      >
        <span className="flex items-center gap-1.5 font-mono text-[11.5px] text-[#32353d] dark:text-[#d2d5de]">
          {isRunning ? (
            <Wrench className="h-3.5 w-3.5 text-[#325dc8] dark:text-[#5b8af5]" />
          ) : record.status === 'ok' ? (
            <Check className="h-3.5 w-3.5 text-[#16a34a]" />
          ) : (
            <Wrench className="h-3.5 w-3.5 text-[#dc2626]" />
          )}
          <span>{record.tool}</span>
        </span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
          <span>{isRunning ? 'In progress' : `${record.duration_ms}ms`}</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
      </button>
      {expanded && (
        <div className="border-t border-[#dedad0] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#4a4d57] dark:border-[#22252e] dark:text-[#a2a7b4]">
          <p className="mb-1 text-[#707480] dark:text-[#7c818e]">Args: {JSON.stringify(record.args)}</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">
            {record.result || (isRunning ? 'Running tool execution...' : '')}
          </pre>
        </div>
      )}
    </div>
  );
}

function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label="Copy response message"
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-[#6a6e7a] transition-colors hover:bg-[#e7e4db] hover:text-[#1c1d21] dark:text-[#848996] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

type RoutingTier = 'neon' | 'hydrogen' | 'error' | 'other';

interface ModelRoutingMeta {
  tier: RoutingTier;
  badgeLabel: string;
  modelName: string;
  toolsSummary: string | null;
  tierLabel: string | null;
  tooltipText: string;
}

function formatSelectorToolsSummary(activeTools?: string[]): string | null {
  if (!Array.isArray(activeTools)) return null;
  const clean = activeTools.map((t) => String(t).trim()).filter(Boolean);
  if (clean.length === 0) return '0 tools';
  if (clean.length <= 2) return clean.join(', ');
  return `${clean[0]}, ${clean[1]} (+${clean.length - 2})`;
}

function parseModelRoutingMeta(
  modelTrace: string,
  bot: Bot | null,
  toolsUsed: ToolExecutionRecord[],
  selectedTier?: ChatMessage['selected_tier'],
  activeTools?: string[],
  routedModel?: string,
): ModelRoutingMeta {
  const raw = modelTrace.trim();
  const lower = raw.toLowerCase();
  const routedLower = String(routedModel || '').trim().toLowerCase();

  const isLocalAst = routedLower === 'local-ast' || /\blocal-ast\b|local ast/i.test(raw);
  const isNeon = /\bneon\b|gemini-4-neon/i.test(raw) || /\bneon\b|gemini-4-neon/i.test(routedLower);
  const isHydrogen = /\bhydrogen\b|gemini-4-hydrogen/i.test(raw) || /\bhydrogen\b|gemini-4-hydrogen/i.test(routedLower);
  const isError = /\btask error\b|\berror\b/i.test(raw) && !isNeon && !isHydrogen && !isLocalAst;

  let tier: RoutingTier = 'other';
  let badgeLabel = 'Model';

  if (isNeon) {
    tier = 'neon';
    badgeLabel = 'Neon';
  } else if (isHydrogen) {
    tier = 'hydrogen';
    badgeLabel = 'Hydrogen';
  } else if (isLocalAst) {
    tier = 'hydrogen';
    badgeLabel = 'Local AST';
  } else if (isError) {
    tier = 'error';
    badgeLabel = 'Error';
  } else if (/flash-lite|flash lite/i.test(raw) || /flash-lite/i.test(routedLower)) {
    tier = 'hydrogen';
    badgeLabel = 'Flash-Lite';
  } else if (/\blocal\b|\bollama\b|\bllama\b/i.test(raw)) {
    badgeLabel = 'Local';
  } else if (/background dispatch|task control|task status|task inbox|task stopped|api handover/i.test(raw)) {
    badgeLabel = 'System';
  }

  const segments = raw
    .split('·')
    .map((s) => s.trim())
    .filter(Boolean);
  const filteredSegments = segments.filter(
    (seg) =>
      !/^team work$/i.test(seg) &&
      !/^turn\s+\d+\/\d+$/i.test(seg) &&
      !/^failover$/i.test(seg) &&
      !/^\d+\s*ms$/i.test(seg) &&
      !/^tier:\s*/i.test(seg) &&
      !/^tools:\s*/i.test(seg) &&
      !/^leader-assigned\b/i.test(seg) &&
      !/^helper:/i.test(seg),
  );
  const modelName = filteredSegments[0] || String(routedModel || '').trim() || raw;

  const roleRaw = (bot?.role_tier || '').trim();
  const isLeaderRole = /\bleader\b/i.test(roleRaw) && !/\bsubleader\b/i.test(roleRaw);
  const roleLabel = isLeaderRole
    ? 'Project Leader role'
    : roleRaw
      ? `${roleRaw} role`
      : 'Agent turn';

  const toolsSummary = formatSelectorToolsSummary(activeTools);
  const tierLabel =
    selectedTier === 'trivial'
      ? 'Tier 0 (trivial)'
      : selectedTier === 'standard'
        ? 'Tier 1 (standard)'
        : selectedTier === 'deep'
          ? 'Tier 2 (deep reasoning)'
          : null;

  let taskType: string;
  if (isLocalAst) {
    taskType = 'zero-API local AST math evaluation';
  } else if (isError) {
    taskType = 'task execution error';
  } else if (lower.includes('failover')) {
    taskType = 'automatic failover routing';
  } else if (lower.includes('team work')) {
    taskType = isNeon
      ? 'multi-step Team Work planning'
      : isHydrogen
        ? 'fast Team Work execution'
        : 'Team Work turn';
  } else if (lower.includes('leader-assigned')) {
    taskType = 'leader-assigned delegation';
  } else if (lower.includes('background dispatch')) {
    taskType = 'background task dispatch';
  } else if (/task control|task status|task inbox|task stopped/i.test(raw)) {
    taskType = 'task control command';
  } else if (bot && bot.provider_id !== null) {
    taskType = isNeon
      ? 'pinned high-end engine selection'
      : isHydrogen
        ? 'pinned high-speed engine selection'
        : 'pinned engine selection';
  } else if (isNeon) {
    taskType = isLeaderRole
      ? 'high-end planning & architecture'
      : toolsUsed.length > 0 || (activeTools && activeTools.length > 0)
        ? 'complex multi-step tool reasoning'
        : 'high-end reasoning turn';
  } else if (isHydrogen) {
    taskType =
      selectedTier === 'trivial'
        ? 'trivial greeting or lightweight fast-path'
        : toolsUsed.length > 0 || (activeTools && activeTools.length > 0)
          ? 'high-speed tool execution'
          : 'high-speed response & chat turn';
  } else if (/flash-lite|flash lite/i.test(raw)) {
    taskType = 'lightweight fast-path routing';
  } else if (/\blocal\b|\bollama\b|\bllama\b/i.test(raw)) {
    taskType = 'local runtime execution';
  } else {
    taskType = 'active workspace routing';
  }

  const tooltipExtras = [
    tierLabel ? `Complexity: ${tierLabel}` : null,
    toolsSummary ? `Active tools: ${toolsSummary}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return {
    tier,
    badgeLabel,
    modelName,
    toolsSummary,
    tierLabel,
    tooltipText: tooltipExtras
      ? `Routed to ${modelName} due to ${roleLabel} (${taskType}) · ${tooltipExtras}`
      : `Routed to ${modelName} due to ${roleLabel} (${taskType})`,
  };
}

function ModelRoutingPill({
  pillId,
  modelTrace,
  bot,
  toolsUsed,
  selectedTier,
  activeTools,
  routedModel,
}: {
  pillId: string | number;
  modelTrace: string;
  bot: Bot | null;
  toolsUsed: ToolExecutionRecord[];
  selectedTier?: ChatMessage['selected_tier'];
  activeTools?: string[];
  routedModel?: string;
}) {
  const meta = parseModelRoutingMeta(modelTrace, bot, toolsUsed, selectedTier, activeTools, routedModel);
  const tooltipDomId = `model-routing-tooltip-${pillId}`;
  const pillDetailText = meta.toolsSummary
    ? `${meta.toolsSummary} · ${modelTrace}`
    : modelTrace;

  const pillClasses =
    meta.tier === 'neon'
      ? 'border-emerald-500/35 bg-emerald-500/[0.07] text-[#28332e] hover:border-emerald-600/55 dark:border-emerald-400/30 dark:bg-emerald-500/[0.09] dark:text-[#d5e3dc] dark:hover:border-emerald-400/50'
      : meta.tier === 'hydrogen'
        ? 'border-blue-500/35 bg-blue-500/[0.07] text-[#263140] hover:border-blue-600/55 dark:border-blue-400/30 dark:bg-blue-500/[0.09] dark:text-[#d5e0f0] dark:hover:border-blue-400/50'
        : meta.tier === 'error'
          ? 'border-red-500/35 bg-red-500/[0.07] text-[#7f1d1d] hover:border-red-600/50 dark:border-red-400/30 dark:bg-red-500/[0.09] dark:text-[#fca5a5]'
          : 'border-[#dedad0] bg-[#f4f2ec] text-[#4a4d57] hover:border-[#c8c3b6] dark:border-[#2a2d37] dark:bg-[#1b1d24] dark:text-[#b2b6c2] dark:hover:border-[#3c404e]';

  const badgeClasses =
    meta.tier === 'neon'
      ? 'border-emerald-600/30 bg-emerald-100 text-emerald-900 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-200'
      : meta.tier === 'hydrogen'
        ? 'border-blue-600/30 bg-blue-100 text-blue-900 dark:border-blue-400/35 dark:bg-blue-500/20 dark:text-blue-200'
        : meta.tier === 'error'
          ? 'border-red-600/30 bg-red-100 text-red-900 dark:border-red-400/35 dark:bg-red-500/20 dark:text-red-200'
          : 'border-[#d6d2c7] bg-white text-[#434650] dark:border-[#353946] dark:bg-[#232630] dark:text-[#d2d5de]';

  return (
    <div className="group/routing relative inline-flex max-w-full items-center">
      <div
        tabIndex={0}
        aria-describedby={tooltipDomId}
        data-routing-tier={meta.tier}
        data-selected-tier={selectedTier || ''}
        className={`inline-flex max-w-full cursor-help items-center gap-2 rounded-full border py-0.5 pl-1 pr-2.5 font-mono text-[11px] tabular-nums transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#325dc8] dark:focus-visible:ring-[#5b8af5] ${pillClasses}`}
      >
        <span
          className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold leading-none tracking-tight ${badgeClasses}`}
        >
          {meta.badgeLabel}
        </span>
        <span className="truncate">{pillDetailText}</span>
      </div>

      <div
        id={tooltipDomId}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-0 z-30 mb-2 w-max max-w-[min(360px,calc(100vw-4rem))] translate-y-1 rounded-lg border border-[#d6d2c7] bg-[#1c1d21] px-2.5 py-1.5 font-sans text-[11.5px] font-normal leading-snug text-[#f7f6f2] opacity-0 shadow-md transition-all duration-150 group-hover/routing:translate-y-0 group-hover/routing:opacity-100 group-focus-within/routing:translate-y-0 group-focus-within/routing:opacity-100 motion-reduce:translate-y-0 motion-reduce:transition-none dark:border-[#323644] dark:bg-[#232631] dark:text-[#eceef2]"
      >
        {meta.tooltipText}
      </div>
    </div>
  );
}

const TIMING_GAP_MS = 20 * 60 * 1000;

function parseMessageTimestamp(raw?: string | null): Date | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getLocalDayStartMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function formatMessageTimingLabel(date: Date, now = new Date()): string {
  const timeStr = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const dayDiff = Math.round((getLocalDayStartMs(now) - getLocalDayStartMs(date)) / 86_400_000);
  if (dayDiff === 0) return `Today ${timeStr}`;
  if (dayDiff === 1) return `Yesterday ${timeStr}`;
  if (date.getFullYear() === now.getFullYear()) {
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short' });
    const monthDay = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${weekday}, ${monthDay} ${timeStr}`;
  }
  const fullDate = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${fullDate} ${timeStr}`;
}

function shouldShowTimingDivider(prevRaw: string | undefined, currRaw: string | undefined): boolean {
  const currDate = parseMessageTimestamp(currRaw);
  if (!currDate) return false;
  if (!prevRaw) return true;
  const prevDate = parseMessageTimestamp(prevRaw);
  if (!prevDate) return true;
  if (getLocalDayStartMs(prevDate) !== getLocalDayStartMs(currDate)) return true;
  return currDate.getTime() - prevDate.getTime() >= TIMING_GAP_MS;
}

interface ParsedDelegationExchange {
  key: string;
  messageId: number;
  createdAt: string;
  senderBotId: number | null;
  senderBotName: string;
  peerBotName: string;
  peerBot: Bot | null;
  taskText: string;
  replyText: string;
  peerModelTrace: string;
  status: ToolExecutionRecord['status'];
  durationMs: number;
}

function parseDelegationResult(rawResult: string): {
  replyText: string;
  modelTrace: string;
} {
  const text = String(rawResult ?? '').trim();
  const match = text.match(/^\[Response from @[^\]]+?\s+via\s+([^\]]+)\]:\s*\n?([\s\S]*)$/i);
  if (match) {
    return {
      modelTrace: match[1].trim(),
      replyText: match[2].trim(),
    };
  }
  return {
    modelTrace: '',
    replyText: text,
  };
}

function extractDelegationsFromMessage(
  msg: ChatMessage,
  bots: Bot[],
  fallbackSenderBot: Bot | null,
): ParsedDelegationExchange[] {
  if (!Array.isArray(msg.tools_used) || msg.tools_used.length === 0) return [];
  const senderName = msg.sender_bot_name || fallbackSenderBot?.name || 'Agent';
  const senderId = msg.sender_bot_id ?? fallbackSenderBot?.id ?? null;
  const out: ParsedDelegationExchange[] = [];

  msg.tools_used.forEach((record, idx) => {
    if (record.tool !== 'delegate_to_bot') return;
    const rawPeerName = String(record.args?.bot_name ?? '').trim();
    if (!rawPeerName) return;
    const peerBot = bots.find((b) => b.name.toLowerCase() === rawPeerName.toLowerCase()) ?? null;
    const parsed = parseDelegationResult(record.result);
    out.push({
      key: `${msg.id}-${idx}-${rawPeerName.toLowerCase()}`,
      messageId: msg.id,
      createdAt: msg.created_at,
      senderBotId: senderId,
      senderBotName: senderName,
      peerBotName: peerBot?.name ?? rawPeerName,
      peerBot,
      taskText: String(record.args?.task ?? '').trim(),
      replyText: parsed.replyText,
      peerModelTrace: parsed.modelTrace,
      status: record.status,
      durationMs: record.duration_ms,
    });
  });

  return out;
}

function getPeerAvatarVisual(bot: Bot | null, botName: string): { hue: number; seed: number } {
  if (bot) return { hue: bot.accent_hue, seed: bot.avatar_seed };
  let hash = 0;
  for (let i = 0; i < botName.length; i += 1) {
    hash = (hash * 31 + botName.charCodeAt(i)) >>> 0;
  }
  return {
    hue: 160 + (hash % 180),
    seed: 10 + (hash % 900),
  };
}

interface InterBotModalState {
  messageId: number;
  senderBotId: number | null;
  senderBotName: string;
  activePeerName: string;
  groupPeerNames: string[];
}

function InterBotConversationModal({
  modal,
  messages,
  bots,
  activeBot,
  onSelectPeer,
  onClose,
}: {
  modal: InterBotModalState;
  messages: ChatMessage[];
  bots: Bot[];
  activeBot: Bot | null;
  onSelectPeer: (peerName: string) => void;
  onClose: () => void;
}) {
  const senderBot =
    bots.find((b) => (modal.senderBotId ? b.id === modal.senderBotId : false)) ??
    bots.find((b) => b.name.toLowerCase() === modal.senderBotName.toLowerCase()) ??
    activeBot;
  const peerBot = bots.find((b) => b.name.toLowerCase() === modal.activePeerName.toLowerCase()) ?? null;
  const senderVisual = getPeerAvatarVisual(senderBot, modal.senderBotName);
  const peerVisual = getPeerAvatarVisual(peerBot, modal.activePeerName);

  const [remoteExchanges, setRemoteExchanges] = useState<ParsedDelegationExchange[] | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(false);
  const [traceError, setTraceError] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (modal.messageId <= 0) {
      setRemoteExchanges(null);
      setLoadingTrace(false);
      setTraceError('');
      return;
    }

    setRemoteExchanges(null);
    setLoadingTrace(true);
    setTraceError('');

    void botverseApi
      .getMessageTrace(modal.messageId, modal.activePeerName)
      .then((details) => {
        if (cancelled) return;
        const mapped: ParsedDelegationExchange[] = (details.peerExchanges || []).map((ex, idx) => {
          const matchedPeer = bots.find((b) => b.name.toLowerCase() === ex.peerBotName.toLowerCase()) ?? peerBot;
          return {
            key: `${ex.messageId}-${idx}-${ex.peerBotName.toLowerCase()}`,
            messageId: ex.messageId,
            createdAt: ex.createdAt,
            senderBotId: ex.senderBotId,
            senderBotName: ex.senderBotName,
            peerBotName: matchedPeer?.name ?? ex.peerBotName,
            peerBot: matchedPeer,
            taskText: ex.taskText,
            replyText: ex.replyText,
            peerModelTrace: ex.peerModelTrace,
            status: ex.status,
            durationMs: ex.durationMs,
          };
        });
        setRemoteExchanges(mapped);
      })
      .catch((err) => {
        if (cancelled) return;
        setTraceError(err instanceof Error ? err.message : 'Failed to fetch bot conversation trace.');
      })
      .finally(() => {
        if (!cancelled) setLoadingTrace(false);
      });

    return () => {
      cancelled = true;
    };
  }, [modal.messageId, modal.activePeerName, bots, peerBot]);

  const localFallbackExchanges = useMemo(() => {
    const items: ParsedDelegationExchange[] = [];
    for (const msg of messages) {
      if (msg.role !== 'assistant') continue;
      const msgSender = bots.find((b) => b.id === msg.sender_bot_id) ?? activeBot;
      const msgSenderName = msg.sender_bot_name || msgSender?.name || '';
      const senderMatches =
        (modal.senderBotId && msg.sender_bot_id === modal.senderBotId) ||
        msgSenderName.toLowerCase() === modal.senderBotName.toLowerCase();
      if (!senderMatches) continue;

      const msgDelegations = extractDelegationsFromMessage(msg, bots, msgSender);
      for (const del of msgDelegations) {
        if (
          del.peerBotName.toLowerCase() === modal.activePeerName.toLowerCase() &&
          (del.taskText || del.replyText)
        ) {
          items.push(del);
        }
      }
    }
    return items;
  }, [messages, bots, activeBot, modal.senderBotId, modal.senderBotName, modal.activePeerName]);

  const exchanges = remoteExchanges !== null ? remoteExchanges : localFallbackExchanges;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Conversation between ${modal.senderBotName} and ${modal.activePeerName}`}
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-black/55 px-4 py-5 backdrop-blur-[2px]"
    >
      {/* Top Centered Header Pair */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-w-full flex-col items-center gap-2"
      >
        <div className="inline-flex max-w-full items-center gap-2.5 rounded-full border border-[#d6d2c7] bg-white px-4 py-2 text-xs font-medium text-[#1c1d21] shadow-lg dark:border-[#2c303c] dark:bg-[#1b1d24] dark:text-[#eceef2]">
          <span className="inline-flex min-w-0 items-center gap-2">
            <ProceduralAvatar
              state="idle"
              hue={senderVisual.hue}
              seed={senderVisual.seed}
              size={22}
              trackPointer={false}
              label={`${modal.senderBotName} avatar`}
            />
            <span className="max-w-[175px] truncate">{modal.senderBotName}</span>
          </span>
          <ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#707480] dark:text-[#8a8f9c]" />
          <span className="inline-flex min-w-0 items-center gap-2">
            <ProceduralAvatar
              state="idle"
              hue={peerVisual.hue}
              seed={peerVisual.seed}
              size={22}
              trackPointer={false}
              label={`${modal.activePeerName} avatar`}
            />
            <span className="max-w-[175px] truncate">{modal.activePeerName}</span>
          </span>
        </div>

        {modal.groupPeerNames.length > 1 && (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {modal.groupPeerNames.map((name) => {
              const targetBot = bots.find((b) => b.name.toLowerCase() === name.toLowerCase()) ?? null;
              const vis = getPeerAvatarVisual(targetBot, name);
              const selected = name.toLowerCase() === modal.activePeerName.toLowerCase();
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => onSelectPeer(name)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selected
                      ? 'border-[#325dc8] bg-[#325dc8] text-white dark:border-[#5b8af5] dark:bg-[#4f80e8]'
                      : 'border-[#d6d2c7] bg-white/95 text-[#4a4d57] hover:bg-[#efede7] dark:border-[#2c303c] dark:bg-[#17181d]/95 dark:text-[#b4b9c6] dark:hover:bg-[#232631]'
                  }`}
                >
                  <ProceduralAvatar state="idle" hue={vis.hue} seed={vis.seed} size={14} trackPointer={false} />
                  <span className="max-w-[140px] truncate">{name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Scrollable Bot-to-Bot Thread */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-3 w-full max-w-[680px] flex-1 overflow-y-auto rounded-2xl border border-[#dedad0] bg-[#f7f6f2] p-5 shadow-2xl dark:border-[#262933] dark:bg-[#121316]"
      >
        {loadingTrace && exchanges.length === 0 ? (
          <div className="space-y-3 py-6" aria-busy="true">
            <div className="flex items-center justify-center gap-2 text-xs text-[#6a6e7a] dark:text-[#848996]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Loading conversation trace between {modal.senderBotName} and {modal.activePeerName}...</span>
            </div>
            <div className="ml-auto h-12 w-3/4 animate-pulse rounded-2xl bg-[#e6e3da] dark:bg-[#232631]" />
            <div className="h-20 w-4/5 animate-pulse rounded-2xl bg-[#ece9e1] dark:bg-[#1a1c23]" />
          </div>
        ) : traceError && exchanges.length === 0 ? (
          <div className="flex h-full min-h-[200px] items-center justify-center text-center text-xs text-[#b91c1c] dark:text-[#fca5a5]">
            {traceError}
          </div>
        ) : exchanges.length === 0 ? (
          <div className="flex h-full min-h-[200px] items-center justify-center text-center text-xs text-[#6a6e7a] dark:text-[#848996]">
            No recorded messages between {modal.senderBotName} and {modal.activePeerName} in this thread yet.
          </div>
        ) : (
          <div className="space-y-4">
            {exchanges.map((ex, idx) => {
              const prevCreatedAt = idx > 0 ? exchanges[idx - 1].createdAt : undefined;
              const showTime = shouldShowTimingDivider(prevCreatedAt, ex.createdAt);
              const parsedDate = parseMessageTimestamp(ex.createdAt);
              return (
                <div key={ex.key} className="space-y-3">
                  {showTime && parsedDate && (
                    <div className="flex items-center justify-center py-1">
                      <time
                        dateTime={parsedDate.toISOString()}
                        title={parsedDate.toLocaleString()}
                        className="text-xs font-normal tracking-tight text-[#7c808c] tabular-nums dark:text-[#848996]"
                      >
                        {formatMessageTimingLabel(parsedDate)}
                      </time>
                    </div>
                  )}

                  {/* Outgoing message from initiator bot to peer bot */}
                  {ex.taskText && (
                    <div className="flex flex-col items-end gap-1">
                      <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-[#626570] dark:text-[#8f94a1]">
                        <span>{ex.senderBotName}</span>
                        <ProceduralAvatar
                          state="idle"
                          hue={senderVisual.hue}
                          seed={senderVisual.seed}
                          size={16}
                          trackPointer={false}
                        />
                      </div>
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-[#e6e3da] px-4 py-2.5 text-[14px] leading-relaxed text-[#1c1d21] dark:bg-[#232631] dark:text-[#eceef2]">
                        <MarkdownRenderer content={ex.taskText} />
                      </div>
                    </div>
                  )}

                  {/* Peer bot reply */}
                  <div className="flex flex-col items-start gap-1">
                    <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-[#626570] dark:text-[#8f94a1]">
                      <ProceduralAvatar
                        state={ex.status === 'running' ? 'working' : 'idle'}
                        hue={peerVisual.hue}
                        seed={peerVisual.seed}
                        size={16}
                        trackPointer={false}
                      />
                      <span>{ex.peerBotName}</span>
                    </div>
                    <div
                      className={`max-w-[90%] rounded-2xl rounded-bl-sm border px-4 py-3 text-[14px] leading-relaxed ${
                        ex.status === 'error'
                          ? 'border-[#dc2626]/35 bg-[#dc2626]/10 text-[#991b1b] dark:border-[#f87171]/30 dark:bg-[#dc2626]/15 dark:text-[#fca5a5]'
                          : 'border-[#e2dfd7] bg-white text-[#1c1d21] dark:border-[#262933] dark:bg-[#17181d] dark:text-[#e4e5e9]'
                      }`}
                    >
                      {ex.status === 'running' && !ex.replyText ? (
                        <span className="text-xs text-[#6a6e7a] dark:text-[#8f94a1]">
                          Waiting for response from {ex.peerBotName}...
                        </span>
                      ) : (
                        <MarkdownRenderer content={ex.replyText} />
                      )}

                      {(ex.peerModelTrace || ex.replyText) && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#ece9e1] pt-2 dark:border-[#22242c]">
                          {ex.peerModelTrace ? (
                            <ModelRoutingPill
                              pillId={`modal-${ex.key}`}
                              modelTrace={ex.peerModelTrace}
                              bot={ex.peerBot}
                              toolsUsed={[]}
                            />
                          ) : (
                            <span className="font-mono text-[11px] tabular-nums text-[#7c808c] dark:text-[#848996]">
                              {ex.durationMs > 0 ? `${ex.durationMs}ms` : ''}
                            </span>
                          )}
                          {ex.replyText && <CopyMessageButton text={ex.replyText} />}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Centered Close Pill */}
      <div onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center justify-center rounded-full border border-[#d6d2c7] bg-white px-5 py-2 text-xs font-medium text-[#1c1d21] shadow-lg transition-colors hover:bg-[#efede7] whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#325dc8] dark:border-[#2e323e] dark:bg-[#1b1d24] dark:text-[#e4e5e9] dark:hover:bg-[#252834]"
        >
          Close chat
        </button>
      </div>
    </div>
  );
}

function isCrossBotTeamTurn(msg: ChatMessage, activeBot: Bot | null): boolean {
  if (msg.role !== 'assistant') return false;
  if (msg.content_deferred) return true;
  if (/^team\s*work\b/i.test(msg.model_trace || '')) return true;
  if (activeBot && msg.sender_bot_id !== null && msg.sender_bot_id !== activeBot.id) return true;
  return false;
}

function CrossBotTeamTurnCard({
  msg,
  responderBot,
  bots,
  expanded,
  loading,
  error,
  traceDetails,
  onToggleExpand,
  onRetryFetch,
  onOpenPeerModal,
}: {
  msg: ChatMessage;
  responderBot: Bot;
  bots: Bot[];
  expanded: boolean;
  loading: boolean;
  error: string;
  traceDetails: MessageTraceDetails | null;
  onToggleExpand: () => void;
  onRetryFetch: () => void;
  onOpenPeerModal: (peerName: string, groupPeerNames: string[]) => void;
}) {
  const senderDisplayName = msg.sender_bot_name || responderBot.name;
  const roleLabel = msg.team_turn_summary?.role_tier || responderBot.role_tier || 'Specialist';
  const routingMeta = msg.model_trace
    ? parseModelRoutingMeta(
        msg.model_trace,
        responderBot,
        msg.tools_used,
        msg.selected_tier,
        msg.active_tools,
        msg.routed_model,
      )
    : null;

  const turnMatch = (msg.model_trace || '').match(/Turn\s+(\d+)\/(\d+)/i);
  const turnNum = msg.team_turn_summary?.turn ?? (turnMatch ? Number(turnMatch[1]) : undefined);
  const maxTurns = msg.team_turn_summary?.max_turns ?? (turnMatch ? Number(turnMatch[2]) : undefined);
  const helperMatch = (msg.model_trace || '').match(/Helper:\s*([^·]+)/i);
  const helperName = msg.team_turn_summary?.helper_bot_name ?? (helperMatch ? helperMatch[1].trim() : null);

  const resolvedMessage = traceDetails?.message ?? msg;
  const resolvedContent = resolvedMessage.content || '';
  const resolvedTools = (resolvedMessage.tools_used || []).filter((t) => t.tool !== 'delegate_to_bot');
  const resolvedDelegations = extractDelegationsFromMessage(resolvedMessage, bots, responderBot);
  const uniquePeerNames: string[] = [];
  const seenPeers = new Set<string>();
  for (const d of resolvedDelegations) {
    const k = d.peerBotName.toLowerCase();
    if (!seenPeers.has(k)) {
      seenPeers.add(k);
      uniquePeerNames.push(d.peerBotName);
    }
  }

  const badgeTone =
    routingMeta?.tier === 'neon'
      ? 'border-emerald-600/30 bg-emerald-100 text-emerald-900 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-200'
      : routingMeta?.tier === 'hydrogen'
        ? 'border-blue-600/30 bg-blue-100 text-blue-900 dark:border-blue-400/35 dark:bg-blue-500/20 dark:text-blue-200'
        : 'border-[#d6d2c7] bg-[#f4f2ec] text-[#434650] dark:border-[#353946] dark:bg-[#232630] dark:text-[#d2d5de]';

  return (
    <article
      data-testid={`cross-bot-turn-${msg.id}`}
      className="rounded-xl border border-[#dedad0] bg-white transition-colors dark:border-[#262933] dark:bg-[#17181d]"
    >
      <button
        type="button"
        onClick={onToggleExpand}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-colors hover:bg-[#f4f2ec]/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#325dc8] dark:hover:bg-[#1d2028]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <ProceduralAvatar
            state={loading ? 'working' : 'idle'}
            hue={responderBot.accent_hue}
            seed={responderBot.avatar_seed}
            size={24}
            trackPointer={false}
            label={`${senderDisplayName} turn avatar`}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                {senderDisplayName}
              </span>
              <span className="text-[11px] text-[#707480] dark:text-[#8a8f9c]">
                {roleLabel}
              </span>
              {turnNum !== undefined && maxTurns !== undefined ? (
                <span className="font-mono text-[11px] tabular-nums text-[#626570] dark:text-[#969aa6]">
                  · Turn {turnNum}/{maxTurns}
                </span>
              ) : (
                <span className="text-[11px] text-[#626570] dark:text-[#969aa6]">
                  · Cross-Bot Turn
                </span>
              )}
              {helperName && (
                <span className="truncate text-[11px] text-[#6a6e7a] dark:text-[#868b98]">
                  · Helper: {helperName}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-[#707480] dark:text-[#848996]">
              {expanded
                ? 'Cross-bot conversation trace and details'
                : 'Click to expand conversation trace and turn details'}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {routingMeta && (
            <span
              title={routingMeta.tooltipText}
              className={`hidden sm:inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold leading-none tracking-tight ${badgeTone}`}
            >
              {routingMeta.badgeLabel}
              {routingMeta.toolsSummary ? ` · ${routingMeta.toolsSummary}` : ''}
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#525560] whitespace-nowrap shrink-0 dark:text-[#969aa6]">
            <span>{expanded ? 'Hide' : 'Expand'}</span>
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-[#ece9e1] px-4 py-3.5 dark:border-[#22242c]">
          {loading ? (
            <div className="space-y-2.5 py-2" aria-busy="true">
              <div className="flex items-center gap-2 text-xs text-[#6a6e7a] dark:text-[#848996]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Fetching conversation trace and details...</span>
              </div>
              <div className="h-3 w-2/3 animate-pulse rounded bg-[#e8e5dc] dark:bg-[#232631]" />
              <div className="h-3 w-5/6 animate-pulse rounded bg-[#e8e5dc] dark:bg-[#232631]" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-[#e8e5dc] dark:bg-[#232631]" />
            </div>
          ) : error && !resolvedContent ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#dc2626]/25 bg-[#dc2626]/10 px-3 py-2 text-xs text-[#b91c1c] dark:text-[#fca5a5]">
              <span>{error}</span>
              <button
                type="button"
                onClick={onRetryFetch}
                className="shrink-0 rounded border border-current px-2 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {traceDetails?.teamWorkContext && (
                <div className="rounded-lg border border-[#e2dfd7] bg-[#f7f6f2] px-3 py-2.5 text-xs dark:border-[#242731] dark:bg-[#131419]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                      Team Work · Turn {traceDetails.teamWorkContext.turn}/{traceDetails.teamWorkContext.maxTurns}
                    </span>
                    <span className="font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                      Status: {traceDetails.teamWorkContext.status}
                    </span>
                  </div>
                  {traceDetails.teamWorkContext.goal && (
                    <p className="mt-1 text-[11.5px] text-[#525560] dark:text-[#969aa6]">
                      Goal: {traceDetails.teamWorkContext.goal}
                    </p>
                  )}
                  {(traceDetails.teamWorkContext.previousTurn ||
                    traceDetails.teamWorkContext.nextTurn ||
                    traceDetails.teamWorkContext.delegatedToBotName) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#525560] dark:text-[#969aa6]">
                      {traceDetails.teamWorkContext.previousTurn && (
                        <>
                          <span>From @{traceDetails.teamWorkContext.previousTurn.speaker_bot_name}</span>
                          <ArrowRight aria-hidden="true" className="h-3 w-3" />
                        </>
                      )}
                      <span className="font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                        @{senderDisplayName}
                      </span>
                      {(traceDetails.teamWorkContext.delegatedToBotName ||
                        traceDetails.teamWorkContext.nextTurn) && (
                        <>
                          <ArrowRight aria-hidden="true" className="h-3 w-3" />
                          <span>
                            To @
                            {traceDetails.teamWorkContext.delegatedToBotName ||
                              traceDetails.teamWorkContext.nextTurn?.speaker_bot_name}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {uniquePeerNames.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#707480] dark:text-[#868b98]">
                  <span>Messaged</span>
                  {uniquePeerNames.map((peerName, idx) => {
                    const peerBot = bots.find((b) => b.name.toLowerCase() === peerName.toLowerCase()) ?? null;
                    const vis = getPeerAvatarVisual(peerBot, peerName);
                    return (
                      <span key={peerName} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span>{idx === uniquePeerNames.length - 1 ? 'and' : ','}</span>}
                        <button
                          type="button"
                          onClick={() => onOpenPeerModal(peerName, uniquePeerNames)}
                          className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-[#4a4d57] transition-colors hover:bg-[#eae7de] hover:text-[#1c1d21] dark:text-[#b4b9c6] dark:hover:bg-[#1f2129] dark:hover:text-[#eceef2]"
                        >
                          <ProceduralAvatar state="idle" hue={vis.hue} seed={vis.seed} size={15} trackPointer={false} />
                          <span className="max-w-[160px] truncate">{peerName}</span>
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {resolvedTools.length > 0 && (
                <div className="space-y-1.5">
                  {resolvedTools.map((record, idx) => (
                    <ToolTraceChip key={`${record.tool}-${idx}`} record={record} />
                  ))}
                </div>
              )}

              {resolvedContent ? (
                <MarkdownRenderer content={resolvedContent} />
              ) : (
                <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">No text body recorded for this turn.</p>
              )}

              {(resolvedMessage.model_trace || resolvedContent) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ece9e1] pt-2 dark:border-[#22242c]">
                  {resolvedMessage.model_trace ? (
                    <ModelRoutingPill
                      pillId={`turn-${msg.id}`}
                      modelTrace={resolvedMessage.model_trace}
                      bot={responderBot}
                      toolsUsed={resolvedMessage.tools_used}
                      selectedTier={resolvedMessage.selected_tier}
                      activeTools={resolvedMessage.active_tools}
                      routedModel={resolvedMessage.routed_model}
                    />
                  ) : (
                    <span />
                  )}
                  {resolvedContent && <CopyMessageButton text={resolvedContent} />}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function ConversationCanvas({
  bots,
  activeBot,
  activeBotState,
  activeProject,
  activeProvider,
  providers,
  activeChat,
  activeTask,
  threads,
  messages,
  sending,
  errorMessage,
  statusNotice,
  userEmail,
  inspectorOpen,
  onToggleInspector,
  onOpenMobileRail,
  onOpenCreateBot,
  onOpenSettings,
  onSelectThread,
  onChangeBotProvider,
  onDropLocalModel,
  onImportFolderToWorkspace,
  onSendMessage,
  onDismissError,
  onDismissNotice,
}: ConversationCanvasProps) {
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [attachError, setAttachError] = useState('');
  const [modelDragOver, setModelDragOver] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState('');
  const [interBotModal, setInterBotModal] = useState<InterBotModalState | null>(null);
  const [expandedTurnIds, setExpandedTurnIds] = useState<Record<number, boolean>>({});
  const [turnTraceCache, setTurnTraceCache] = useState<Record<number, MessageTraceDetails>>({});
  const [turnTraceLoading, setTurnTraceLoading] = useState<Record<number, boolean>>({});
  const [turnTraceErrors, setTurnTraceErrors] = useState<Record<number, string>>({});
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const localProviders = useMemo(() => providers.filter((p) => p.provider_type === 'local'), [providers]);
  const cloudProviders = useMemo(() => providers.filter((p) => p.provider_type !== 'local'), [providers]);

  const trimmedThreadSearch = threadSearchQuery.trim().toLowerCase();

  const filteredMessages = useMemo(() => {
    if (!trimmedThreadSearch) return messages;
    return messages.filter((msg) => {
      const cached = turnTraceCache[msg.id];
      const searchableContent = cached?.message?.content ?? msg.content ?? '';
      if (searchableContent.toLowerCase().includes(trimmedThreadSearch)) return true;
      if ((msg.sender_bot_name || '').toLowerCase().includes(trimmedThreadSearch)) return true;
      if ((msg.model_trace || '').toLowerCase().includes(trimmedThreadSearch)) return true;
      if ((msg.team_turn_summary?.helper_bot_name || '').toLowerCase().includes(trimmedThreadSearch)) return true;
      if ((msg.team_turn_summary?.delegated_to_bot_name || '').toLowerCase().includes(trimmedThreadSearch)) return true;
      if (
        Array.isArray(msg.attachments) &&
        msg.attachments.some((att) => (att.name || '').toLowerCase().includes(trimmedThreadSearch))
      ) {
        return true;
      }
      if (
        Array.isArray(msg.tools_used) &&
        msg.tools_used.some(
          (t) =>
            (t.tool || '').toLowerCase().includes(trimmedThreadSearch) ||
            (t.result || '').toLowerCase().includes(trimmedThreadSearch) ||
            String(t.args?.bot_name ?? '').toLowerCase().includes(trimmedThreadSearch) ||
            String(t.args?.task ?? '').toLowerCase().includes(trimmedThreadSearch),
        )
      ) {
        return true;
      }
      return false;
    });
  }, [messages, trimmedThreadSearch, turnTraceCache]);

  useEffect(() => {
    setThreadSearchQuery('');
    setInterBotModal(null);
    setExpandedTurnIds({});
    setTurnTraceCache({});
    setTurnTraceLoading({});
    setTurnTraceErrors({});
  }, [activeChat?.id, activeBot?.id]);

  const fetchTurnTrace = async (msg: ChatMessage, force = false) => {
    if (!force && (turnTraceCache[msg.id] || turnTraceLoading[msg.id])) return;
    if (msg.id <= 0) {
      setTurnTraceCache((prev) => ({
        ...prev,
        [msg.id]: {
          message: msg,
          teamWorkContext: null,
          peerExchanges: [],
        },
      }));
      return;
    }

    setTurnTraceLoading((prev) => ({ ...prev, [msg.id]: true }));
    setTurnTraceErrors((prev) => ({ ...prev, [msg.id]: '' }));

    try {
      const details = await botverseApi.getMessageTrace(msg.id);
      setTurnTraceCache((prev) => ({ ...prev, [msg.id]: details }));
    } catch (err) {
      if (!msg.content_deferred && msg.content) {
        setTurnTraceCache((prev) => ({
          ...prev,
          [msg.id]: {
            message: msg,
            teamWorkContext: null,
            peerExchanges: [],
          },
        }));
      } else {
        setTurnTraceErrors((prev) => ({
          ...prev,
          [msg.id]: err instanceof Error ? err.message : 'Failed to fetch conversation trace.',
        }));
      }
    } finally {
      setTurnTraceLoading((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handleToggleTeamTurn = (msg: ChatMessage) => {
    const nextOpen = !expandedTurnIds[msg.id];
    setExpandedTurnIds((prev) => ({ ...prev, [msg.id]: nextOpen }));
    if (nextOpen) {
      void fetchTurnTrace(msg);
    }
  };

  useEffect(() => {
    if (!interBotModal) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInterBotModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [interBotModal]);

  useEffect(() => {
    if (!trimmedThreadSearch) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, sending, trimmedThreadSearch]);

  // Auto-expand textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  // Detect active `@` mention query at end of draft for autocomplete
  const mentionSuggestions = useMemo(() => {
    if (bots.length < 2) return [];
    const match = draft.match(/(?:^|\s)@([a-zA-Z0-9 _-]{0,24})$/);
    if (!match) return [];
    const query = match[1].toLowerCase();
    return bots.filter((b) => b.name.toLowerCase().includes(query)).slice(0, 5);
  }, [draft, bots]);

  const applyMention = (botName: string) => {
    setDraft((prev) => prev.replace(/(^|\s)@[a-zA-Z0-9 _-]{0,24}$/, `$1@${botName} `));
    textareaRef.current?.focus();
  };

  // Forever Email mailto: digest link
  const mailtoHref = useMemo(() => {
    const subject = activeBot
      ? `Botverse — ${activeBot.name} (${activeProject?.name ?? 'Default'})`
      : 'Botverse Workspace Export';
    const digest = messages
      .slice(-8)
      .map((m) => `${m.role === 'user' ? 'You' : m.sender_bot_name || activeBot?.name || 'Agent'}:\n${m.content}`)
      .join('\n\n---\n\n')
      .slice(0, 1600);
    return `mailto:${encodeURIComponent(userEmail || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(digest)}`;
  }, [activeBot, activeProject, messages, userEmail]);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    setAttachError('');
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const next: MessageAttachment[] = [];
    for (const file of files.slice(0, 6)) {
      if (file.size > 6 * 1024 * 1024) {
        setAttachError(`"${file.name}" exceeds the 6 MB chat attachment limit (use Workspace Computer for larger files).`);
        continue;
      }
      if (isLikelyTextFile(file)) {
        const text = await file.text();
        next.push({
          name: file.name,
          mimeType: file.type || 'text/plain',
          size: file.size,
          textContent: text.slice(0, 48_000),
        });
      } else {
        const buffer = await file.arrayBuffer();
        next.push({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          base64Data: arrayBufferToBase64(buffer),
        });
      }
    }
    setAttachments((prev) => [...prev, ...next].slice(0, 6));
    e.target.value = '';
  };

  const handleFolderChange = async (e: ChangeEvent<HTMLInputElement>) => {
    setAttachError('');
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || !onImportFolderToWorkspace) {
      e.target.value = '';
      return;
    }
    try {
      const imported = await onImportFolderToWorkspace(fileList);
      if (imported.length > 0 && !draft.trim()) {
        const rootFolder = imported[0].split('/')[0];
        setDraft(`Inspect the imported folder "${rootFolder}" (${imported.length} files in workspace) and summarize what's inside.`);
        textareaRef.current?.focus();
      }
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Folder import failed.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending || !activeBot) return;
    const currentAttachments = attachments;
    setDraft('');
    setAttachments([]);
    setAttachError('');
    await onSendMessage(trimmed, currentAttachments);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleCanvasDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setModelDragOver(true);
  };

  const handleCanvasDragOver = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleCanvasDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setModelDragOver(false);
  };

  const handleCanvasDrop = (e: DragEvent<HTMLElement>) => {
    dragDepthRef.current = 0;
    setModelDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    const modelFile = files.find((f) => isLocalModelFileName(f.name));
    if (!modelFile) return;
    e.preventDefault();
    void onDropLocalModel(modelFile);
  };

  return (
    <main
      onDragEnter={handleCanvasDragEnter}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={handleCanvasDrop}
      className="bv-canvas-bg relative flex min-w-0 flex-1 flex-col bg-[#f7f6f2] text-[#1c1d21] dark:bg-[#121316] dark:text-[#e4e5e9]"
    >
      {/* Center Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#e2dfd7] px-4 dark:border-[#22242c]">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileRail}
            aria-label="Open workspace navigation"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#525560] hover:bg-[#e8e5dc] md:hidden dark:text-[#969aa6] dark:hover:bg-[#1f2129]"
          >
            <Menu className="h-4 w-4" />
          </button>

          {activeBot ? (
            <>
              <ProceduralAvatar
                state={activeBotState}
                hue={activeBot.accent_hue}
                seed={activeBot.avatar_seed}
                size={32}
                trackPointer
                animate
                label={`${activeBot.name} active avatar`}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate font-display text-[15px] font-semibold leading-tight">
                    {activeBot.name}
                  </h1>
                  {threads.length > 1 && activeChat && (
                    <select
                      aria-label="Select conversation thread"
                      value={activeChat.id}
                      onChange={(e) => onSelectThread(Number(e.target.value))}
                      className="max-w-[150px] truncate rounded border border-[#dedad0] bg-transparent px-1.5 py-0.5 text-xs text-[#626570] focus:border-[#325dc8] focus:outline-none dark:border-[#282b34] dark:text-[#969aa6]"
                    >
                      {threads.map((t) => (
                        <option key={t.id} value={t.id} className="bg-[#f7f6f2] dark:bg-[#17181d]">
                          {t.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex items-center gap-2 truncate text-xs text-[#6a6e7a] dark:text-[#868b98]">
                  <span className="truncate font-mono">
                    ~/BotverseWorkspace/{activeProject?.folder_name ?? 'Default'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <select
                    aria-label={`Select API or local model for ${activeBot.name}`}
                    title="Choose which API or local model this bot uses"
                    value={activeBot.provider_id ?? ''}
                    onChange={(e) => onChangeBotProvider(e.target.value ? Number(e.target.value) : null)}
                    className="max-w-[215px] truncate rounded border border-[#dedad0] bg-[#f7f6f2] px-1.5 py-0.5 font-mono text-[11px] text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#282b34] dark:bg-[#17181d] dark:text-[#e4e5e9]"
                  >
                    <option value="">
                      Auto (Smart Tiered){activeProvider ? ` (${activeProvider.label})` : ''}
                    </option>
                    {localProviders.length > 0 && (
                      <optgroup label="Local Models">
                        {localProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label} ({p.model_id})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {cloudProviders.length > 0 && (
                      <optgroup label="Cloud APIs">
                        {cloudProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label} ({p.model_id})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={() => onOpenSettings('connections')}
                    className="shrink-0 font-mono text-[11px] text-[#325dc8] hover:underline dark:text-[#6b9bff]"
                  >
                    API Keys
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="min-w-0">
              <h1 className="truncate font-display text-[15px] font-semibold">Workspace Canvas</h1>
              <p className="truncate font-mono text-xs text-[#6a6e7a] dark:text-[#868b98]">
                ~/BotverseWorkspace/{activeProject?.folder_name ?? 'Default'}
              </p>
            </div>
          )}
        </div>

        {/* Right Header Actions */}
        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={mailtoHref}
            title="Forever Email quick-compose"
            aria-label="Compose Forever Email"
            className="inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-[#525560] transition-colors hover:bg-[#e8e5dc] hover:text-[#1c1d21] whitespace-nowrap shrink-0 dark:text-[#969aa6] dark:hover:bg-[#1f2129] dark:hover:text-[#e4e5e9]"
          >
            <Mail className="h-4 w-4" />
            <span className="hidden sm:inline">Forever Email</span>
          </a>
          <button
            type="button"
            onClick={() => {
              if (!inspectorOpen) onToggleInspector();
            }}
            title="Open Computer, Common Files & Open-Source Libraries"
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#d9d5ca] px-2.5 text-xs font-medium text-[#525560] transition-colors hover:bg-[#e8e5dc] hover:text-[#1c1d21] whitespace-nowrap shrink-0 dark:border-[#272a33] dark:text-[#969aa6] dark:hover:bg-[#1f2129] dark:hover:text-[#e4e5e9]"
          >
            <Package className="h-3.5 w-3.5 shrink-0" />
            <span>Libraries</span>
          </button>
          <button
            type="button"
            onClick={onToggleInspector}
            aria-label={inspectorOpen ? 'Hide inspector drawer' : 'Show inspector drawer'}
            aria-pressed={inspectorOpen}
            className={`inline-flex h-9 w-9 items-center justify-center rounded-md transition-colors ${
              inspectorOpen
                ? 'bg-[#e4e1d8] text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                : 'text-[#525560] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#1f2129]'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Status Notice Banner */}
      {statusNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-[#325dc8]/25 bg-[#325dc8]/10 px-4 py-2 text-xs text-[#1e40af] dark:border-[#5b8af5]/30 dark:bg-[#5b8af5]/10 dark:text-[#a8c5ff]"
        >
          <span className="min-w-0 truncate">{statusNotice}</span>
          {onDismissNotice && (
            <button
              type="button"
              onClick={onDismissNotice}
              aria-label="Dismiss status notice"
              className="shrink-0 rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Error Banner */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-[#dc2626]/25 bg-[#dc2626]/10 px-4 py-2 text-xs text-[#b91c1c] dark:text-[#fca5a5]"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss error"
            className="rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Local Thread Message Search Bar */}
      {activeBot && messages.length > 0 && (
        <div className="shrink-0 border-b border-[#e2dfd7] bg-[#f2efe7]/75 px-4 py-2 dark:border-[#22242c] dark:bg-[#15171c]/80">
          <div className="mx-auto flex w-full max-w-[780px] items-center gap-2">
            <div className="relative flex flex-1 items-center">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#6a6e7a] dark:text-[#848996]"
              />
              <input
                type="search"
                value={threadSearchQuery}
                onChange={(e) => setThreadSearchQuery(e.target.value)}
                placeholder={`Filter ${messages.length} messages in this thread...`}
                aria-label="Filter messages in active thread"
                data-testid="thread-search-input"
                className="h-8 w-full rounded-lg border border-[#d6d2c7] bg-white pl-8 pr-8 text-xs text-[#1c1d21] placeholder:text-[#7c808c] focus:border-[#325dc8] focus:outline-none dark:border-[#282b35] dark:bg-[#121316] dark:text-[#e4e5e9] dark:placeholder:text-[#6c717e] dark:focus:border-[#5b8af5]"
              />
              {threadSearchQuery && (
                <button
                  type="button"
                  onClick={() => setThreadSearchQuery('')}
                  aria-label="Clear thread search"
                  className="absolute right-2 rounded p-0.5 text-[#6a6e7a] hover:bg-[#e8e5dc] hover:text-[#1c1d21] dark:text-[#848996] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {trimmedThreadSearch && (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#525560] dark:text-[#969aa6]">
                {filteredMessages.length} / {messages.length}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Message Stream or Blank-Slate View */}
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex w-full max-w-[780px] flex-col">
          {!activeBot ? (
            <div className="my-auto flex flex-col items-center py-16 text-center">
              <ProceduralAvatar state="idle" hue={218} seed={42} size={76} trackPointer animate label="Botverse workspace avatar" />
              <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight text-balance">
                Build your specialist agent roster
              </h2>
              <p className="mt-2.5 max-w-md text-[14.5px] leading-relaxed text-[#626570] dark:text-[#8f94a1]">
                Botverse starts as a clean blank slate with zero preloaded personas. Create your first specialist agent,
                assign workspace tools, and route across free-tier or local models.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onOpenCreateBot}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#325dc8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#284ead] dark:bg-[#4f80e8] dark:hover:bg-[#3f71dc]"
                >
                  <Plus className="h-4 w-4" />
                  <span>Create First Agent</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSettings('connections')}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#d6d2c7] bg-white px-4 py-2.5 text-sm font-medium text-[#1c1d21] transition-colors hover:bg-[#efede7] dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9] dark:hover:bg-[#1f2129]"
                >
                  <span>Inspect Connections</span>
                </button>
              </div>
              <div className="mt-10 grid w-full max-w-xl grid-cols-1 gap-4 border-t border-[#e2dfd7] pt-6 text-left sm:grid-cols-3 dark:border-[#22242c]">
                <div>
                  <h3 className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">SQLite WAL + FTS5</h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#6a6e7a] dark:text-[#848996]">
                    Local threads, rolling compaction, and full-text semantic recall without vector bloat.
                  </p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">Sandboxed Workspace</h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#6a6e7a] dark:text-[#848996]">
                    File operations stay strictly confined inside each isolated project folder.
                  </p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">Failover Guardrails</h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#6a6e7a] dark:text-[#848996]">
                    Daily request caps, 60-second cooldown rotation, and Strict Free-Only enforcement.
                  </p>
                </div>
              </div>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center py-14 text-center">
              <ProceduralAvatar
                state={activeBotState}
                hue={activeBot.accent_hue}
                seed={activeBot.avatar_seed}
                size={68}
                trackPointer
                label={`${activeBot.name} welcome avatar`}
              />
              <h2 className="mt-4 font-display text-xl font-semibold tracking-tight">{activeBot.name}</h2>
              <p className="mt-1.5 max-w-md text-sm text-[#626570] dark:text-[#8f94a1]">
                {activeBot.description || 'Specialist agent ready for your instructions.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-[#6a6e7a] dark:text-[#848996]">
                <span>Enabled tools:</span>
                {activeBot.tools.length === 0 ? (
                  <span>Conversation only</span>
                ) : (
                  activeBot.tools.map((tool, i) => (
                    <span key={tool} className="inline-flex items-center gap-2 font-mono">
                      {i > 0 && <span aria-hidden="true">·</span>}
                      <span>{tool}</span>
                    </span>
                  ))
                )}
              </div>
              {bots.length > 1 && (
                <p className="mt-3 text-xs text-[#707480] dark:text-[#7e8390]">
                  Tip: Type <span className="font-mono">@AgentName</span> anywhere in your prompt to route directly to another specialist.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-5" data-testid="message-list">
              {activeChat?.rolling_summary && (
                <div className="rounded-lg border border-[#e2dfd7] bg-[#efede7]/70 px-3.5 py-2.5 text-xs text-[#525560] dark:border-[#242731] dark:bg-[#17181d] dark:text-[#969aa6]">
                  <p className="font-medium text-[#32353d] dark:text-[#cdd0d9]">
                    Rolling context summary ({activeChat.compacted_count} earlier turns compacted)
                  </p>
                  <p className="mt-1 whitespace-pre-line leading-relaxed">{activeChat.rolling_summary}</p>
                </div>
              )}

              {trimmedThreadSearch && filteredMessages.length === 0 ? (
                <div className="rounded-xl border border-[#e2dfd7] bg-white px-5 py-8 text-center dark:border-[#23262f] dark:bg-[#17181d]">
                  <p className="text-sm font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                    No messages match &ldquo;{threadSearchQuery.trim()}&rdquo;
                  </p>
                  <p className="mt-1 text-xs text-[#6a6e7a] dark:text-[#848996]">
                    Try another keyword or clear the filter to view all {messages.length} messages in this thread.
                  </p>
                  <button
                    type="button"
                    onClick={() => setThreadSearchQuery('')}
                    className="mt-3 rounded-lg border border-[#d6d2c7] px-3 py-1.5 text-xs font-medium text-[#1c1d21] hover:bg-[#efede7] dark:border-[#2a2d37] dark:text-[#e4e5e9] dark:hover:bg-[#232630]"
                  >
                    Clear filter
                  </button>
                </div>
              ) : (
                filteredMessages.map((msg, msgIdx) => {
                  const prevCreatedAt = msgIdx > 0 ? filteredMessages[msgIdx - 1].created_at : undefined;
                  const showTiming = shouldShowTimingDivider(prevCreatedAt, msg.created_at);
                  const currDate = showTiming ? parseMessageTimestamp(msg.created_at) : null;

                  const timingNode =
                    showTiming && currDate ? (
                      <div className="flex items-center justify-center py-1">
                        <time
                          dateTime={currDate.toISOString()}
                          title={currDate.toLocaleString()}
                          className="text-xs font-normal tracking-tight text-[#7c808c] tabular-nums dark:text-[#848996]"
                        >
                          {formatMessageTimingLabel(currDate)}
                        </time>
                      </div>
                    ) : null;

                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="space-y-4">
                        {timingNode}
                        <div className="flex justify-end">
                          <div className="max-w-[82%] rounded-2xl rounded-br-sm bg-[#e6e3da] px-4 py-2.5 text-[14.5px] leading-relaxed text-[#1c1d21] dark:bg-[#232631] dark:text-[#eceef2]">
                            {msg.attachments.length > 0 && (
                              <div className="mb-2 flex flex-wrap gap-1.5 border-b border-black/10 pb-1.5 font-mono text-[11px] text-[#525560] dark:border-white/10 dark:text-[#a2a7b4]">
                                {msg.attachments.map((att, idx) => (
                                  <span key={`${att.name}-${idx}`}>
                                    {idx > 0 ? '· ' : ''}
                                    {att.name}
                                  </span>
                                ))}
                              </div>
                            )}
                            <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const responderBot = bots.find((b) => b.id === msg.sender_bot_id) ?? activeBot;
                  const delegations = extractDelegationsFromMessage(msg, bots, responderBot);
                  const uniquePeers: {
                    name: string;
                    bot: Bot | null;
                    isRunning: boolean;
                  }[] = [];
                  const seenPeers = new Set<string>();
                  for (const del of delegations) {
                    const key = del.peerBotName.toLowerCase();
                    if (!seenPeers.has(key)) {
                      seenPeers.add(key);
                      uniquePeers.push({
                        name: del.peerBotName,
                        bot: del.peerBot,
                        isRunning: del.status === 'running',
                      });
                    } else if (del.status === 'running') {
                      const existing = uniquePeers.find((p) => p.name.toLowerCase() === key);
                      if (existing) existing.isRunning = true;
                    }
                  }
                  const anyDelegationRunning = uniquePeers.some((p) => p.isRunning);
                  const nonDelegationTools = msg.tools_used.filter((t) => t.tool !== 'delegate_to_bot');
                  const senderDisplayName = msg.sender_bot_name || responderBot.name;
                  const senderBotId = msg.sender_bot_id ?? responderBot.id;

                  if (isCrossBotTeamTurn(msg, activeBot)) {
                    return (
                      <div key={msg.id} className="space-y-4">
                        {timingNode}

                        {uniquePeers.length > 0 && (
                          <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-2 text-xs text-[#7c808c] dark:text-[#868b98]">
                            <span>{anyDelegationRunning ? 'Messaging' : 'Messaged'}</span>
                            {uniquePeers.map((peer, idx) => {
                              const vis = getPeerAvatarVisual(peer.bot, peer.name);
                              return (
                                <span key={peer.name} className="inline-flex items-center gap-1.5">
                                  {idx > 0 && (
                                    <span className="text-[#7c808c] dark:text-[#868b98]">
                                      {idx === uniquePeers.length - 1
                                        ? uniquePeers.length === 2
                                          ? 'and'
                                          : ', and'
                                        : ','}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setInterBotModal({
                                        messageId: msg.id,
                                        senderBotId,
                                        senderBotName: senderDisplayName,
                                        activePeerName: peer.name,
                                        groupPeerNames: uniquePeers.map((p) => p.name),
                                      })
                                    }
                                    title={`View conversation between ${senderDisplayName} and ${peer.name}`}
                                    className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 font-medium text-[#4a4d57] transition-colors hover:bg-[#eae7de] hover:text-[#1c1d21] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#325dc8] dark:text-[#b4b9c6] dark:hover:bg-[#1f2129] dark:hover:text-[#eceef2]"
                                  >
                                    <ProceduralAvatar
                                      state={peer.isRunning ? 'working' : 'idle'}
                                      hue={vis.hue}
                                      seed={vis.seed}
                                      size={16}
                                      trackPointer={false}
                                      label={`${peer.name} avatar`}
                                    />
                                    <span className="max-w-[165px] truncate">{peer.name}</span>
                                  </button>
                                </span>
                              );
                            })}
                          </div>
                        )}

                        <CrossBotTeamTurnCard
                          msg={msg}
                          responderBot={responderBot}
                          bots={bots}
                          expanded={Boolean(expandedTurnIds[msg.id])}
                          loading={Boolean(turnTraceLoading[msg.id])}
                          error={turnTraceErrors[msg.id] || ''}
                          traceDetails={turnTraceCache[msg.id] ?? null}
                          onToggleExpand={() => handleToggleTeamTurn(msg)}
                          onRetryFetch={() => void fetchTurnTrace(msg, true)}
                          onOpenPeerModal={(peerName, groupPeerNames) =>
                            setInterBotModal({
                              messageId: msg.id,
                              senderBotId,
                              senderBotName: senderDisplayName,
                              activePeerName: peerName,
                              groupPeerNames,
                            })
                          }
                        />
                      </div>
                    );
                  }

                  return (
                    <div key={msg.id} className="space-y-4">
                      {timingNode}

                      {uniquePeers.length > 0 && (
                        <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-2 text-xs text-[#7c808c] dark:text-[#868b98]">
                          <span>{anyDelegationRunning ? 'Messaging' : 'Messaged'}</span>
                          {uniquePeers.map((peer, idx) => {
                            const vis = getPeerAvatarVisual(peer.bot, peer.name);
                            return (
                              <span key={peer.name} className="inline-flex items-center gap-1.5">
                                {idx > 0 && (
                                  <span className="text-[#7c808c] dark:text-[#868b98]">
                                    {idx === uniquePeers.length - 1
                                      ? uniquePeers.length === 2
                                        ? 'and'
                                        : ', and'
                                      : ','}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInterBotModal({
                                      messageId: msg.id,
                                      senderBotId,
                                      senderBotName: senderDisplayName,
                                      activePeerName: peer.name,
                                      groupPeerNames: uniquePeers.map((p) => p.name),
                                    })
                                  }
                                  title={`View conversation between ${senderDisplayName} and ${peer.name}`}
                                  className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 font-medium text-[#4a4d57] transition-colors hover:bg-[#eae7de] hover:text-[#1c1d21] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#325dc8] dark:text-[#b4b9c6] dark:hover:bg-[#1f2129] dark:hover:text-[#eceef2]"
                                >
                                  <ProceduralAvatar
                                    state={peer.isRunning ? 'working' : 'idle'}
                                    hue={vis.hue}
                                    seed={vis.seed}
                                    size={16}
                                    trackPointer={false}
                                    label={`${peer.name} avatar`}
                                  />
                                  <span className="max-w-[165px] truncate">{peer.name}</span>
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <article className="rounded-xl border border-[#e2dfd7] bg-white p-4 dark:border-[#23262f] dark:bg-[#17181d]">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <ProceduralAvatar
                              state="idle"
                              hue={responderBot.accent_hue}
                              seed={responderBot.avatar_seed}
                              size={22}
                              trackPointer={false}
                              label={`${senderDisplayName} icon`}
                            />
                            <span className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                              {senderDisplayName}
                            </span>
                          </div>
                          <CopyMessageButton text={msg.content} />
                        </div>

                        {nonDelegationTools.length > 0 && (
                          <div className="mb-3 space-y-1.5">
                            {nonDelegationTools.map((record, idx) => (
                              <ToolTraceChip key={`${record.tool}-${idx}`} record={record} />
                            ))}
                          </div>
                        )}

                        <MarkdownRenderer content={msg.content} />

                        {msg.model_trace && (
                          <div className="mt-3 flex items-center justify-between border-t border-[#ece9e1] pt-2 dark:border-[#22242c]">
                            <ModelRoutingPill
                              pillId={msg.id}
                              modelTrace={msg.model_trace}
                              bot={responderBot}
                              toolsUsed={msg.tools_used}
                              selectedTier={msg.selected_tier}
                              activeTools={msg.active_tools}
                              routedModel={msg.routed_model}
                            />
                          </div>
                        )}
                      </article>
                    </div>
                  );
                })
              )}

              {(sending || (activeTask && activeTask.status === 'running')) && (
                <article className="rounded-xl border border-[#e2dfd7] bg-white p-4 dark:border-[#23262f] dark:bg-[#17181d]">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ProceduralAvatar
                        state="working"
                        hue={activeBot.accent_hue}
                        seed={activeBot.avatar_seed}
                        size={24}
                        trackPointer={false}
                        label={`${activeBot.name} working`}
                      />
                      <span className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                        {activeTask?.bot_name || activeBot.name}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
                      {activeTask?.status === 'running' ? `Task #${activeTask.id}` : 'Tool execution'}
                    </span>
                  </div>

                  <details
                    open
                    aria-busy="true"
                    className="tool-details-running rounded-md border border-[#325dc8]/40 bg-[#f4f2ec] text-xs dark:border-[#5b8af5]/50 dark:bg-[#15171c]"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-1.5 font-mono text-[11.5px] text-[#32353d] dark:text-[#d2d5de]">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="font-semibold text-[#325dc8] dark:text-[#5b8af5]">RUN</span>
                        <span className="truncate">
                          {activeTask?.status === 'running'
                            ? activeTask.progress_note || 'Executing workflow tools...'
                            : 'Executing tools...'}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
                        {activeTask?.control_signal === 'stop' ? 'Stopping' : 'In progress'}
                      </span>
                    </summary>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words border-t border-[#dedad0] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#4a4d57] dark:border-[#22252e] dark:text-[#a2a7b4]">
                      {activeTask?.status === 'running'
                        ? `Agent: ${activeTask.bot_name || activeBot.name} · Task #${activeTask.id}\nStep: ${activeTask.progress_note || 'Working in background...'}${activeTask.goal ? `\nGoal: ${activeTask.goal.slice(0, 180)}` : ''}`
                        : `${activeBot.name} is processing tools and assembling response...`}
                    </pre>
                  </details>
                </article>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {/* Floating Pill Composer Bar */}
      <div className="shrink-0 px-4 pt-2 pb-4">
        <div className="relative mx-auto w-full max-w-[780px]">
          {mentionSuggestions.length > 0 && (
            <div
              role="listbox"
              aria-label="Mention specialist agent"
              className="absolute bottom-full left-0 mb-2 w-64 rounded-xl border border-[#dedad0] bg-white p-1.5 shadow-lg dark:border-[#2a2d37] dark:bg-[#1b1d24]"
            >
              {mentionSuggestions.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => applyMention(b.name)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[#efede7] dark:hover:bg-[#262934]"
                >
                  <ProceduralAvatar state="idle" hue={b.accent_hue} seed={b.avatar_seed} size={20} trackPointer={false} />
                  <span className="font-medium text-[#1c1d21] dark:text-[#e4e5e9]">@{b.name}</span>
                  <span className="truncate text-[#707480] dark:text-[#848996]">{b.description}</span>
                </button>
              ))}
            </div>
          )}

          {attachError && (
            <p className="mb-1.5 px-2 text-xs text-[#dc2626] dark:text-[#f87171]">{attachError}</p>
          )}

          <div className="rounded-2xl border border-[#d9d5ca] bg-white p-2 shadow-xs transition-colors focus-within:border-[#325dc8] dark:border-[#2a2d37] dark:bg-[#17181d] dark:focus-within:border-[#5b8af5]">
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5 px-2 pt-1">
                {attachments.map((att, idx) => (
                  <span
                    key={`${att.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#dedad0] bg-[#f7f6f2] px-2 py-0.5 font-mono text-[11px] text-[#32353d] dark:border-[#2b2e38] dark:bg-[#1f2129] dark:text-[#cfd3dc]"
                  >
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove attachment ${att.name}`}
                      className="text-[#707480] hover:text-[#1c1d21] dark:hover:text-[#e4e5e9]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-end gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                onChange={(e) => void handleFolderChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={!activeBot || sending}
                onClick={() => fileInputRef.current?.click()}
                title="Attach any common file (code, docs, CSV, JSON, PDF, images)"
                aria-label="Attach common file"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#626570] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#8f94a1] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
              >
                <Paperclip className="h-4 w-4" />
              </button>
              {onImportFolderToWorkspace && (
                <button
                  type="button"
                  disabled={!activeBot || !activeProject || sending}
                  onClick={() => folderInputRef.current?.click()}
                  title="Import an entire folder into the active workspace for the agent"
                  aria-label="Import folder into workspace"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#626570] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#8f94a1] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
                >
                  <FolderUp className="h-4 w-4" />
                </button>
              )}

              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!activeBot || sending}
                placeholder={
                  activeBot
                    ? `Message ${activeBot.name}${bots.length > 1 ? ' or type @AgentName...' : '...'}`
                    : 'Create an agent first to start messaging...'
                }
                aria-label="Message composer"
                className="max-h-44 min-h-[36px] flex-1 resize-none bg-transparent py-2 text-[14.5px] leading-snug text-[#1c1d21] placeholder:text-[#868a96] focus:outline-none disabled:opacity-50 dark:text-[#e4e5e9] dark:placeholder:text-[#686d7a]"
              />

              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!activeBot || sending || !draft.trim()}
                aria-label="Send message"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#325dc8] text-white transition-colors hover:bg-[#284ead] disabled:opacity-40 dark:bg-[#4f80e8] dark:hover:bg-[#3f71dc]"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {modelDragOver && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-black/55 p-6"
        >
          <div className="max-w-md rounded-xl border-2 border-dashed border-[#4f80e8] bg-[#f7f6f2] px-8 py-6 text-center shadow-lg dark:bg-[#17181d]">
            <p className="font-display text-base font-semibold">Drop local model to connect &amp; chat</p>
            <p className="mt-1 font-mono text-xs text-[#325dc8] dark:text-[#6b9bff]">
              .gguf · .ggml · .bin · .safetensors · .onnx · Modelfile
            </p>
            <p className="mt-1.5 text-xs text-[#626570] dark:text-[#8f94a1]">
              {activeBot ? `Connects and assigns straight to ${activeBot.name}` : 'Registers as a ready local model route'}
            </p>
          </div>
        </div>
      )}
      {interBotModal && (
        <InterBotConversationModal
          modal={interBotModal}
          messages={messages}
          bots={bots}
          activeBot={activeBot}
          onSelectPeer={(peerName) =>
            setInterBotModal((prev) => (prev ? { ...prev, activePeerName: peerName } : null))
          }
          onClose={() => setInterBotModal(null)}
        />
      )}
    </main>
  );
}
