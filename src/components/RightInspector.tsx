import { useEffect, useState } from 'react';
import {
  Database,
  Download,
  FileText,
  Folder,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { botverseApi } from '../lib/api';
import type { AppSettings, Project, ScheduledJob, WorkspaceFileEntry } from '../types/botverse';
import type { SettingsTab } from './LeftRail';

interface RightInspectorProps {
  open: boolean;
  onClose: () => void;
  activeProject: Project | null;
  settings: AppSettings;
  memoryCount: number;
  jobs: ScheduledJob[];
  refreshToken: number;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onOpenSettings: (tab: SettingsTab) => void;
  onRunJob: (jobId: number) => Promise<void>;
}

export function RightInspector({
  open,
  onClose,
  activeProject,
  settings,
  memoryCount,
  jobs,
  refreshToken,
  onUpdateSettings,
  onOpenSettings,
  onRunJob,
}: RightInspectorProps) {
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<{ path: string; content: string } | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [backupState, setBackupState] = useState<{ filename: string; bytes: number; downloadUrl: string } | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [runningJobId, setRunningJobId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState('');

  const loadFiles = async () => {
    if (!activeProject) return;
    setLoadingFiles(true);
    try {
      const res = await botverseApi.listProjectFiles(activeProject.id);
      setFiles(res.files);
    } catch {
      setFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    if (open && activeProject) {
      void loadFiles();
      setSelectedFile(null);
    }
  }, [open, activeProject?.id, refreshToken]);

  if (!open) return null;

  const handleOpenFile = async (entry: WorkspaceFileEntry) => {
    if (!activeProject || entry.isDirectory) return;
    try {
      const data = await botverseApi.readProjectFile(activeProject.id, entry.relativePath);
      setSelectedFile(data);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to preview file.');
    }
  };

  const handleBackup = async () => {
    setBackingUp(true);
    setStatusMessage('');
    try {
      const res = await botverseApi.createBackup();
      setBackupState(res);
      setStatusMessage(`Snapshot saved (${Math.max(1, Math.round(res.bytes / 1024))} KB).`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setBackingUp(false);
    }
  };

  const handleRunRoutine = async (jobId: number) => {
    setRunningJobId(jobId);
    setStatusMessage('');
    try {
      await onRunJob(jobId);
      setStatusMessage('Routine completed.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Routine execution failed.');
    } finally {
      setRunningJobId(null);
    }
  };

  return (
    <aside
      aria-label="Computer and routines inspector"
      className="fixed inset-y-0 right-0 z-30 flex w-[300px] shrink-0 flex-col border-l border-[#e2dfd7] bg-[#efede7] text-[#1c1d21] lg:static dark:border-[#22242c] dark:bg-[#17181d] dark:text-[#e4e5e9]"
    >
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-[#e2dfd7] px-4 dark:border-[#22242c]">
        <h2 className="font-display text-sm font-semibold">Computer &amp; Routines</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector drawer"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#626570] transition-colors hover:bg-[#e4e1d8] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {/* Computer / Workspace Directory */}
        <section>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#525560] dark:text-[#969aa6]">Workspace Computer</h3>
            <button
              type="button"
              onClick={() => void loadFiles()}
              aria-label="Refresh workspace files"
              className="rounded p-1 text-[#626570] hover:bg-[#e4e1d8] dark:text-[#8f94a1] dark:hover:bg-[#232630]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <p
            title={activeProject?.workspace_path}
            className="mt-1.5 truncate rounded-md border border-[#dedad0] bg-[#f7f6f2] px-2.5 py-1.5 font-mono text-[11.5px] text-[#4a4d57] dark:border-[#252831] dark:bg-[#121316] dark:text-[#a2a7b4]"
          >
            ~/BotverseWorkspace/{activeProject?.folder_name ?? 'Default'}
          </p>

          <div className="mt-2.5">
            {files.length === 0 ? (
              <p className="text-xs text-[#6d717d] dark:text-[#7e8390]">
                Empty project folder. Agents with Workspace Files permission can read and write files here.
              </p>
            ) : (
              <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                {files.map((entry) => (
                  <li key={entry.relativePath}>
                    <button
                      type="button"
                      onClick={() => void handleOpenFile(entry)}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[#32353d] transition-colors hover:bg-[#e4e1d8] dark:text-[#c7cad3] dark:hover:bg-[#232630]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {entry.isDirectory ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 opacity-70" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />
                        )}
                        <span className="truncate font-mono text-[12px]">{entry.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#777b87]">
                        {entry.isDirectory ? 'dir' : `${entry.size} B`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedFile && (
            <div className="mt-2.5 rounded-md border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#272a33] dark:bg-[#121316]">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] font-medium text-[#32353d] dark:text-[#d0d3dc]">
                  {selectedFile.path}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedFile(null)}
                  aria-label="Close file preview"
                  className="text-xs text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]"
                >
                  Close
                </button>
              </div>
              <pre className="max-h-36 overflow-auto font-mono text-[11px] leading-relaxed text-[#42454f] dark:text-[#aeb3c0]">
                {selectedFile.content}
              </pre>
            </div>
          )}

          {/* SQLite Backup & Memory Manager */}
          <div className="mt-3 flex flex-col gap-2">
            <button
              type="button"
              onClick={handleBackup}
              disabled={backingUp}
              className="flex w-full items-center justify-between rounded-lg border border-[#d9d5ca] bg-[#f7f6f2] px-3 py-2 text-xs font-medium text-[#1c1d21] transition-colors hover:bg-[#e7e4db] disabled:opacity-50 dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]"
            >
              <span className="inline-flex items-center gap-2">
                <Database className="h-3.5 w-3.5" />
                <span>{backingUp ? 'Creating Snapshot...' : 'Backup SQLite DB'}</span>
              </span>
              <span className="font-mono text-[11px] text-[#6d717d] dark:text-[#8f94a1]">WAL</span>
            </button>

            {backupState && (
              <a
                href={backupState.downloadUrl}
                download={backupState.filename}
                className="flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-[#325dc8] hover:underline dark:text-[#7da4f8]"
              >
                <span className="truncate font-mono">{backupState.filename}</span>
                <Download className="h-3.5 w-3.5 shrink-0" />
              </a>
            )}

            <button
              type="button"
              onClick={() => onOpenSettings('memory')}
              className="flex w-full items-center justify-between rounded-lg border border-[#d9d5ca] bg-[#f7f6f2] px-3 py-2 text-xs font-medium text-[#1c1d21] transition-colors hover:bg-[#e7e4db] dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]"
            >
              <span>Memory Manager (FTS5)</span>
              <span className="font-mono text-[11px] tabular-nums text-[#6d717d] dark:text-[#8f94a1]">
                {memoryCount} facts
              </span>
            </button>
          </div>
        </section>

        {/* Response Verbosity & Free-Tier Guardrail */}
        <section className="border-t border-[#e2dfd7] pt-4 dark:border-[#22242c]">
          <h3 className="text-xs font-semibold text-[#525560] dark:text-[#969aa6]">Output &amp; Guardrails</h3>
          <div className="mt-2.5 flex rounded-lg border border-[#d9d5ca] bg-[#f7f6f2] p-0.5 dark:border-[#272a33] dark:bg-[#121316]">
            <button
              type="button"
              onClick={() => void onUpdateSettings({ verbosity: 'concise' })}
              className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                settings.verbosity === 'concise'
                  ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#232630] dark:text-[#f2f3f5]'
                  : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
              }`}
            >
              Concise
            </button>
            <button
              type="button"
              onClick={() => void onUpdateSettings({ verbosity: 'detailed' })}
              className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                settings.verbosity === 'detailed'
                  ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#232630] dark:text-[#f2f3f5]'
                  : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
              }`}
            >
              Detailed
            </button>
          </div>

          <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[#dedad0] bg-[#f7f6f2] px-3 py-2.5 dark:border-[#272a33] dark:bg-[#121316]">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#16a34a]" />
                <span>Strict Free-Only</span>
              </div>
              <p className="mt-0.5 text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                Blocks non-free tier connections from firing
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.strict_free_only}
              onChange={(e) => void onUpdateSettings({ strict_free_only: e.target.checked })}
              aria-label="Strict Free-Only mode"
              className="h-4 w-4 accent-[#325dc8] dark:accent-[#5b8af5]"
            />
          </label>
        </section>

        {/* Live Scheduled Routines */}
        <section className="border-t border-[#e2dfd7] pt-4 dark:border-[#22242c]">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#525560] dark:text-[#969aa6]">Scheduled Routines</h3>
            <button
              type="button"
              onClick={() => onOpenSettings('routines')}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-[#325dc8] hover:bg-[#e4e1d8] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
            >
              <Plus className="h-3 w-3" />
              <span>Add</span>
            </button>
          </div>

          {jobs.length === 0 ? (
            <p className="mt-2 text-xs text-[#6d717d] dark:text-[#7e8390]">
              No active routines. Schedule recurring agent prompts or reminders in Automations.
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {jobs.slice(0, 5).map((job) => (
                <li
                  key={job.id}
                  className="rounded-lg border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#252831] dark:bg-[#121316]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">{job.title}</p>
                      <p className="mt-0.5 text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                        {job.bot_name} · {job.schedule_type === 'once' ? 'Once' : `Every ${job.interval_minutes}m`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRunRoutine(job.id)}
                      disabled={runningJobId === job.id}
                      aria-label={`Run routine ${job.title}`}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#d9d5ca] text-[#325dc8] transition-colors hover:bg-[#e4e1d8] disabled:opacity-40 dark:border-[#2a2d37] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
                    >
                      <Play className="h-3 w-3" />
                    </button>
                  </div>
                  {job.last_output && (
                    <p className="mt-1.5 line-clamp-2 text-[11px] text-[#525560] dark:text-[#969aa6]">
                      {job.last_output}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {statusMessage && (
          <p className="text-xs text-[#325dc8] dark:text-[#7da4f8]" role="status">
            {statusMessage}
          </p>
        )}
      </div>
    </aside>
  );
}
