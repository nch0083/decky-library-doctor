import { DialogButton, ModalRoot, PanelSection, PanelSectionRow, ToggleField, showModal } from "@decky/ui";
import { toaster } from "@decky/api";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  adjustDeletePath,
  backupShortcuts,
  deleteArtworkForAppIds,
  deleteGameDirectory,
  prepareCollectionCleanup,
} from "../api";
import { tr } from "../i18n";
import {
  listUserCollections,
  readCollectionAppIds,
  removeAppsFromAllCollections,
  removeShortcutsReliably,
} from "../steam";
import type { DelEntry, UserCollectionSummary } from "../types";
import { actionColors, formatBytes } from "../utils";
import { ActionButton, DirectionalNavZone, PathWithBoldFilename, QuickSearchInput } from "./Common";
import { showCollectionPickerModal } from "./Modals";

function deduplicatedBytes(entries: DelEntry[]): number {
  const byPath = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.exists || !entry.deletePath) continue;
    if (!byPath.has(entry.deletePath)) {
      byPath.set(entry.deletePath, entry.sizeBytes);
    }
  }
  let total = 0;
  for (const bytes of byPath.values()) total += bytes;
  return total;
}

type CollectionCleanupSectionProps = {
  userHome: string;
  externalRefreshToken: number;
  disabled: boolean;
  cleanArtworkOnDelete: boolean;
  onWaitShortcutsRemoved: (appIds: number[]) => Promise<void>;
  onAfterDelete: (removedAppIds: number[]) => Promise<void>;
};

