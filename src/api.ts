import { callable } from "@decky/api";
import type {
  ArtworkPreviewBundle,
  BackupShortcutEntry,
  BackupSummary,
  CollectionCleanupResult,
  DeleteFolderResult,
  DeletePathInfo,
  FolderListing,
  OrphanArtworkSummary,
  ScanStart,
  ScanStatus,
  Settings,
  ShortcutsSnapshot,
  StorageSummary,
  SuggestedFolder,
} from "./types";

export const startScan = callable<[boolean?], ScanStart>("start_scan");
export const getScanResultJson = callable<[number], string>("get_scan_result_json");
export const stopScan = callable<[], { success: boolean }>("stop_scan");
export const getScanStatus = callable<[], ScanStatus>("get_scan_status");
export const backupShortcuts = callable<[], { success: boolean; files: string[]; error?: string }>("backup_shortcuts");
export const getSettings = callable<[], Settings>("get_settings");
export const saveSettings = callable<[string[], string[], string, string?, boolean?], Settings>("save_settings");
export const getArtworkPreview = callable<[number], ArtworkPreviewBundle>("get_artwork_preview");
export const listDirectories = callable<[string], FolderListing>("list_directories");
export const prepareCollectionCleanup = callable<[number[]], CollectionCleanupResult>("prepare_collection_cleanup");
export const adjustDeletePath = callable<[string, string, string, number?], DeletePathInfo>("adjust_delete_path");
export const getFolderDeleteInfo = callable<[string, string?], DeletePathInfo>("get_folder_delete_info");
export const deleteGameDirectory = callable<[string, string?], DeleteFolderResult>("delete_game_directory");
export const getLibraryStorage = callable<[boolean], StorageSummary>("get_library_storage");
export const checkShortcutsPresent = callable<[number[]], { remaining: number[]; allRemoved: boolean }>(
  "check_shortcuts_present",
);
export const getShortcutsSnapshot = callable<[], ShortcutsSnapshot>("get_shortcuts_snapshot");
export const scanOrphanArtwork = callable<[], OrphanArtworkSummary>("scan_orphan_artwork");
export const deleteOrphanArtwork = callable<[string[]], { deleted: number; freedBytes: number; failed: number }>(
  "delete_orphan_artwork",
);
export const deleteArtworkForAppIds = callable<[number[]], { deleted: number; freedBytes: number }>(
  "delete_artwork_for_app_ids",
);
export const listBackups = callable<[], BackupSummary[]>("list_backups");
export const inspectBackup = callable<[string], { missing: BackupShortcutEntry[]; error?: string | null }>(
  "inspect_backup",
);
export const getSuggestedFolders = callable<[], SuggestedFolder[]>("get_suggested_folders");
