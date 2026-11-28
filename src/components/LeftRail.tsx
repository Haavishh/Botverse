import { useState, type FormEvent } from 'react';
import {
  Clock,
  Folder,
  FolderPlus,
  Moon,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  SquarePen,
  Sun,
  X,
} from 'lucide-react';
import type { AvatarState, Bot, BotStatusState, Project } from '../types/botverse';
import { ProceduralAvatar } from './ProceduralAvatar';

export type SettingsTab = 'connections' | 'agents' | 'routines' | 'skills' | 'memory' | 'general';

interface LeftRailProps {
  bots: Bot[];
  activeBotId: number | null;
  botStates: Record<number, BotStatusState>;
  projects: Project[];
  activeProjectId: number | null;
  theme: 'dark' | 'light';
  onSelectBot: (botId: number) => void;
  onNewChat: () => void;
  onOpenCreateBot: () => void;
  onSelectProject: (projectId: number) => void;
  onCreateProject: (name: string) => Promise<void>;
  onToggleTheme: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export function LeftRail({
  bots,
  activeBotId,
  botStates,
  projects,
  activeProjectId,
  theme,
  onSelectBot,
  onNewChat,
  onOpenCreateBot,
  onSelectProject,
  onCreateProject,
  onToggleTheme,
  onOpenSettings,
  mobileOpen = false,
  onCloseMobile,
}: LeftRailProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  const filteredBots = bots.filter((bot) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      bot.name.toLowerCase().includes(q) ||
      bot.description.toLowerCase().includes(q) ||
      (bot.last_message_preview ?? '').toLowerCase().includes(q)
    );
  });

  const handleFolderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = folderName.trim();
    if (!trimmed) {
      setFolderError('Enter a folder name.');
      return;
    }
    setCreatingFolder(true);
    setFolderError('');
    try {
      await onCreateProject(trimmed);
      setFolderName('');
      setAddingFolder(false);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Could not create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const railContent = (
    <aside
      aria-label="Workspace navigation"
      className="flex h-full w-[264px] shrink-0 flex-col border-r border-[#e2dfd7] bg-[#efede7] text-[#1c1d21] dark:border-[#22242c] dark:bg-[#17181d] dark:text-[#e4e5e9]"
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
            title="New conversation (Ctrl+K)"
            aria-label="New conversation"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[#525560] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#969aa6] dark:hover:bg-[#23252e] dark:hover:text-[#e4e5e9]"
          >
            <SquarePen className="h-3.5 w-3.5" />
            <span className="font-mono text-[11px] opacity-75">Ctrl+K</span>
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

      {/* Instant Agent Search Filter */}
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#777b87]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter agents..."
            aria-label="Filter agents"
            className="h-9 w-full rounded-lg border border-[#dedad0] bg-[#f7f6f2] pr-3 pl-8 text-[13px] text-[#1c1d21] placeholder:text-[#868a96] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9] dark:placeholder:text-[#686d7a] dark:focus:border-[#5b8af5]"
          />
        </div>
      </div>

      {/* Agent Roster */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-1">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-xs font-medium text-[#626570] dark:text-[#898e9b]">Agents</span>
          <button
            type="button"
            onClick={onOpenCreateBot}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#325dc8] transition-colors hover:bg-[#e4e1d8] whitespace-nowrap shrink-0 dark:text-[#7da4f8] dark:hover:bg-[#232630]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Bot</span>
          </button>
        </div>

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
          <p className="px-2 py-3 text-xs text-[#626570] dark:text-[#7f8491]">No agents match "{searchQuery}".</p>
        ) : (
          <ul className="space-y-0.5" role="list" aria-label="Agent roster">
            {filteredBots.map((bot) => {
              const isSelected = bot.id === activeBotId;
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
                <li key={bot.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectBot(bot.id);
                      onCloseMobile?.();
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#e3e0d6] text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                        : 'text-[#393c45] hover:bg-[#e8e5dc] dark:text-[#c7cad3] dark:hover:bg-[#1d1f27]'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <ProceduralAvatar
                        state={avatarAnimState}
                        hue={bot.accent_hue}
                        seed={bot.avatar_seed}
                        size={30}
                        trackPointer={isSelected}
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
            <form onSubmit={handleFolderSubmit} className="mb-2 space-y-1.5 rounded-lg bg-[#f7f6f2] p-2 dark:bg-[#121316]">
              <input
                type="text"
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                placeholder="Project folder name"
                aria-label="New workspace folder name"
                autoFocus
                className="h-8 w-full rounded border border-[#d6d2c7] bg-white px-2 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9] dark:focus:border-[#5b8af5]"
              />
              {folderError && <p className="text-[11px] text-[#dc2626] dark:text-[#f87171]">{folderError}</p>}
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAddingFolder(false);
                    setFolderError('');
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
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    onClick={() => onSelectProject(project.id)}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors ${
                      active
                        ? 'bg-[#e3e0d6] font-medium text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                        : 'text-[#525560] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#1d1f27]'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <span className="truncate">{project.name}</span>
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
          <div className="mt-1 flex items-center gap-1 border-t border-[#e2dfd7] pt-1.5 dark:border-[#22242c]">
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-[#4a4d57] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5 shrink-0" /> : <Moon className="h-3.5 w-3.5 shrink-0" />}
              <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSettings('connections')}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#4a4d57] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] whitespace-nowrap dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
            >
              <Settings className="h-3.5 w-3.5 shrink-0" />
              <span>Settings</span>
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