export function CollectionCleanupSection({
  userHome,
  externalRefreshToken,
  disabled,
  cleanArtworkOnDelete,
  onWaitShortcutsRemoved,
  onAfterDelete,
}: CollectionCleanupSectionProps) {
  const [collections, setCollections] = useState<UserCollectionSummary[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState("");
  const [delEntries, setDelEntries] = useState<DelEntry[]>([]);
  const [selectedDel, setSelectedDel] = useState<Set<number>>(new Set());
  const [openDelGame, setOpenDelGame] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const busy = disabled || loading || deleting;

  const refreshCollections = useCallback(() => {
    const next = listUserCollections();
    setCollections(next);
    setSelectedCollectionId((cur) => (cur && next.some((c) => c.id === cur) ? cur : ""));
    return next;
  }, []);

  useEffect(() => {
    refreshCollections();
  }, [refreshCollections]);

  const selectedCollection = useMemo(
    () => collections.find((c) => c.id === selectedCollectionId) ?? null,
    [collections, selectedCollectionId],
  );

  const loadCollectionEntries = useCallback(async (collectionId: string) => {
    if (!collectionId) {
      setDelEntries([]);
      setSelectedDel(new Set());
      setOpenDelGame(null);
      return;
    }
    const appIds = readCollectionAppIds(collectionId);
    if (!appIds.length) {
      setDelEntries([]);
      setSelectedDel(new Set());
      setOpenDelGame(null);
      return;
    }
    setLoading(true);
    try {
      const prepared = await prepareCollectionCleanup(appIds);
      const next = prepared.entries ?? [];
      setDelEntries(next);
      setSelectedDel((cur) => new Set([...cur].filter((id) => next.some((x) => x.appId === id && x.canDelete))));
      setOpenDelGame((cur) => (cur != null && next.some((x) => x.appId === cur) ? cur : null));
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: String(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCollectionId) {
      void loadCollectionEntries(selectedCollectionId);
    } else {
      setDelEntries([]);
      setSelectedDel(new Set());
      setOpenDelGame(null);
    }
  }, [selectedCollectionId, externalRefreshToken, loadCollectionEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return delEntries;
    return delEntries.filter(
      (x) =>
        x.name.toLowerCase().includes(q) ||
        x.deletePath.toLowerCase().includes(q) ||
        x.exe.toLowerCase().includes(q),
    );
  }, [delEntries, searchQuery]);

  const totalBytes = useMemo(() => deduplicatedBytes(delEntries), [delEntries]);
  const selectedTargets = useMemo(
    () => delEntries.filter((x) => selectedDel.has(x.appId) && x.canDelete),
    [delEntries, selectedDel],
  );
  const selectedBytes = useMemo(() => deduplicatedBytes(selectedTargets), [selectedTargets]);

  const selectableFilteredIds = useMemo(
    () => filteredEntries.filter((x) => x.canDelete).map((x) => x.appId),
    [filteredEntries],
  );
  const allFilteredSelected =
    selectableFilteredIds.length > 0 && selectableFilteredIds.every((id) => selectedDel.has(id));

  const openPicker = () => {
    const list = refreshCollections();
    showCollectionPickerModal({
      collections: list,
      selectedCollectionId,
      onSelect: (id) => {
        setSelectedCollectionId(id);
        setSelectedDel(new Set());
        setOpenDelGame(null);
        setSearchQuery("");
      },
    });
  };

  const handleAdjustPath = async (entry: DelEntry, direction: "wider" | "narrower") => {
    try {
      const info = await adjustDeletePath(entry.deletePath, entry.exe, direction, entry.appId);
      setDelEntries((cur) =>
        cur.map((x) =>
          x.appId === entry.appId
            ? {
                ...x,
                deletePath: info.deletePath,
                canDelete: info.canDelete,
                exists: info.exists,
                reason: info.reason,
                sizeBytes: info.sizeBytes,
                cached: info.cached,
                overlappingAppIds: info.overlappingAppIds ?? [],
              }
            : x,
        ),
      );
      if (!info.canDelete) {
        setSelectedDel((cur) => {
          const next = new Set(cur);
          next.delete(entry.appId);
          return next;
        });
      }
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: String(e) });
    }
  };

  const deleteTargets = async (targets: DelEntry[]) => {
    if (!targets.length) return;
    setDeleting(true);
    let ok = 0;
    let failed = 0;
    const freedPaths = new Map<string, number>();
    try {
      const backup = await backupShortcuts();
      if (!backup.success) {
        toaster.toast({ title: tr("pluginName"), body: tr("backupFailed", { error: backup.error ?? "" }) });
        return;
      }

      const removedIds: number[] = [];
      for (const entry of targets) {
        try {
          const r = await deleteGameDirectory(entry.deletePath, entry.exe);
          if (!r.success) {
            failed++;
            continue;
          }
          if (!r.alreadyMissing && entry.deletePath && !freedPaths.has(entry.deletePath)) {
            freedPaths.set(entry.deletePath, entry.sizeBytes);
          }
          removedIds.push(entry.appId);
          ok++;
        } catch {
          failed++;
        }
      }

      if (removedIds.length) {
        await removeAppsFromAllCollections(removedIds);
        await removeShortcutsReliably(removedIds);
        if (cleanArtworkOnDelete) {
          await deleteArtworkForAppIds(removedIds);
        }
        await onWaitShortcutsRemoved(removedIds);
        refreshCollections();
        if (selectedCollectionId) {
          await loadCollectionEntries(selectedCollectionId);
        }
        await onAfterDelete(removedIds);
      }

      let freedBytes = 0;
      for (const bytes of freedPaths.values()) freedBytes += bytes;

      toaster.toast({
        title: tr("pluginName"),
        body:
          failed === 0 && freedBytes > 0
            ? tr("deleteCompletedWithSpace", { ok, size: formatBytes(freedBytes) })
            : tr("deleteCompleted", { ok, failed }),
      });
      setSelectedDel(new Set());
      setOpenDelGame(null);
    } finally {
      setDeleting(false);
    }
  };

  const confirmDelete = () => {
    if (!selectedTargets.length || busy) return;
    const targetIds = new Set(selectedTargets.map((x) => x.appId));
    const otherIds = new Set<number>();
    for (const entry of selectedTargets) {
      for (const id of entry.overlappingAppIds ?? []) {
        if (!targetIds.has(id)) otherIds.add(id);
      }
    }
    const otherCount = otherIds.size;

    const Confirm = ({ closeModal }: { closeModal?: () => void }) => (
      <ModalRoot onCancel={() => closeModal?.()}>
        <div style={{ padding: "10px 16px 18px", minWidth: "540px", maxWidth: "720px" }}>
          <h2>{tr("destructiveDeleteTitle", { count: selectedTargets.length })}</h2>
          <div style={{ fontSize: "13px", fontWeight: 900, marginBottom: "6px", color: actionColors.primary }}>
            {tr("storageFreed")}: {formatBytes(selectedBytes)}
          </div>
          <p style={{ fontSize: "13px", lineHeight: 1.45 }}>{tr("destructiveDeleteDesc")}</p>
          <p style={{ fontSize: "13px", lineHeight: 1.45, color: actionColors.danger, fontWeight: 800 }}>
            {tr("destructiveDeleteWarning")}
          </p>
          {otherCount > 0 && (
            <p style={{ fontSize: "12px", color: actionColors.warning, fontWeight: 800 }}>
              {tr("otherShortcutWarning", { count: otherCount })}
            </p>
          )}
          <div style={{ maxHeight: "34vh", overflowY: "auto", padding: "5px 0" }}>
            {selectedTargets.map((x) => (
              <div
                key={x.appId}
                style={{
                  padding: "6px 8px",
                  margin: "4px 0",
                  borderRadius: "7px",
                  background: "rgba(255,255,255,.035)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "12px", fontWeight: 800 }}>
                  <span>{x.name}</span>
                  <span style={{ color: actionColors.primary }}>
                    {x.exists ? formatBytes(x.sizeBytes) : tr("folderMissingBadge")}
                  </span>
                </div>
                <div style={{ fontSize: "9px", opacity: 0.72, wordBreak: "break-all" }}>
                  <PathWithBoldFilename path={x.deletePath} userHome={userHome} />
                </div>
              </div>
            ))}
          </div>
          <DirectionalNavZone
            orientation="horizontal"
            lockCross
            style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "14px" }}
          >
            <DialogButton onClick={() => closeModal?.()}>{tr("cancel")}</DialogButton>
            <DialogButton
              onClick={() => {
                closeModal?.();
                void deleteTargets(selectedTargets);
              }}
              style={{ color: actionColors.danger, fontWeight: 800 }}
            >
              {tr("deleteGameFiles")}
            </DialogButton>
          </DirectionalNavZone>
        </div>
      </ModalRoot>
    );
    showModal(<Confirm />);
  };

  return (
    <PanelSection title={tr("delQueue")}>
      <PanelSectionRow>
        <div style={{ width: "100%" }}>
          <DirectionalNavZone
            orientation="horizontal"
            style={{
              display: "grid",
              gridTemplateColumns: selectedCollection ? "2fr 1fr" : "1fr",
              gap: "8px",
              width: "100%",
            }}
          >
            <ActionButton tone="primary" onClick={openPicker} disabled={busy}>
              {selectedCollection ? `${selectedCollection.name}` : tr("chooseDeleteCollection")}
            </ActionButton>
            {selectedCollection && (
              <ActionButton
                tone="neutral"
                onClick={() => {
                  refreshCollections();
                  void loadCollectionEntries(selectedCollection.id);
                }}
                disabled={busy}
              >
                {loading ? tr("loading") : tr("refresh")}
              </ActionButton>
            )}
          </DirectionalNavZone>

          {selectedCollection && !loading && delEntries.length > 0 && (
            <>
              <div
                style={{
                  marginTop: "7px",
                  padding: "7px 9px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,.04)",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                  fontSize: "11px",
                }}
              >
                <span>
                  {delEntries.length} {tr("storageGames")}
                </span>
                <strong>
                  {tr("storageTotal")} {formatBytes(totalBytes)}
                </strong>
              </div>
              <QuickSearchInput value={searchQuery} onChange={setSearchQuery} />
              {selectableFilteredIds.length > 1 && (
                <ActionButton
                  tone="neutral"
                  onClick={() =>
                    setSelectedDel((cur) => {
                      const next = new Set(cur);
                      if (allFilteredSelected) {
                        for (const id of selectableFilteredIds) next.delete(id);
                      } else {
                        for (const id of selectableFilteredIds) next.add(id);
                      }
                      return next;
                    })
                  }
                  disabled={busy}
                >
                  {allFilteredSelected ? tr("clearSelection") : tr("selectAll")} ({selectableFilteredIds.length})
                </ActionButton>
              )}
            </>
          )}

          {selectedTargets.length > 0 && (
            <div
              style={{
                marginTop: "6px",
                padding: "7px 9px",
                borderRadius: "8px",
                background: "rgba(255,112,112,.08)",
                border: "1px solid rgba(255,112,112,.18)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "11px", fontWeight: 850 }}>
                <span>
                  {tr("storageSelected")} {selectedTargets.length}
                </span>
                <span>{formatBytes(selectedBytes)}</span>
              </div>
              <DirectionalNavZone
                orientation="horizontal"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "7px", marginTop: "7px" }}
              >
                <ActionButton tone="neutral" onClick={() => setSelectedDel(new Set())} disabled={busy}>
                  {tr("storageClear")}
                </ActionButton>
                <ActionButton tone="danger" onClick={confirmDelete} disabled={busy}>
                  {tr("deleteSelectedGames", { count: selectedTargets.length })}
                </ActionButton>
              </DirectionalNavZone>
            </div>
          )}
        </div>
      </PanelSectionRow>

      {loading && (
        <PanelSectionRow>
          <div style={{ fontSize: "11px", opacity: 0.68, padding: "4px 6px" }}>{tr("loading")}</div>
        </PanelSectionRow>
      )}

      {!loading && selectedCollection && delEntries.length === 0 && (
        <PanelSectionRow>
          <div style={{ fontSize: "10px", lineHeight: 1.4, opacity: 0.68, padding: "5px 7px" }}>
            {tr("delCollectionMissing")}
          </div>
        </PanelSectionRow>
      )}

      {!loading &&
        filteredEntries.map((entry) => {
          const gameOpen = openDelGame === entry.appId;
          const checked = selectedDel.has(entry.appId);
          return (
            <div
              key={`del-${entry.appId}`}
              style={{
                marginBottom: "8px",
                borderRadius: "8px",
                background: checked ? "rgba(255,112,112,.10)" : "rgba(255,112,112,.045)",
                border: "1px solid rgba(255,112,112,.15)",
                overflow: "hidden",
              }}
            >
              <PanelSectionRow>
                <DialogButton
                  onClick={() => setOpenDelGame((cur) => (cur === entry.appId ? null : entry.appId))}
                  style={{
                    width: "100%",
                    minWidth: 0,
                    minHeight: "28px",
                    height: "28px",
                    margin: "1px 0",
                    padding: "0 7px",
                    borderRadius: "6px",
                    borderLeft: `3px solid ${actionColors.danger}`,
                  }}
                >
                  <div style={{ width: "100%", display: "flex", alignItems: "center", gap: "7px" }}>
                    <div style={{ fontSize: "14px", fontWeight: 800, color: actionColors.danger }}>
                      {gameOpen ? "▾" : "▸"}
                    </div>
                    <div
                      style={{
                        minWidth: 0,
                        flex: 1,
                        textAlign: "left",
                        fontSize: "12px",
                        fontWeight: 800,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {checked ? "✓ " : ""}
                      {entry.name}
                    </div>
                    <div
                      style={{
                        fontSize: "10.5px",
                        fontWeight: 800,
                        color: entry.exists ? actionColors.primary : actionColors.warning,
                        flex: "0 0 auto",
                      }}
                    >
                      {entry.exists ? formatBytes(entry.sizeBytes) : "0 B"}
                    </div>
                  </div>
                </DialogButton>
              </PanelSectionRow>

              {gameOpen && (
                <>
                  <PanelSectionRow>
                    <div style={{ width: "calc(100% - 4px)", margin: "0 2px", boxSizing: "border-box", overflow: "hidden" }}>
                      <ToggleField
                        label={<span style={{ fontSize: "11px", fontWeight: 800 }}>{entry.name}</span>}
                        checked={checked}
                        disabled={!entry.canDelete || busy}
                        onChange={() =>
                          setSelectedDel((cur) => {
                            const next = new Set(cur);
                            next.has(entry.appId) ? next.delete(entry.appId) : next.add(entry.appId);
                            return next;
                          })
                        }
                      />
                      <div style={{ fontSize: "9px", margin: "3px 6px", opacity: 0.9 }}>
                        <div style={{ fontSize: "9px", fontWeight: 800, color: actionColors.danger, marginBottom: "2px" }}>
                          {tr("deleteTarget")}
                          {entry.exists ? ` · ${formatBytes(entry.sizeBytes)}` : ` · ${tr("folderMissingBadge")}`}
                        </div>
                        <PathWithBoldFilename path={entry.deletePath} userHome={userHome} />
                      </div>
                      <div style={{ fontSize: "9px", margin: "5px 6px", opacity: 0.56 }}>
                        <div style={{ fontSize: "9px", fontWeight: 700, marginBottom: "2px" }}>{tr("executablePath")}</div>
                        <PathWithBoldFilename path={entry.exe} userHome={userHome} />
                      </div>
                      {entry.reason && (
                        <div style={{ fontSize: "9px", color: actionColors.warning, padding: "2px 6px 5px" }}>
                          {entry.reason}
                        </div>
                      )}
                    </div>
                  </PanelSectionRow>
                  <PanelSectionRow>
                    <DirectionalNavZone
                      orientation="horizontal"
                      style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", width: "100%" }}
                    >
                      <ActionButton tone="warning" onClick={() => void handleAdjustPath(entry, "wider")} disabled={busy}>
                        {tr("pathWider")}
                      </ActionButton>
                      <ActionButton tone="primary" onClick={() => void handleAdjustPath(entry, "narrower")} disabled={busy}>
                        {tr("pathNarrower")}
                      </ActionButton>
                    </DirectionalNavZone>
                  </PanelSectionRow>
                </>
              )}
            </div>
          );
        })}
    </PanelSection>
  );
}
