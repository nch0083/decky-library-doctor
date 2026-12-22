import { ButtonItem, DialogButton, Focusable, ModalRoot, showModal } from "@decky/ui";
import { toaster } from "@decky/api";
import { useCallback, useEffect, useState } from "react";
import { FaFolder, FaFolderOpen, FaTrash } from "react-icons/fa";
import { listDirectories } from "../api";
import { tr } from "../i18n";
import type { CompatibilityTool, FolderListing, Settings, UserCollectionSummary } from "../types";
import { actionColors } from "../utils";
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

export function showSettingsModal({
  watchedFolders,
  defaultCompatTool,
  compatTools,
  userHome,
  busy,
  scanning,
  onSave,
}: {
  watchedFolders: string[];
  defaultCompatTool: string;
  compatTools: CompatibilityTool[];
  userHome: string;
  busy: boolean;
  scanning: boolean;
  onSave: (nextFolders: string[], nextCompat: string, foldersChanged: boolean) => Promise<Settings | null>;
}) {
  const SettingsContent = ({ closeModal }: { closeModal?: () => void }) => {
    const [localFolders, setLocalFolders] = useState<string[]>(watchedFolders);
    const [localCompat, setLocalCompat] = useState(defaultCompatTool);
    const [saving, setSaving] = useState(false);

    const applySettings = async (nextFolders: string[], nextCompat = localCompat) => {
      setSaving(true);
      try {
        const foldersChanged = JSON.stringify(nextFolders) !== JSON.stringify(localFolders);
        const saved = await onSave(nextFolders, nextCompat, foldersChanged);
        if (saved) {
          setLocalFolders(saved.watchedFolders ?? []);
          setLocalCompat(saved.defaultCompatTool ?? "");
        }
        return saved;
      } finally {
        setSaving(false);
      }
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
              const normalized = path.trim();
              if (!normalized) {
                closePicker?.();
                return;
              }
              const next = Array.from(new Set([...localFolders, normalized]));
              closePicker?.();
              void applySettings(next).then((saved) => {
                if (saved) toaster.toast({ title: tr("pluginName"), body: tr("folderAdded") });
              });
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

    const compatLabel = localCompat
      ? compatTools.find((x) => x.strToolName === localCompat)?.strDisplayName || localCompat
      : tr("steamDefault");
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
              <div style={{ fontSize: "12px", fontWeight: 800, opacity: 0.82, margin: "8px 2px 0" }}>
                {tr("protonShortcutSettings")}
              </div>
              <ActionButton tone="primary" onClick={chooseCompat} disabled={locked}>
                <span style={{ opacity: 0.72, marginRight: "5px" }}>{tr("defaultProton")}:</span>
                <strong style={{ fontWeight: 800 }}>{compatLabel}</strong>
              </ActionButton>
            </DirectionalNavZone>
          </div>
        </Focusable>
      </ModalRoot>
    );
  };
  showModal(<SettingsContent />);
}
