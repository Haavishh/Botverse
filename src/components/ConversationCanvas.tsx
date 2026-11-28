import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Mail,
  Menu,
  PanelRight,
  Paperclip,
  Plus,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AvatarState,
  Bot,
  ChatMessage,
  ChatThread,
  MessageAttachment,
  Project,
  ProviderProfile,
  ToolExecutionRecord,
} from '../types/botverse';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ProceduralAvatar } from './ProceduralAvatar';
import type { SettingsTab } from './LeftRail';

interface ConversationCanvasProps {
  bots: Bot[];
  activeBot: Bot | null;
  activeBotState: AvatarState;
  activeProject: Project | null;
  activeProvider: ProviderProfile | null;
  activeChat: ChatThread | null;
  threads: ChatThread[];
  messages: ChatMessage[];
  sending: boolean;
  errorMessage: string;
  userEmail: string;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenMobileRail: () => void;
  onOpenCreateBot: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSelectThread: (chatId: number) => void;
  onSendMessage: (prompt: string, attachments: MessageAttachment[]) => Promise<void>;
  onDismissError: () => void;
}

function ToolTraceChip({ record }: { record: ToolExecutionRecord }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-md border border-[#dedad0] bg-[#f4f2ec] text-xs dark:border-[#262933] dark:bg-[#15171c]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[#eae7de] dark:hover:bg-[#1d2028]"
      >
        <span className="flex items-center gap-1.5 font-mono text-[11.5px] text-[#32353d] dark:text-[#d2d5de]">
          {record.status === 'ok' ? (
            <Check className="h-3.5 w-3.5 text-[#16a34a]" />
          ) : (
            <Wrench className="h-3.5 w-3.5 text-[#dc2626]" />
          )}
          <span>{record.tool}</span>
        </span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
          <span>{record.duration_ms}ms</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
      </button>
      {expanded && (
        <div className="border-t border-[#dedad0] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#4a4d57] dark:border-[#22252e] dark:text-[#a2a7b4]">
          <p className="mb-1 text-[#707480] dark:text-[#7c818e]">Args: {JSON.stringify(record.args)}</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{record.result}</pre>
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

export function ConversationCanvas({
  bots,
  activeBot,
  activeBotState,
  activeProject,
  activeProvider,
  activeChat,
  threads,
  messages,
  sending,
  errorMessage,
  userEmail,
  inspectorOpen,
  onToggleInspector,
  onOpenMobileRail,
  onOpenCreateBot,
  onOpenSettings,
  onSelectThread,
  onSendMessage,
  onDismissError,
}: ConversationCanvasProps) {
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [attachError, setAttachError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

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
    for (const file of files.slice(0, 4)) {
      if (file.size > 3 * 1024 * 1024) {
        setAttachError(`"${file.name}" exceeds the 3 MB attachment limit.`);
        continue;
      }
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        next.push({
          name: file.name,
          mimeType: 'application/pdf',
          size: file.size,
          base64Data: btoa(binary),
        });
      } else {
        const text = await file.text();
        next.push({
          name: file.name,
          mimeType: file.type || 'text/plain',
          size: file.size,
          textContent: text.slice(0, 40_000),
        });
      }
    }
    setAttachments((prev) => [...prev, ...next].slice(0, 4));
    e.target.value = '';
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

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-[#f7f6f2] text-[#1c1d21] dark:bg-[#121316] dark:text-[#e4e5e9]">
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
                  <button
                    type="button"
                    onClick={() => onOpenSettings('connections')}
                    className="truncate text-left transition-colors hover:text-[#1c1d21] dark:hover:text-[#e4e5e9]"
                  >
                    {activeProvider ? `${activeProvider.label}` : 'Auto-Route Connection'}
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

              {messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end">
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
                  );
                }

                const responderBot = bots.find((b) => b.id === msg.sender_bot_id) ?? activeBot;

                return (
                  <article
                    key={msg.id}
                    className="rounded-xl border border-[#e2dfd7] bg-white p-4 dark:border-[#23262f] dark:bg-[#17181d]"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ProceduralAvatar
                          state="idle"
                          hue={responderBot.accent_hue}
                          seed={responderBot.avatar_seed}
                          size={22}
                          trackPointer={false}
                          label={`${msg.sender_bot_name || responderBot.name} icon`}
                        />
                        <span className="text-xs font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                          {msg.sender_bot_name || responderBot.name}
                        </span>
                      </div>
                      <CopyMessageButton text={msg.content} />
                    </div>

                    {msg.tools_used.length > 0 && (
                      <div className="mb-3 space-y-1.5">
                        {msg.tools_used.map((record, idx) => (
                          <ToolTraceChip key={`${record.tool}-${idx}`} record={record} />
                        ))}
                      </div>
                    )}

                    <MarkdownRenderer content={msg.content} />

                    {msg.model_trace && (
                      <div className="mt-3 flex items-center justify-between border-t border-[#ece9e1] pt-2 font-mono text-[11px] tabular-nums text-[#777b87] dark:border-[#22242c] dark:text-[#787d8a]">
                        <span className="truncate">{msg.model_trace}</span>
                      </div>
                    )}
                  </article>
                );
              })}

              {sending && (
                <div className="flex items-center gap-3 rounded-xl border border-[#e2dfd7] bg-white p-4 dark:border-[#23262f] dark:bg-[#17181d]">
                  <ProceduralAvatar
                    state="working"
                    hue={activeBot.accent_hue}
                    seed={activeBot.avatar_seed}
                    size={28}
                    trackPointer={false}
                    label={`${activeBot.name} working`}
                  />
                  <span className="text-xs text-[#626570] dark:text-[#969aa6]">
                    {activeBot.name} is processing tools and assembling response...
                  </span>
                </div>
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

            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".txt,.md,.json,.csv,.py,.ts,.tsx,.js,.jsx,.html,.css,.sql,.yaml,.yml,.pdf"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={!activeBot || sending}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Attach document or code file"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#626570] transition-colors hover:bg-[#efede7] hover:text-[#1c1d21] disabled:opacity-40 dark:text-[#8f94a1] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
              >
                <Paperclip className="h-4 w-4" />
              </button>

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
    </main>
  );
}
