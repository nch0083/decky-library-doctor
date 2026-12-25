import { tr } from "./i18n";
import type { BackupShortcutEntry, CompatibilityTool, UnregisteredExecutable, UserCollectionSummary } from "./types";
import { sleep } from "./utils";

const MULTI_REMOVE_GAP_MS = 260;

function getCollectionStore(): any {
  return (window as any)?.collectionStore ?? (globalThis as any)?.collectionStore;
}

function toArray(value: any): any[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (value instanceof Set || value instanceof Map) return [...value.values()];
  try {
    if (typeof value?.[Symbol.iterator] === "function") return [...value];
  } catch {
    // ignore iterator failures on MobX proxies
  }
  if (typeof value === "object") return Object.values(value);
  return [];
}

function collectionBucketToIds(bucket: any): number[] {
  const ids = new Set<number>();
  const add = (value: any) => {
    if (value == null) return;
    const direct =
      typeof value === "object" ? value?.appid ?? value?.appId ?? value?.nAppID ?? value?.m_nAppID : value;
    const n = Number(direct);
    if (Number.isFinite(n) && n !== 0) ids.add(n >>> 0);
  };
  if (!bucket) return [];
  if (bucket instanceof Map) {
    for (const [k, v] of bucket) {
      add(k);
      if (ids.size === 0) add(v);
    }
    return [...ids];
  }
  if (bucket instanceof Set || Array.isArray(bucket)) {
    for (const v of bucket) add(v);
    return [...ids];
  }
  try {
    if (typeof bucket?.[Symbol.iterator] === "function") {
      for (const v of bucket) add(v);
      return [...ids];
    }
  } catch {
    // ignore iterator failures
  }
  // Steam/MobX can expose array-like collection buckets without passing instanceof checks.
  if (typeof bucket?.length === "number") {
    for (let i = 0; i < bucket.length; i++) add(bucket[i]);
    return [...ids];
  }
  return [...ids];
}

function collectionBucketsToIds(collection: any): number[] {
  // Steam's collection tile count is based on apps that currently resolve to an
  // AppOverview, not every historical id still left in the collection internals.
  // Prefer visible/all app overview lists so our picker matches the Steam UI.
  for (const bucket of [collection?.visibleApps, collection?.allApps]) {
    const ids = collectionBucketToIds(bucket);
    if (ids.length) return ids;
  }

  // Fall back to raw membership, but discard orphaned AppIDs whose shortcuts no
  // longer exist.
  const rawBuckets = [
    collection?.apps,
    collection?.m_setApps,
    collection?.m_rgApps,
    collection?.internalAddedList,
    collection?.m_setAddedManually,
    collection?.added,
    collection?.appids,
    collection?.appIds,
    collection?.rgAppIDs,
    collection?.m_rgAppIDs,
  ];
  for (const bucket of rawBuckets) {
    const ids = collectionBucketToIds(bucket);
    if (ids.length) {
      const appStore = (window as any)?.appStore;
      if (appStore?.GetAppOverviewByAppID) {
        const valid = ids.filter((id) => {
          try {
            return Boolean(appStore.GetAppOverviewByAppID(id));
          } catch {
            return false;
          }
        });
        if (valid.length || ids.length) return valid;
      }
      return ids;
    }
  }
  try {
    const drag = collection?.AsDragDropCollection?.();
    for (const bucket of [drag?.visibleApps, drag?.allApps, drag?.apps]) {
      const ids = collectionBucketToIds(bucket);
      if (ids.length) {
        const appStore = (window as any)?.appStore;
        if (appStore?.GetAppOverviewByAppID) {
          return ids.filter((id) => {
            try {
              return Boolean(appStore.GetAppOverviewByAppID(id));
            } catch {
              return false;
            }
          });
        }
        return ids;
      }
    }
  } catch {
    // ignore drag-drop conversion failures
  }
  return [];
}

function getRawUserCollections(): any[] {
  const store = getCollectionStore();
  if (!store) return [];
  const raw: any[] = [];
  for (const candidate of toArray(store.userCollections)) {
    let collection = candidate;
    try {
      const candidateId = typeof candidate === "string" ? candidate : candidate?.id ?? candidate?.m_strId;
      if (!candidate?.displayName && !candidate?.m_strName && candidateId && typeof store.GetCollection === "function") {
        collection = store.GetCollection(candidateId) ?? candidate;
      }
    } catch {
      // ignore lookup errors
    }
    if (collection) raw.push(collection);
  }
  return raw;
}

