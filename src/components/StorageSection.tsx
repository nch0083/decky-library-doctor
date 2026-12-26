import { DialogButton, ModalRoot, PanelSection, PanelSectionRow, ToggleField, showModal } from "@decky/ui";
import { toaster } from "@decky/api";
import { useMemo, useState } from "react";
import { FaSortAmountDown, FaSortAlphaDown, FaTrash } from "react-icons/fa";
import { backupShortcuts, deleteArtworkForAppIds, deleteGameDirectory } from "../api";
import { tr } from "../i18n";
import { removeAppsFromAllCollections, removeShortcutsReliably } from "../steam";
import type { StorageGame, StorageSummary } from "../types";
import { actionColors, formatBytes, shortDisplayPath } from "../utils";
import { ActionButton, CompactIconButton, DirectionalNavZone, QuickSearchInput } from "./Common";

const GROUP_PAGE_SIZE = 30;

type StorageSectionProps = {
  storageSummary: StorageSummary | null;
  storageBusy: boolean;
  userHome: string;
  cleanArtworkOnDelete: boolean;
  onLoadStorage: (force: boolean) => Promise<void>;
  onWaitShortcutsRemoved: (appIds: number[]) => Promise<void>;
  onAfterDelete: (removedAppIds: number[]) => Promise<void>;
};

