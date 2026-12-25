import {
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  ToggleField,
  staticClasses,
} from "@decky/ui";
import { definePlugin, toaster } from "@decky/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FaStethoscope, FaSyncAlt, FaTrash } from "react-icons/fa";
import manifest from "@decky/manifest";
import {
  backupShortcuts,
  checkShortcutsPresent,
  deleteArtworkForAppIds,
  deleteOrphanArtwork,
  getArtworkPreview,
  getLibraryStorage,
  getScanResultJson,
  getScanStatus,
  getSettings,
  getShortcutsSnapshot,
  saveSettings,
  startScan,
  stopScan,
} from "./api";
import { CollectionCleanupSection } from "./components/CollectionCleanupSection";
import {
  ActionButton,
  CompactIconButton,
  DirectionalNavZone,
  PathWithBoldFilename,
  SectionToggle,
  SettingsIconButton,
} from "./components/Common";
import { showDeleteConfirm, showSettingsModal } from "./components/Modals";
import { StorageSection } from "./components/StorageSection";
import { UnregisteredSection } from "./components/UnregisteredSection";
import { tr } from "./i18n";
import {
  addAppsToCollection,
  addExeShortcut,
  getGlobalCompatTools,
  removeAppsFromAllCollections,
  removeShortcutsReliably,
} from "./steam";
import type {
  ArtworkPreviewBundle,
  CompatibilityTool,
  DuplicateGroup,
  ScanResult,
  ScanResultEnvelope,
  ScanStatus,
  ShortcutItem,
  StorageSummary,
  UnregisteredGameGroup,
} from "./types";
import { actionColors, artworkText, formatBytes, scanPhaseLabel, shortDisplayPath, sleep } from "./utils";

const POST_REMOVE_DELAYS_MS = [300, 500, 800, 1200, 1600];

type OpenGroupsState = {
  missing: boolean;
  offline: boolean;
  invalid: boolean;
  ignored: boolean;
};

const CLOSED_GROUPS: OpenGroupsState = {
  missing: false,
  offline: false,
  invalid: false,
  ignored: false,
};