export function listUserCollections(): UserCollectionSummary[] {
  try {
    const out: UserCollectionSummary[] = [];
    for (const collection of getRawUserCollections()) {
      const id = String(collection?.id ?? collection?.m_strId ?? "").trim();
      const name = String(collection?.displayName ?? collection?.name ?? collection?.m_strName ?? id).trim();
      if (!id || !name) continue;
      out.push({ id, name, appIds: collectionBucketsToIds(collection) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function readCollectionAppIds(collectionId: string): number[] {
  if (!collectionId) return [];
  const direct = listUserCollections().find((c) => c.id === collectionId);
  if (direct) return direct.appIds;
  try {
    const store = getCollectionStore();
    const collection = store?.GetCollection?.(collectionId);
    return collectionBucketsToIds(collection);
  } catch {
    return [];
  }
}

async function removeOverviewsFromRawCollection(collection: any, overviews: any[]): Promise<void> {
  if (!collection || !overviews.length) return;
  try {
    const target = collection?.AsDragDropCollection?.() ?? collection;
    if (typeof target?.RemoveApps === "function") {
      target.RemoveApps(overviews);
      // RemoveApps triggers Save on current Steam builds, but explicitly await
      // Save as well so collection membership is flushed before shortcuts vanish.
      if (typeof collection?.Save === "function") {
        await collection.Save();
      }
    }
  } catch (error) {
    console.warn("[Library Doctor] could not remove apps from collection", error);
  }
}

/**
 * Remove deleted shortcut AppIDs from every user collection that references them
 * while Steam still has valid AppOverviews. Prevents ghost counts like "0/3".
 */
export async function removeAppsFromAllCollections(appIds: number[]): Promise<void> {
  const uniqueIds = Array.from(new Set(appIds.map((id) => id >>> 0)));
  if (!uniqueIds.length) return;
  const idSet = new Set(uniqueIds);
  const appStore = (window as any)?.appStore;
  if (!appStore?.GetAppOverviewByAppID) return;

  try {
    for (const collection of getRawUserCollections()) {
      const memberIds = collectionBucketsToIds(collection);
      const matchingIds = memberIds.filter((id) => idSet.has(id >>> 0));
      if (!matchingIds.length) continue;
      const overviews = matchingIds
        .map((id) => {
          try {
            return appStore.GetAppOverviewByAppID(id);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      if (overviews.length) {
        await removeOverviewsFromRawCollection(collection, overviews);
      }
    }
  } catch (error) {
    console.warn("[Library Doctor] failed cleaning up collections", error);
  }
}

export async function removeShortcutsReliably(ids: number[]): Promise<void> {
  const unique = Array.from(new Set(ids));
  for (const id of unique) {
    try {
      const maybePromise = (SteamClient.Apps as any).RemoveShortcut(id);
      if (maybePromise && typeof maybePromise.then === "function") {
        await maybePromise;
      }
    } catch (e) {
      console.warn(`[LibraryDoctor] RemoveShortcut(${id}) failed`, e);
    }
    // Steam drops back-to-back RemoveShortcut IPC calls on some client builds.
    // A short gap lets each shortcut mutation settle before the next one.
    if (unique.length > 1) await sleep(MULTI_REMOVE_GAP_MS);
  }
}

export async function getGlobalCompatTools(): Promise<CompatibilityTool[]> {
  try {
    const tools = await (SteamClient.Settings as any).GetGlobalCompatTools();
    return (tools ?? [])
      .filter((x: any) => x?.strToolName)
      .map((x: any) => ({
        strToolName: String(x.strToolName),
        strDisplayName: String(x.strDisplayName || x.strToolName),
      }));
  } catch {
    return [];
  }
}

const stripQuotes = (value: string) => value.replace(/^"|"$/g, "");
const quoteOnce = (value: string) => `"${stripQuotes(value)}"`;

async function waitForOverview(appId: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    const o = (window as any).appStore?.GetAppOverviewByAppID(appId);
    if (o) return true;
    await sleep(100);
  }
  return false;
}

function getAppDetails(appId: number, timeoutMs = 3000): Promise<any | null> {
  return new Promise<any | null>((resolve) => {
    let done = false;
    let reg: any;
    const finish = (v: any) => {
      if (done) return;
      done = true;
      try {
        reg?.unregister?.();
      } catch {
        // ignore unregister errors
      }
      resolve(v);
    };
    try {
      reg = (SteamClient.Apps as any).RegisterForAppDetails(appId, (details: any) => {
        if (details) finish(details);
      });
    } catch {
      finish(null);
      return;
    }
    setTimeout(() => finish(null), timeoutMs);
  });
}

async function createShortcut(name: string, exePath: string): Promise<number> {
  for (const candidate of [exePath, quoteOnce(exePath)]) {
    try {
      const id = await SteamClient.Apps.AddShortcut(name, candidate, "", "");
      if (typeof id === "number" && id !== 0) return id;
    } catch {
      // try next quoting form
    }
  }
  throw new Error(tr("steamRejected", { name }));
}

export async function addAppsToCollection(collectionId: string, appIds: number[]): Promise<void> {
  if (!collectionId || !appIds.length) return;
  const appStore = (window as any)?.appStore;
  if (!appStore?.GetAppOverviewByAppID) return;
  try {
    const collection = getRawUserCollections().find(
      (c) => String(c?.id ?? c?.m_strId ?? "") === collectionId,
    );
    if (!collection) return;
    const overviews = Array.from(new Set(appIds.map((id) => id >>> 0)))
      .map((id) => {
        try {
          return appStore.GetAppOverviewByAppID(id);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (!overviews.length) return;
    const target = collection?.AsDragDropCollection?.() ?? collection;
    if (typeof target?.AddApps === "function") {
      target.AddApps(overviews);
      if (typeof collection?.Save === "function") {
        await collection.Save();
      }
    }
  } catch (error) {
    console.warn("[Library Doctor] could not add apps to collection", error);
  }
}

export async function addExeShortcut(
  exe: UnregisteredExecutable,
  defaultCompatTool: string,
  customName?: string,
): Promise<number> {
  const name = (customName || exe.suggestedName || exe.name.replace(/\.exe$/i, "") || exe.name).trim();
  const path = stripQuotes(exe.path);
  const appId = await createShortcut(name, path);
  await waitForOverview(appId);
  const apps = SteamClient.Apps as any;
  const startDir = path.replace(/\/[^/]+$/, "") || "/";
  try {
    apps.SetShortcutName(appId, name);
  } catch {
    // ignore optional setter errors
  }
  try {
    apps.SetShortcutExe(appId, quoteOnce(path));
  } catch {
    // ignore optional setter errors
  }
  try {
    apps.SetShortcutStartDir(appId, startDir);
  } catch {
    // ignore optional setter errors
  }
  if (defaultCompatTool) {
    try {
      apps.SpecifyCompatTool(appId, defaultCompatTool);
    } catch {
      // ignore compat tool errors
    }
  }
  await sleep(300);
  const details = await getAppDetails(appId);
  const readBack = stripQuotes(String(details?.strShortcutExe ?? ""));
  if (readBack !== path) {
    console.warn(`[LibraryDoctor] ${tr("shortcutUnverified", { name })}: ${readBack}`);
  }
  return appId;
}

export async function restoreShortcutEntry(
  entry: BackupShortcutEntry,
  defaultCompatTool: string,
): Promise<number> {
  const name = (entry.name || "Restored shortcut").trim();
  const path = stripQuotes(entry.exe);
  const appId = await createShortcut(name, path);
  await waitForOverview(appId);
  const apps = SteamClient.Apps as any;
  const startDir = stripQuotes(entry.startDir || "") || path.replace(/\/[^/]+$/, "") || "/";
  try {
    apps.SetShortcutName(appId, name);
  } catch {
    // ignore
  }
  try {
    apps.SetShortcutExe(appId, quoteOnce(path));
  } catch {
    // ignore
  }
  try {
    apps.SetShortcutStartDir(appId, startDir);
  } catch {
    // ignore
  }
  if (entry.launchOptions) {
    try {
      apps.SetShortcutLaunchOptions(appId, entry.launchOptions);
    } catch {
      // ignore
    }
  }
  if (defaultCompatTool) {
    try {
      apps.SpecifyCompatTool(appId, defaultCompatTool);
    } catch {
      // ignore
    }
  }
  await sleep(250);
  return appId;
}
