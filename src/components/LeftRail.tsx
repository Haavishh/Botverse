import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import {
  Check,
  Clock,
  Folder,
  FolderPlus,
  KeyRound,
  Layers,
  MapPin,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import type { AvatarState, Bot, BotStatusState, Project } from '../types/botverse';
import { ProceduralAvatar } from './ProceduralAvatar';

export type SettingsTab = 'connections' | 'agents' | 'routines' | 'skills' | 'memory' | 'general';
type AgentRoleFilter = 'all' | 'working' | 'leader' | 'specialist';

export interface ProjectLocationPreset {
  id: string;
  label: string;
  path: string;
  exists: boolean;
}

interface LeftRailProps {
  bots: Bot[];
  activeBotId: number | null;
  botStates: Record<number, BotStatusState>;
  projects: Project[];
  activeProjectId: number | null;
  locationPresets: ProjectLocationPreset[];
  theme: 'dark' | 'light';
  onSelectBot: (botId: number) => void;
  onNewChat: () => void;
  onOpenCreateBot: () => void;
  onRequestDeleteBot: (bot: Bot) => void;
  onSelectProject: (projectId: number) => void;
  onCreateProject: (name: string, customPath?: string) => Promise<void>;
  onOpenProjectLocation: (project: Project) => void;
  onDropFolderOnProject: (project: Project, droppedPath: string) => void;
  onRequestDeleteProject: (project: Project) => void;
  onToggleTheme: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  bulkMode: boolean;
  selectedBulkBotIds: number[];
  onToggleBulkMode: () => void;
  onToggleBulkBot: (botId: number) => void;
  onSelectAllBulkBots: () => void;
  onClearBulkBots: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

function extractDroppedFolderPath(e: DragEvent): string {
  const dt = e.dataTransfer;
  if (!dt) return '';
  const files = dt.files;
  if (files && files.length > 0) {
    const first = files[0] as File & { path?: string };
    if (first?.path) return first.path;
  }
  const uri = dt.getData('text/uri-list') || dt.getData('text/plain') || '';
  const firstLine = uri
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'));
  return firstLine || '';
}

export function LeftRail({
  bots,
  activeBotId,
  botStates,
  projects,
  activeProjectId,
  locationPresets,
  theme,
  onSelectBot,
  onNewChat,
  onOpenCreateBot,
  onRequestDeleteBot,
  onSelectProject,
  onCreateProject,
  onOpenProjectLocation,
  onDropFolderOnProject,
  onRequestDeleteProject,
  onToggleTheme,
  onOpenSettings,
  bulkMode,
  selectedBulkBotIds,
  onToggleBulkMode,
  onToggleBulkBot,
  onSelectAllBulkBots,
  onClearBulkBots,
  mobileOpen = false,
  onCloseMobile,
}: LeftRailProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<AgentRoleFilter>('all');
  const [searchPanelOpen, setSearchPanelOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [addingFolder, setAddingFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderCustomPath, setFolderCustomPath] = useState('');
  const [folderDropActive, setFolderDropActive] = useState(false);
  const [dragProjectId, setDragProjectId] = useState<number | null>(null);
  const [folderError, setFolderError] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  const filteredBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    return bots.filter((bot) => {
      const liveState: BotStatusState = botStates[bot.id] ?? 'idle';
      const tier = String(bot.role_tier ?? 'specialist').toLowerCase();
      if (roleFilter === 'working' && liveState !== 'working') return false;
      if (roleFilter === 'leader' && tier !== 'leader' && tier !== 'subleader') return false;
      if (roleFilter === 'specialist' && tier !== 'specialist' && tier !== 'teammate') return false;
      if (tokens.length === 0) return true;
      const haystack = [
        bot.name,
        bot.description,
        bot.system_prompt ?? '',
        bot.last_message_preview ?? '',
        bot.role_tier ?? '',
        bot.team_label ?? '',
        Array.isArray(bot.tools) ? bot.tools.join(' ') : '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [bots, botStates, roleFilter, searchQuery]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [searchQuery, roleFilter]);

  const hasActiveSearch = Boolean(searchQuery.trim()) || roleFilter !== 'all';
  const showSearchPanel = searchPanelOpen || hasActiveSearch;

  const handleSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSearchPanelOpen(true);
      if (filteredBots.length > 0) {
        setHighlightIdx((prev) => (prev + 1) % filteredBots.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSearchPanelOpen(true);
      if (filteredBots.length > 0) {
        setHighlightIdx((prev) => (prev - 1 + filteredBots.length) % filteredBots.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredBots[highlightIdx] ?? filteredBots[0];
      if (target) {
        if (bulkMode) {
          onToggleBulkBot(target.id);
        } else {
          onSelectBot(target.id);
          onCloseMobile?.();
        }
        setSearchPanelOpen(false);
        searchInputRef.current?.blur();
      } else if (searchQuery.trim()) {
        setSearchPanelOpen(false);
        onOpenCreateBot();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSearchQuery('');
      setRoleFilter('all');
      setSearchPanelOpen(false);
      searchInputRef.current?.blur();
    }
  };

  const handleFolderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = folderName.trim();
    if (!trimmed) {
      setFolderError('Enter a project name.');
      return;
    }
    setCreatingFolder(true);
    setFolderError('');
    try {
      await onCreateProject(trimmed, folderCustomPath.trim() || undefined);
      setFolderName('');
      setFolderCustomPath('');
      setAddingFolder(false);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Could not create project folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const railContent = (
    <aside
      aria-label="Workspace navigation"
      className="bv-rail-bg flex h-full w-[264px] shrink-0 flex-col border-r border-[#e2dfd7] bg-[#efede7] text-[#1c1d21] dark:border-[#22242c] dark:bg-[#17181d] dark:text-[#e4e5e9]"
    >
      {/* Top Brand & Quick New Chat */}
      <div className="flex h-14 items-center justify-between border-b border-[#e2dfd7] px-4 dark:border-[#22242c]">
        <span className="font-display text-[15px] font-semibold tracking-tight whitespace-nowrap shrink-0">
          Botverse
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onNewChat}
            disabled={!activeBotId}
            title="New conversation (Ctrl+N)"
            aria-label="New conversation"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[#525560] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#969aa6] dark:hover:bg-[#23252e] dark:hover:text-[#e4e5e9]"
          >
            <SquarePen className="h-3.5 w-3.5" />
            <span className="font-mono text-[11px] opacity-75">New</span>
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#525560] hover:bg-[#e4e1d8] md:hidden dark:text-[#969aa6] dark:hover:bg-[#23252e]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Interactive Search Agents Panel */}
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#777b87]"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            id="left-rail-agent-search"
            type="text"
            value={searchQuery}
            onFocus={() => setSearchPanelOpen(true)}
            onBlur={() => {
              window.setTimeout(() => setSearchPanelOpen(false), 160);
            }}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchPanelOpen(true);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search agents..."
            aria-label="Search agents"
            autoComplete="off"
            className="h-9 w-full rounded-lg border border-[#dedad0] bg-[#f7f6f2] pr-14 pl-8 text-[13px] text-[#1c1d21] placeholder:text-[#868a96] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9] dark:placeholder:text-[#686d7a] dark:focus:border-[#5b8af5]"
          />
          {hasActiveSearch ? (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setSearchQuery('');
                setRoleFilter('all');
                searchInputRef.current?.focus();
              }}
              title="Clear agent search (Esc)"
              aria-label="Clear agent search"
              className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-[#626570] hover:bg-[#e4e1d8] hover:text-[#1c1d21] dark:text-[#898e9b] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-[#dcd8ce] bg-[#efede7] px-1.5 py-0.5 font-mono text-[10px] text-[#6e727f] dark:border-[#2a2d37] dark:bg-[#1a1c23] dark:text-[#898e9b]">
              Ctrl+K
            </kbd>
          )}
        </div>

        {showSearchPanel && (
          <div
            role="region"
            aria-label="Search agents panel"
            className="mt-1.5 overflow-hidden rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] shadow-sm dark:border-[#272a33] dark:bg-[#121316]"
          >
            <div className="flex flex-wrap items-center gap-1 border-b border-[#e5e2d9] px-2 py-1.5 dark:border-[#20232b]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'working', label: 'Working' },
                  { id: 'leader', label: 'Leaders' },
                  { id: 'specialist', label: 'Specialists' },
                ] as { id: AgentRoleFilter; label: string }[]
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setRoleFilter(chip.id);
                    setSearchPanelOpen(true);
                  }}
                  className={`rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                    roleFilter === chip.id
                      ? 'border-[#325dc8] bg-[#325dc8] text-white dark:border-[#5b8af5] dark:bg-[#4f80e8]'
                      : 'border-[#dcd8ce] bg-[#efede7] text-[#525560] hover:text-[#1c1d21] dark:border-[#272a33] dark:bg-[#181a20] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="max-h-48 overflow-y-auto p-1">
              {filteredBots.length === 0 ? (
                <div className="px-2.5 py-3 text-center">
                  <p className="text-xs font-medium text-[#32353d] dark:text-[#cdd0d9]">
                    {searchQuery.trim()
                      ? `No agents match "${searchQuery.trim()}"`
                      : 'No agents match the active filter'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#878c99]">
                    Create a new specialist agent right away.
                  </p>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setSearchPanelOpen(false);
                      onOpenCreateBot();
                    }}
                    className="mt-2 inline-flex items-center gap-1 rounded-md bg-[#325dc8] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                  >
                    <Plus className="h-3 w-3" />
                    <span>
                      {searchQuery.trim()
                        ? `Create "${searchQuery.trim().slice(0, 22)}"`
                        : 'Create New Agent'}
                    </span>
                  </button>
                </div>
              ) : (
                filteredBots.map((bot, idx) => {
                  const liveState: BotStatusState = botStates[bot.id] ?? 'idle';
                  const isHighlighted = idx === highlightIdx;
                  const roleBadge = bot.role_tier
                    ? `${bot.role_tier}${bot.team_label ? ` · ${bot.team_label}` : ''}`
                    : 'Specialist';
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (bulkMode) {
                          onToggleBulkBot(bot.id);
                        } else {
                          onSelectBot(bot.id);
                          onCloseMobile?.();
                        }
                        setSearchPanelOpen(false);
                        searchInputRef.current?.blur();
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                        isHighlighted
                          ? 'bg-[#e3e0d6] text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                          : 'text-[#393c45] hover:bg-[#e8e5dc] dark:text-[#c7cad3] dark:hover:bg-[#1d1f27]'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          liveState === 'working'
                            ? 'bg-[#3b82f6]'
                            : liveState === 'error'
                              ? 'bg-[#ef4444]'
                              : 'bg-[#22c55e]'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-semibold">{bot.name}</span>
                          <span className="shrink-0 rounded bg-[#efede7] px-1.5 py-0.5 font-mono text-[9.5px] text-[#525560] dark:bg-[#1a1c23] dark:text-[#969aa6]">
                            {roleBadge}
                          </span>
                        </div>
                        <p className="truncate text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                          {bot.description || bot.last_message_preview || 'Ready for instructions'}
                        </p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Agent Roster */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-1">
        <div className="mb-1.5 flex items-center justify-between gap-1 px-1">
          <span className="text-xs font-medium text-[#626570] dark:text-[#898e9b]">Agents</span>
          <div className="flex items-center gap-1">
            {bots.length > 0 && (
              <button
                type="button"
                onClick={onToggleBulkMode}
                aria-pressed={bulkMode}
                title="Route one prompt to multiple agents simultaneously"
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  bulkMode
                    ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8] dark:text-white'
                    : 'text-[#525560] hover:bg-[#e4e1d8] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Bulk</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenCreateBot}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#325dc8] transition-colors hover:bg-[#e4e1d8] whitespace-nowrap shrink-0 dark:text-[#7da4f8] dark:hover:bg-[#232630]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Bot</span>
            </button>
          </div>
        </div>

        {bulkMode && bots.length > 0 && (
          <div className="mb-2 flex items-center justify-between rounded-md border border-[#dcd8ce] bg-[#f7f6f2] px-2.5 py-1.5 text-[11px] dark:border-[#272a33] dark:bg-[#121316]">
            <span className="font-mono tabular-nums text-[#565a66] dark:text-[#969aa6]">
              {selectedBulkBotIds.length} of {bots.length} selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSelectAllBulkBots}
                className="font-medium text-[#325dc8] hover:underline dark:text-[#7da4f8]"
              >
                All
              </button>
              <button
                type="button"
                onClick={onClearBulkBots}
                className="font-medium text-[#626570] hover:text-[#1c1d21] dark:text-[#898e9b] dark:hover:text-[#e4e5e9]"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {bots.length === 0 ? (
          <div className="my-2 rounded-lg border border-dashed border-[#d6d2c7] px-3 py-4 text-left dark:border-[#2a2d37]">
            <p className="text-xs font-medium text-[#32353d] dark:text-[#cdd0d9]">Blank-slate roster</p>
            <p className="mt-1 text-xs leading-relaxed text-[#626570] dark:text-[#878c99]">
              No starter bots are preloaded. Define your first specialist agent from scratch.
            </p>
            <button
              type="button"
              onClick={onOpenCreateBot}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#325dc8] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#284ead] dark:bg-[#4f80e8] dark:hover:bg-[#3f71dc]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Agent</span>
            </button>
          </div>
        ) : filteredBots.length === 0 ? (
          <p className="px-2 py-3 text-xs text-[#626570] dark:text-[#7f8491]">
            No agents match "{searchQuery || roleFilter}".
          </p>
        ) : (
          <ul className="space-y-0.5" role="list" aria-label="Agent roster">
            {filteredBots.map((bot) => {
              const isSelected = bulkMode ? selectedBulkBotIds.includes(bot.id) : bot.id === activeBotId;
              const liveState: BotStatusState = botStates[bot.id] ?? 'idle';
              const avatarAnimState: AvatarState = liveState === 'error' ? 'idle' : liveState;
              const statusLabel =
                liveState === 'working'
                  ? 'Working'
                  : liveState === 'waiting'
                    ? 'Waiting'
                    : liveState === 'error'
                      ? 'Error'
                      : 'Idle';
              const dotColorClass =
                liveState === 'working'
                  ? 'bg-[#3b82f6]'
                  : liveState === 'waiting'
                    ? 'bg-[#f59e0b]'
                    : liveState === 'error'
                      ? 'bg-[#ef4444]'
                      : 'bg-[#22c55e]';

              return (
                <li key={bot.id} className="group relative flex items-center gap-0.5">
                  <button
                    type="button"
                    role={bulkMode ? 'checkbox' : undefined}
                    aria-checked={bulkMode ? isSelected : undefined}
                    onClick={() => {
                      if (bulkMode) {
                        onToggleBulkBot(bot.id);
                      } else {
                        onSelectBot(bot.id);
                        onCloseMobile?.();
                      }
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#e3e0d6] text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                        : 'text-[#393c45] hover:bg-[#e8e5dc] dark:text-[#c7cad3] dark:hover:bg-[#1d1f27]'
                    }`}
                  >
                    {bulkMode && (
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          isSelected
                            ? 'border-[#325dc8] bg-[#325dc8] text-white dark:border-[#5b8af5] dark:bg-[#4f80e8]'
                            : 'border-[#c5c0b5] bg-white dark:border-[#393d4a] dark:bg-[#121316]'
                        }`}
                      >
                        {isSelected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                      </span>
                    )}
                    <div className="relative shrink-0">
                      <ProceduralAvatar
                        state={avatarAnimState}
                        hue={bot.accent_hue}
                        seed={bot.avatar_seed}
                        size={30}
                        trackPointer={!bulkMode && isSelected}
                        label={`${bot.name} avatar`}
                      />
                      <span
                        data-status={liveState}
                        title={`Status: ${statusLabel}`}
                        aria-hidden="true"
                        className={`pointer-events-none absolute -right-0.5 -bottom-0.5 flex h-2.5 w-2.5 items-center justify-center rounded-full ring-2 ${
                          isSelected
                            ? 'ring-[#e3e0d6] dark:ring-[#232630]'
                            : 'ring-[#efede7] dark:ring-[#17181d]'
                        } ${dotColorClass}`}
                      >
                        {liveState === 'working' && (
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#3b82f6] opacity-75" />
                        )}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13.5px] font-medium">{bot.name}</span>
                        <span
                          className={`shrink-0 text-[11px] ${
                            liveState === 'working'
                              ? 'text-[#325dc8] dark:text-[#7da4f8]'
                              : liveState === 'error'
                                ? 'text-[#dc2626] dark:text-[#f87171]'
                                : 'text-[#737784] dark:text-[#7a7f8d]'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      <p className="truncate text-xs text-[#6a6e7a] dark:text-[#848996]">
                        {bot.last_message_preview || bot.description || 'Ready for instructions'}
                      </p>
                    </div>
                  </button>
                  {!bulkMode && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRequestDeleteBot(bot);
                      }}
                      title={`Permanently delete ${bot.name}`}
                      aria-label={`Delete bot ${bot.name}`}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#777b87] opacity-0 transition-opacity hover:bg-[#fee2e2] hover:text-[#dc2626] focus:opacity-100 group-hover:opacity-100 dark:hover:bg-[#3b1c1f] dark:hover:text-[#f87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* Workspace Projects (Isolated Directories) */}
        <div className="mt-5 border-t border-[#e2dfd7] pt-3 dark:border-[#22242c]">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-xs font-medium text-[#626570] dark:text-[#898e9b]">Workspaces</span>
            <button
              type="button"
              onClick={() => {
                setAddingFolder((v) => !v);
                setFolderError('');
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#525560] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] whitespace-nowrap shrink-0 dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>Folder</span>
            </button>
          </div>

          {addingFolder && (
            <form
              onSubmit={handleFolderSubmit}
              className="mb-2 space-y-2 rounded-lg border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#272a33] dark:bg-[#121316]"
            >
              <input
                type="text"
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                placeholder="Project name (gets its own folder)"
                aria-label="New workspace project name"
                autoFocus
                className="h-8 w-full rounded border border-[#d6d2c7] bg-white px-2 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9] dark:focus:border-[#5b8af5]"
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setFolderDropActive(true);
                }}
                onDragLeave={() => setFolderDropActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setFolderDropActive(false);
                  const dropped = extractDroppedFolderPath(e);
                  if (dropped) setFolderCustomPath(dropped);
                }}
                className={`rounded border border-dashed p-1.5 transition-colors ${
                  folderDropActive
                    ? 'border-[#325dc8] bg-[#325dc8]/10 dark:border-[#5b8af5]'
                    : 'border-[#d6d2c7] dark:border-[#2a2d37]'
                }`}
              >
                <p className="mb-1 text-[10.5px] text-[#626570] dark:text-[#898e9b]">
                  Folder location (optional — drop or paste any path)
                </p>
                <input
                  type="text"
                  value={folderCustomPath}
                  onChange={(e) => setFolderCustomPath(e.target.value)}
                  placeholder="Default workspaces folder"
                  aria-label="Custom folder location path"
                  className="h-7 w-full rounded border border-[#d6d2c7] bg-white px-2 font-mono text-[11px] text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9]"
                />
                {locationPresets.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {locationPresets.slice(0, 4).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setFolderCustomPath(preset.id === 'default' ? '' : preset.path)}
                        className="rounded border border-[#d6d2c7] px-1.5 py-0.5 text-[10px] text-[#525560] hover:bg-[#e8e5dc] dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {folderError && <p className="text-[11px] text-[#dc2626] dark:text-[#f87171]">{folderError}</p>}
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAddingFolder(false);
                    setFolderError('');
                    setFolderCustomPath('');
                  }}
                  className="rounded px-2 py-1 text-xs text-[#626570] hover:bg-[#e4e1d8] dark:text-[#8f94a1] dark:hover:bg-[#232630]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingFolder}
                  className="rounded bg-[#325dc8] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#284ead] disabled:opacity-50 dark:bg-[#4f80e8]"
                >
                  {creatingFolder ? 'Creating...' : 'Create'}
                </button>
              </div>
            </form>
          )}

          <ul className="space-y-0.5" role="list" aria-label="Project workspaces">
            {projects.map((project) => {
              const active = project.id === activeProjectId;
              const isDropTarget = dragProjectId === project.id;
              return (
                <li
                  key={project.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragProjectId(project.id);
                  }}
                  onDragLeave={() => {
                    if (dragProjectId === project.id) setDragProjectId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragProjectId(null);
                    const dropped = extractDroppedFolderPath(e);
                    if (dropped) onDropFolderOnProject(project, dropped);
                  }}
                  className={`group flex items-center gap-0.5 rounded-md transition-colors ${
                    isDropTarget ? 'ring-1 ring-[#325dc8] dark:ring-[#5b8af5]' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectProject(project.id)}
                    title={project.workspace_path}
                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors ${
                      active
                        ? 'bg-[#e3e0d6] font-medium text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                        : 'text-[#525560] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#1d1f27]'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <span className="truncate">{project.name}</span>
                    {project.folder_exists === false && (
                      <span
                        title="Project folder not found at tracked location — click Location to relink"
                        className="ml-auto shrink-0 font-mono text-[10px] text-[#d97706]"
                      >
                        Missing
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenProjectLocation(project);
                    }}
                    title={`Folder location: ${project.workspace_path}`}
                    aria-label={`Manage folder location for ${project.name}`}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#777b87] opacity-0 transition-opacity hover:bg-[#e4e1d8] hover:text-[#1c1d21] focus:opacity-100 group-hover:opacity-100 dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
                  >
                    <MapPin className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRequestDeleteProject(project);
                    }}
                    title={`Permanently delete project "${project.name}" and its entire folder`}
                    aria-label={`Delete project ${project.name}`}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#777b87] opacity-0 transition-opacity hover:bg-[#fee2e2] hover:text-[#dc2626] focus:opacity-100 group-hover:opacity-100 dark:hover:bg-[#3b1c1f] dark:hover:text-[#f87171]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {/* Footer Quick Links */}
      <div className="border-t border-[#e2dfd7] px-3 py-2 dark:border-[#22242c]">
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => onOpenSettings('routines')}
            className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-xs font-medium text-[#4a4d57] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>Automations</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenSettings('skills')}
            className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-xs font-medium text-[#4a4d57] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>Skills &amp; Memory</span>
          </button>
          <div className="mt-1 flex items-center justify-between gap-1.5 border-t border-[#e2dfd7] pt-1.5 dark:border-[#22242c]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenSettings('general')}
                title="Botverse — General & Appearance"
                aria-label="Botverse — General & Appearance"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#d6d2c7] bg-gradient-to-br from-white to-[#eae6dc] text-[#1c1d21] shadow-xs transition-colors hover:border-[#325dc8]/60 hover:text-[#325dc8] dark:border-[#2b2f3c] dark:from-[#1f222c] dark:to-[#15171d] dark:text-[#e4e5e9] dark:hover:border-[#5b8af5]/60 dark:hover:text-[#7da4f8]"
              >
                <span
                  aria-hidden="true"
                  className="text-[17px] leading-none font-semibold italic select-none"
                  style={{ fontFamily: '"Newsreader", Georgia, "Times New Roman", serif' }}
                >
                  B
                </span>
              </button>
              <button
                type="button"
                onClick={() => onOpenSettings('connections')}
                title="API Keys & Model Routes"
                aria-label="API Keys & Model Routes"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[#4a4d57] transition-colors hover:border-[#d6d2c7] hover:bg-[#e4e1d8] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:border-[#2b2f3c] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
              >
                <KeyRound className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => onOpenSettings('general')}
              title="Settings"
              aria-label="Settings"
              data-theme-mode={theme}
              data-toggle-available={Boolean(onToggleTheme)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#4a4d57] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden h-full md:flex">{railContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="h-full shadow-xl">{railContent}</div>
          <button
            type="button"
            aria-label="Close sidebar overlay"
            onClick={onCloseMobile}
            className="flex-1 bg-black/45"
          />
        </div>
      )}
    </>
  );
}
