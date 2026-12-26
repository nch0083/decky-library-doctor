import { ButtonItem, DialogButton, Focusable, ModalRoot, ToggleField, showModal } from "@decky/ui";
import { toaster } from "@decky/api";
import { useCallback, useEffect, useState } from "react";
import { FaFolder, FaFolderOpen, FaHistory, FaPlus, FaSdCard, FaTrash } from "react-icons/fa";
import { getSuggestedFolders, inspectBackup, listBackups, listDirectories } from "../api";
import { tr } from "../i18n";
import { listUserCollections, restoreShortcutEntry } from "../steam";
import type {
  BackupShortcutEntry,
  BackupSummary,
  CompatibilityTool,
  FolderListing,
  Settings,
  SuggestedFolder,
  UserCollectionSummary,
} from "../types";
import { actionColors, formatBytes } from "../utils";
import {
  ActionButton,
  CompactIconButton,
  DirectionalNavZone,
  ModalActionButton,
  textStyle,
} from "./Common";

export function FolderBrowser({
  initialPath,
  userHome,
  onSelect,
  onClose,
}: {
  initialPath: string;
  userHome: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (path: string) => {
    setBusy(true);
    try {
      setListing(await listDirectories(path));
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: tr("folderBrowseFailed", { error: String(e) }) });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(initialPath || userHome || "");
  }, [initialPath, userHome, load]);

  return (
    <Focusable flow-children="down" style={{ minWidth: "560px", maxWidth: "760px", padding: "8px 12px 16px" }}>
      <h2 style={{ margin: "4px 0 6px" }}>{tr("chooseScanFolder")}</h2>
      <div style={{ fontSize: "10px", opacity: 0.62, wordBreak: "break-all", marginBottom: "10px" }}>
        {listing?.error || listing?.path || initialPath || userHome}
      </div>
      <DirectionalNavZone
        orientation="horizontal"
        style={{ display: "flex", flexDirection: "row", gap: "8px", width: "100%", marginBottom: "10px" }}
      >
        <ModalActionButton tone="neutral" onClick={() => void load(userHome || "")}>
          {tr("home")}
        </ModalActionButton>
        <ModalActionButton tone="neutral" onClick={() => void load("/run/media/deck")}>
          {tr("storage")}
        </ModalActionButton>
        <ModalActionButton
          tone="neutral"
          onClick={() => void load(listing?.parent || "/")}
          disabled={!listing || listing.path === "/"}
        >
          {tr("up")}
        </ModalActionButton>
      </DirectionalNavZone>
      <DirectionalNavZone orientation="vertical" style={{ maxHeight: "54vh", overflowY: "auto" }}>
        {busy && <div style={{ padding: "12px" }}>{tr("loading")}</div>}
        {!busy &&
          listing?.folders.map((f) => (
            <ButtonItem key={f.path} layout="below" onClick={() => void load(f.path)}>
              <span style={{ ...textStyle, display: "flex", alignItems: "center", gap: "8px" }}>
                <FaFolder />
                {f.name}
              </span>
            </ButtonItem>
          ))}
        {!busy && listing && listing.folders.length === 0 && (
          <div style={{ padding: "12px", opacity: 0.7 }}>{tr("noChildFolders")}</div>
        )}
      </DirectionalNavZone>
      <DirectionalNavZone
        orientation="horizontal"
        style={{ display: "flex", flexDirection: "row", gap: "8px", width: "100%", marginTop: "12px" }}
      >
        <ModalActionButton
          tone="success"
          onClick={() => listing && onSelect(listing.path)}
          disabled={!listing || !!listing.error}
        >
          {tr("useThisFolder")}
        </ModalActionButton>
        <ModalActionButton tone="neutral" onClick={onClose}>
          {tr("cancel")}
        </ModalActionButton>
      </DirectionalNavZone>
    </Focusable>
  );
}

