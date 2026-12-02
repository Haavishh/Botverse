import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  ArrowLeft,
  Database,
  Download,
  FileText,
  FileUp,
  Folder,
  FolderOpen,
  FolderUp,
  Package,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { botverseApi } from '../lib/api';
import { prepareWorkspaceImportFiles } from '../lib/fileImport';
import { playSoundEffect } from '../lib/soundEffects';
import type {
  AppSettings,
  CommonFolderAlias,
  CommonFolderEntry,
  CommonFolderInfo,
  InstalledLibrary,
  LibraryCategoryId,
  LibraryEcosystem,
  OpenSourceLibraryCatalogItem,
  OpenSourceLibraryCategory,
  Project,
  ScheduledJob,
  TerminalPoolSnapshot,
  WorkspaceFileEntry,
} from '../types/botverse';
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
  const [subpath, setSubpath] = useState('');
  const [selectedFile, setSelectedFile] = useState<{ path: string; content: string } | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [importingFiles, setImportingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  // Common Folders browser state
  const [commonOpen, setCommonOpen] = useState(false);
  const [commonFolders, setCommonFolders] = useState<CommonFolderInfo[]>([]);
  const [activeCommonAlias, setActiveCommonAlias] = useState<CommonFolderAlias>('shared');
  const [commonSubpath, setCommonSubpath] = useState('');
  const [commonEntries, setCommonEntries] = useState<CommonFolderEntry[]>([]);
  const [loadingCommon, setLoadingCommon] = useState(false);

  // Open-Source Libraries state
  const [installedLibs, setInstalledLibs] = useState<InstalledLibrary[]>([]);
  const [catalogLibs, setCatalogLibs] = useState<OpenSourceLibraryCatalogItem[]>([]);
  const [catalogCategories, setCatalogCategories] = useState<OpenSourceLibraryCategory[]>([]);
  const [libTab, setLibTab] = useState<'categories' | 'mixed'>('categories');
  const [activeCategoryId, setActiveCategoryId] = useState<LibraryCategoryId | 'all'>('all');
  const [libEcosystem, setLibEcosystem] = useState<LibraryEcosystem>('npm');
  const [libQuery, setLibQuery] = useState('');
  const [libSearchResults, setLibSearchResults] = useState<OpenSourceLibraryCatalogItem[] | null>(null);
  const [searchingLibs, setSearchingLibs] = useState(false);
  const [downloadingLibKey, setDownloadingLibKey] = useState<string | null>(null);

  // Bot 3-Terminal Pool & Queue state
  const [terminalPool, setTerminalPool] = useState<TerminalPoolSnapshot | null>(null);
  const [termCommand, setTermCommand] = useState('');
  const [termSlotChoice, setTermSlotChoice] = useState<'auto' | '1' | '2' | '3'>('auto');
  const [termInFlight, setTermInFlight] = useState(0);
  const [termArchiveTab, setTermArchiveTab] = useState<'summaries' | 'history'>('summaries');
  const [summarizingTerms, setSummarizingTerms] = useState(false);
  const [termPruneOpen, setTermPruneOpen] = useState(false);
  const [termPruneRange, setTermPruneRange] = useState<'prev' | '7d' | '30d' | 'all'>('prev');
  const [pruningTerms, setPruningTerms] = useState(false);
  const [termOutputPreview, setTermOutputPreview] = useState<{ title: string; content: string } | null>(null);

  const [backupState, setBackupState] = useState<{ filename: string; bytes: number; downloadUrl: string } | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [runningJobId, setRunningJobId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const folderUploadRef = useRef<HTMLInputElement | null>(null);

  const loadFiles = async (targetSubpath = subpath) => {
    if (!activeProject) return;
    setLoadingFiles(true);
    try {
      const res = await botverseApi.listProjectFiles(activeProject.id, targetSubpath);
      setFiles(res.files);
    } catch {
      setFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  };

  const loadLibraries = async () => {
    if (!activeProject) return;
    try {
      const res = await botverseApi.listProjectLibraries(activeProject.id);
      setInstalledLibs(res.installed);
      setCatalogLibs(res.catalog);
      setCatalogCategories(res.categories ?? []);
    } catch {
      setInstalledLibs([]);
    }
  };

  const loadTerminals = async () => {
    if (!activeProject) return;
    try {
      const snap = await botverseApi.getProjectTerminals(activeProject.id);
      setTerminalPool(snap);
    } catch {
      // ignore transient load failure
    }
  };

  const loadCommonFolder = async (alias: CommonFolderAlias, nextSubpath = '') => {
    setLoadingCommon(true);
    setErrorMessage('');
    try {
      const res = await botverseApi.listCommonFolders(alias, nextSubpath);
      setCommonFolders(res.folders);
      setActiveCommonAlias(alias);
      setCommonSubpath(nextSubpath);
      setCommonEntries(res.entries ?? []);
    } catch (err) {
      setCommonEntries([]);
      setErrorMessage(err instanceof Error ? err.message : 'Unable to read common folder.');
    } finally {
      setLoadingCommon(false);
    }
  };

  useEffect(() => {
    if (open && activeProject) {
      setSubpath('');
      void loadFiles('');
      void loadLibraries();
      void loadTerminals();
      setSelectedFile(null);
    }
  }, [open, activeProject?.id, refreshToken]);

  useEffect(() => {
    const shouldPoll =
      open &&
      Boolean(activeProject) &&
      (termInFlight > 0 || Boolean(terminalPool && (terminalPool.busyCount > 0 || terminalPool.queueLength > 0)));
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void loadTerminals();
    }, 650);
    return () => clearInterval(timer);
  }, [open, activeProject?.id, termInFlight, terminalPool?.busyCount, terminalPool?.queueLength]);

  useEffect(() => {
    if (commonOpen) {
      void loadCommonFolder(activeCommonAlias, '');
    }
  }, [commonOpen]);

  if (!open) return null;

  const handleEntryClick = async (entry: WorkspaceFileEntry) => {
    if (!activeProject) return;
    if (entry.isDirectory) {
      setSubpath(entry.relativePath);
      setSelectedFile(null);
      await loadFiles(entry.relativePath);
      return;
    }
    try {
      const data = await botverseApi.readProjectFile(activeProject.id, entry.relativePath);
      setSelectedFile(data);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to preview file.');
    }
  };

  const handleGoUpWorkspace = async () => {
    const parts = subpath.split('/').filter(Boolean);
    parts.pop();
    const parent = parts.join('/');
    setSubpath(parent);
    setSelectedFile(null);
    await loadFiles(parent);
  };

  const handleImportFileList = async (fileList: FileList | File[]) => {
    if (!activeProject || fileList.length === 0) return;
    setImportingFiles(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      const { payload, skipped } = await prepareWorkspaceImportFiles(fileList);
      if (payload.length === 0) {
        throw new Error('No eligible files found to import.');
      }
      const res = await botverseApi.importProjectFiles(activeProject.id, {
        files: payload,
        destSubpath: subpath,
        extractZips: false,
      });
      setFiles(res.files);
      playSoundEffect('success');
      setStatusMessage(
        `Imported ${res.importedFiles.length} file(s)${skipped + res.skippedCount > 0 ? ` (${skipped + res.skippedCount} skipped)` : ''}.`,
      );
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImportingFiles(false);
    }
  };

  const handleUploadChange = async (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await handleImportFileList(e.target.files);
    }
    e.target.value = '';
  };

  const handleWorkspaceDrop = async (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await handleImportFileList(e.dataTransfer.files);
    }
  };

  const handleImportCommonEntry = async (entry: CommonFolderEntry) => {
    if (!activeProject) return;
    setImportingFiles(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      const res = await botverseApi.importCommonItem(activeProject.id, activeCommonAlias, entry.relativePath, subpath);
      setFiles(res.files);
      playSoundEffect('success');
      setStatusMessage(`Imported ${res.importedFiles.length} file(s) from ${activeCommonAlias}.`);
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Common folder import failed.');
    } finally {
      setImportingFiles(false);
    }
  };

  const handleSearchLibraries = async () => {
    setSearchingLibs(true);
    setErrorMessage('');
    try {
      const res = await botverseApi.searchOpenSourceLibraries(libQuery.trim(), libEcosystem);
      setLibSearchResults(res.results);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Library search failed.');
    } finally {
      setSearchingLibs(false);
    }
  };

  const handleDownloadLibrary = async (ecosystem: LibraryEcosystem, name: string, version?: string) => {
    if (!activeProject) return;
    const cleanName = name.trim();
    if (!cleanName) return;
    const key = `${ecosystem}:${cleanName}`;
    setDownloadingLibKey(key);
    setStatusMessage('');
    setErrorMessage('');
    try {
      const res = await botverseApi.downloadProjectLibrary(activeProject.id, {
        ecosystem,
        name: cleanName,
        version,
      });
      setInstalledLibs(res.installed);
      if (!subpath) setFiles(res.files);
      playSoundEffect('success');
      setStatusMessage(`Installed ${res.library.name}@${res.library.version} into ${res.library.installPath}.`);
      setLibQuery('');
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Library download failed.');
    } finally {
      setDownloadingLibKey(null);
    }
  };

  const handleRemoveLibrary = async (lib: InstalledLibrary) => {
    if (!activeProject) return;
    setErrorMessage('');
    try {
      const res = await botverseApi.removeProjectLibrary(activeProject.id, lib.ecosystem, lib.name);
      setInstalledLibs(res.installed);
      if (!subpath) setFiles(res.files);
      playSoundEffect('delete');
      setStatusMessage(`Removed ${lib.name}.`);
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Could not remove library.');
    }
  };

  const handleRunTerminal = async () => {
    if (!activeProject) return;
    const cmd = termCommand.trim();
    if (!cmd) return;
    const preferredTerminal = termSlotChoice === 'auto' ? null : Number(termSlotChoice);
    setTermCommand('');
    setErrorMessage('');
    setTermInFlight((c) => c + 1);
    setTimeout(() => void loadTerminals(), 45);
    try {
      const res = await botverseApi.runProjectTerminal(activeProject.id, {
        command: cmd,
        botName: 'User',
        preferredTerminal,
      });
      setTerminalPool(res.snapshot);
      playSoundEffect('terminal');
      const qNote = res.queued ? ` (queued ${res.queuedMs}ms)` : '';
      setTermOutputPreview({
        title: `${res.terminalName}${qNote} · ${res.command}`,
        content: res.output || '(no output)',
      });
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Terminal command failed.');
      void loadTerminals();
    } finally {
      setTermInFlight((c) => Math.max(0, c - 1));
    }
  };

  const handleResetTerminals = async () => {
    if (!activeProject) return;
    try {
      const snap = await botverseApi.resetProjectTerminals(activeProject.id);
      setTerminalPool(snap);
      setTermOutputPreview(null);
      playSoundEffect('terminal');
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Could not reset terminals.');
    }
  };

  const handleSummarizeTerminals = async () => {
    if (!activeProject) return;
    setSummarizingTerms(true);
    setErrorMessage('');
    try {
      const res = await botverseApi.summarizeProjectTerminals(activeProject.id);
      setTerminalPool(res.snapshot);
      setTermArchiveTab('summaries');
      playSoundEffect('success');
      setStatusMessage(
        res.createdCount > 0
          ? `Summarized ${res.createdCount} previous launch session(s) into bullet points.`
          : 'All previous launch terminal histories are already summarized.',
      );
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Could not summarize terminal history.');
    } finally {
      setSummarizingTerms(false);
    }
  };

  const handlePruneTerminals = async () => {
    if (!activeProject) return;
    setPruningTerms(true);
    setErrorMessage('');
    try {
      const options =
        termPruneRange === 'prev'
          ? { previousBootsOnly: true, includeSummaries: false }
          : termPruneRange === '7d'
            ? { olderThanDays: 7, includeSummaries: true }
            : termPruneRange === '30d'
              ? { olderThanDays: 30, includeSummaries: true }
              : { clearAll: true, includeSummaries: true };
      const res = await botverseApi.pruneProjectTerminals(activeProject.id, options);
      setTerminalPool(res.snapshot);
      setTermPruneOpen(false);
      if (res.deletedHistory + res.deletedSummaries > 0) {
        playSoundEffect('delete');
      }
      setStatusMessage(
        res.deletedHistory + res.deletedSummaries > 0
          ? `Cleared ${res.deletedHistory} terminal log(s) and ${res.deletedSummaries} summary record(s).`
          : 'No old terminal history matched that filter.',
      );
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Could not clear terminal history.');
    } finally {
      setPruningTerms(false);
    }
  };

  const handleBackup = async () => {
    setBackingUp(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      const res = await botverseApi.createBackup();
      setBackupState(res);
      playSoundEffect('success');
      setStatusMessage(`Snapshot saved (${Math.max(1, Math.round(res.bytes / 1024))} KB).`);
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setBackingUp(false);
    }
  };

  const handleRunRoutine = async (jobId: number) => {
    setRunningJobId(jobId);
    setStatusMessage('');
    setErrorMessage('');
    try {
      await onRunJob(jobId);
      playSoundEffect('receive');
      setStatusMessage('Routine completed.');
    } catch (err) {
      playSoundEffect('error');
      setErrorMessage(err instanceof Error ? err.message : 'Routine execution failed.');
    } finally {
      setRunningJobId(null);
    }
  };

  const trimmedLibQuery = libQuery.trim().toLowerCase();
  const matchesQuickFilter = (item: OpenSourceLibraryCatalogItem) => {
    if (!trimmedLibQuery) return true;
    return (
      item.name.toLowerCase().includes(trimmedLibQuery) ||
      item.description.toLowerCase().includes(trimmedLibQuery) ||
      item.ecosystem.toLowerCase().includes(trimmedLibQuery) ||
      (item.skills ?? []).some((skill) => skill.toLowerCase().includes(trimmedLibQuery))
    );
  };

  const specializedCategories = catalogCategories.filter((c) => !c.isMixed && c.id !== 'mixed');
  const mixedCategory = catalogCategories.find((c) => c.isMixed || c.id === 'mixed') ?? {
    id: 'mixed' as const,
    label: 'Mixed (Multi-Skill)',
    description:
      'Multi-purpose libraries that bridge several skill domains—combining capabilities across data transforms, AJAX networking, reactive UI state, templating, or symbolic math and code generation.',
    isMixed: true,
  };
  const mixedCatalogLibs = catalogLibs.filter((item) => item.category === 'mixed');
  const visibleMixedLibs = mixedCatalogLibs.filter(matchesQuickFilter);
  const visibleSpecializedSections = specializedCategories
    .filter((cat) => activeCategoryId === 'all' || cat.id === activeCategoryId)
    .map((cat) => ({
      category: cat,
      items: catalogLibs.filter((item) => item.category === cat.id && matchesQuickFilter(item)),
    }))
    .filter((section) => section.items.length > 0 || !trimmedLibQuery);

  return (
    <aside
      aria-label="Computer and routines inspector"
      className="bv-rail-bg fixed inset-y-0 right-0 z-30 flex w-[320px] shrink-0 flex-col border-l border-[#e2dfd7] bg-[#efede7] text-[#1c1d21] lg:static dark:border-[#22242c] dark:bg-[#17181d] dark:text-[#e4e5e9]"
    >
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-[#e2dfd7] px-4 dark:border-[#22242c]">
        <h2 className="font-display text-sm font-semibold">Computer &amp; Libraries</h2>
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
        {/* Computer / Workspace Directory + Universal File & Folder Input */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => void handleWorkspaceDrop(e)}
          className={`rounded-lg transition-colors ${dragActive ? 'ring-2 ring-[#325dc8] dark:ring-[#5b8af5]' : ''}`}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#525560] dark:text-[#969aa6]">Workspace Computer</h3>
            <button
              type="button"
              onClick={() => void loadFiles(subpath)}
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
            {activeProject?.workspace_path || `~/BotverseWorkspace/${activeProject?.folder_name ?? 'Default'}`}
            {subpath ? `/${subpath}` : ''}
          </p>
          {activeProject?.folder_exists === false && (
            <p className="mt-1 text-[11px] text-[#d97706]">
              Tracked folder is missing on disk. Click the Location icon beside this project to relink it.
            </p>
          )}

          {/* Hidden Universal File & Folder Inputs */}
          <input
            ref={fileUploadRef}
            type="file"
            multiple
            onChange={(e) => void handleUploadChange(e)}
            className="hidden"
          />
          <input
            ref={folderUploadRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            onChange={(e) => void handleUploadChange(e)}
            className="hidden"
          />

          {/* Quick Import Bar */}
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              disabled={!activeProject || importingFiles}
              onClick={() => fileUploadRef.current?.click()}
              className="inline-flex flex-1 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2 py-1 text-[11.5px] font-medium text-[#1c1d21] transition-colors hover:bg-[#e7e4db] disabled:opacity-50 dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]"
            >
              <FileUp className="h-3 w-3 shrink-0" />
              <span>Files</span>
            </button>
            <button
              type="button"
              disabled={!activeProject || importingFiles}
              onClick={() => folderUploadRef.current?.click()}
              className="inline-flex flex-1 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2 py-1 text-[11.5px] font-medium text-[#1c1d21] transition-colors hover:bg-[#e7e4db] disabled:opacity-50 dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]"
            >
              <FolderUp className="h-3 w-3 shrink-0" />
              <span>Folder</span>
            </button>
            <button
              type="button"
              disabled={!activeProject}
              onClick={() =>
                setCommonOpen((v) => {
                  const next = !v;
                  playSoundEffect(next ? 'slide_open' : 'slide_close');
                  return next;
                })
              }
              className={`inline-flex flex-1 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                commonOpen
                  ? 'border-[#325dc8] bg-[#325dc8]/10 text-[#325dc8] dark:border-[#5b8af5] dark:text-[#7da4f8]'
                  : 'border-[#d9d5ca] bg-[#f7f6f2] text-[#1c1d21] hover:bg-[#e7e4db] dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]'
              }`}
            >
              <FolderOpen className="h-3 w-3 shrink-0" />
              <span>Common</span>
            </button>
          </div>

          {/* Inline Common Folders Picker (Shared, Desktop, Documents, Downloads, Pictures) */}
          {commonOpen && (
            <div className="mt-2.5 rounded-lg border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#272a33] dark:bg-[#121316]">
              <div className="mb-2 flex flex-wrap gap-1">
                {(commonFolders.length > 0
                  ? commonFolders
                  : ([
                      { alias: 'shared', label: 'Shared', available: true },
                      { alias: 'knowledge', label: 'Knowledge Base', available: true },
                      { alias: 'desktop', label: 'Desktop', available: true },
                      { alias: 'documents', label: 'Documents', available: true },
                      { alias: 'downloads', label: 'Downloads', available: true },
                      { alias: 'pictures', label: 'Pictures', available: true },
                    ] as Array<{ alias: CommonFolderAlias; label: string; available: boolean }>)
                ).map((f) => (
                  <button
                    key={f.alias}
                    type="button"
                    disabled={!f.available}
                    onClick={() => void loadCommonFolder(f.alias, '')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors disabled:opacity-35 ${
                      activeCommonAlias === f.alias
                        ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                        : 'text-[#525560] hover:bg-[#e4e1d8] dark:text-[#969aa6] dark:hover:bg-[#232630]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {commonSubpath && (
                <button
                  type="button"
                  onClick={() => {
                    const parts = commonSubpath.split('/').filter(Boolean);
                    parts.pop();
                    void loadCommonFolder(activeCommonAlias, parts.join('/'));
                  }}
                  className="mb-1 inline-flex items-center gap-1 font-mono text-[11px] text-[#325dc8] hover:underline dark:text-[#7da4f8]"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>.. ({commonSubpath})</span>
                </button>
              )}

              {loadingCommon ? (
                <p className="text-[11px] text-[#707480]">Loading folder...</p>
              ) : commonEntries.length === 0 ? (
                <p className="text-[11px] text-[#707480] dark:text-[#7e8390]">
                  Empty folder. Place shared files in <span className="font-mono">botverse_data/shared</span> or pick another folder.
                </p>
              ) : (
                <ul className="max-h-32 space-y-1 overflow-y-auto text-[11.5px]">
                  {commonEntries.slice(0, 25).map((entry) => (
                    <li key={entry.relativePath} className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDirectory) void loadCommonFolder(activeCommonAlias, entry.relativePath);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left font-mono text-[#32353d] hover:underline dark:text-[#c7cad3]"
                      >
                        {entry.isDirectory ? (
                          <Folder className="h-3 w-3 shrink-0 opacity-70" />
                        ) : (
                          <FileText className="h-3 w-3 shrink-0 opacity-70" />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      <button
                        type="button"
                        disabled={importingFiles}
                        onClick={() => void handleImportCommonEntry(entry)}
                        className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium text-[#325dc8] hover:bg-[#e4e1d8] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
                      >
                        Import
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Active Workspace File Browser */}
          <div className="mt-2.5">
            {subpath && (
              <button
                type="button"
                onClick={() => void handleGoUpWorkspace()}
                className="mb-1 inline-flex items-center gap-1 font-mono text-[11px] text-[#325dc8] hover:underline dark:text-[#7da4f8]"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>.. (up)</span>
              </button>
            )}
            {files.length === 0 ? (
              <p className="text-xs text-[#6d717d] dark:text-[#7e8390]">
                Empty folder. Drop common files here or use Files, Folder, or Common above so agents can read them.
              </p>
            ) : (
              <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                {files.map((entry) => (
                  <li key={entry.relativePath}>
                    <button
                      type="button"
                      onClick={() => void handleEntryClick(entry)}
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
        </section>

        {/* Bot 3-Terminal Pool & FIFO Queue */}
        <section className="border-t border-[#e2dfd7] pt-4 dark:border-[#22242c]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#525560] dark:text-[#969aa6]">
              <Terminal className="h-3.5 w-3.5" />
              <span>Bot Terminals (3)</span>
            </h3>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
                {terminalPool ? `${terminalPool.busyCount}/3 busy` : '0/3 busy'}
                {terminalPool && terminalPool.queueLength > 0 ? ` · ${terminalPool.queueLength} queued` : ''}
                {terminalPool?.currentBootId ? ` · L#${terminalPool.currentBootId}` : ''}
              </span>
              <button
                type="button"
                onClick={() => void handleResetTerminals()}
                className="text-[11px] font-medium text-[#325dc8] hover:underline dark:text-[#7da4f8]"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {(
              terminalPool?.slots ?? [
                { id: 1 as const, name: 'Terminal 1', status: 'idle' as const, cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
                { id: 2 as const, name: 'Terminal 2', status: 'idle' as const, cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
                { id: 3 as const, name: 'Terminal 3', status: 'idle' as const, cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
              ]
            ).map((slot) => (
              <button
                key={slot.id}
                type="button"
                onClick={() =>
                  setTermOutputPreview({
                    title: `${slot.name}${slot.lastCommand ? ` · ${slot.lastCommand}` : ''}`,
                    content: slot.lastOutput || `(${slot.name} has not run a command yet)`,
                  })
                }
                className={`flex min-w-0 flex-col gap-0.5 rounded-md border p-2 text-left transition-colors ${
                  slot.status === 'busy'
                    ? 'border-[#325dc8] bg-[#f7f6f2] dark:border-[#5b8af5] dark:bg-[#121316]'
                    : 'border-[#dedad0] bg-[#f7f6f2] hover:border-[#c4bfb3] dark:border-[#252831] dark:bg-[#121316] dark:hover:border-[#363a47]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono text-[11px] font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                    T{slot.id}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      slot.status === 'busy' ? 'bg-[#325dc8] dark:bg-[#5b8af5]' : 'bg-[#22c55e]'
                    }`}
                  />
                </div>
                <span className="truncate font-mono text-[10.5px] text-[#4a4d57] dark:text-[#b4b9c6]">
                  {slot.status === 'busy' ? slot.activeCommand || 'Running...' : slot.lastCommand || 'Idle'}
                </span>
                <span className="truncate font-mono text-[10px] text-[#707480] dark:text-[#848996]">
                  {slot.status === 'busy' ? slot.activeBotName || 'Busy' : `/${slot.cwd || ''} · ${slot.runCount}`}
                </span>
              </button>
            ))}
          </div>

          {terminalPool && terminalPool.queue.length > 0 && (
            <div className="mt-2 rounded-md border border-[#dedad0] bg-[#f7f6f2] p-2 dark:border-[#252831] dark:bg-[#121316]">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#707480] dark:text-[#848996]">
                Queue ({terminalPool.queue.length} waiting)
              </p>
              <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                {terminalPool.queue.slice(0, 6).map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 text-[#42454f] dark:text-[#b4b9c6]">
                    <span className="truncate">
                      #{item.position} {item.command}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#707480]">{item.botName}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-2 flex items-center gap-1.5">
            <select
              value={termSlotChoice}
              onChange={(e) => setTermSlotChoice(e.target.value as 'auto' | '1' | '2' | '3')}
              aria-label="Preferred terminal slot"
              className="rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-1.5 py-1.5 font-mono text-[11px] text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9]"
            >
              <option value="auto">Auto</option>
              <option value="1">T1</option>
              <option value="2">T2</option>
              <option value="3">T3</option>
            </select>
            <input
              type="text"
              value={termCommand}
              onChange={(e) => setTermCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleRunTerminal();
                }
              }}
              placeholder="ls, tree, pwd, sleep 2..."
              aria-label="Terminal command"
              className="min-w-0 flex-1 rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2 py-1.5 font-mono text-[11.5px] text-[#1c1d21] placeholder:text-[#868a96] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9]"
            />
            <button
              type="button"
              disabled={!activeProject || !termCommand.trim()}
              onClick={() => void handleRunTerminal()}
              className="shrink-0 whitespace-nowrap rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2.5 py-1.5 text-[11.5px] font-medium text-[#1c1d21] hover:bg-[#e7e4db] disabled:opacity-45 dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#e4e5e9] dark:hover:bg-[#252832]"
            >
              Run
            </button>
          </div>

          {termOutputPreview && (
            <div className="mt-2 rounded-md border border-[#dedad0] bg-[#f7f6f2] p-2 dark:border-[#272a33] dark:bg-[#121316]">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[10.5px] font-medium text-[#32353d] dark:text-[#d0d3dc]">
                  {termOutputPreview.title}
                </span>
                <button
                  type="button"
                  onClick={() => setTermOutputPreview(null)}
                  className="text-[11px] text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]"
                >
                  Close
                </button>
              </div>
              <pre className="max-h-28 overflow-auto font-mono text-[10.5px] leading-relaxed text-[#42454f] dark:text-[#aeb3c0]">
                {termOutputPreview.content}
              </pre>
            </div>
          )}

          {/* Saved Terminal History & Daily Launch Bullet Summaries */}
          <div className="mt-3 border-t border-[#e2dfd7] pt-2.5 dark:border-[#22242c]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-1 items-center gap-1 rounded-md border border-[#dedad0] bg-[#f7f6f2] p-0.5 dark:border-[#252831] dark:bg-[#121316]">
                <button
                  type="button"
                  onClick={() => setTermArchiveTab('summaries')}
                  className={`flex-1 whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    termArchiveTab === 'summaries'
                      ? 'bg-[#e7e4db] text-[#1c1d21] dark:bg-[#232630] dark:text-[#e4e5e9]'
                      : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
                  }`}
                >
                  Summaries ({terminalPool?.bootSummaries?.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setTermArchiveTab('history')}
                  className={`flex-1 whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    termArchiveTab === 'history'
                      ? 'bg-[#e7e4db] text-[#1c1d21] dark:bg-[#232630] dark:text-[#e4e5e9]'
                      : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
                  }`}
                >
                  History ({terminalPool?.savedHistoryCount ?? terminalPool?.history?.length ?? 0})
                </button>
              </div>
              <button
                type="button"
                disabled={!activeProject || summarizingTerms}
                onClick={() => void handleSummarizeTerminals()}
                className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[#325dc8] hover:underline disabled:opacity-50 dark:text-[#7da4f8]"
              >
                {summarizingTerms ? 'Working...' : 'Summarize'}
              </button>
              <button
                type="button"
                disabled={!activeProject}
                onClick={() => setTermPruneOpen((v) => !v)}
                className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[#dc2626] hover:underline disabled:opacity-50 dark:text-[#f87171]"
              >
                Clear Old
              </button>
            </div>

            {termPruneOpen && (
              <div className="mt-2 flex items-center gap-1.5 rounded-md border border-[#dedad0] bg-[#f7f6f2] p-1.5 dark:border-[#252831] dark:bg-[#121316]">
                <select
                  aria-label="Terminal history range to clear"
                  value={termPruneRange}
                  onChange={(e) => setTermPruneRange(e.target.value as 'prev' | '7d' | '30d' | 'all')}
                  className="min-w-0 flex-1 rounded border border-[#d6d2c7] bg-white px-1.5 py-1 text-[11px] text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9]"
                >
                  <option value="prev">Previous launches</option>
                  <option value="7d">Older than 7 days</option>
                  <option value="30d">Older than 30 days</option>
                  <option value="all">All terminal history</option>
                </select>
                <button
                  type="button"
                  disabled={pruningTerms}
                  onClick={() => void handlePruneTerminals()}
                  className="shrink-0 whitespace-nowrap rounded bg-[#dc2626] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#b91c1c] disabled:opacity-50"
                >
                  {pruningTerms ? 'Clearing...' : 'Delete'}
                </button>
              </div>
            )}

            {termArchiveTab === 'summaries' ? (
              <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto">
                {!terminalPool?.bootSummaries || terminalPool.bootSummaries.length === 0 ? (
                  <p className="text-[11px] leading-relaxed text-[#707480] dark:text-[#848996]">
                    Previous fresh launch terminal history is summarized here into daily bullet points automatically so APIs stay clear.
                  </p>
                ) : (
                  terminalPool.bootSummaries.slice(0, 6).map((s) => (
                    <div
                      key={s.id}
                      className="rounded-md border border-[#dedad0] bg-[#f7f6f2] p-2 dark:border-[#252831] dark:bg-[#121316]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums text-[#707480] dark:text-[#848996]">
                        <span className="font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">Launch #{s.bootId}</span>
                        <span>
                          {s.summaryDate} · {s.commandCount} cmd{s.commandCount === 1 ? '' : 's'}
                        </span>
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-snug text-[#42454f] dark:text-[#b4b9c6]">
                        {s.bullets.slice(0, 5).map((b, idx) => (
                          <li key={idx}>{b}</li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto">
                {!terminalPool?.history || terminalPool.history.length === 0 ? (
                  <p className="text-[11px] leading-relaxed text-[#707480] dark:text-[#848996]">
                    No saved terminal commands yet. Commands run across T1–T3 are saved automatically.
                  </p>
                ) : (
                  terminalPool.history.slice(0, 18).map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() =>
                        setTermOutputPreview({
                          title: `T${h.terminalId} (${h.isCurrentBoot ? 'Current launch' : `Launch #${h.bootId ?? '?'}`}) · ${h.command}`,
                          content: h.error ? `Error: ${h.error}` : h.output || '(no output)',
                        })
                      }
                      className="flex w-full flex-col gap-0.5 rounded-md border border-[#dedad0] bg-[#f7f6f2] px-2 py-1.5 text-left transition-colors hover:border-[#c4bfb3] dark:border-[#252831] dark:bg-[#121316] dark:hover:border-[#363a47]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-[#707480] dark:text-[#848996]">
                        <span>
                          T{h.terminalId} · {h.isCurrentBoot ? 'Live' : `L#${h.bootId ?? '?'}`} · {h.botName}
                        </span>
                        <span>{h.error ? 'err' : `${h.durationMs}ms`}</span>
                      </div>
                      <span
                        className={`truncate font-mono text-[11px] ${
                          h.error ? 'text-[#c2414b] dark:text-[#e06c75]' : 'text-[#1c1d21] dark:text-[#e4e5e9]'
                        }`}
                      >
                        {h.command}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </section>

        {/* Built-In Open-Source Library Downloader */}
        <section className="border-t border-[#e2dfd7] pt-4 dark:border-[#22242c]">
          <div className="flex items-center justify-between">
            <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#525560] dark:text-[#969aa6]">
              <Package className="h-3.5 w-3.5" />
              <span>Open-Source Libraries</span>
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-[#707480] dark:text-[#848996]">
              {installedLibs.length} installed
            </span>
          </div>

          <div className="mt-2 flex items-center gap-1.5">
            <select
              value={libEcosystem}
              onChange={(e) => {
                setLibEcosystem(e.target.value as LibraryEcosystem);
                setLibSearchResults(null);
              }}
              aria-label="Library ecosystem"
              className="rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2 py-1.5 font-mono text-[11.5px] text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9]"
            >
              <option value="npm">npm</option>
              <option value="pypi">PyPI</option>
              <option value="cdn">CDN</option>
            </select>
            <input
              type="text"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearchLibraries();
                }
              }}
              placeholder={libEcosystem === 'pypi' ? 'requests, pydantic...' : 'dayjs, lodash, d3...'}
              aria-label="Search or enter open-source library name"
              className="min-w-0 flex-1 rounded-md border border-[#d9d5ca] bg-[#f7f6f2] px-2 py-1.5 text-xs text-[#1c1d21] placeholder:text-[#868a96] focus:border-[#325dc8] focus:outline-none dark:border-[#272a33] dark:bg-[#121316] dark:text-[#e4e5e9]"
            />
            <button
              type="button"
              onClick={() => void handleSearchLibraries()}
              disabled={searchingLibs}
              title="Search open-source registry"
              aria-label="Search open-source registry"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#d9d5ca] bg-[#f7f6f2] text-[#4a4d57] hover:bg-[#e7e4db] disabled:opacity-40 dark:border-[#272a33] dark:bg-[#1d1f26] dark:text-[#cfd3dc] dark:hover:bg-[#252832]"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>

          {libQuery.trim() && (
            <button
              type="button"
              disabled={!activeProject || Boolean(downloadingLibKey)}
              onClick={() => void handleDownloadLibrary(libEcosystem, libQuery.trim())}
              className="mt-1.5 flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-[#325dc8] px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#284ead] disabled:opacity-45 dark:bg-[#4f80e8] dark:hover:bg-[#3f71dc]"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {downloadingLibKey === `${libEcosystem}:${libQuery.trim().toLowerCase()}`
                  ? `Downloading ${libQuery.trim()}...`
                  : `Download ${libEcosystem}:${libQuery.trim()}`}
              </span>
            </button>
          )}

          {/* Categorized Catalog Tabs: Focused Categories vs Separate Mixed Tab */}
          {libSearchResults ? (
            <div className="mt-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-wider text-[#707480] dark:text-[#848996]">
                  Registry Results ({libSearchResults.length})
                </span>
                <button
                  type="button"
                  onClick={() => setLibSearchResults(null)}
                  className="text-[11px] font-medium text-[#325dc8] hover:underline dark:text-[#7da4f8]"
                >
                  Back to categories
                </button>
              </div>
              {libSearchResults.length === 0 ? (
                <p className="text-[11px] text-[#6d717d] dark:text-[#7e8390]">
                  No registry matches. You can still download any exact package name above.
                </p>
              ) : (
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {libSearchResults.slice(0, 10).map((item) => {
                    const key = `${item.ecosystem}:${item.name}`;
                    const alreadyInstalled = installedLibs.some(
                      (l) => l.id === `${item.ecosystem}:${item.name.toLowerCase()}`,
                    );
                    return (
                      <li
                        key={key}
                        className="flex items-center justify-between gap-2 rounded-md border border-[#dedad0] bg-[#f7f6f2] px-2 py-1.5 dark:border-[#252831] dark:bg-[#121316]"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-mono text-[11.5px] font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                            {item.name}
                            <span className="ml-1 font-normal text-[#707480] dark:text-[#848996]">
                              · {item.ecosystem}
                              {item.version ? ` ${item.version}` : ''}
                            </span>
                          </p>
                          <p className="truncate text-[11px] text-[#6a6e7a] dark:text-[#848996]">{item.description}</p>
                        </div>
                        <button
                          type="button"
                          disabled={!activeProject || Boolean(downloadingLibKey)}
                          onClick={() => void handleDownloadLibrary(item.ecosystem, item.name)}
                          className="shrink-0 whitespace-nowrap rounded border border-[#d9d5ca] px-2 py-0.5 text-[11px] font-medium text-[#325dc8] hover:bg-[#e4e1d8] disabled:opacity-45 dark:border-[#2a2d37] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
                        >
                          {downloadingLibKey === key ? '...' : alreadyInstalled ? 'Update' : 'Get'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <div className="mt-2.5 space-y-2">
              {/* Primary 2-Tab Switch: Categories | Mixed */}
              <div
                role="tablist"
                aria-label="Open-source library catalog views"
                className="flex rounded-lg border border-[#d9d5ca] bg-[#f7f6f2] p-0.5 dark:border-[#272a33] dark:bg-[#121316]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={libTab === 'categories'}
                  onClick={() => setLibTab('categories')}
                  className={`flex-1 whitespace-nowrap rounded-md py-1 text-[11.5px] font-medium transition-colors ${
                    libTab === 'categories'
                      ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#232630] dark:text-[#f2f3f5]'
                      : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
                  }`}
                >
                  Categories ({specializedCategories.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={libTab === 'mixed'}
                  onClick={() => setLibTab('mixed')}
                  className={`flex-1 whitespace-nowrap rounded-md py-1 text-[11.5px] font-medium transition-colors ${
                    libTab === 'mixed'
                      ? 'bg-white text-[#1c1d21] shadow-xs dark:bg-[#232630] dark:text-[#f2f3f5]'
                      : 'text-[#626570] hover:text-[#1c1d21] dark:text-[#8f94a1] dark:hover:text-[#e4e5e9]'
                  }`}
                >
                  Mixed ({mixedCatalogLibs.length})
                </button>
              </div>

              {libTab === 'categories' ? (
                <>
                  {/* Category Filter Strip */}
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => setActiveCategoryId('all')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                        activeCategoryId === 'all'
                          ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                          : 'text-[#525560] hover:bg-[#e4e1d8] dark:text-[#969aa6] dark:hover:bg-[#232630]'
                      }`}
                    >
                      All
                    </button>
                    {specializedCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setActiveCategoryId(cat.id)}
                        className={`rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                          activeCategoryId === cat.id
                            ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                            : 'text-[#525560] hover:bg-[#e4e1d8] dark:text-[#969aa6] dark:hover:bg-[#232630]'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  {/* Categorized Sections with Descriptions */}
                  <div className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5">
                    {visibleSpecializedSections.map(({ category, items }) => (
                      <div
                        key={category.id}
                        className="rounded-lg border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#252831] dark:bg-[#121316]"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <h4 className="text-[11.5px] font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                            {category.label}
                          </h4>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#707480] dark:text-[#848996]">
                            {items.length} libs
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] leading-snug text-[#5f6370] dark:text-[#8e93a2]">
                          {category.description}
                        </p>
                        <ul className="mt-2 space-y-1 border-t border-[#e5e2da] pt-1.5 dark:border-[#22252e]">
                          {items.map((item) => {
                            const key = `${item.ecosystem}:${item.name}`;
                            const alreadyInstalled = installedLibs.some(
                              (l) => l.id === `${item.ecosystem}:${item.name.toLowerCase()}`,
                            );
                            return (
                              <li key={key} className="flex items-center justify-between gap-2 py-0.5">
                                <div className="min-w-0">
                                  <p className="truncate font-mono text-[11.5px] font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                                    {item.name}
                                    <span className="ml-1 font-normal text-[#707480] dark:text-[#848996]">
                                      · {item.ecosystem}
                                    </span>
                                  </p>
                                  <p className="truncate text-[10.5px] text-[#6a6e7a] dark:text-[#848996]">
                                    {item.description}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  disabled={!activeProject || Boolean(downloadingLibKey)}
                                  onClick={() => void handleDownloadLibrary(item.ecosystem, item.name)}
                                  className="shrink-0 whitespace-nowrap rounded border border-[#d9d5ca] px-2 py-0.5 text-[11px] font-medium text-[#325dc8] hover:bg-[#e4e1d8] disabled:opacity-45 dark:border-[#2a2d37] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
                                >
                                  {downloadingLibKey === key ? '...' : alreadyInstalled ? 'Update' : 'Get'}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                    {visibleSpecializedSections.length === 0 && (
                      <p className="text-[11px] text-[#6d717d] dark:text-[#7e8390]">
                        No category libraries match that filter. Press Enter to search live registries.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                /* Separate Mixed (Multi-Skill) Tab */
                <div className="rounded-lg border border-[#dedad0] bg-[#f7f6f2] p-2.5 dark:border-[#252831] dark:bg-[#121316]">
                  <div className="flex items-baseline justify-between gap-2">
                    <h4 className="text-[11.5px] font-semibold text-[#1c1d21] dark:text-[#e4e5e9]">
                      {mixedCategory.label}
                    </h4>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#707480] dark:text-[#848996]">
                      {visibleMixedLibs.length} libs
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#5f6370] dark:text-[#8e93a2]">
                    {mixedCategory.description}
                  </p>
                  {visibleMixedLibs.length === 0 ? (
                    <p className="mt-2 text-[11px] text-[#6d717d] dark:text-[#7e8390]">
                      No mixed-skill libraries match that filter.
                    </p>
                  ) : (
                    <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto border-t border-[#e5e2da] pt-2 dark:border-[#22252e]">
                      {visibleMixedLibs.map((item) => {
                        const key = `${item.ecosystem}:${item.name}`;
                        const alreadyInstalled = installedLibs.some(
                          (l) => l.id === `${item.ecosystem}:${item.name.toLowerCase()}`,
                        );
                        return (
                          <li key={key} className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate font-mono text-[11.5px] font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                                {item.name}
                                <span className="ml-1 font-normal text-[#707480] dark:text-[#848996]">
                                  · {item.ecosystem}
                                </span>
                              </p>
                              {item.skills && item.skills.length > 0 && (
                                <p className="mt-0.5 font-mono text-[10px] text-[#325dc8] dark:text-[#7da4f8]">
                                  {item.skills.join(' · ')}
                                </p>
                              )}
                              <p className="mt-0.5 text-[10.5px] leading-snug text-[#6a6e7a] dark:text-[#848996]">
                                {item.description}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={!activeProject || Boolean(downloadingLibKey)}
                              onClick={() => void handleDownloadLibrary(item.ecosystem, item.name)}
                              className="mt-0.5 shrink-0 whitespace-nowrap rounded border border-[#d9d5ca] px-2 py-0.5 text-[11px] font-medium text-[#325dc8] hover:bg-[#e4e1d8] disabled:opacity-45 dark:border-[#2a2d37] dark:text-[#7da4f8] dark:hover:bg-[#232630]"
                            >
                              {downloadingLibKey === key ? '...' : alreadyInstalled ? 'Update' : 'Get'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Installed Libraries */}
          {installedLibs.length > 0 && (
            <div className="mt-2.5 space-y-1">
              <p className="font-mono text-[10.5px] uppercase tracking-wider text-[#707480] dark:text-[#848996]">
                Installed in libs/
              </p>
              <ul className="space-y-1">
                {installedLibs.map((lib) => (
                  <li
                    key={lib.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-[#dedad0] bg-[#f7f6f2] px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#121316]"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-[11.5px] font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                        {lib.name} · v{lib.version}
                      </p>
                      <p className="truncate font-mono text-[10.5px] tabular-nums text-[#6a6e7a] dark:text-[#848996]">
                        {lib.ecosystem} · {lib.fileCount} files · {Math.max(1, Math.round(lib.totalBytes / 1024))} KB
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemoveLibrary(lib)}
                      aria-label={`Remove ${lib.name}`}
                      className="shrink-0 rounded p-1 text-[#707480] hover:bg-[#e4e1d8] hover:text-[#dc2626] dark:text-[#848996] dark:hover:bg-[#232630] dark:hover:text-[#f87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* SQLite Backup & Memory Manager */}
        <section className="border-t border-[#e2dfd7] pt-4 dark:border-[#22242c]">
          <div className="flex flex-col gap-2">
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

        {errorMessage && (
          <p className="text-xs text-[#dc2626] dark:text-[#f87171]" role="alert">
            {errorMessage}
          </p>
        )}
        {statusMessage && (
          <p className="text-xs text-[#325dc8] dark:text-[#7da4f8]" role="status">
            {statusMessage}
          </p>
        )}
      </div>
    </aside>
  );
}
