import { callable } from "@decky/api";
import type {
  ArtworkPreviewBundle,
  CollectionCleanupResult,
  DeleteFolderResult,
  DeletePathInfo,
  FolderListing,
  ScanStart,
  ScanStatus,
  Settings,
  ShortcutsSnapshot,
  StorageSummary,
} from "./types";

export const startScan = callable<[], ScanStart>("start_scan");
export const getScanResultJson = callable<[number], string>("get_scan_result_json");
export const stopScan = callable<[], { success: boolean }>("stop_scan");
export const getScanStatus = callable<[], ScanStatus>("get_scan_status");
export const backupShortcuts = callable<[], { success: boolean; files: string[]; error?: string }>("backup_shortcuts");
export const getSettings = callable<[], Settings>("get_settings");
export const saveSettings = callable<[string[], string[], string], Settings>("save_settings");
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