export function showDeleteConfirm(ids: number[], onConfirm: () => void) {
  const Content = ({ closeModal }: { closeModal?: () => void }) => (
    <ModalRoot onCancel={() => closeModal?.()}>
      <div style={{ padding: "10px 16px 18px", minWidth: "520px", maxWidth: "680px" }}>
        <h2>{tr("removeShortcutsTitle", { count: ids.length })}</h2>
        <p style={{ fontSize: "14px", lineHeight: 1.45 }}>{tr("removeShortcutsDesc", { count: ids.length })}</p>
        <p style={{ fontSize: "14px", lineHeight: 1.45, color: actionColors.danger, fontWeight: 700 }}>
          {tr("gameFilesNotDeleted")}
        </p>
        <DirectionalNavZone
          orientation="horizontal"
          lockCross
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "10px",
            marginTop: "16px",
            width: "100%",
            alignItems: "stretch",
          }}
        >
          <DialogButton onClick={() => closeModal?.()} style={{ width: "100%", minWidth: 0, margin: 0 }}>
            {tr("cancel")}
          </DialogButton>
          <DialogButton
            onClick={() => {
              closeModal?.();
              onConfirm();
            }}
            style={{ width: "100%", minWidth: 0, margin: 0, color: actionColors.danger, fontWeight: 700 }}
          >
            {tr("removeShortcuts")}
          </DialogButton>
        </DirectionalNavZone>
      </div>
    </ModalRoot>
  );
  showModal(<Content />);
}

export function showOrphanArtworkConfirm(
  files: { name: string; sizeBytes: number }[],
  totalBytes: number,
  onConfirm: () => void,
) {
  const sample = files.slice(0, 10);
  const Content = ({ closeModal }: { closeModal?: () => void }) => (
    <ModalRoot onCancel={() => closeModal?.()}>
      <div style={{ padding: "10px 16px 18px", minWidth: "520px", maxWidth: "680px" }}>
        <h2>{tr("orphanArtworkConfirmTitle", { count: files.length })}</h2>
        <div style={{ fontSize: "13px", fontWeight: 900, marginBottom: "6px", color: actionColors.primary }}>
          {tr("storageFreed")}: {formatBytes(totalBytes)}
        </div>
        <p style={{ fontSize: "13px", lineHeight: 1.45 }}>
          {tr("orphanArtworkConfirmDesc", { size: formatBytes(totalBytes) })}
        </p>
        {sample.length > 0 && (
          <div style={{ maxHeight: "28vh", overflowY: "auto", padding: "4px 0" }}>
            {sample.map((f) => (
              <div
                key={f.name}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "4px 8px",
                  margin: "2px 0",
                  borderRadius: "6px",
                  background: "rgba(255,255,255,.035)",
                  fontSize: "11px",
                }}
              >
                <span style={{ fontWeight: 700 }}>{f.name}</span>
                <span style={{ color: actionColors.primary }}>{formatBytes(f.sizeBytes)}</span>
              </div>
            ))}
          </div>
        )}
        <DirectionalNavZone
          orientation="horizontal"
          lockCross
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "10px",
            marginTop: "14px",
            width: "100%",
          }}
        >
          <DialogButton onClick={() => closeModal?.()} style={{ width: "100%", minWidth: 0, margin: 0 }}>
            {tr("cancel")}
          </DialogButton>
          <DialogButton
            onClick={() => {
              closeModal?.();
              onConfirm();
            }}
            style={{ width: "100%", minWidth: 0, margin: 0, color: actionColors.danger, fontWeight: 800 }}
          >
            {tr("cleanOrphanArtwork", { size: formatBytes(totalBytes) })}
          </DialogButton>
        </DirectionalNavZone>
      </div>
    </ModalRoot>
  );
  showModal(<Content />);
}

