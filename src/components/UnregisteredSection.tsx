import { DialogButton, Field, ModalRoot, PanelSectionRow, ToggleField, showModal } from "@decky/ui";
import { toaster } from "@decky/api";
import { useMemo, useState } from "react";
import { FaTrash } from "react-icons/fa";
import { deleteGameDirectory, getFolderDeleteInfo } from "../api";
import { tr } from "../i18n";
import type { UnregisteredGameGroup } from "../types";
import { actionColors, formatBytes, scoreMeta } from "../utils";
import { ActionButton, DirectionalNavZone, PathWithBoldFilename, QuickSearchInput } from "./Common";

const MAX_UNREGISTERED_VISIBLE = 120;

type UnregisteredSectionProps = {
  totalCount: number;
  groups: UnregisteredGameGroup[];
  openGames: Set<string>;
  selectedPaths: Set<string>;
  visibleSelection: string[];
  truncated: boolean;
  busy: boolean;
  userHome: string;
  onToggleGame: (root: string) => void;
  onToggleExe: (path: string) => void;
  onSelectRecommended: (paths: string[]) => void;
  onAddSelected: (paths: string[]) => Promise<void>;
  onFolderDeleted: (deletedRoot: string) => void;
};

export function UnregisteredSection({
  totalCount,
  groups,
  openGames,
  selectedPaths,
  visibleSelection,
  truncated,
  busy,
  userHome,
  onToggleGame,
  onToggleExe,
  onSelectRecommended,
  onAddSelected,
  onFolderDeleted,
}: UnregisteredSectionProps) {
  const [deletingFolder, setDeletingFolder] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        if (g.name.toLowerCase().includes(q) || g.root.toLowerCase().includes(q)) return g;
        const matching = g.items.filter(
          (item) =>
            item.name.toLowerCase().includes(q) ||
            (item.suggestedName && item.suggestedName.toLowerCase().includes(q)) ||
            item.path.toLowerCase().includes(q),
        );
        return matching.length ? { ...g, items: matching } : null;
      })
      .filter((g): g is UnregisteredGameGroup => g !== null);
  }, [groups, searchQuery]);

  const handleRequestDeleteFolder = async (group: UnregisteredGameGroup) => {
    const first = group.items[0];
    if (!first || busy || deletingFolder) return;

    setDeletingFolder(true);
    try {
      const info = await getFolderDeleteInfo(group.root, first.path);
      if (!info.canDelete) {
        toaster.toast({
          title: tr("pluginName"),
          body: `${tr("storageFailed")}: ${info.reason || group.root}`,
        });
        return;
      }

      const Confirm = ({ closeModal }: { closeModal?: () => void }) => (
        <ModalRoot onCancel={() => closeModal?.()}>
          <div style={{ padding: "10px 16px 18px", minWidth: "520px", maxWidth: "700px" }}>
            <h2>{tr("deleteUnregisteredTitle")}</h2>
            <div style={{ fontSize: "14px", fontWeight: 850, margin: "8px 0" }}>
              {group.name} · <span style={{ color: actionColors.primary }}>{formatBytes(info.sizeBytes)}</span>
            </div>
            <div style={{ fontSize: "9.5px", opacity: 0.72, wordBreak: "break-all", marginBottom: "10px" }}>
              <PathWithBoldFilename path={info.deletePath} userHome={userHome} />
            </div>
            <p style={{ fontSize: "13px", lineHeight: 1.45, color: actionColors.danger, fontWeight: 800 }}>
              {tr("deleteUnregisteredWarn")}
            </p>
            {info.overlappingAppIds.length > 0 && (
              <p style={{ fontSize: "12px", color: actionColors.warning, fontWeight: 800 }}>
                {tr("otherShortcutWarning", { count: info.overlappingAppIds.length })}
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
                  void (async () => {
                    setDeletingFolder(true);
                    try {
                      const removed = await deleteGameDirectory(info.deletePath, first.path);
                      if (!removed.success) {
                        throw new Error(removed.error || tr("storageFailed"));
                      }
                      onFolderDeleted(group.root);
                      toaster.toast({
                        title: tr("pluginName"),
                        body: tr("folderDeleted", { size: formatBytes(info.sizeBytes) }),
                      });
                    } catch (e) {
                      toaster.toast({
                        title: tr("pluginName"),
                        body: `${tr("storageFailed")}: ${String(e)}`,
                      });
                    } finally {
                      setDeletingFolder(false);
                    }
                  })();
                }}
                style={{ color: actionColors.danger, fontWeight: 800 }}
              >
                {tr("deleteUnregisteredFolder")}
              </DialogButton>
            </DirectionalNavZone>
          </div>
        </ModalRoot>
      );
      showModal(<Confirm />);
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: `${tr("storageFailed")}: ${String(e)}` });
    } finally {
      setDeletingFolder(false);
    }
  };

  const disabled = busy || deletingFolder;

  const handleSelectRecommended = () => {
    const recommended: string[] = [];
    for (const g of filteredGroups) {
      const best = g.items.find((x) => x.candidateScore >= 70);
      if (best) recommended.push(best.path);
    }
    onSelectRecommended(recommended);
    toaster.toast({
      title: tr("pluginName"),
      body: recommended.length > 0 ? tr("recommendedExesSelected", { count: recommended.length }) : tr("noRecommendedExes"),
    });
  };

  return (
    <>
      <PanelSectionRow>
        <div style={{ width: "100%" }}>
          <div
            style={{
              fontSize: "13.5px",
              fontWeight: 800,
              padding: "4px 6px 2px",
              borderLeft: `3px solid ${actionColors.success}`,
            }}
          >
            {tr("unregisteredGames")} ({totalCount})
          </div>
          {groups.length > 3 && <QuickSearchInput value={searchQuery} onChange={setSearchQuery} />}
          {filteredGroups.length > 0 && (
            <ActionButton tone="success" onClick={handleSelectRecommended} disabled={disabled}>
              {tr("selectRecommendedExes")}
            </ActionButton>
          )}
        </div>
      </PanelSectionRow>

      {filteredGroups.map((group) => {
        const gameOpen = openGames.has(group.root) || searchQuery.trim().length > 0;
        const groupSelectedCount = group.items.filter((i) => selectedPaths.has(i.path)).length;
        return (
          <div
            key={`ug-${group.root}`}
            style={{
              marginBottom: "8px",
              borderRadius: "8px",
              background: "rgba(111,208,140,.045)",
              border: "1px solid rgba(111,208,140,.14)",
              overflow: "hidden",
            }}
          >
            <PanelSectionRow>
              <DialogButton
                onClick={() => onToggleGame(group.root)}
                style={{
                  width: "100%",
                  minWidth: 0,
                  minHeight: "26px",
                  height: "26px",
                  margin: "1px 0",
                  padding: "0 7px",
                  borderRadius: "6px",
                  borderLeft: `3px solid ${actionColors.success}`,
                }}
              >
                <div style={{ width: "100%", display: "flex", alignItems: "center", gap: "7px" }}>
                  <div style={{ fontSize: "14px", fontWeight: 800, color: actionColors.success }}>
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
                    {groupSelectedCount > 0 ? `✓ ` : ""}
                    {group.name}
                  </div>
                  <div style={{ fontSize: "11px", fontWeight: 700, color: actionColors.success }}>
                    {group.items.length}
                  </div>
                </div>
              </DialogButton>
            </PanelSectionRow>

            {gameOpen && (
              <>
                {group.items.slice(0, MAX_UNREGISTERED_VISIBLE).map((exe) => {
                  const meta = scoreMeta(exe);
                  const checked = selectedPaths.has(exe.path);
                  const showSuggested =
                    exe.suggestedName &&
                    exe.suggestedName.toLowerCase() !== exe.name.replace(/\.exe$/i, "").toLowerCase();
                  return (
                    <PanelSectionRow key={exe.path}>
                      <div
                        style={{
                          width: "calc(100% - 4px)",
                          margin: "0 2px",
                          boxSizing: "border-box",
                          overflow: "hidden",
                          borderRadius: "9px",
                          padding: "5px 7px",
                          background: checked ? "rgba(111,208,140,.13)" : "rgba(255,255,255,.018)",
                        }}
                      >
                        <ToggleField
                          label={
                            <span style={{ fontSize: "11px", fontWeight: 700 }}>
                              {exe.name}
                              {showSuggested && (
                                <span style={{ color: actionColors.success, marginLeft: "5px" }}>
                                  → {exe.suggestedName}
                                </span>
                              )}
                            </span>
                          }
                          description={`${meta.rating} · ${meta.label}`}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => onToggleExe(exe.path)}
                        />
                        <div
                          style={{
                            fontSize: "9px",
                            lineHeight: 1.2,
                            opacity: 0.52,
                            wordBreak: "break-all",
                            padding: "0 6px 2px",
                          }}
                        >
                          <PathWithBoldFilename path={exe.path} userHome={userHome} />
                        </div>
                      </div>
                    </PanelSectionRow>
                  );
                })}
                <PanelSectionRow>
                  <ActionButton
                    tone="danger"
                    onClick={() => void handleRequestDeleteFolder(group)}
                    disabled={disabled}
                  >
                    <FaTrash style={{ marginRight: "6px" }} />
                    {tr("deleteUnregisteredFolder")}
                  </ActionButton>
                </PanelSectionRow>
              </>
            )}
          </div>
        );
      })}

      {visibleSelection.length > 0 && (
        <PanelSectionRow>
          <ActionButton tone="success" onClick={() => void onAddSelected(visibleSelection)} disabled={disabled}>
            {tr("addSelectedToSteam", { count: visibleSelection.length })}
          </ActionButton>
        </PanelSectionRow>
      )}

      {truncated && (
        <PanelSectionRow>
          <Field label={tr("resultsTruncated")} description={tr("scanLimitReached")} />
        </PanelSectionRow>
      )}
    </>
  );
}
