export type ShortcutStatus = "healthy" | "missing" | "storage_offline" | "invalid";

export type ArtworkSummary = {
  capsule: boolean;
  wide: boolean;
  hero: boolean;
  logo: boolean;
  icon: boolean;
  count: number;
};

export type ArtworkPreview = {
  found: boolean;
  slot?: string;
  fileName?: string;
  tooLarge?: boolean;
  size?: number;
  dataUrl?: string;
  error?: string;
};

export type ArtworkPreviewBundle = {
  items: ArtworkPreview[];
  error?: string;
};

export type CompatibilityTool = {
  strToolName: string;
  strDisplayName: string;
};

export type ShortcutItem = {
  key: string;
  appId?: number;
  artwork?: ArtworkSummary;
  name: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  status: ShortcutStatus;
  storageRoot?: string;
  utilityShortcut?: boolean;
};

export type DuplicateGroup = {
  exe: string;
  count: number;
  items: ShortcutItem[];
  gameRoot?: string;
  gameName?: string;
};

export type UnregisteredExecutable = {
  name: string;
  suggestedName?: string;
  path: string;
  relativePath: string;
  rootFolder: string;
  gameRoot?: string;
  gameName?: string;
  candidateScore: number;
  candidateLabel: "high" | "medium" | "low";
};

export type UnregisteredGameGroup = {
  name: string;
  root: string;
  items: UnregisteredExecutable[];
};

export type Settings = {
  watchedFolders: string[];
  ignoredExecutables: string[];
  defaultCompatTool: string;
  autoAddCollectionId?: string;
  cleanArtworkOnDelete?: boolean;
  userHome?: string;
};

export type ScanStatus = {
  active: boolean;
  scanId: number;
  currentFolder: string;
  rootFolder: string;
  visitedFolders: number;
  foundExes: number;
  phase?: string;
  phaseDetail?: string;
  elapsedMs?: number;
  phaseElapsedMs?: number;
  staleMs?: number;
  stopRequested?: boolean;
  resultReady?: boolean;
  resultError?: string | null;
};

export type ScanStart = {
  success: boolean;
  scanId: number;
};

export type ScanResultEnvelope = {
  ready: boolean;
  scanId: number;
  result?: ScanResult | null;
  error?: string | null;
};

export type ShortcutsSnapshot = {
  total: number;
  healthy: number;
  missing: number;
  storageOffline: number;
  invalid: number;
  filteredUtilities: number;
  duplicateGroups: DuplicateGroup[];
  duplicateShortcuts: number;
  items: ShortcutItem[];
};

export type OrphanArtworkFile = {
  path: string;
  name: string;
  appId: number;
  sizeBytes: number;
};

export type OrphanArtworkSummary = {
  count: number;
  totalBytes: number;
  files: OrphanArtworkFile[];
};

export type BackupSummary = {
  filename: string;
  createdAt: number;
  sizeBytes: number;
  shortcutCount: number;
};

export type BackupShortcutEntry = {
  appId?: number;
  name: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  existsOnDisk: boolean;
};

export type SuggestedFolder = {
  name: string;
  path: string;
  isRemovable: boolean;
};

export type ScanResult = ShortcutsSnapshot & {
  scanCancelled?: boolean;
  unregisteredExecutables: UnregisteredExecutable[];
  ignoredExecutables: UnregisteredExecutable[];
  watchedFolders: string[];
  folderScanError?: string | null;
  folderScanTruncated: boolean;
  orphanArtwork?: OrphanArtworkSummary;
};

export type FolderEntry = {
  name: string;
  path: string;
};

export type FolderListing = {
  path: string;
  parent: string;
  folders: FolderEntry[];
  error?: string | null;
};

export type DeletePathInfo = {
  deletePath: string;
  canDelete: boolean;
  exists: boolean;
  reason?: string;
  sizeBytes: number;
  cached: boolean;
  overlappingAppIds: number[];
};

export type DeleteFolderResult = {
  success: boolean;
  path: string;
  alreadyMissing?: boolean;
  error?: string;
};

export type DelEntry = {
  appId: number;
  name: string;
  exe: string;
  startDir: string;
  deletePath: string;
  canDelete: boolean;
  exists: boolean;
  reason?: string;
  sizeBytes: number;
  cached: boolean;
  overlappingAppIds: number[];
};

export type CollectionCleanupResult = {
  entries: DelEntry[];
  totalBytes: number;
  calculatedAt: number;
};

export type UserCollectionSummary = {
  id: string;
  name: string;
  appIds: number[];
};

export type StorageGame = {
  root: string;
  name: string;
  sizeBytes: number;
  appIds: number[];
  shortcutCount: number;
  exe: string;
  startDir: string;
  exists: boolean;
  canDelete: boolean;
  reason?: string;
  cached: boolean;
  storageRoot?: string;
  checkedAt: number;
};

export type StorageSummary = {
  games: StorageGame[];
  totalBytes: number;
  calculatedAt: number;
  cacheTtlSeconds: number;
};
