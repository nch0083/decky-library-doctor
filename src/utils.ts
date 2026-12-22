import { tr, UI_LANGUAGE, type UiLanguage } from "./i18n";
import type { ArtworkSummary, UnregisteredExecutable } from "./types";

export const actionColors = {
  neutral: "#dcdedf",
  primary: "#67aefc",
  success: "#6fd08c",
  danger: "#ff7070",
  warning: "#e8bd67",
} as const;

export const actionBackgrounds = {
  neutral: "rgba(255,255,255,.07)",
  primary: "rgba(103,174,252,.16)",
  success: "rgba(111,208,140,.15)",
  danger: "rgba(255,112,112,.14)",
  warning: "rgba(232,189,103,.14)",
} as const;

export const actionBorders = {
  neutral: "rgba(255,255,255,.12)",
  primary: "rgba(103,174,252,.42)",
  success: "rgba(111,208,140,.40)",
  danger: "rgba(255,112,112,.40)",
  warning: "rgba(232,189,103,.40)",
} as const;

export type ActionTone = keyof typeof actionColors;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = value;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)} ${units[i]}`;
}

export function artworkText(a?: ArtworkSummary): string {
  if (!a) return tr("artworkUnknown");
  const slots = [
    a.capsule ? tr("capsule") : null,
    a.wide ? tr("wide") : null,
    a.hero ? tr("hero") : null,
    a.logo ? tr("logo") : null,
    a.icon ? tr("icon") : null,
  ].filter(Boolean);
  return slots.length ? `${tr("artwork")} ${a.count}/5 · ${slots.join(" · ")}` : `${tr("artwork")} 0/5`;
}

export function smartPathParts(path: string, userHome = "/home/deck") {
  const normalized = (path || "").replace(/\\/g, "/").replace(/^"|"$/g, "");
  const cleanHome = (userHome || "/home/deck").replace(/\\/g, "/").replace(/\/$/, "");
  const isRemovable =
    normalized.startsWith("/run/media/") || normalized.startsWith("/media/") || normalized.startsWith("/mnt/");
  let compact = normalized;
  if (normalized.startsWith(cleanHome + "/")) {
    compact = `~/${normalized.slice(cleanHome.length + 1)}`;
  } else if (normalized === cleanHome) {
    compact = "~";
  } else if (normalized.startsWith("/home/deck/")) {
    compact = `~/${normalized.slice("/home/deck/".length)}`;
  } else if (normalized === "/home/deck") {
    compact = "~";
  } else if (normalized.startsWith("/run/media/deck/")) {
    compact = normalized.slice("/run/media/deck/".length);
  } else if (normalized.startsWith("/run/media/")) {
    compact = normalized.slice("/run/media/".length);
  }
  const idx = compact.lastIndexOf("/");
  return {
    badge: isRemovable ? "SD" : "SSD",
    dir: idx >= 0 ? compact.slice(0, idx + 1) : "",
    file: idx >= 0 ? compact.slice(idx + 1) : compact,
  };
}

export function shortDisplayPath(path: string, userHome = "/home/deck"): string {
  const normalized = (path || "").replace(/\\/g, "/");
  const cleanHome = (userHome || "/home/deck").replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized.startsWith(cleanHome + "/")) return "~/" + normalized.slice(cleanHome.length + 1);
  if (normalized.startsWith("/home/deck/")) return "~/" + normalized.slice(11);
  if (normalized.startsWith("/run/media/deck/")) return normalized.slice(16);
  return normalized;
}

export function scoreMeta(exe: UnregisteredExecutable) {
  const score = Math.max(0, Math.min(100, exe.candidateScore));
  const stars = score >= 85 ? 5 : score >= 70 ? 4 : score >= 50 ? 3 : score >= 30 ? 2 : 1;
  const rating = `${"★".repeat(stars)}${"☆".repeat(5 - stars)}`;
  const label = stars >= 4 ? tr("likelyGame") : stars === 3 ? tr("possibleGame") : tr("lowConfidence");
  const color = stars >= 4 ? actionColors.success : stars === 3 ? actionColors.warning : "#b8b8b8";
  return { label, color, rating };
}

export function scanPhaseLabel(phase?: string): string {
  const labels: Record<string, Record<UiLanguage, string>> = {
    starting: { en: "Starting", ko: "시작", ja: "開始" },
    shortcut_files: { en: "Locate shortcut files", ko: "바로가기 파일 찾기", ja: "ショートカットファイル検索" },
    read_shortcuts: { en: "Read shortcuts", ko: "바로가기 읽기", ja: "ショートカット読込" },
    dedup_shortcuts: { en: "Deduplicate shortcuts", ko: "바로가기 중복 정리", ja: "ショートカット重複整理" },
    load_settings: { en: "Load settings", ko: "설정 읽기", ja: "設定読込" },
    duplicate_groups: { en: "Find duplicates", ko: "중복 바로가기 계산", ja: "重複計算" },
    duplicate_roots: { en: "Resolve duplicate roots", ko: "중복 게임 경로 계산", ja: "重複ゲームパス計算" },
    prepare_folder_scan: { en: "Prepare folder scan", ko: "폴더 스캔 준비", ja: "フォルダスキャン準備" },
    walking: { en: "Scan folders", ko: "폴더 탐색", ja: "フォルダ探索" },
    sort_unregistered: { en: "Sort discovered EXEs", ko: "발견 EXE 정렬", ja: "検出EXE整理" },
    filter_ignored: { en: "Apply ignore list", ko: "게임 아님 목록 적용", ja: "除外リスト適用" },
    build_result: { en: "Build results", ko: "결과 생성", ja: "結果生成" },
    returning: { en: "Return results", ko: "결과 전송", ja: "結果送信" },
    idle: { en: "Idle", ko: "대기", ja: "待機" },
  };
  return labels[phase || ""]?.[UI_LANGUAGE] ?? phase ?? "-";
}