function Content() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectedDuplicates, setSelectedDuplicates] = useState<Set<number>>(new Set());
  const [selectedUnregistered, setSelectedUnregistered] = useState<Set<string>>(new Set());
  const [selectedIgnored, setSelectedIgnored] = useState<Set<string>>(new Set());
  const [ignoredExecutables, setIgnoredExecutables] = useState<string[]>([]);
  const [watchedFolders, setWatchedFolders] = useState<string[]>([]);
  const [userHome, setUserHome] = useState("/home/deck");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [stoppingScan, setStoppingScan] = useState(false);
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const [lastScanLabel, setLastScanLabel] = useState(tr("notScannedYet"));
  const [artworkPreviews, setArtworkPreviews] = useState<Record<number, ArtworkPreviewBundle>>({});
  const [compatTools, setCompatTools] = useState<CompatibilityTool[]>([]);
  const [defaultCompatTool, setDefaultCompatTool] = useState("");
  const [autoAddCollectionId, setAutoAddCollectionId] = useState("");
  const [cleanArtworkOnDelete, setCleanArtworkOnDelete] = useState(true);
  const [openGroups, setOpenGroups] = useState<OpenGroupsState>(CLOSED_GROUPS);
  const [openDuplicateGames, setOpenDuplicateGames] = useState<Set<string>>(new Set());
  const [openUnregisteredGames, setOpenUnregisteredGames] = useState<Set<string>>(new Set());
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [collectionRefreshToken, setCollectionRefreshToken] = useState(0);
  const [focusedDashboardCard, setFocusedDashboardCard] = useState<
    "missing" | "duplicates" | "unregistered" | "ignored" | null
  >(null);

  const missingSectionRef = useRef<HTMLDivElement | null>(null);
  const duplicateSectionRef = useRef<HTMLDivElement | null>(null);
  const unregisteredSectionRef = useRef<HTMLDivElement | null>(null);
  const ignoredSectionRef = useRef<HTMLDivElement | null>(null);
  const scanInFlight = useRef(false);
  const sessionAddedPaths = useRef<Set<string>>(new Set());
  const activeScanIdRef = useRef<number>(0);
  const handledScanIdRef = useRef<number>(0);
  const loadingArtworkIds = useRef<Set<number>>(new Set());

  const itemsByStatus = useMemo(() => {
    const byPath = (a: ShortcutItem, b: ShortcutItem) => a.exe.localeCompare(b.exe) || a.name.localeCompare(b.name);
    return {
      missing: (result?.items.filter((x) => x.status === "missing" && !x.utilityShortcut) ?? []).sort(byPath),
      offline: (result?.items.filter((x) => x.status === "storage_offline" && !x.utilityShortcut) ?? []).sort(byPath),
      invalid: (result?.items.filter((x) => x.status === "invalid" && !x.utilityShortcut) ?? []).sort(byPath),
    };
  }, [result]);

  const persistSettings = useCallback(
    async (
      folders: string[],
      ignored: string[] = ignoredExecutables,
      compatTool: string = defaultCompatTool,
      autoCollection: string = autoAddCollectionId,
      cleanArtwork: boolean = cleanArtworkOnDelete,
    ) => {
      try {
        const saved = await saveSettings(folders, ignored, compatTool, autoCollection, cleanArtwork);
        setWatchedFolders(saved.watchedFolders ?? []);
        setIgnoredExecutables(saved.ignoredExecutables ?? []);
        setDefaultCompatTool(saved.defaultCompatTool ?? "");
        setAutoAddCollectionId(saved.autoAddCollectionId ?? "");
        setCleanArtworkOnDelete(saved.cleanArtworkOnDelete ?? true);
        if (saved.userHome) setUserHome(saved.userHome);
        return saved;
      } catch (e) {
        toaster.toast({ title: tr("pluginName"), body: tr("settingsSaveFailed", { error: String(e) }) });
        return null;
      }
    },
    [ignoredExecutables, defaultCompatTool, autoAddCollectionId, cleanArtworkOnDelete],
  );

  const commitScanResult = useCallback(async (data: ScanResult) => {
    const parentDir = (value: string) => value.replace(/\\/g, "/").replace(/\/[^/]+$/, "");
    const visibleUnregistered = data.unregisteredExecutables
      .filter((x) => !sessionAddedPaths.current.has(x.path))
      .sort(
        (a, b) =>
          parentDir(a.path).localeCompare(parentDir(b.path)) ||
          b.candidateScore - a.candidateScore ||
          a.name.localeCompare(b.name) ||
          a.path.localeCompare(b.path),
      );
    setResult({ ...data, unregisteredExecutables: visibleUnregistered });
    setArtworkPreviews({});
    loadingArtworkIds.current.clear();
    setSelected(new Set());
    setSelectedDuplicates(new Set());
    setSelectedUnregistered(new Set());
    setSelectedIgnored(new Set());
    setWatchedFolders(data.watchedFolders ?? []);
    setLastScanLabel(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  }, []);

  const finishUiScan = useCallback(() => {
    scanInFlight.current = false;
    setScanning(false);
    setStoppingScan(false);
    setBusy(false);
  }, []);

  const scan = useCallback(
    async (forceFull = false) => {
      if (scanInFlight.current) return;
      scanInFlight.current = true;
      setBusy(true);
      setScanning(true);
      setStoppingScan(false);
      setResult(null);
      setLastScanLabel(tr("notScannedYet"));
      setSelected(new Set());
      setSelectedDuplicates(new Set());
      setSelectedUnregistered(new Set());
      setSelectedIgnored(new Set());
      try {
        const started = await startScan(forceFull);
        activeScanIdRef.current = started.scanId;
        handledScanIdRef.current = 0;
      } catch (e) {
        finishUiScan();
        toaster.toast({ title: tr("pluginName"), body: tr("scanFailed", { error: String(e) }) });
      }
    },
    [finishUiScan],
  );

  const requestStopScan = useCallback(async () => {
    if (!scanInFlight.current || stoppingScan) return;
    setStoppingScan(true);
    try {
      await stopScan();
    } catch (e) {
      console.warn("[LibraryDoctor] stop_scan failed", e);
      setStoppingScan(false);
    }
  }, [stoppingScan]);

  const waitForScanIdle = useCallback(async () => {
    for (let i = 0; i < 80 && scanInFlight.current; i++) await sleep(50);
  }, []);

  const waitForShortcutsRemoved = useCallback(async (ids: number[]) => {
    if (!ids.length) return;
    for (const delay of POST_REMOVE_DELAYS_MS) {
      await sleep(delay);
      try {
        const status = await checkShortcutsPresent(ids);
        if (status.allRemoved) break;
      } catch {
        break;
      }
    }
  }, []);

  const refreshShortcutsInPlace = useCallback(async () => {
    if (!result) return;
    try {
      const snapshot = await getShortcutsSnapshot();
      setResult((cur) => (cur ? { ...cur, ...snapshot } : cur));
      setSelected(new Set());
      setSelectedDuplicates(new Set());
    } catch (e) {
      console.warn("[LibraryDoctor] shortcut snapshot refresh failed", e);
    }
  }, [result]);

  const loadStorage = useCallback(
    async (force = false) => {
      if (storageBusy) return;
      setStorageBusy(true);
      try {
        const summary = await getLibraryStorage(force);
        setStorageSummary(summary);
      } catch (e) {
        toaster.toast({ title: tr("pluginName"), body: String(e) });
      } finally {
        setStorageBusy(false);
      }
    },
    [storageBusy],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const s = await getSettings();
        if (cancelled) return;
        setWatchedFolders(s.watchedFolders ?? []);
        setIgnoredExecutables(s.ignoredExecutables ?? []);
        setDefaultCompatTool(s.defaultCompatTool ?? "");
        setAutoAddCollectionId(s.autoAddCollectionId ?? "");
        setCleanArtworkOnDelete(s.cleanArtworkOnDelete ?? true);
        if (s.userHome) setUserHome(s.userHome);
      } catch (e) {
        if (!cancelled) {
          toaster.toast({ title: tr("pluginName"), body: tr("settingsLoadFailed", { error: String(e) }) });
        }
      }
    })();
    void getGlobalCompatTools().then((tools) => {
      if (!cancelled) setCompatTools(tools);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!scanning) {
      setScanStatus(null);
      return;
    }
    let cancelled = false;
    let fetchingResult = false;
    const poll = async () => {
      if (fetchingResult) return;
      try {
        const status = await getScanStatus();
        if (cancelled) return;
        setScanStatus(status);
        const wanted = activeScanIdRef.current || status.scanId;
        if (status.scanId !== wanted) return;
        if (!fetchingResult && handledScanIdRef.current !== wanted) {
          if (status.resultError) {
            handledScanIdRef.current = wanted;
            finishUiScan();
            toaster.toast({ title: tr("pluginName"), body: tr("scanFailed", { error: status.resultError }) });
            return;
          }
          if (status.resultReady) {
            fetchingResult = true;
            try {
              const payload = await getScanResultJson(wanted);
              if (cancelled) return;
              const envelope = JSON.parse(payload) as ScanResultEnvelope;
              if (envelope.error) throw new Error(envelope.error);
              if (envelope.ready && envelope.result) {
                handledScanIdRef.current = wanted;
                if (envelope.result.scanCancelled) {
                  toaster.toast({ title: tr("pluginName"), body: tr("scanStopped") });
                } else {
                  await commitScanResult(envelope.result);
                }
                finishUiScan();
              }
            } catch (e) {
              if (!cancelled) {
                handledScanIdRef.current = wanted;
                finishUiScan();
                toaster.toast({ title: tr("pluginName"), body: tr("scanFailed", { error: String(e) }) });
              }
            } finally {
              fetchingResult = false;
            }
          }
        }
      } catch {
        // transient poll failures ignored until next tick
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 250);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [scanning, commitScanResult, finishUiScan]);

  const unregisteredGameGroups = useMemo<UnregisteredGameGroup[]>(() => {
    const map = new Map<string, UnregisteredGameGroup>();
    for (const exe of result?.unregisteredExecutables ?? []) {
      const root = exe.gameRoot || exe.path.replace(/\/[^/]+$/, "") || exe.rootFolder;
      const rootParts = root.split("/").filter(Boolean);
      const name =
        exe.gameName || (rootParts.length > 0 ? rootParts[rootParts.length - 1] : "") || exe.name.replace(/\.exe$/i, "");
      const key = root.toLowerCase();
      let g = map.get(key);
      if (!g) {
        g = { name, root, items: [] };
        map.set(key, g);
      }
      g.items.push(exe);
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        items: g.items.sort((a, b) => b.candidateScore - a.candidateScore || a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.root.localeCompare(b.root));
  }, [result]);

  const duplicateGameGroups = useMemo(() => {
    const map = new Map<string, { name: string; root: string; groups: DuplicateGroup[] }>();
    for (const dg of result?.duplicateGroups ?? []) {
      const root = dg.gameRoot || dg.exe.replace(/\/[^/]+$/, "");
      const rootParts = root.split("/").filter(Boolean);
      const name =
        dg.gameName || (rootParts.length > 0 ? rootParts[rootParts.length - 1] : "") || dg.items[0]?.name || tr("duplicates");
      const key = root.toLowerCase();
      let g = map.get(key);
      if (!g) {
        g = { name, root, groups: [] };
        map.set(key, g);
      }
      g.groups.push(dg);
    }
    return Array.from(map.values()).sort((a, b) => a.root.localeCompare(b.root));
  }, [result]);

  // Lazy-load artwork previews only when a duplicate game group is expanded
  useEffect(() => {
    if (!result || openDuplicateGames.size === 0) return;
    const idsToLoad: number[] = [];
    for (const game of duplicateGameGroups) {
      if (!openDuplicateGames.has(game.root)) continue;
      for (const dg of game.groups) {
        for (const item of dg.items) {
          if (
            item.appId != null &&
            !artworkPreviews[item.appId] &&
            !loadingArtworkIds.current.has(item.appId)
          ) {
            idsToLoad.push(item.appId);
          }
        }
      }
    }
    if (!idsToLoad.length) return;
    let cancelled = false;
    for (const id of idsToLoad) loadingArtworkIds.current.add(id);
    void (async () => {
      for (const id of idsToLoad) {
        try {
          const bundle = await getArtworkPreview(id);
          if (!cancelled) {
            setArtworkPreviews((cur) => ({ ...cur, [id]: bundle }));
          }
        } catch (e) {
          if (!cancelled) {
            setArtworkPreviews((cur) => ({ ...cur, [id]: { items: [], error: String(e) } }));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [result, openDuplicateGames, duplicateGameGroups, artworkPreviews]);

  const closeAllExpandableGroups = () => {
    setOpenGroups(CLOSED_GROUPS);
    setOpenDuplicateGames(new Set());
    setOpenUnregisteredGames(new Set());
  };

  const toggleGroup = (key: keyof OpenGroupsState) => {
    setOpenDuplicateGames(new Set());
    setOpenUnregisteredGames(new Set());
    setOpenGroups((v) => ({ ...CLOSED_GROUPS, [key]: !v[key] }));
  };

  const toggleDuplicateGame = (key: string) => {
    setOpenGroups(CLOSED_GROUPS);
    setOpenUnregisteredGames(new Set());
    setOpenDuplicateGames((cur) => (cur.has(key) ? new Set() : new Set([key])));
  };

  const toggleUnregisteredGame = (key: string) => {
    setOpenGroups(CLOSED_GROUPS);
    setOpenDuplicateGames(new Set());
    setOpenUnregisteredGames((cur) => (cur.has(key) ? new Set() : new Set([key])));
  };

  const jumpToSection = (
    key: "missing" | "duplicates" | "unregistered" | "ignored",
    ref: React.RefObject<HTMLDivElement | null>,
  ) => {
    setFocusedDashboardCard(null);
    closeAllExpandableGroups();
    if (key === "missing" || key === "ignored") {
      setOpenGroups({ ...CLOSED_GROUPS, [key]: true });
    }
    window.setTimeout(() => {
      const section = ref.current;
      if (!section) return;
      section.scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(() => {
        const focusTarget = section.querySelector<HTMLElement>(
          'button:not([disabled]), [tabindex]:not([tabindex="-1"]):not([aria-disabled="true"])',
        );
        focusTarget?.focus();
      }, 140);
    }, 80);
  };

  const toggleItem = (item: ShortcutItem) => {
    if (item.appId == null || item.status === "storage_offline") return;
    setSelected((cur) => {
      const n = new Set(cur);
      n.has(item.appId!) ? n.delete(item.appId!) : n.add(item.appId!);
      return n;
    });
  };

  const toggleDuplicate = (item: ShortcutItem) => {
    if (item.appId == null) return;
    setSelectedDuplicates((cur) => {
      const n = new Set(cur);
      n.has(item.appId!) ? n.delete(item.appId!) : n.add(item.appId!);
      return n;
    });
  };

  const autoSelectDuplicateCopies = () => {
    const copies = new Set<number>();
    for (const game of duplicateGameGroups) {
      for (const dg of game.groups) {
        const valid = dg.items.filter((i) => i.appId != null);
        if (valid.length < 2) continue;
        // Keep the shortcut with the most artwork, then launchOptions, then shortest name
        const sorted = [...valid].sort((a, b) => {
          const artDiff = (b.artwork?.count ?? 0) - (a.artwork?.count ?? 0);
          if (artDiff !== 0) return artDiff;
          const optsDiff = Number(Boolean(b.launchOptions)) - Number(Boolean(a.launchOptions));
          if (optsDiff !== 0) return optsDiff;
          return a.name.length - b.name.length;
        });
        for (let i = 1; i < sorted.length; i++) {
          copies.add(sorted[i].appId!);
        }
      }
    }
    setSelectedDuplicates(copies);
  };

  const toggleUnregistered = (path: string) =>
    setSelectedUnregistered((cur) => {
      const n = new Set(cur);
      n.has(path) ? n.delete(path) : n.add(path);
      return n;
    });

  const toggleIgnored = (path: string) =>
    setSelectedIgnored((cur) => {
      const n = new Set(cur);
      n.has(path) ? n.delete(path) : n.add(path);
      return n;
    });

  const handleAfterExternalDelete = useCallback(
    async (removedAppIds: number[]) => {
      if (removedAppIds.length) {
        setCollectionRefreshToken((n) => n + 1);
      }
      await refreshShortcutsInPlace();
    },
    [refreshShortcutsInPlace],
  );

  const handleAfterCollectionDelete = useCallback(
    async (removedAppIds: number[]) => {
      if (storageSummary) {
        await loadStorage(false);
      }
      if (removedAppIds.length) {
        await refreshShortcutsInPlace();
      }
    },
    [storageSummary, loadStorage, refreshShortcutsInPlace],
  );

  const removeAppIds = async (ids: number[]) => {
    if (!ids.length) return;
    setBusy(true);
    try {
      const backup = await backupShortcuts();
      if (!backup.success) {
        toaster.toast({ title: tr("pluginName"), body: tr("backupFailed", { error: backup.error ?? "" }) });
        return;
      }
      await removeAppsFromAllCollections(ids);
      await removeShortcutsReliably(ids);
      if (cleanArtworkOnDelete) {
        await deleteArtworkForAppIds(ids);
      }
      toaster.toast({ title: tr("pluginName"), body: tr("removedRefreshing", { count: ids.length }) });
      await waitForShortcutsRemoved(ids);
      await refreshShortcutsInPlace();
      setCollectionRefreshToken((n) => n + 1);
      if (storageSummary) {
        await loadStorage(false);
      }
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: tr("removeFailed", { error: String(e) }) });
    } finally {
      setBusy(false);
    }
  };

  const confirmRemoval = (ids: number[]) => showDeleteConfirm(ids, () => void removeAppIds(ids));

  const addSelectedExecutables = async (paths: string[] = Array.from(selectedUnregistered)) => {
    const pathSet = new Set(paths);
    const targets = result?.unregisteredExecutables.filter((x) => pathSet.has(x.path)) ?? [];
    if (!targets.length) return;
    setBusy(true);
    let ok = 0;
    const addedAppIds: number[] = [];
    const succeeded: string[] = [];
    const failed: string[] = [];
    try {
      for (const exe of targets) {
        try {
          const appId = await addExeShortcut(exe, defaultCompatTool);
          addedAppIds.push(appId);
          ok++;
          succeeded.push(exe.path);
          sessionAddedPaths.current.add(exe.path);
        } catch (e) {
          failed.push(`${exe.name}: ${String(e)}`);
        }
      }
      if (addedAppIds.length && autoAddCollectionId) {
        await addAppsToCollection(autoAddCollectionId, addedAppIds);
        setCollectionRefreshToken((n) => n + 1);
      }
      if (succeeded.length && result) {
        setResult({
          ...result,
          unregisteredExecutables: result.unregisteredExecutables.filter(
            (x) => !sessionAddedPaths.current.has(x.path),
          ),
        });
        setSelectedUnregistered((cur) => {
          const next = new Set(cur);
          for (const p of succeeded) next.delete(p);
          return next;
        });
      }
      toaster.toast({
        title: tr("pluginName"),
        body: failed.length ? tr("addedWithFailures", { ok, failed: failed.length }) : tr("addedSuccess", { ok }),
      });
    } finally {
      setBusy(false);
    }
  };

  const markSelectedNotGame = async (paths: string[] = Array.from(selectedUnregistered)) => {
    if (!result || !paths.length) return;
    const pathSet = new Set(paths);
    const nextIgnored = Array.from(new Set([...ignoredExecutables, ...paths]));
    const saved = await persistSettings(watchedFolders, nextIgnored);
    if (!saved) return;
    const moved = result.unregisteredExecutables.filter((x) => pathSet.has(x.path));
    setResult({
      ...result,
      unregisteredExecutables: result.unregisteredExecutables.filter((x) => !pathSet.has(x.path)),
      ignoredExecutables: [...result.ignoredExecutables, ...moved],
    });
    setSelectedUnregistered((cur) => {
      const next = new Set(cur);
      for (const p of paths) next.delete(p);
      return next;
    });
  };

  const removeSelectedIgnored = async () => {
    if (!selectedIgnored.size) return;
    const removedSet = new Set(selectedIgnored);
    const nextIgnored = ignoredExecutables.filter((path) => !removedSet.has(path));
    const saved = await persistSettings(watchedFolders, nextIgnored);
    if (!saved) return;
    if (result) {
      const restored = result.ignoredExecutables.filter((x) => removedSet.has(x.path));
      setResult({
        ...result,
        ignoredExecutables: result.ignoredExecutables.filter((x) => !removedSet.has(x.path)),
        unregisteredExecutables: [...result.unregisteredExecutables, ...restored],
      });
    }
    setSelectedIgnored(new Set());
  };

  const handleUnregisteredFolderDeleted = (deletedRoot: string) => {
    const normalizedRoot = deletedRoot.toLowerCase();
    setResult((cur) => {
      if (!cur) return cur;
      const keep = (itemRoot: string | undefined, itemPath: string) => {
        const root = (itemRoot || itemPath.replace(/\/[^/]+$/, "")).toLowerCase();
        return root !== normalizedRoot;
      };
      return {
        ...cur,
        unregisteredExecutables: cur.unregisteredExecutables.filter((x) => keep(x.gameRoot, x.path)),
        ignoredExecutables: cur.ignoredExecutables.filter((x) => keep(x.gameRoot, x.path)),
      };
    });
    setOpenUnregisteredGames((cur) => {
      const next = new Set(cur);
      next.delete(deletedRoot);
      return next;
    });
  };

  const handleCleanOrphanArtwork = async () => {
    const files = result?.orphanArtwork?.files ?? [];
    if (!files.length || busy) return;
    setBusy(true);
    try {
      const res = await deleteOrphanArtwork(files.map((f) => f.path));
      setResult((cur) =>
        cur
          ? {
              ...cur,
              orphanArtwork: { count: 0, totalBytes: 0, files: [] },
            }
          : cur,
      );
      toaster.toast({
        title: tr("pluginName"),
        body: tr("orphanArtworkCleaned", { count: res.deleted, size: formatBytes(res.freedBytes) }),
      });
    } catch (e) {
      toaster.toast({ title: tr("pluginName"), body: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const visibleDuplicateSelection = useMemo(() => {
    const ids = new Set(
      duplicateGameGroups.flatMap((g) =>
        g.groups.flatMap((dg) => dg.items.map((i) => i.appId).filter((id): id is number => id != null)),
      ),
    );
    return Array.from(selectedDuplicates).filter((id) => ids.has(id));
  }, [duplicateGameGroups, selectedDuplicates]);

  const visibleUnregisteredSelection = useMemo(() => {
    const validPaths = new Set((result?.unregisteredExecutables ?? []).map((x) => x.path));
    return Array.from(selectedUnregistered).filter((path) => validPaths.has(path));
  }, [result, selectedUnregistered]);

  const selectableMissingIds = useMemo(
    () => itemsByStatus.missing.map((x) => x.appId).filter((id): id is number => id != null),
    [itemsByStatus.missing],
  );
  const allMissingSelected =
    selectableMissingIds.length > 0 && selectableMissingIds.every((id) => selected.has(id));

  const openSettings = () => {
    showSettingsModal({
      watchedFolders,
      defaultCompatTool,
      autoAddCollectionId,
      cleanArtworkOnDelete,
      compatTools,
      userHome,
      busy,
      scanning,
      onSave: async (nextFolders, nextCompat, nextAutoCollection, nextCleanArtwork, foldersChanged) => {
        if (scanInFlight.current) {
          await requestStopScan();
          await waitForScanIdle();
        }
        const saved = await persistSettings(
          nextFolders,
          ignoredExecutables,
          nextCompat,
          nextAutoCollection,
          nextCleanArtwork,
        );
        if (saved && foldersChanged) {
          setResult(null);
          setLastScanLabel(tr("notScannedYet"));
          setSelected(new Set());
          setSelectedDuplicates(new Set());
          setSelectedUnregistered(new Set());
          setSelectedIgnored(new Set());
          closeAllExpandableGroups();
          setCollectionRefreshToken((n) => n + 1);
        }
        return saved;
      },
      onRestoredFromBackup: async () => {
        setCollectionRefreshToken((n) => n + 1);
        await refreshShortcutsInPlace();
      },
    });
  };

  const renderShortcutRows = (items: ShortcutItem[]) =>
    items.map((item) => {
      const checked = item.appId != null && selected.has(item.appId);
      const canSelect = item.status !== "storage_offline" && item.appId != null;
      return (
        <PanelSectionRow key={`${item.appId ?? item.key}-${item.name}`}>
          <div style={{ width: "calc(100% - 4px)", margin: "0 2px", boxSizing: "border-box", overflow: "hidden" }}>
            <ToggleField
              label={<span style={{ fontSize: "11px", fontWeight: 700 }}>{item.name}</span>}
              checked={checked}
              disabled={!canSelect}
              onChange={() => toggleItem(item)}
            />
            <div style={{ fontSize: "9px", lineHeight: 1.2, opacity: 0.52, wordBreak: "break-all", padding: "0 6px 2px" }}>
              <PathWithBoldFilename path={item.exe} userHome={userHome} />
            </div>
          </div>
        </PanelSectionRow>
      );
    });

  return (
    <>
      <PanelSection title={tr("pluginName")}>
        <PanelSectionRow>
          <div
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "0 2px 2px",
            }}
          >
            <div style={{ fontSize: "11px", opacity: 0.65 }}>
              v{manifest.version} · by {manifest.author}
            </div>
            <SettingsIconButton label={tr("settings")} onClick={openSettings} disabled={busy && !scanning} />
          </div>
        </PanelSectionRow>

        <PanelSectionRow>
          <div style={{ width: "100%" }}>
            {scanning ? (
              <ActionButton tone="danger" onClick={() => void requestStopScan()} disabled={stoppingScan}>
                {stoppingScan ? tr("stoppingScan") : tr("stopScan")}
              </ActionButton>
            ) : (
              <DirectionalNavZone
                orientation="horizontal"
                style={{ display: "flex", alignItems: "center", gap: "6px", width: "100%" }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <ActionButton tone="primary" onClick={() => void scan(false)} disabled={busy}>
                    {tr("scanNow")}
                  </ActionButton>
                </div>
                <CompactIconButton label={tr("fullRescan")} tone="neutral" onClick={() => void scan(true)} disabled={busy}>
                  <FaSyncAlt />
                </CompactIconButton>
              </DirectionalNavZone>
            )}

            {scanning && scanStatus && (
              <div
                style={{
                  margin: "4px 4px 1px",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  background: "rgba(255,255,255,.035)",
                  fontSize: "9.5px",
                  lineHeight: 1.4,
                }}
              >
                <div style={{ fontWeight: 700, opacity: 0.92 }}>
                  {tr("scanPhase", { phase: scanPhaseLabel(scanStatus.phase) })}
                  {scanStatus.stopRequested ? ` · ${tr("scanStopRequested")}` : ""}
                </div>
                {scanStatus.rootFolder && (
                  <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", opacity: 0.68 }}>
                    {tr("scanRoot", { path: shortDisplayPath(scanStatus.rootFolder, userHome) })}
                  </div>
                )}
                {scanStatus.currentFolder && (
                  <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", opacity: 0.78 }}>
                    {tr("scanCurrent", { path: shortDisplayPath(scanStatus.currentFolder, userHome) })}
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", opacity: 0.58, marginTop: "2px" }}>
                  <span>{tr("scanProgress", { folders: scanStatus.visitedFolders, exes: scanStatus.foundExes })}</span>
                  <span>{tr("scanElapsed", { elapsed: Math.floor((scanStatus.elapsedMs ?? 0) / 1000) })}</span>
                </div>
              </div>
            )}

            <div style={{ fontSize: "10.5px", opacity: 0.5, textAlign: "right", padding: "1px 4px 0" }}>
              {tr("lastScan", { time: lastScanLabel })}
            </div>
          </div>
        </PanelSectionRow>

        {result && (
          <PanelSectionRow>
            <DirectionalNavZone
              orientation="vertical"
              style={{ display: "grid", gridTemplateColumns: "1fr", gap: "7px", width: "100%" }}
            >
              {[
                {
                  label: tr("missing"),
                  value: result.missing,
                  color: actionColors.danger,
                  key: "missing" as const,
                  ref: missingSectionRef,
                  disabled: result.missing === 0,
                },
                {
                  label: tr("duplicates"),
                  value: result.duplicateShortcuts,
                  color: actionColors.warning,
                  key: "duplicates" as const,
                  ref: duplicateSectionRef,
                  disabled: result.duplicateGroups.length === 0,
                },
                {
                  label: tr("unregistered"),
                  value: result.unregisteredExecutables.length,
                  color: actionColors.success,
                  key: "unregistered" as const,
                  ref: unregisteredSectionRef,
                  disabled: result.unregisteredExecutables.length === 0,
                },
                {
                  label: tr("notAGame"),
                  value: result.ignoredExecutables.length,
                  color: "#b8b8b8",
                  key: "ignored" as const,
                  ref: ignoredSectionRef,
                  disabled: result.ignoredExecutables.length === 0,
                },
              ]
                .reduce(
                  (rows, card, idx) => {
                    const row = Math.floor(idx / 2);
                    (rows[row] ??= []).push(card);
                    return rows;
                  },
                  [] as Array<
                    Array<{
                      label: string;
                      value: number;
                      color: string;
                      key: "missing" | "duplicates" | "unregistered" | "ignored";
                      ref: React.RefObject<HTMLDivElement | null>;
                      disabled: boolean;
                    }>
                  >,
                )
                .map((cards, rowIndex) => (
                  <DirectionalNavZone
                    key={`dash-row-${rowIndex}`}
                    orientation="horizontal"
                    style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", width: "100%" }}
                  >
                    {cards.map((card) => {
                      const active = focusedDashboardCard === card.key && !card.disabled;
                      const cardBody = (
                        <div style={{ display: "flex", alignItems: "stretch", gap: "7px", minHeight: "30px", color: "#fff" }}>
                          {active && (
                            <div
                              aria-hidden="true"
                              style={{
                                width: "3px",
                                borderRadius: "3px",
                                background: card.color,
                                boxShadow: `0 0 8px ${card.color}88`,
                                flex: "0 0 3px",
                              }}
                            />
                          )}
                          <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                            <div
                              style={{
                                fontSize: "10.5px",
                                lineHeight: "13px",
                                fontWeight: active ? 750 : 500,
                                color: card.disabled
                                  ? "rgba(255,255,255,.40)"
                                  : active
                                    ? "#fff"
                                    : "rgba(255,255,255,.76)",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {card.label}
                            </div>
                            <div
                              style={{
                                fontSize: "17px",
                                lineHeight: "19px",
                                fontWeight: 800,
                                color: card.disabled ? "rgba(255,255,255,.42)" : active ? "#fff" : card.color,
                                textShadow: active ? `0 0 7px ${card.color}66` : "none",
                              }}
                            >
                              {card.value}
                            </div>
                          </div>
                        </div>
                      );
                      if (card.disabled) {
                        return (
                          <div
                            key={card.key}
                            aria-hidden="true"
                            style={{
                              width: "100%",
                              minWidth: 0,
                              minHeight: "40px",
                              boxSizing: "border-box",
                              padding: "4px 8px",
                              borderRadius: "7px",
                              background: "rgba(255,255,255,.025)",
                              opacity: 0.55,
                              pointerEvents: "none",
                              color: "#fff",
                            }}
                          >
                            {cardBody}
                          </div>
                        );
                      }
                      return (
                        <Focusable
                          key={card.key}
                          flow-children="right"
                          noFocusRing
                          onGamepadFocus={() => setFocusedDashboardCard(card.key)}
                          onGamepadBlur={() => setFocusedDashboardCard((cur) => (cur === card.key ? null : cur))}
                          onFocus={() => setFocusedDashboardCard(card.key)}
                          onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              setFocusedDashboardCard((cur) => (cur === card.key ? null : cur));
                            }
                          }}
                          style={{ width: "100%", minWidth: 0 }}
                        >
                          <DialogButton
                            onClick={() => jumpToSection(card.key, card.ref)}
                            style={{
                              width: "100%",
                              minWidth: 0,
                              minHeight: "40px",
                              margin: 0,
                              padding: "4px 8px",
                              display: "block",
                              textAlign: "left",
                              borderRadius: "7px",
                              boxSizing: "border-box",
                              color: "#fff",
                              background: active
                                ? `linear-gradient(90deg, ${card.color}34, rgba(255,255,255,.075))`
                                : "rgba(255,255,255,.055)",
                              outline: active ? `2px solid ${card.color}` : "2px solid transparent",
                              outlineOffset: "-2px",
                              boxShadow: active
                                ? `inset 0 0 0 1px ${card.color}44, 0 0 10px ${card.color}22`
                                : "none",
                              transform: active ? "scale(.985)" : "none",
                              transition:
                                "background .14s ease, outline-color .14s ease, box-shadow .14s ease, transform .14s ease",
                            }}
                          >
                            {cardBody}
                          </DialogButton>
                        </Focusable>
                      );
                    })}
                  </DirectionalNavZone>
                ))}
            </DirectionalNavZone>
          </PanelSectionRow>
        )}
      </PanelSection>

      <StorageSection
        storageSummary={storageSummary}
        storageBusy={storageBusy}
        userHome={userHome}
        cleanArtworkOnDelete={cleanArtworkOnDelete}
        onLoadStorage={loadStorage}
        onWaitShortcutsRemoved={waitForShortcutsRemoved}
        onAfterDelete={handleAfterExternalDelete}
      />

      <CollectionCleanupSection
        userHome={userHome}
        externalRefreshToken={collectionRefreshToken}
        disabled={busy && !scanning}
        cleanArtworkOnDelete={cleanArtworkOnDelete}
        onWaitShortcutsRemoved={waitForShortcutsRemoved}
        onAfterDelete={handleAfterCollectionDelete}
      />

      {result && result.missing > 0 && (
        <div ref={missingSectionRef}>
          <PanelSection title="">
            <PanelSectionRow>
              <SectionToggle
                tone="danger"
                open={openGroups.missing}
                label={tr("missingExecutable")}
                count={result.missing}
                onClick={() => toggleGroup("missing")}
              />
            </PanelSectionRow>
            {openGroups.missing && (
              <>
                {selectableMissingIds.length > 1 && (
                  <PanelSectionRow>
                    <ActionButton
                      tone="neutral"
                      onClick={() =>
                        setSelected(allMissingSelected ? new Set() : new Set(selectableMissingIds))
                      }
                      disabled={busy}
                    >
                      {allMissingSelected ? tr("clearSelection") : tr("selectAll")} ({selectableMissingIds.length})
                    </ActionButton>
                  </PanelSectionRow>
                )}
                {renderShortcutRows(itemsByStatus.missing)}
                {selected.size > 0 && (
                  <PanelSectionRow>
                    <ActionButton tone="danger" onClick={() => confirmRemoval([...selected])} disabled={busy}>
                      {tr("removeSelected", { count: selected.size })}
                    </ActionButton>
                  </PanelSectionRow>
                )}
              </>
            )}
          </PanelSection>
        </div>
      )}

      {result && result.storageOffline > 0 && (
        <PanelSection title="">
          <PanelSectionRow>
            <SectionToggle
              tone="primary"
              open={openGroups.offline}
              label={tr("storageOffline")}
              count={result.storageOffline}
              onClick={() => toggleGroup("offline")}
            />
          </PanelSectionRow>
          {openGroups.offline && renderShortcutRows(itemsByStatus.offline)}
        </PanelSection>
      )}

      {result && result.invalid > 0 && (
        <PanelSection title="">
          <PanelSectionRow>
            <SectionToggle
              tone="warning"
              open={openGroups.invalid}
              label={tr("invalidShortcuts")}
              count={result.invalid}
              onClick={() => toggleGroup("invalid")}
            />
          </PanelSectionRow>
          {openGroups.invalid && renderShortcutRows(itemsByStatus.invalid)}
        </PanelSection>
      )}

      {result && result.duplicateGroups.length > 0 && (
        <div ref={duplicateSectionRef}>
          <PanelSection title="">
            <PanelSectionRow>
              <div
                style={{
                  fontSize: "13.5px",
                  fontWeight: 800,
                  padding: "4px 6px 2px",
                  borderLeft: `3px solid ${actionColors.warning}`,
                }}
              >
                {tr("duplicateGroups")} ({duplicateGameGroups.length})
              </div>
            </PanelSectionRow>
            <PanelSectionRow>
              <ActionButton tone="warning" onClick={autoSelectDuplicateCopies} disabled={busy}>
                {tr("autoSelectDuplicateCopies")}
              </ActionButton>
            </PanelSectionRow>
            {duplicateGameGroups.map((game) => {
              const gameOpen = openDuplicateGames.has(game.root);
              return (
                <div
                  key={`dup-game-${game.root}`}
                  style={{
                    marginBottom: "8px",
                    borderRadius: "8px",
                    background: "rgba(232,189,103,.055)",
                    border: "1px solid rgba(232,189,103,.16)",
                    overflow: "hidden",
                  }}
                >
                  <PanelSectionRow>
                    <DialogButton
                      onClick={() => toggleDuplicateGame(game.root)}
                      style={{
                        width: "100%",
                        minWidth: 0,
                        minHeight: "26px",
                        height: "26px",
                        margin: "1px 0",
                        padding: "0 7px",
                        borderRadius: "6px",
                        borderLeft: `3px solid ${actionColors.warning}`,
                      }}
                    >
                      <div style={{ width: "100%", display: "flex", alignItems: "center", gap: "7px" }}>
                        <div style={{ fontSize: "14px", fontWeight: 800, color: actionColors.warning }}>
                          {gameOpen ? "▾" : "▸"}
                        </div>
                        <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
                          <div style={{ fontSize: "12px", fontWeight: 800 }}>{game.name}</div>
                        </div>
                        <div style={{ fontSize: "11px", fontWeight: 700, color: actionColors.warning }}>
                          {game.groups.reduce((n, g) => n + g.count, 0)}
                        </div>
                      </div>
                    </DialogButton>
                  </PanelSectionRow>

                  {gameOpen &&
                    game.groups.map((group, gix) => (
                      <div key={`${group.exe}-${gix}`}>
                        <PanelSectionRow>
                          <div style={{ width: "100%", padding: "2px 4px" }}>
                            <div style={{ fontSize: "9px", lineHeight: 1.25, opacity: 0.66, wordBreak: "break-all" }}>
                              <PathWithBoldFilename path={group.exe} userHome={userHome} />
                            </div>
                          </div>
                        </PanelSectionRow>
                        {group.items.map((item) => {
                          const p = item.appId != null ? artworkPreviews[item.appId] : undefined;
                          return (
                            <div key={`d-${item.appId ?? item.key}`}>
                              {p?.items?.some((x) => x.dataUrl) && (
                                <PanelSectionRow>
                                  <div style={{ display: "flex", gap: "6px", width: "100%", justifyContent: "flex-start" }}>
                                    {p.items
                                      .filter((x) => x.dataUrl)
                                      .slice(0, 2)
                                      .map((img, idx) => (
                                        <img
                                          key={`${item.appId}-${idx}-${img.slot ?? "art"}`}
                                          src={img.dataUrl}
                                          style={{
                                            width: "82px",
                                            height: "54px",
                                            objectFit: "cover",
                                            borderRadius: "6px",
                                            background: "rgba(0,0,0,.2)",
                                          }}
                                        />
                                      ))}
                                  </div>
                                </PanelSectionRow>
                              )}
                              <PanelSectionRow>
                                <div
                                  style={{
                                    width: "calc(100% - 4px)",
                                    margin: "0 2px",
                                    boxSizing: "border-box",
                                    overflow: "hidden",
                                    borderRadius: "8px",
                                    padding: "5px 7px",
                                    background:
                                      item.appId != null && selectedDuplicates.has(item.appId)
                                        ? "rgba(232,189,103,.14)"
                                        : "transparent",
                                  }}
                                >
                                  <ToggleField
                                    label={<span style={{ fontSize: "11px", fontWeight: 700 }}>{item.name}</span>}
                                    description={
                                      <span style={{ fontSize: "9px", lineHeight: 1.2, opacity: 0.72 }}>
                                        {`AppID ${item.appId ?? "?"} · ${artworkText(item.artwork)}${
                                          item.launchOptions ? ` · ${item.launchOptions}` : ""
                                        }`}
                                      </span>
                                    }
                                    checked={item.appId != null && selectedDuplicates.has(item.appId)}
                                    disabled={item.appId == null}
                                    onChange={() => toggleDuplicate(item)}
                                  />
                                </div>
                              </PanelSectionRow>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                </div>
              );
            })}
            {visibleDuplicateSelection.length > 0 && (
              <PanelSectionRow>
                <ActionButton
                  tone="danger"
                  onClick={() => confirmRemoval(visibleDuplicateSelection)}
                  disabled={busy}
                >
                  {tr("removeSelectedDuplicates", { count: visibleDuplicateSelection.length })}
                </ActionButton>
              </PanelSectionRow>
            )}
          </PanelSection>
        </div>
      )}

      {result && result.orphanArtwork && result.orphanArtwork.count > 0 && (
        <PanelSection title={tr("orphanArtwork")}>
          <PanelSectionRow>
            <div style={{ width: "100%" }}>
              <div style={{ fontSize: "10.5px", opacity: 0.72, padding: "2px 4px 4px" }}>
                {tr("orphanArtworkDesc", {
                  count: result.orphanArtwork.count,
                  size: formatBytes(result.orphanArtwork.totalBytes),
                })}
              </div>
              <ActionButton tone="danger" onClick={() => void handleCleanOrphanArtwork()} disabled={busy}>
                <FaTrash style={{ marginRight: "6px" }} />
                {tr("cleanOrphanArtwork", { size: formatBytes(result.orphanArtwork.totalBytes) })}
              </ActionButton>
            </div>
          </PanelSectionRow>
        </PanelSection>
      )}

      {result && (
        <PanelSection title="">
          {result.folderScanError && (
            <PanelSectionRow>
              <Field label={tr("folderScanWarning")} description={result.folderScanError} />
            </PanelSectionRow>
          )}
          {watchedFolders.length > 0 && result.unregisteredExecutables.length > 0 && (
            <div ref={unregisteredSectionRef}>
              <UnregisteredSection
                totalCount={result.unregisteredExecutables.length}
                groups={unregisteredGameGroups}
                openGames={openUnregisteredGames}
                selectedPaths={selectedUnregistered}
                visibleSelection={visibleUnregisteredSelection}
                truncated={result.folderScanTruncated}
                busy={busy}
                userHome={userHome}
                onToggleGame={toggleUnregisteredGame}
                onToggleExe={toggleUnregistered}
                onAddSelected={addSelectedExecutables}
                onMarkNotGame={markSelectedNotGame}
                onFolderDeleted={handleUnregisteredFolderDeleted}
              />
            </div>
          )}
          <div ref={ignoredSectionRef}>
            <PanelSectionRow>
              <SectionToggle
                tone="neutral"
                open={openGroups.ignored}
                label={tr("notAGame")}
                count={result.ignoredExecutables.length}
                onClick={() => toggleGroup("ignored")}
              />
            </PanelSectionRow>
            {openGroups.ignored && (
              <>
                {result.ignoredExecutables.map((exe) => (
                  <PanelSectionRow key={`ignored-${exe.path}`}>
                    <div style={{ width: "calc(100% - 4px)", margin: "0 2px", boxSizing: "border-box", overflow: "hidden" }}>
                      <ToggleField
                        label={<span style={{ fontSize: "11px", fontWeight: 700 }}>{exe.name}</span>}
                        checked={selectedIgnored.has(exe.path)}
                        onChange={() => toggleIgnored(exe.path)}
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
                ))}
                {selectedIgnored.size > 0 && (
                  <PanelSectionRow>
                    <ActionButton tone="neutral" onClick={() => void removeSelectedIgnored()} disabled={busy}>
                      {tr("removeSelectedIgnored", { count: selectedIgnored.size })}
                    </ActionButton>
                  </PanelSectionRow>
                )}
              </>
            )}
          </div>
        </PanelSection>
      )}
    </>
  );
}

export default definePlugin(() => ({
  name: "Library Doctor",
  title: <div className={staticClasses.Title}>{tr("pluginName")}</div>,
  content: <Content />,
  icon: <FaStethoscope />,
  alwaysRender: true,
}));