export function showCollectionPickerModal({
  collections,
  selectedCollectionId,
  onSelect,
}: {
  collections: UserCollectionSummary[];
  selectedCollectionId: string;
  onSelect: (collectionId: string) => void;
}) {
  const Picker = ({ closeModal }: { closeModal?: () => void }) => (
    <ModalRoot onCancel={() => closeModal?.()}>
      <div style={{ padding: "10px 16px 18px", minWidth: "500px", maxWidth: "680px" }}>
        <h2>{tr("chooseDeleteCollection")}</h2>
        <div style={{ maxHeight: "48vh", overflowY: "auto", padding: "4px 0" }}>
          {collections.length === 0 ? (
            <div style={{ fontSize: "12px", opacity: 0.7, padding: "10px 4px" }}>{tr("noCollections")}</div>
          ) : (
            collections.map((c) => (
              <ButtonItem
                key={c.id}
                onClick={() => {
                  onSelect(c.id);
                  closeModal?.();
                }}
              >
                {selectedCollectionId === c.id ? "✓ " : ""}
                {c.name} ({c.appIds.length})
              </ButtonItem>
            ))
          )}
        </div>
        <div style={{ marginTop: "12px" }}>
          <DialogButton onClick={() => closeModal?.()} style={{ width: "100%" }}>
            {tr("cancel")}
          </DialogButton>
        </div>
      </div>
    </ModalRoot>
  );
  showModal(<Picker />);
}