export function StorageSection({
  storageSummary,
  storageBusy,
  userHome,
  cleanArtworkOnDelete,
  onLoadStorage,
  onWaitShortcutsRemoved,
  onAfterDelete,
}: StorageSectionProps) {
  const [selectedStorage, setSelectedStorage] = useState<Set<string>>(new Set());
  const [openStorageGroups, setOpenStorageGroups] = useState<Set<string>>(new Set());
  const [groupLimits, setGroupLimits] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<"size" | "name">("size");
  const [deleting, setDeleting] = useState(false);

  const busy = storageBusy || deleting;

  const storageGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const groups = [
      { key: "internal", label: tr("storageInternal"), games: [] as StorageGame[], bytes: 0 },
      { key: "removable", label: tr("storageRemovable"), games: [] as StorageGame[], bytes: 0 },
    ];
    for (const game of storageSummary?.games ?? []) {
      if (q && !game.name.toLowerCase().includes(q) && !game.root.toLowerCase().includes(q)) {
        continue;
      }
      const target = game.storageRoot ? groups[1] : groups[0];
      target.games.push(game);
      target.bytes += game.sizeBytes;
    }
    for (const g of groups) {
      g.games.sort((a, b) =>
        sortMode === "name"
          ? a.name.localeCompare(b.name) || b.sizeBytes - a.sizeBytes
          : b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name),
      );
    }
    return groups.filter((g) => g.games.length > 0);
  }, [storageSummary, searchQuery, sortMode]);

  const selectedStorageGames = useMemo(
    () => storageSummary?.games.filter((g) => selectedStorage.has(g.root)) ?? [],
    [storageSummary, selectedStorage],
  );
  const selectedStorageBytes = useMemo(
    () => selectedStorageGames.reduce((sum, g) => sum + g.sizeBytes, 0),
    [selectedStorageGames],
  );

  const handleLoad = async (force: boolean) => {
    setSelectedStorage(new Set());
    setOpenStorageGroups(new Set());
    setGroupLimits({});
    await onLoadStorage(force);
  };

  const executeDeleteGames = async (targets: StorageGame[]) => {
    if (!targets.length) return;
    setDeleting(true);
    let freed = 0;
    try {
      const backup = await backupShortcuts();
      if (!backup.success) throw new Error(backup.error || "Backup failed");

      const appIds: number[] = [];
      const freedPaths = new Map<string, number>();
      for (const game of targets) {
        const removed = await deleteGameDirectory(game.root, game.exe);
        if (!removed.success) {
          if (targets.length === 1) {
            throw new Error(removed.error || tr("storageFailed"));
          }
          continue;
        }
        if (!removed.alreadyMissing && game.root && !freedPaths.has(game.root)) {
          freedPaths.set(game.root, game.sizeBytes);
        }
        appIds.push(...game.appIds);
      }
      for (const bytes of freedPaths.values()) freed += bytes;

      if (appIds.length) {
        await removeAppsFromAllCollections(appIds);
        await removeShortcutsReliably(appIds);
        if (cleanArtworkOnDelete) {
          await deleteArtworkForAppIds(appIds);
        }
        await onWaitShortcutsRemoved(appIds);
      }

      setSelectedStorage((cur) => {
        const next = new Set(cur);
        for (const t of targets) next.delete(t.root);
        return next;
      });
      await onLoadStorage(false);
      await onAfterDelete(appIds);
      toaster.toast({ title: tr("pluginName"), body: `${tr("storageFreed")} ${formatBytes(freed)}` });
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: `${tr("storageFailed")}: ${String(e)}` });
    } finally {
      setDeleting(false);
    }
  };

  const confirmDeleteSingle = (game: StorageGame) => {
    if (busy || !game.canDelete) return;
    const Confirm = ({ closeModal }: { closeModal?: () => void }) => (
      <ModalRoot onCancel={() => closeModal?.()}>
        <div style={{ padding: "10px 16px 18px", minWidth: "520px", maxWidth: "700px" }}>
          <h2>{tr("storageDeleteTitle")}</h2>
          <div style={{ fontSize: "14px", fontWeight: 800, margin: "8px 0" }}>
            {game.name} · {formatBytes(game.sizeBytes)}
          </div>
          <div style={{ fontSize: "10px", opacity: 0.65, wordBreak: "break-all", marginBottom: "10px" }}>
            {game.root}
          </div>
          <p style={{ fontSize: "13px", lineHeight: 1.45, color: actionColors.danger, fontWeight: 800 }}>
            {tr("storageDeleteWarn")}
          </p>
          {game.shortcutCount > 1 && (
            <p style={{ fontSize: "12px", color: actionColors.warning, fontWeight: 700 }}>
              {tr("storageShortcutsIncluded", { count: game.shortcutCount })}
            </p>
          )}
          <DirectionalNavZone
            orientation="horizontal"
            lockCross
            style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "14px" }}
          >
            <DialogButton onClick={() => closeModal?.()}>{tr("cancel")}</DialogButton>
            <DialogButton
              onClick={() => {
                closeModal?.();
                void executeDeleteGames([game]);
              }}
              style={{ color: actionColors.danger, fontWeight: 800 }}
            >
              {tr("storageDelete")}
            </DialogButton>
          </DirectionalNavZone>
        </div>
      </ModalRoot>
    );
    showModal(<Confirm />);
  };

  const confirmDeleteSelected = () => {
    const targets = selectedStorageGames.filter((g) => g.canDelete);
    if (!targets.length || busy) return;
    const totalShortcuts = new Set(targets.flatMap((g) => g.appIds)).size;
    const Confirm = ({ closeModal }: { closeModal?: () => void }) => (
      <ModalRoot onCancel={() => closeModal?.()}>
        <div style={{ padding: "10px 16px 18px", minWidth: "540px", maxWidth: "720px" }}>
          <h2>{tr("storageDeleteTitle")}</h2>
          <div style={{ fontSize: "14px", fontWeight: 900, margin: "8px 0" }}>
            {tr("storageSelected")} {targets.length} · {formatBytes(targets.reduce((s, g) => s + g.sizeBytes, 0))}
          </div>
          <p style={{ fontSize: "13px", lineHeight: 1.45, color: actionColors.danger, fontWeight: 800 }}>
            {tr("storageDeleteWarn")}
          </p>
          {totalShortcuts > targets.length && (
            <p style={{ fontSize: "12px", color: actionColors.warning, fontWeight: 700 }}>
              {tr("storageShortcutsIncluded", { count: totalShortcuts })}
            </p>
          )}
          <div style={{ maxHeight: "32vh", overflowY: "auto" }}>
            {targets.map((game) => (
              <div
                key={game.root}
                style={{
                  padding: "5px 7px",
                  margin: "3px 0",
                  borderRadius: "6px",
                  background: "rgba(255,255,255,.035)",
                }}
              >
                <div style={{ fontSize: "11px", fontWeight: 800 }}>
                  {game.name} · {formatBytes(game.sizeBytes)}
                </div>
                <div style={{ fontSize: "8.5px", opacity: 0.52, wordBreak: "break-all" }}>{game.root}</div>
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
                void executeDeleteGames(targets);
              }}
              style={{ color: actionColors.danger, fontWeight: 800 }}
            >
              {tr("storageDeleteSelected")}
            </DialogButton>
          </DirectionalNavZone>
        </div>
      </ModalRoot>
    );
    showModal(<Confirm />);
  };

  return (
    <PanelSection title={tr("storageTitle")}>
      <PanelSectionRow>
        <div style={{ width: "100%" }}>
          <DirectionalNavZone
            orientation="horizontal"
            style={{
              display: "grid",
              gridTemplateColumns: storageSummary ? "1fr 1fr" : "1fr",
              gap: "8px",
              width: "100%",
            }}
          >
            <ActionButton tone="primary" onClick={() => void handleLoad(false)} disabled={busy}>
              {busy ? tr("loading") : tr("storageLoad")}
            </ActionButton>
            {storageSummary && (
              <ActionButton tone="neutral" onClick={() => void handleLoad(true)} disabled={busy}>
                {tr("storageRecalc")}
              </ActionButton>
            )}
          </DirectionalNavZone>

          {storageSummary && (
            <>
              <div
                style={{
                  marginTop: "7px",
                  padding: "7px 9px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,.04)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "11px",
                }}
              >
                <span>
                  {storageSummary.games.length} {tr("storageGames")}
                </span>
                <strong>
                  {tr("storageTotal")} {formatBytes(storageSummary.totalBytes)}
                </strong>
              </div>
              {storageSummary.games.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <QuickSearchInput value={searchQuery} onChange={setSearchQuery} />
                  </div>
                  <div style={{ marginTop: "6px", flex: "0 0 auto" }}>
                    <CompactIconButton
                      label={sortMode === "size" ? tr("sortByName") : tr("sortBySize")}
                      tone="neutral"
                      onClick={() => setSortMode((m) => (m === "size" ? "name" : "size"))}
                    >
                      {sortMode === "size" ? <FaSortAmountDown /> : <FaSortAlphaDown />}
                    </CompactIconButton>
                  </div>
                </div>
              )}
            </>
          )}

          {selectedStorageGames.length > 0 && (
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
                  {tr("storageSelected")} {selectedStorageGames.length}
                </span>
                <span>{formatBytes(selectedStorageBytes)}</span>
              </div>
              <DirectionalNavZone
                orientation="horizontal"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "7px", marginTop: "7px" }}
              >
                <ActionButton tone="neutral" onClick={() => setSelectedStorage(new Set())} disabled={busy}>
                  {tr("storageClear")}
                </ActionButton>
                <ActionButton tone="danger" onClick={confirmDeleteSelected} disabled={busy}>
                  {tr("storageDeleteSelected")}
                </ActionButton>
              </DirectionalNavZone>
            </div>
          )}
        </div>
      </PanelSectionRow>

      {storageSummary && storageSummary.games.length === 0 && (
        <PanelSectionRow>
          <div style={{ fontSize: "11px", opacity: 0.62, padding: "4px" }}>{tr("storageEmpty")}</div>
        </PanelSectionRow>
      )}

      {storageSummary &&
        storageGroups.map((group) => {
          const open = openStorageGroups.has(group.key) || searchQuery.trim().length > 0;
          const limit = groupLimits[group.key] ?? GROUP_PAGE_SIZE;
          const remaining = Math.max(0, group.games.length - limit);
          const selectableRoots = group.games.filter((g) => g.canDelete).map((g) => g.root);
          const allSelectedInGroup =
            selectableRoots.length > 0 && selectableRoots.every((r) => selectedStorage.has(r));

          return (
            <div
              key={group.key}
              style={{ margin: "4px 0 8px", borderRadius: "8px", background: "rgba(255,255,255,.025)", overflow: "hidden" }}
            >
              <PanelSectionRow>
                <DialogButton
                  onClick={() =>
                    setOpenStorageGroups((cur) => {
                      const next = new Set(cur);
                      next.has(group.key) ? next.delete(group.key) : next.add(group.key);
                      return next;
                    })
                  }
                  style={{ width: "100%", minWidth: 0, minHeight: "30px", height: "30px", margin: "1px 0", padding: "0 8px" }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", width: "100%" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 850 }}>
                      {open ? "▾" : "▸"} {group.label} · {group.games.length}
                    </span>
                    <strong style={{ fontSize: "11.5px", color: actionColors.primary }}>{formatBytes(group.bytes)}</strong>
                  </div>
                </DialogButton>
              </PanelSectionRow>

              {open && selectableRoots.length > 1 && (
                <PanelSectionRow>
                  <ActionButton
                    tone="neutral"
                    onClick={() =>
                      setSelectedStorage((cur) => {
                        const next = new Set(cur);
                        if (allSelectedInGroup) {
                          for (const r of selectableRoots) next.delete(r);
                        } else {
                          for (const r of selectableRoots) next.add(r);
                        }
                        return next;
                      })
                    }
                    disabled={busy}
                  >
                    {allSelectedInGroup ? tr("clearSelection") : tr("selectAll")} ({selectableRoots.length})
                  </ActionButton>
                </PanelSectionRow>
              )}

              {open &&
                group.games.slice(0, limit).map((game) => (
                  <PanelSectionRow key={game.root}>
                    <div
                      style={{
                        width: "calc(100% - 4px)",
                        margin: "0 2px",
                        padding: "6px 7px",
                        boxSizing: "border-box",
                        borderRadius: "8px",
                        background: "rgba(255,255,255,.03)",
                      }}
                    >
                      <ToggleField
                        label={
                          <span style={{ fontSize: "11.5px", fontWeight: 800 }}>
                            {game.name} · <span style={{ color: actionColors.primary }}>{formatBytes(game.sizeBytes)}</span>
                          </span>
                        }
                        checked={selectedStorage.has(game.root)}
                        disabled={!game.canDelete || busy}
                        onChange={() =>
                          setSelectedStorage((cur) => {
                            const next = new Set(cur);
                            next.has(game.root) ? next.delete(game.root) : next.add(game.root);
                            return next;
                          })
                        }
                      />
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 6px 2px" }}>
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: "8.5px",
                            opacity: 0.48,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {shortDisplayPath(game.root, userHome)}
                          {game.cached ? ` · ${tr("storageCached")}` : ""}
                        </div>
                        <CompactIconButton
                          label={tr("storageDelete")}
                          tone="danger"
                          onClick={() => confirmDeleteSingle(game)}
                          disabled={busy || !game.canDelete}
                        >
                          <FaTrash />
                        </CompactIconButton>
                      </div>
                      {!game.canDelete && game.reason && (
                        <div style={{ fontSize: "8.5px", color: actionColors.warning, marginTop: "3px", padding: "0 6px" }}>
                          {game.reason}
                        </div>
                      )}
                    </div>
                  </PanelSectionRow>
                ))}

              {open && remaining > 0 && (
                <PanelSectionRow>
                  <ActionButton
                    tone="neutral"
                    onClick={() =>
                      setGroupLimits((cur) => ({
                        ...cur,
                        [group.key]: (cur[group.key] ?? GROUP_PAGE_SIZE) + GROUP_PAGE_SIZE,
                      }))
                    }
                  >
                    {tr("storageMore")} ({Math.min(GROUP_PAGE_SIZE, remaining)})
                  </ActionButton>
                </PanelSectionRow>
              )}
            </div>
          );
        })}
    </PanelSection>
  );
}