export function showBackupRestoreModal({
  defaultCompatTool,
  onRestored,
}: {
  defaultCompatTool: string;
  onRestored: () => Promise<void>;
}) {
  const BackupModal = ({ closeModal }: { closeModal?: () => void }) => {
    const [backups, setBackups] = useState<BackupSummary[]>([]);
    const [selectedFile, setSelectedFile] = useState("");
    const [missing, setMissing] = useState<BackupShortcutEntry[]>([]);
    const [checkedExes, setCheckedExes] = useState<Set<string>>(new Set());
    const [loading, setLoading] = useState(true);
    const [inspecting, setInspecting] = useState(false);
    const [restoring, setRestoring] = useState(false);

    useEffect(() => {
      let cancelled = false;
      void (async () => {
        setLoading(true);
        try {
          const list = await listBackups();
          if (!cancelled) setBackups(list ?? []);
        } catch (e) {
          toaster.toast({ title: tr("pluginName"), body: String(e) });
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, []);

    const handleInspect = async (filename: string) => {
      setSelectedFile(filename);
      setInspecting(true);
      setMissing([]);
      setCheckedExes(new Set());
      try {
        const res = await inspectBackup(filename);
        if (res.error) throw new Error(res.error);
        const list = res.missing ?? [];
        setMissing(list);
        // Pre-select entries whose executable still exists on disk
        setCheckedExes(new Set(list.filter((x) => x.existsOnDisk).map((x) => x.exe)));
      } catch (e) {
        toaster.toast({ title: tr("pluginName"), body: String(e) });
      } finally {
        setInspecting(false);
      }
    };

    const handleRestore = async () => {
      const targets = missing.filter((x) => checkedExes.has(x.exe));
      if (!targets.length || restoring) return;
      setRestoring(true);
      let ok = 0;
      let failed = 0;
      try {
        for (const entry of targets) {
          try {
            await restoreShortcutEntry(entry, defaultCompatTool);
            ok++;
          } catch {
            failed++;
          }
        }
        await onRestored();
        toaster.toast({
          title: tr("pluginName"),
          body: failed > 0 ? tr("restoredWithFailures", { ok, failed }) : tr("restoredShortcuts", { count: ok }),
        });
        closeModal?.();
      } finally {
        setRestoring(false);
      }
    };

    return (
      <ModalRoot onCancel={() => closeModal?.()}>
        <Focusable flow-children="down" style={{ padding: "10px 16px 18px", minWidth: "540px", maxWidth: "720px" }}>
          <h2 style={{ margin: "0 0 10px" }}>
            {selectedFile ? tr("restoreMissingTitle") : tr("backupsAndRestore")}
          </h2>

          {!selectedFile && (
            <>
              <DirectionalNavZone orientation="vertical" style={{ maxHeight: "52vh", overflowY: "auto" }}>
                {loading && <div style={{ padding: "12px" }}>{tr("loading")}</div>}
                {!loading && backups.length === 0 && (
                  <div style={{ padding: "12px", opacity: 0.7 }}>{tr("noBackupsFound")}</div>
                )}
                {!loading &&
                  backups.map((b) => (
                    <ButtonItem
                      key={b.filename}
                      layout="below"
                      description={tr("backupEntryMeta", {
                        count: b.shortcutCount,
                        size: formatBytes(b.sizeBytes),
                      })}
                      onClick={() => void handleInspect(b.filename)}
                    >
                      <span style={{ ...textStyle, display: "flex", alignItems: "center", gap: "8px" }}>
                        <FaHistory />
                        {new Date(b.createdAt).toLocaleString()}
                      </span>
                    </ButtonItem>
                  ))}
              </DirectionalNavZone>
              <div style={{ marginTop: "12px" }}>
                <DialogButton onClick={() => closeModal?.()} style={{ width: "100%" }}>
                  {tr("cancel")}
                </DialogButton>
              </div>
            </>
          )}

          {selectedFile && (
            <>
              <DirectionalNavZone orientation="vertical" style={{ maxHeight: "48vh", overflowY: "auto" }}>
                {inspecting && <div style={{ padding: "12px" }}>{tr("loading")}</div>}
                {!inspecting && missing.length === 0 && (
                  <div style={{ padding: "12px", opacity: 0.72 }}>{tr("noMissingInBackup")}</div>
                )}
                {!inspecting &&
                  missing.map((entry) => (
                    <div
                      key={`${entry.name}-${entry.exe}`}
                      style={{
                        margin: "3px 0",
                        padding: "4px 6px",
                        borderRadius: "7px",
                        background: checkedExes.has(entry.exe) ? "rgba(111,208,140,.10)" : "rgba(255,255,255,.03)",
                      }}
                    >
                      <ToggleField
                        label={<span style={{ fontSize: "12px", fontWeight: 700 }}>{entry.name}</span>}
                        description={
                          <span style={{ fontSize: "9.5px", opacity: 0.68 }}>
                            {entry.existsOnDisk ? entry.exe : `${tr("exeMissingOnDisk")} · ${entry.exe}`}
                          </span>
                        }
                        checked={checkedExes.has(entry.exe)}
                        disabled={restoring}
                        onChange={() =>
                          setCheckedExes((cur) => {
                            const next = new Set(cur);
                            next.has(entry.exe) ? next.delete(entry.exe) : next.add(entry.exe);
                            return next;
                          })
                        }
                      />
                    </div>
                  ))}
              </DirectionalNavZone>
              <DirectionalNavZone
                orientation="horizontal"
                lockCross
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "12px" }}
              >
                <ModalActionButton
                  tone="neutral"
                  onClick={() => {
                    setSelectedFile("");
                    setMissing([]);
                  }}
                  disabled={restoring}
                >
                  {tr("up")}
                </ModalActionButton>
                <ModalActionButton
                  tone="success"
                  onClick={() => void handleRestore()}
                  disabled={restoring || checkedExes.size === 0}
                >
                  {restoring ? tr("loading") : tr("restoreSelected", { count: checkedExes.size })}
                </ModalActionButton>
              </DirectionalNavZone>
            </>
          )}
        </Focusable>
      </ModalRoot>
    );
  };
  showModal(<BackupModal />);
}

export function showSettingsModal({
  watchedFolders,
  defaultCompatTool,
  autoAddCollectionId,
  cleanArtworkOnDelete,
  compatTools,
  userHome,
  busy,
  scanning,
  onSave,
  onRestoredFromBackup,
}: {
  watchedFolders: string[];
  defaultCompatTool: string;
  autoAddCollectionId: string;
  cleanArtworkOnDelete: boolean;
  compatTools: CompatibilityTool[];
  userHome: string;
  busy: boolean;
  scanning: boolean;
  onSave: (
    nextFolders: string[],
    nextCompat: string,
    nextAutoCollection: string,
    nextCleanArtwork: boolean,
    foldersChanged: boolean,
  ) => Promise<Settings | null>;
  onRestoredFromBackup: () => Promise<void>;
}) {
  const SettingsContent = ({ closeModal }: { closeModal?: () => void }) => {
    const [localFolders, setLocalFolders] = useState<string[]>(watchedFolders);
    const [localCompat, setLocalCompat] = useState(defaultCompatTool);
    const [localAutoCollection, setLocalAutoCollection] = useState(autoAddCollectionId);
    const [localCleanArtwork, setLocalCleanArtwork] = useState(cleanArtworkOnDelete);
    const [suggested, setSuggested] = useState<SuggestedFolder[]>([]);
    const [saving, setSaving] = useState(false);

    const refreshSuggested = useCallback(async () => {
      try {
        const list = await getSuggestedFolders();
        setSuggested(list ?? []);
      } catch {
        setSuggested([]);
      }
    }, []);

    useEffect(() => {
      void refreshSuggested();
    }, [refreshSuggested]);

    const applySettings = async (
      nextFolders: string[],
      nextCompat = localCompat,
      nextCollection = localAutoCollection,
      nextCleanArt = localCleanArtwork,
    ) => {
      setSaving(true);
      try {
        const foldersChanged = JSON.stringify(nextFolders) !== JSON.stringify(localFolders);
        const saved = await onSave(nextFolders, nextCompat, nextCollection, nextCleanArt, foldersChanged);
        if (saved) {
          setLocalFolders(saved.watchedFolders ?? []);
          setLocalCompat(saved.defaultCompatTool ?? "");
          setLocalAutoCollection(saved.autoAddCollectionId ?? "");
          setLocalCleanArtwork(saved.cleanArtworkOnDelete ?? true);
          if (foldersChanged) {
            void refreshSuggested();
          }
        }
        return saved;
      } finally {
        setSaving(false);
      }
    };

    const addFolderPath = (path: string) => {
      const normalized = path.trim();
      if (!normalized) return;
      const next = Array.from(new Set([...localFolders, normalized]));
      void applySettings(next).then((saved) => {
        if (saved) toaster.toast({ title: tr("pluginName"), body: tr("folderAdded") });
      });
    };

    const chooseFolder = () => {
      const initial = (localFolders.length > 0 ? localFolders[localFolders.length - 1] : "") || userHome;
      const Picker = ({ closeModal: closePicker }: { closeModal?: () => void }) => (
        <ModalRoot onCancel={() => closePicker?.()}>
          <FolderBrowser
            initialPath={initial}
            userHome={userHome}
            onClose={() => closePicker?.()}
            onSelect={(path) => {
              closePicker?.();
              addFolderPath(path);
            }}
          />
        </ModalRoot>
      );
      showModal(<Picker />);
    };

    const removeFolderLocal = (folder: string) => {
      const next = localFolders.filter((x) => x !== folder);
      void applySettings(next).then((saved) => {
        if (saved) toaster.toast({ title: tr("pluginName"), body: tr("folderRemoved") });
      });
    };

    const confirmClearFolders = () => {
      const Confirm = ({ closeModal: closeConfirm }: { closeModal?: () => void }) => (
        <ModalRoot onCancel={() => closeConfirm?.()}>
          <div style={{ padding: "10px 16px 18px", minWidth: "500px", maxWidth: "660px" }}>
            <h2>{tr("clearFoldersTitle")}</h2>
            <p style={{ fontSize: "14px", lineHeight: 1.45 }}>{tr("clearFoldersDesc")}</p>
            <DirectionalNavZone
              orientation="horizontal"
              lockCross
              style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "16px", width: "100%" }}
            >
              <DialogButton onClick={() => closeConfirm?.()} style={{ width: "100%", minWidth: 0, margin: 0 }}>
                {tr("cancel")}
              </DialogButton>
              <DialogButton
                onClick={() => {
                  closeConfirm?.();
                  void applySettings([]).then((saved) => {
                    if (saved) toaster.toast({ title: tr("pluginName"), body: tr("foldersCleared") });
                  });
                }}
                style={{ width: "100%", minWidth: 0, margin: 0, color: actionColors.danger, fontWeight: 700 }}
              >
                {tr("confirm")}
              </DialogButton>
            </DirectionalNavZone>
          </div>
        </ModalRoot>
      );
      showModal(<Confirm />);
    };

    const chooseCompat = () => {
      const Compat = ({ closeModal: closeCompat }: { closeModal?: () => void }) => (
        <ModalRoot onCancel={() => closeCompat?.()}>
          <div style={{ padding: "10px 14px 16px", minWidth: "520px", maxWidth: "680px" }}>
            <h2>{tr("chooseDefaultProton")}</h2>
            <DirectionalNavZone orientation="vertical" style={{ maxHeight: "58vh", overflowY: "auto" }}>
              <ButtonItem
                layout="below"
                onClick={() => {
                  closeCompat?.();
                  void applySettings(localFolders, "");
                }}
              >
                {localCompat === "" ? "✓ " : ""}
                {tr("steamDefault")}
              </ButtonItem>
              {compatTools.map((tool) => {
                const isSelected = localCompat === tool.strToolName;
                return (
                  <ButtonItem
                    key={tool.strToolName}
                    layout="below"
                    onClick={() => {
                      closeCompat?.();
                      void applySettings(localFolders, tool.strToolName);
                    }}
                  >
                    {isSelected ? "✓ " : ""}
                    {tool.strDisplayName}
                  </ButtonItem>
                );
              })}
              {compatTools.length === 0 && (
                <div style={{ padding: "12px", opacity: 0.7 }}>{tr("compatToolsUnavailable")}</div>
              )}
            </DirectionalNavZone>
          </div>
        </ModalRoot>
      );
      showModal(<Compat />);
    };

    const chooseAutoCollection = () => {
      const collections = listUserCollections();
      const Picker = ({ closeModal: closePicker }: { closeModal?: () => void }) => (
        <ModalRoot onCancel={() => closePicker?.()}>
          <div style={{ padding: "10px 14px 16px", minWidth: "500px", maxWidth: "680px" }}>
            <h2>{tr("autoAddCollection")}</h2>
            <DirectionalNavZone orientation="vertical" style={{ maxHeight: "56vh", overflowY: "auto" }}>
              <ButtonItem
                layout="below"
                onClick={() => {
                  closePicker?.();
                  void applySettings(localFolders, localCompat, "");
                }}
              >
                {localAutoCollection === "" ? "✓ " : ""}
                {tr("noneOption")}
              </ButtonItem>
              {collections.map((c) => (
                <ButtonItem
                  key={c.id}
                  layout="below"
                  onClick={() => {
                    closePicker?.();
                    void applySettings(localFolders, localCompat, c.id);
                  }}
                >
                  {localAutoCollection === c.id ? "✓ " : ""}
                  {c.name} ({c.appIds.length})
                </ButtonItem>
              ))}
            </DirectionalNavZone>
          </div>
        </ModalRoot>
      );
      showModal(<Picker />);
    };

    const compatLabel = localCompat
      ? compatTools.find((x) => x.strToolName === localCompat)?.strDisplayName || localCompat
      : tr("steamDefault");
    const autoColName = localAutoCollection
      ? listUserCollections().find((c) => c.id === localAutoCollection)?.name || localAutoCollection
      : tr("noneOption");
    const locked = saving || (busy && !scanning);

    return (
      <ModalRoot onCancel={() => closeModal?.()}>
        <Focusable flow-children="down" style={{ padding: "10px 14px 16px", minWidth: "540px", maxWidth: "700px" }}>
          <h2 style={{ margin: "0 0 12px" }}>{tr("scanSettings")}</h2>
          <div style={{ maxHeight: "64vh", overflowY: "auto", paddingRight: "2px" }}>
            <DirectionalNavZone orientation="vertical" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {localFolders.map((folder) => (
                <DirectionalNavZone
                  orientation="horizontal"
                  key={folder}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "6px 7px",
                    borderRadius: "8px",
                    background: "rgba(255,255,255,.035)",
                    width: "calc(100% - 4px)",
                    margin: "0 2px",
                    boxSizing: "border-box",
                    overflow: "hidden",
                  }}
                >
                  <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: "13px",
                        fontWeight: 750,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {(() => {
                        const parts = folder.split("/").filter(Boolean);
                        return parts.length > 0 ? parts[parts.length - 1] : folder;
                      })()}
                    </div>
                    <div style={{ fontSize: "9px", opacity: 0.55, wordBreak: "break-all" }}>{folder}</div>
                  </div>
                  <CompactIconButton
                    label={tr("removeFolder", { folder })}
                    tone="danger"
                    onClick={() => removeFolderLocal(folder)}
                    disabled={locked}
                  >
                    <FaTrash />
                  </CompactIconButton>
                </DirectionalNavZone>
              ))}

              <DirectionalNavZone
                orientation="horizontal"
                style={{
                  display: "grid",
                  gridTemplateColumns: localFolders.length > 0 ? "1fr 1fr" : "1fr",
                  gap: "10px",
                  margin: "4px 0",
                }}
              >
                <ActionButton tone="primary" onClick={chooseFolder} disabled={locked}>
                  <FaFolderOpen style={{ marginRight: "7px" }} />
                  {tr("addScanFolder")}
                </ActionButton>
                {localFolders.length > 0 && (
                  <ActionButton tone="danger" onClick={confirmClearFolders} disabled={locked}>
                    {tr("removeAllScanFolders")}
                  </ActionButton>
                )}
              </DirectionalNavZone>

              {suggested.length > 0 && (
                <>
                  <div style={{ fontSize: "11px", fontWeight: 800, opacity: 0.72, margin: "4px 2px 0" }}>
                    {tr("suggestedFolders")}
                  </div>
                  <DirectionalNavZone
                    orientation="horizontal"
                    style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}
                  >
                    {suggested.map((s) => (
                      <ActionButton key={s.path} tone="success" onClick={() => addFolderPath(s.path)} disabled={locked}>
                        {s.isRemovable ? <FaSdCard style={{ marginRight: "6px" }} /> : <FaPlus style={{ marginRight: "6px" }} />}
                        {s.name}
                      </ActionButton>
                    ))}
                  </DirectionalNavZone>
                </>
              )}

              <div style={{ fontSize: "12px", fontWeight: 800, opacity: 0.82, margin: "8px 2px 0" }}>
                {tr("protonShortcutSettings")}
              </div>
              <ActionButton tone="primary" onClick={chooseCompat} disabled={locked}>
                <span style={{ opacity: 0.72, marginRight: "5px" }}>{tr("defaultProton")}:</span>
                <strong style={{ fontWeight: 800 }}>{compatLabel}</strong>
              </ActionButton>

              <ActionButton tone="primary" onClick={chooseAutoCollection} disabled={locked}>
                <span style={{ opacity: 0.72, marginRight: "5px" }}>{tr("autoAddCollection")}:</span>
                <strong style={{ fontWeight: 800 }}>{autoColName}</strong>
              </ActionButton>

              <div style={{ padding: "2px 4px" }}>
                <ToggleField
                  label={<span style={{ fontSize: "12px", fontWeight: 700 }}>{tr("cleanArtworkOnDelete")}</span>}
                  description={<span style={{ fontSize: "10px", opacity: 0.68 }}>{tr("cleanArtworkOnDeleteDesc")}</span>}
                  checked={localCleanArtwork}
                  disabled={locked}
                  onChange={(checked) => {
                    setLocalCleanArtwork(checked);
                    void applySettings(localFolders, localCompat, localAutoCollection, checked);
                  }}
                />
              </div>

              <div style={{ fontSize: "12px", fontWeight: 800, opacity: 0.82, margin: "6px 2px 0" }}>
                {tr("backupsAndRestore")}
              </div>
              <ActionButton
                tone="neutral"
                onClick={() =>
                  showBackupRestoreModal({
                    defaultCompatTool: localCompat,
                    onRestored: onRestoredFromBackup,
                  })
                }
                disabled={locked}
              >
                <FaHistory style={{ marginRight: "7px" }} />
                {tr("viewBackups")}
              </ActionButton>
            </DirectionalNavZone>
          </div>
        </Focusable>
      </ModalRoot>
    );
  };
  showModal(<SettingsContent />);
}
